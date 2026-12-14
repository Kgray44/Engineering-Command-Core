import test from 'node:test';
import {mkdtemp,unlink,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Worker} from 'node:worker_threads';
import assert from 'node:assert/strict';
import {verifierOperation} from './verifier.mjs';
import {applyMigrations,openPartition} from './sqlite-runtime.mjs';
import {claimDeliveryLease,readDeliveryLease} from './automatic-delivery-leases.mjs';

const owner='owner', namespace='live', repository='Kgray44/treasurehuntSoT', now=Date.parse('2026-12-14T02:00:00Z');
const scope={owner,namespace,repository,now};
const id=n=>'task_00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const attempt=n=>'attempt_00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const revision=n=>n.toString(16).padStart(40,'0');
function fixture(path=':memory:') {
  const {sqlite,DB:db}=openPartition(path);applyMigrations(sqlite);
  function candidate(n,{owner:ownerId=owner,repo=repository,state='verifying',spec=1,blocked=false}={}) {
    const record={id:id(n),repository:repo,owner_acceptance:'not_reviewed'};
    const a={id:attempt(n),state,revision:revision(4444),candidate_revision:revision(n),
      spec_version:spec,executor:'codex',finished_at:new Date(now-1000).toISOString()};
    const engine={state,event:{operation_id:crypto.randomUUID()},attempts:[a],...(blocked?{pending_spec:{}}:{})};
    sqlite.prepare(`INSERT INTO proposals(owner_id,namespace,task_id,version,created_at,record,engine)
      VALUES(?,?,?,?,?,?,?)`).run(ownerId,namespace,id(n),1,new Date(now-1000).toISOString(),JSON.stringify(record),JSON.stringify(engine));
  }
  const claim=(n,options={})=>claimDeliveryLease({db,...scope,taskId:id(n),enabled:true,capacity:10,...options});
  const read=(n,options={})=>readDeliveryLease({db,...scope,taskId:id(n),enabled:true,capacity:10,...options});
  return {sqlite,db,claim,read,candidate};
}
test('ten exact server-owned leases under overlapping requests; eleventh waits and retries stay idempotent',async()=>{
  const f=fixture();
  for(let n=1;n<=11;n++) f.candidate(n);
  const grants=await Promise.all(Array.from({length:11},(_,i)=>f.claim(i+1)));
  assert.equal(grants.filter(Boolean).length,10);
  assert.equal(grants[10],null);
  assert.deepEqual(await f.claim(1),grants[0]);
  assert.deepEqual(await f.read(1),grants[0]);
  assert.equal(grants[0].revision,revision(1));
});
test('wrong repo, wrong owner, held task, disabled live lane, and stale bindings do not yield a lease',async()=>{
  const f=fixture();
  f.candidate(1,{repo:'Kgray44/Aetherwake'});
  f.candidate(2,{owner:'another'});
  f.candidate(3,{state:'running'});
  f.candidate(4,{blocked:true});
  f.candidate(5);
  for(let n=1;n<=4;n++) assert.equal(await f.claim(n),null);
  assert.equal(await f.claim(5,{enabled:false}),null);
  assert.equal(await f.claim(5,{namespace:'verification:isolated'}),null);
  assert.equal(await f.claim(5,{capacity:11}),null);
  const grant=await f.claim(5);
  assert.ok(grant);
  f.sqlite.prepare('UPDATE proposals SET version=2 WHERE task_id=?').run(id(5));
  assert.equal(await f.read(5),null);
  assert.notDeepEqual(await f.claim(5),grant);
});
test('expired or obsolete candidates do not monopolize capacity; fresh authorization never changes a verdict',async()=>{
  const f=fixture();f.candidate(1);f.candidate(2);
  const a=await f.claim(1,{capacity:1});
  assert.ok(a);
  assert.equal(await f.claim(2,{capacity:1}),null);
  assert.equal(await f.read(1,{now:a.expires_at}),null);
  assert.ok(await f.claim(2,{capacity:1,now:a.expires_at}));
  assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM verifier_reviews').get().n,0);
  assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM integration_runs').get().n,0);
});

test('lease renews in place only near expiry and the canonical candidate is read again',async()=>{
  const f=fixture();f.candidate(1);f.candidate(2);
  const first=await f.claim(1,{capacity:1});
  assert.deepEqual(await f.claim(1,{capacity:1,now:now+60_000}),first);
  const renewed=await f.claim(1,{capacity:1,now:first.expires_at-60_000});
  assert.ok(renewed.expires_at>first.expires_at);
  assert.equal(await f.claim(2,{capacity:1,now:first.expires_at}),null);
  assert.equal(renewed.revision,first.revision);
});

