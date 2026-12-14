import assert from 'node:assert/strict';
import test from 'node:test';
import {qualifyDeliveryLeases} from './automatic-delivery-qualification.mjs';
import {createCommandCore} from './command-core.mjs';
import {applyMigrations,openPartition} from './sqlite-runtime.mjs';

test('trusted VoyageWright ingress leases canonical candidates without requesting GitHub or inventing independent reviews',async t=>{
  const one=openPartition(':memory:'), two=openPartition(':memory:');
  t.after(()=>{one.sqlite.close();two.sqlite.close();});
  const apps=[
    {id:'voyagewright',name:'VoyageWright',repository:'Kgray44/treasurehuntSoT',binding:'VW',origin:'https://voyage.fixture.test'},
    {id:'aetherwake',name:'Aetherwake',repository:'Kgray44/Aetherwake',binding:'AW',origin:'https://aether.fixture.test'},
  ];
  const owner='fixture-owner',now=Date.now(), env={};
  for(const [index,[partition,app]] of [[one,apps[0]],[two,apps[1]]].entries()){
    applyMigrations(partition.sqlite);
    partition.sqlite.prepare('INSERT INTO application_partition VALUES (1,?,?,?)').run(app.id,app.repository,'engineering');
    env[app.binding]={DB:partition.DB,OBSERVATORY_TASK_ENGINE_OWNER_ID:owner,OBSERVATORY_TASK_WORKER_KEY:String(index+1).repeat(64),
      OBSERVATORY_VERIFIER_WORKER_KEY:String(index+3).repeat(64),OBSERVATORY_DELIVERY_WORKER_KEY:String(index+5).repeat(64),
      GITHUB_INTEGRATION_PUBLISH_TOKEN:'github_pat_'+String(index+5).repeat(40),OBSERVATORY_INTEGRATION_PUBLISH_OWNER_ID:owner,
      OBSERVATORY_AUTOMATIC_DELIVERY_OWNER_ID:owner,OBSERVATORY_AUTOMATIC_DELIVERY_SINCE:new Date(now-60_000).toISOString(),
      OBSERVATORY_AUTOMATIC_DELIVERY_SCOPE:'[]',OBSERVATORY_AUTOMATIC_DELIVERY_LEASE_MODE:'qualify',
      OBSERVATORY_AUTOMATIC_DELIVERY_SOURCE_ROOTS:'["src/app/"]'};
  }
  const app=apps[0];
  const record=(i,{state='verifying',repo=app.repository,finishedAt=now,version=1}={})=>{
    const id='task_'+crypto.randomUUID();
    const timestamp=new Date(now+i).toISOString();
    const engine={state,event:{operation_id:crypto.randomUUID()},attempts:[{id:'attempt_'+crypto.randomUUID(),
      state,executor:'codex',revision:'b'.repeat(40),candidate_revision:i.toString(16).padStart(40,'0'),
      branch:i===8?'codex/old-draft':'codex/aads-task-'+id.slice(5),session_id:crypto.randomUUID(),
      finished_at:new Date(finishedAt).toISOString(),spec_version:1}]};
    one.sqlite.prepare('INSERT INTO proposals(owner_id,namespace,task_id,created_at,record,version,engine) VALUES(?,?,?,?,?,?,?)')
      .run(owner,'live',id,timestamp,JSON.stringify({id,repository:repo,owner_acceptance:'not_reviewed'}),version,JSON.stringify(engine));
    return id;
  };
  const stale=record(1,{finishedAt:now-61_000}), running=record(2,{state:'running'}), cross=record(3,{repo:apps[1].repository});
  const candidates=Array.from({length:11},(_,i)=>record(i+4));
  let githubCalls=0;
  const engine=createCommandCore({applications:apps,trustedIdentity:()=>owner,trustedWorkerIngress:()=>true,
    assets:{},validate:()=>true,validateEvent:()=>true,sourceRevision:'d'.repeat(40),
    fetcher:async()=>{githubCalls++;throw Error('Qualification must not call a provider');}});
  const tick=async({appIndex=0,key='5',extra={},path='/worker/mcp'}={})=>{
    const target=apps[appIndex],request={op:'delivery_lease_tick',operation_id:crypto.randomUUID(),...extra};
    const response=await engine.fetch(new Request(target.origin+path,{method:'POST',
      headers:{'content-type':'application/json',authorization:'Bearer '+key.repeat(64)},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'delivery_v1',arguments:{application_id:target.id,request}}})}),env);
    const body=await response.json();
    return body.result?.structuredContent??{status:response.status};
  };
  assert.equal((await tick({key:'1'})).status,403);
  assert.equal((await tick({key:'3'})).status,403);
  assert.equal((await tick({appIndex:1,key:'6'})).status,403);
  assert.equal((await tick({path:'/mcp'})).status,403);
  assert.equal((await tick({extra:{task_id:candidates[10]}})).status,400);
  assert.equal((await tick()).active,0,'Empty operator scope must not admit the whole queue');
  env.VW.OBSERVATORY_AUTOMATIC_DELIVERY_SCOPE=JSON.stringify([candidates[10]]);
  assert.equal((await tick()).active,1,'The operator can isolate one canary task');
  assert.deepEqual(one.sqlite.prepare('SELECT task_id FROM automatic_delivery_leases').all().map(r=>r.task_id),[candidates[10]]);
  env.VW.OBSERVATORY_AUTOMATIC_DELIVERY_SCOPE='all';
  one.sqlite.prepare('DELETE FROM automatic_delivery_leases').run();
  env.VW.OBSERVATORY_AUTOMATIC_DELIVERY_LEASE_MODE='true';
  assert.equal((await tick()).status,403);
  env.VW.OBSERVATORY_AUTOMATIC_DELIVERY_LEASE_MODE='qualify';
  env.VW.OBSERVATORY_AUTOMATIC_DELIVERY_SINCE=new Date(now+3600_000).toISOString();
  assert.equal((await tick()).active,0);
  env.VW.OBSERVATORY_AUTOMATIC_DELIVERY_SINCE=new Date(now-60_000).toISOString();
  one.sqlite.prepare('INSERT INTO integration_delivery_settings VALUES(?,?,1,?)').run(owner,app.repository,JSON.stringify({automatic_delivery_limit:2}));
  const first=await Promise.all([tick(),tick()]);
  assert.deepEqual(first,[{status:200,mode:'qualification_only',capacity:2,active:2},
    {status:200,mode:'qualification_only',capacity:2,active:2}]);
  assert.deepEqual(one.sqlite.prepare('SELECT task_id FROM automatic_delivery_leases ORDER BY task_id').all().map(row=>row.task_id),candidates.slice(0,2).sort());
  one.sqlite.prepare('UPDATE integration_delivery_settings SET settings=?').run(JSON.stringify({automatic_delivery_limit:10}));
  assert.equal((await tick()).active,10);
  const leases=one.sqlite.prepare('SELECT task_id FROM automatic_delivery_leases').all().map(row=>row.task_id);
  assert.equal(leases.length,10);
  for(const id of [stale,running,cross,candidates[10]])assert.equal(leases.includes(id),false);
  assert.equal(two.sqlite.prepare('SELECT count(*) AS n FROM automatic_delivery_leases').get().n,0);
  for(const table of ['verifier_policies','verifier_reviews','integration_runs'])
    assert.equal(one.sqlite.prepare('SELECT count(*) AS n FROM '+table).get().n,0);
  const raw=path=>[':000000 100644 '+'0'.repeat(40)+' '+'1'.repeat(40)+' A',path,''].join('\0');
  const operation_id=crypto.randomUUID();
  const bindingFor=id=>one.sqlite.prepare('SELECT task_version,attempt_id,spec_version,revision,base_revision FROM automatic_delivery_leases WHERE task_id=?').get(id);
  const inventory={op:'delivery_lease_inventory',operation_id,task_id:candidates[0],...bindingFor(candidates[0]),
    tree:'e'.repeat(40),raw_inventory:raw('src/app/file.ts')};
  const read={op:'delivery_lease_inventory_get',task_id:candidates[0]};
  const preflight={op:'delivery_lease_inventory_preflight'};
  assert.deepEqual((await tick({extra:preflight})).candidates,[]);
  assert.equal((await tick({extra:inventory})).status,409,'native input cannot supply the independent tree');
  const seed=(id,tree='e'.repeat(40),purpose='custody')=>{
    const lease=bindingFor(id);
    const engine=JSON.parse(one.sqlite.prepare('SELECT engine FROM proposals WHERE task_id=?').get(id).engine);
    one.sqlite.prepare(`INSERT INTO verifier_reviews(owner_id,namespace,repository,id,task_id,task_version,attempt_id,revision,policy_id,state,snapshot,report,report_digest,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,'passed',?,?,?,?)`).run(owner,'live',app.repository,crypto.randomUUID(),id,lease.task_version,lease.attempt_id,lease.revision,crypto.randomUUID(),
        JSON.stringify({purpose,base_revision:lease.base_revision,spec_version:lease.spec_version,
          revision:lease.revision,branch:engine.attempts.at(-1).branch,
          implementation_session:engine.attempts.at(-1).session_id}),JSON.stringify({outcome:purpose==='custody'?'custody-sealed':'passed',tree,...(purpose==='custody'?{}:{session_id:crypto.randomUUID()})}),'a'.repeat(64),now);
  };
  seed(candidates[0]);seed(candidates[1]);seed(candidates[2],'e'.repeat(40),'completion');
  seed(candidates[3]);seed(candidates[3],'f'.repeat(40));
  seed(candidates[4]);

  assert.equal((await tick({key:'1',extra:preflight})).status,403);
  assert.equal((await tick({extra:{...preflight,task_id:candidates[0]}})).status,400);
  const eligible=(await tick({extra:preflight})).candidates;
  assert.deepEqual(eligible.map(x=>x.task_id),candidates.slice(0,3));
  env.VW.OBSERVATORY_AUTOMATIC_DELIVERY_SCOPE=JSON.stringify([candidates[1]]);
  assert.deepEqual((await tick({extra:preflight})).candidates.map(x=>x.task_id),[candidates[1]]);
  assert.equal((await tick({extra:inventory})).status,403,'Already leased task cannot publish inventory after scope narrows');
  env.VW.OBSERVATORY_AUTOMATIC_DELIVERY_SCOPE='invalid';
  assert.deepEqual((await tick({extra:preflight})).candidates,[]);
  env.VW.OBSERVATORY_AUTOMATIC_DELIVERY_SCOPE='all';
  assert.deepEqual(eligible[0],{...bindingFor(candidates[0]),task_id:candidates[0],repository:app.repository,tree:'e'.repeat(40)});
  assert.equal((await tick({key:'1',extra:inventory})).status,403);
  assert.equal((await tick({key:'3',extra:inventory})).status,403);
  assert.equal((await tick({appIndex:1,key:'6',extra:inventory})).status,403);
  assert.equal((await tick({extra:{...inventory,raw_inventory:raw('src/app/ci/workflow.yml')}})).status,409);
  assert.equal((await tick({extra:read})).status,404);
  assert.equal((await tick({extra:{...inventory,revision:'f'.repeat(40)}})).status,409);
  const saved=await tick({extra:inventory});
  assert.equal(saved.status,201);
  assert.deepEqual((await tick({extra:preflight})).candidates.map(x=>x.task_id),candidates.slice(1,3));
  assert.deepEqual(saved.receipt.paths,['src/app/file.ts']);
  assert.equal(saved.receipt.revision,'4'.padStart(40,'0'));
  assert.equal(Object.hasOwn(saved.receipt,'raw_inventory'),false);
  assert.deepEqual((await tick({extra:inventory})).receipt,saved.receipt);
  assert.deepEqual((await tick({extra:read})).receipt,saved.receipt);
  assert.equal((await tick({extra:{...inventory,tree:'f'.repeat(40)}})).status,409);
  assert.equal((await tick({extra:{...inventory,task_id:candidates[1],...bindingFor(candidates[1])}})).status,409,'an operation ID cannot bind a second candidate');
  assert.equal((await tick({extra:{...inventory,task_id:candidates[10],operation_id:crypto.randomUUID()}})).status,409);
  env.VW.OBSERVATORY_AUTOMATIC_DELIVERY_SOURCE_ROOTS='["docs/"]';
  assert.equal((await tick({extra:read})).status,404,'an old receipt cannot pass a changed root policy');
  env.VW.OBSERVATORY_AUTOMATIC_DELIVERY_SOURCE_ROOTS='["src/app/"]';
  const binding=env.VW.DB;
  env.VW.DB={prepare(sql){
    if(sql.startsWith('INSERT INTO automatic_delivery_inventory')) {
      one.sqlite.prepare('UPDATE proposals SET version=2 WHERE task_id=?').run(candidates[1]);
    }
    return binding.prepare(sql);
  }};
  const race={...inventory,operation_id:crypto.randomUUID(),task_id:candidates[1],...bindingFor(candidates[1])};
  assert.equal((await tick({extra:race})).status,409,'candidate moved between the authority lookup and durable insert');
  assert.equal(one.sqlite.prepare('SELECT count(*) AS n FROM automatic_delivery_inventory').get().n,1);
  one.sqlite.prepare('UPDATE proposals SET version=2 WHERE task_id=?').run(candidates[0]);
  assert.equal((await tick({extra:read})).status,409,'a changed Task cannot read the old receipt as current');
  assert.equal(one.sqlite.prepare('SELECT count(*) AS n FROM automatic_delivery_inventory').get().n,1,'history is immutable');
  env.VW.DB={prepare(sql){
    if(sql.startsWith('INSERT INTO automatic_delivery_inventory')) {
      one.sqlite.prepare('INSERT INTO automatic_verifier_holds(owner_id,namespace,repository,task_id,marker_id,created_at) VALUES(?,?,?,?,?,?)')
        .run(owner,'live',app.repository,candidates[2],crypto.randomUUID(),now);
    }
    return binding.prepare(sql);
  }};
  const ownerHoldRace={...inventory,operation_id:crypto.randomUUID(),task_id:candidates[2],...bindingFor(candidates[2])};
  assert.equal((await tick({extra:ownerHoldRace})).status,409,'new owner hold recorded immediately before durable insert');
  assert.equal(one.sqlite.prepare('SELECT count(*) AS n FROM automatic_delivery_inventory').get().n,1);
  assert.equal(githubCalls,0);
});

