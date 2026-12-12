import assert from 'node:assert/strict';
import test from 'node:test';
import {mcp} from './mcp.mjs';
import {collectLandedObservation,mintLandedObservation} from './landed-observation.mjs';
import {applyMigrations,openPartition} from './sqlite-runtime.mjs';

const owner='test-owner', namespace='live', repository='Kgray44/Aetherwake';
const now=Date.UTC(2026,11,12);
const [head,tree,parent,landed]=['1','2','3','4'].map(x=>x.repeat(40));
const makeId=()=>crypto.randomUUID();

function fixture(t,{prospective=true}={}) {
  const {sqlite,DB:db}=openPartition(':memory:');
  applyMigrations(sqlite);
  t.after(()=>sqlite.close());
  const id=makeId(),task_id='task_'+makeId(),attempt_id='attempt_'+makeId();
  const source={id:task_id,attempt_id,head_sha:head,tree_sha:tree,parent_sha:parent,branch:'codex/exact'};
  const merged={state:'merged',pr_number:42,merged_sha:landed,observed_head:head,tree_sha:tree};
  const run={id,repository,state:'merged',version:1,target:'main',policy:{approval:'verified_delivery_defaults'},
    head_sha:head,pr_number:42,task:source,evidence:merged,merge_attempt:{id:makeId(),head_sha:head,base_sha:parent,
      status:'merged',checks:[{context:'native-required',app:8}]}};
  if(prospective)run.landed_observation=mintLandedObservation({run,repository,taskVersion:1,now});
  const engine={attempts:[{id:attempt_id,candidate_revision:head}],event:{operation_id:makeId()}};
  const at=new Date(now).toISOString();
  sqlite.prepare('INSERT INTO proposals(owner_id,namespace,task_id,created_at,record,engine,version) VALUES (?,?,?,?,?,?,1)')
    .run(owner,namespace,task_id,at,JSON.stringify({repository,owner_acceptance:'not_reviewed'}),JSON.stringify(engine));
  sqlite.prepare('INSERT INTO integration_runs (owner_id,namespace,id,task_id,task_attempt_id,head_sha,pr_number,state,version,updated_at,record,event) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(owner,namespace,id,task_id,attempt_id,
    head,42,'merged',1,at,JSON.stringify(run),JSON.stringify({operation_id:makeId(),kind:'merge_response'}));
  const load=()=>JSON.parse(sqlite.prepare('SELECT record FROM integration_runs WHERE id=?').get(id).record);
  const receipt=()=>sqlite.prepare("SELECT COUNT(*) AS n FROM integration_events WHERE json_extract(event,'$.kind')='landed_ci_observed'").get().n;
  let observations=0;
  const opts={db,owner,namespace,repository,enabled:true,body:{integration_id:id,operation_id:makeId()},clock:()=>now+10*60_000,
    read:async()=>({inspect:async()=>{observations++;return merged;},inspectLanded:async()=>({state:'passed',head:landed,tree,runs:[123]})})};
  return {db,sqlite,run,opts,load,receipt,observations:()=>observations};
}

test('historical merged rows cannot create a grant or trigger a repository call',async t=>{
  const f=fixture(t,{prospective:false});
  assert.equal((await collectLandedObservation(f.opts)).status,404);
  assert.equal(f.observations(),0); assert.equal(f.receipt(),0);
  assert.equal(f.load().landed_observation,undefined);
});

test('wrong tenant, namespace, repository, corpus scope, expired and disabled requests do not call GitHub',async t=>{
  const f=fixture(t);
  for(const overrides of [{owner:'other'},{namespace:'verification:any'},{repository:'Kgray44/treasurehuntSoT'},
    {clock:()=>now+25*60*60_000},{enabled:false},{body:{...f.opts.body,repository}},{body:{...f.opts.body,op:'merge'}}]) {
    assert.ok((await collectLandedObservation({...f.opts,...overrides})).status>=400);
  }
  assert.equal(f.observations(),0); assert.equal(f.receipt(),0);
});

test('provider unavailable, mismatched landed SHA or unverified required checks cannot write an event',async t=>{
  const f=fixture(t);
  for(const read of [async()=>null,
    async()=>({inspect:async()=>({...f.run.evidence,merged_sha:head}),inspectLanded:async()=>assert.fail('wrong PR must be rejected first')}),
    async()=>({inspect:async()=>f.run.evidence,inspectLanded:async()=>({state:'passed',head:landed,tree:parent,runs:[123]})}),
    async()=>({inspect:async()=>f.run.evidence,inspectLanded:async()=>({state:'pending',head:landed,tree,runs:[]})})]){
    assert.notEqual((await collectLandedObservation({...f.opts,read})).body.state,'passed');
  }
  assert.equal(f.receipt(),0);
});

test('two requests share one CAS receipt without touching Task, PR state, approval or merge proof',async t=>{
  const f=fixture(t);
  const priorTask=f.sqlite.prepare('SELECT * FROM proposals').get();
  const second={...f.opts,body:{...f.opts.body,operation_id:makeId()}};
  assert.equal((await Promise.all([collectLandedObservation(f.opts),collectLandedObservation(second)]))
    .filter(r=>r.body.state==='passed'&&!r.body.replayed).length,1);
  assert.equal(f.receipt(),1);
  const saved=f.load(); const {landed_ci,version,...unchanged}=saved;
  const {version:old,...before}=f.run;
  assert.deepEqual(unchanged,before);
  assert.deepEqual(landed_ci,{state:'passed',head:landed,tree,runs:[123]});
  assert.deepEqual(f.sqlite.prepare('SELECT * FROM proposals').get(),priorTask);
  assert.equal((await collectLandedObservation(f.opts)).body.replayed,true);
  assert.equal(f.observations(),2);
});

test('candidate change while awaiting the provider prevents stale settlement',async t=>{
  const f=fixture(t);
  const read=async()=>({
    inspect:async()=>f.run.evidence,
    inspectLanded:async()=>{
      const row=f.sqlite.prepare('SELECT engine FROM proposals').get();
      const engine=JSON.parse(row.engine);
      engine.attempts[0].candidate_revision=parent;
      engine.event.operation_id=makeId();
      f.sqlite.prepare('UPDATE proposals SET version=version+1,engine=?').run(JSON.stringify(engine));
      return {state:'passed',head:landed,tree,runs:[123]};
    },
  });
  assert.equal((await collectLandedObservation({...f.opts,read})).status,409);
  assert.equal((await collectLandedObservation(f.opts)).status,404);
  assert.equal(f.receipt(),0);
});

test('private MCP does not accept delivery or write inputs, bypass App credentials, or contact GitHub for an old row',async t=>{
  const f=fixture(t,{prospective:false});
  const call=(caller,args)=>mcp(new Request('https://private.test/mcp',{method:'POST',
    headers:{'oai-authenticated-user-id':caller,'content-type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'landed_ci_v1',arguments:args}})}),
    {DB:f.db,OBSERVATORY_TASK_ENGINE_OWNER_ID:owner,ECC_LANDED_RECEIPT_COLLECTION_ENABLED:'true'},
    {application:{repository},fetcher:async()=>assert.fail('not a qualified collector call')}).then(r=>r.json());
  assert.equal((await call('not-owner',f.opts.body)).result.structuredContent.status,403);
  assert.equal((await call(owner,{...f.opts.body,delivery_key:'ignored'})).error.code,-32602);
  assert.equal((await call(owner,{...f.opts.body,verification:makeId()})).result.structuredContent.status,403);
  assert.equal((await call(owner,f.opts.body)).result.structuredContent.status,404);
});