test('finished or superseded candidates immediately free capacity without reusing stale authority',async()=>{
  const f=fixture();f.candidate(1);f.candidate(2);
  assert.ok(await f.claim(1,{capacity:1}));
  f.sqlite.prepare("UPDATE proposals SET version=2,engine=json_set(engine,'$.state','completed','$.event.operation_id',?) WHERE task_id=?")
    .run(crypto.randomUUID(),id(1));
  assert.equal(await f.read(1),null);
  assert.ok(await f.claim(2,{capacity:1}));
});
test('the cap applies to active grants, never the number of tasks that can ultimately be scheduled',async()=>{
  const f=fixture();
  for(let n=1;n<=35;n++)f.candidate(n);
  const complete=f.sqlite.prepare("UPDATE proposals SET version=2,engine=json_set(engine,'$.state','completed','$.event.operation_id',?) WHERE task_id=?");
  let all=0;
  for(let first=1;first<=35;first+=10) {
    const live=Array.from({length:Math.min(10,36-first)},(_,i)=>first+i);
    const granted=await Promise.all(live.map(n=>f.claim(n)));
    assert.equal(granted.filter(Boolean).length,live.length);
    if(first+10<=35)assert.equal(await f.claim(first+10),null);
    for(const n of live)complete.run(crypto.randomUUID(),id(n));
    all+=granted.length;
  }
  assert.equal(all,35);
});
test('separate database clients racing across worker threads cannot oversubscribe the pool',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'ecc-lease-race-'));
  const file=join(folder,'race.sqlite');
  const f=fixture(file);
  for(let n=1;n<=20;n++) f.candidate(n);
  const source=`
    const {parentPort,workerData}=require('node:worker_threads');
    (async()=>{
      const {openPartition}=await import(workerData.runtime);
      const {claimDeliveryLease}=await import(workerData.module);
      const {sqlite,DB:db}=openPartition(workerData.file);
      sqlite.exec('PRAGMA busy_timeout=10000');
      try {
        const all=[];
        for(const taskId of workerData.ids)
          all.push(Boolean(await claimDeliveryLease({db,...workerData.scope,enabled:true,capacity:10,taskId})));
        parentPort.postMessage(all);
      } finally { sqlite.close(); }
    })().catch(e=>{throw e});
  `;
  t.after(async()=>{f.sqlite.close();await unlink(file);await rmdir(folder)});
  const probes=Array.from({length:4},(_,i)=>new Promise((resolve,reject)=>{
    const worker=new Worker(source,{eval:true,workerData:{file,scope,
      runtime:new URL('./sqlite-runtime.mjs',import.meta.url).href,
      module:new URL('./automatic-delivery-leases.mjs',import.meta.url).href,
      ids:Array.from({length:5},(_,j)=>id(i*5+j+1)),
    }});
    let result;
    worker.once('message',message=>{result=message});
    worker.once('error',reject);
    worker.once('exit',code=>code===0&&result?resolve(result):reject(Error('lease worker failed')));
  }));
  const results=await Promise.all(probes);
  assert.equal(results.flat().filter(Boolean).length,10);
  assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM automatic_delivery_leases').get().n,10);
});
test('a stale poll cannot admit above a newly lowered saved limit',async()=>{
  const f=fixture();f.candidate(1);f.candidate(2);
  f.sqlite.prepare('INSERT INTO integration_delivery_settings(owner_id,repository,version,settings) VALUES(?,?,?,?)')
    .run(owner,repository,1,JSON.stringify({automatic_delivery_limit:1}));
  assert.ok(await f.claim(1,{capacity:10}));
  assert.equal(await f.claim(2,{capacity:10}),null);
});
test('a task set to manual stays out of automatic delivery until explicitly re-enabled by its owner',async()=>{
  const f=fixture();f.candidate(1);f.candidate(2);
  const policy=(mode,access='owner')=>verifierOperation({db:f.db,...scope,access,body:{
    op:'policy',task_id:id(1),mode,expires_at:now+60_000,model:'gpt-6.2-sol',thinking:'low'
  }});
  assert.ok(await f.claim(1));
  assert.equal((await policy('manual','worker')).status,403);
  assert.equal((await policy('manual')).status,200);
  assert.equal(await f.read(1),null);
  assert.equal(await f.claim(1),null);
  assert.ok(await f.claim(2));
  assert.equal((await policy('independent','scheduler')).status,403);
  assert.equal((await policy('independent')).status,200);
  assert.ok(await f.claim(1));
});