test('idle leases expire and rotate to waiting candidates; exact external blockers are skipped',async t=>{
  const {sqlite,DB:db}=openPartition(':memory:');t.after(()=>sqlite.close());applyMigrations(sqlite);
  const owner='fixture-owner',namespace='live',repository='Kgray44/treasurehuntSoT',now=Date.now();
  const access={automatic_delivery_enabled:true,automatic_delivery_tasks:null,automatic_delivery_lease_qualification:true,publish_enabled:true,
    automatic_delivery_since:new Date(now-60_000).toISOString()};
  const tick=(at=now)=>qualifyDeliveryLeases({db,owner,namespace,repository,access,body:{op:'delivery_lease_tick',
    operation_id:crypto.randomUUID()},worker:true,deliveryWorker:true,now:at});
  const rows=Array.from({length:4},(_,i)=>{
    const id='task_'+crypto.randomUUID(),attempt='attempt_'+crypto.randomUUID(),revision=i.toString(16).padStart(40,'a');
    sqlite.prepare('INSERT INTO proposals(owner_id,namespace,task_id,created_at,record,version,engine) VALUES(?,?,?,?,?,?,?)')
      .run(owner,namespace,id,new Date(now+i).toISOString(),JSON.stringify({id,repository,owner_acceptance:'not_reviewed'}),1,
        JSON.stringify({state:'verifying',event:{operation_id:crypto.randomUUID()},attempts:[{id:attempt,executor:'codex',
          state:'verifying',revision:'b'.repeat(40),candidate_revision:revision,spec_version:1,finished_at:new Date(now).toISOString()}]}));
    return {id,attempt,revision};
  });
  const held=rows[0];
  sqlite.prepare(`INSERT INTO verifier_reviews(owner_id,namespace,repository,id,task_id,task_version,attempt_id,revision,state,snapshot,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(owner,namespace,repository,crypto.randomUUID(),held.id,1,held.attempt,held.revision,
    'externally-blocked','{}',now);
  sqlite.prepare('INSERT INTO integration_delivery_settings VALUES(?,?,1,?)').run(owner,repository,JSON.stringify({automatic_delivery_limit:1}));
  const current=at=>sqlite.prepare('SELECT task_id,expires_at FROM automatic_delivery_leases WHERE expires_at>?').get(at);
  assert.equal((await tick()).body.active,1);
  const first=current(now);
  assert.equal(first.task_id,rows[1].id);
  assert.equal((await tick(first.expires_at-100)).body.active,1);
  assert.equal(current(first.expires_at-100).expires_at,first.expires_at,'idle prior lease did not renew');
  assert.equal((await tick(first.expires_at)).body.active,1);
  const second=current(first.expires_at);
  assert.equal(second.task_id,rows[2].id);
  assert.equal((await tick(second.expires_at)).body.active,1);
  assert.equal(current(second.expires_at).task_id,rows[3].id);
});
test('worker publication and owner readiness receive the same validated source roots as inventory',async()=>{
  const {integrationAccess}=await import('./integration-runs.mjs');
  const owner='fixture-owner', key='github_pat_'+'4'.repeat(40);
  const env={GITHUB_INTEGRATION_PUBLISH_TOKEN:key,OBSERVATORY_INTEGRATION_PUBLISH_OWNER_ID:owner,
    OBSERVATORY_AUTOMATIC_DELIVERY_OWNER_ID:owner,OBSERVATORY_AUTOMATIC_DELIVERY_SINCE:'2026-12-14T00:00:00Z',
    OBSERVATORY_AUTOMATIC_DELIVERY_SOURCE_ROOTS:'["src/app/"]'};
  assert.deepEqual(integrationAccess(env,owner,'live').automatic_delivery_lease_source_roots,['src/app/']);
  assert.equal(integrationAccess(env,'other','live').automatic_delivery_lease_source_roots,undefined);
  assert.equal(integrationAccess({...env,OBSERVATORY_AUTOMATIC_DELIVERY_SOURCE_ROOTS:'["../"]'},owner,'live').automatic_delivery_lease_source_roots,null);
});
