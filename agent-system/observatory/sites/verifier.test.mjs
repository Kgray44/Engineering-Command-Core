import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyMigrations, openPartition } from './sqlite-runtime.mjs';
import { sha256 } from './task-telemetry.mjs';
import { verifierOperation } from './verifier.mjs';
import { augmentExecutionClaim } from './execution-claim.mjs';
import { taskOperation } from './task-engine.mjs';
import { mcp } from './mcp.mjs';

const task_id = 'task_10000000-0000-4000-8000-000000000001';
const attempt_id = 'attempt_10000000-0000-4000-8000-000000000002';
const session_id = '10000000-0000-4000-8000-000000000003';
const revision = 'a'.repeat(40), base = 'b'.repeat(40), tree = 'c'.repeat(40);
const repository = 'Kgray44/treasurehuntSoT';
const completionWorker={worker_id:crypto.randomUUID(),supports_completion_review:true};
const stagedWorker={...completionWorker,supports_staged_reviews:true};
const stagedAccess={automatic_delivery_enabled:true,publish_enabled:true,automatic_delivery_tasks:[task_id],
  automatic_delivery_verifier_grant:{task_id,repository,spec_version:2,lane_ruleset_id:73,expires_at:99_999}};
function fixture(t) {
  const {sqlite, DB:db}=openPartition(':memory:');
  t.after(()=>sqlite.close());
  applyMigrations(sqlite);
  const task={id:task_id,repository,title:'Exercise bounded verifier',objective:'Test the exact source',acceptance:{criteria:[{id:'proof-1',description:'Proof from tests'}]},owner_acceptance:'pending'};
  const engine={state:'verifying',spec_version:2,attempts:[{id:attempt_id,state:'verifying',revision:base,candidate_revision:revision,session_id,spec_version:2}],event:{operation_id:crypto.randomUUID()}};
  sqlite.prepare('INSERT INTO proposals (owner_id,namespace,task_id,created_at,record,engine,version) VALUES (?,?,?,?,?,?,?)')
    .run('owner','live',task_id,'2026-12-10T00:00:00Z',JSON.stringify(task),JSON.stringify(engine),1);
  const run=(body, access='owner', now=1000, scope={})=>verifierOperation({db,owner:'owner',namespace:'live',repository,body,access,now,...scope});
  return {run,db,sqlite,task,engine};
}
async function claim(run) {
  const enrolled=await run({op:'enroll',task_id,attempt_id,revision});
  assert.equal(enrolled.status,200);
  const receipt=crypto.randomUUID();
  const request={op:'claim',receipt};
  const first=await run(request,'worker');
  assert.equal(first.status,200);
  assert.equal(first.body.claim.task_id,task_id);
  assert.equal((await run(request,'worker')).body.claim.id,first.body.claim.id);
  assert.equal((await run({op:'claim',receipt:crypto.randomUUID()},'worker')).body.claim,null);
  return {id:first.body.claim.id,receipt};
}
const successful=()=>({tree,session_id:crypto.randomUUID(),base,revision,outcome:'passed',criteria:[
  {id:'proof-1',status:'passed',finding:'Test exit 0',evidence:[{type:'test',path:'tests/proof.test.mjs',detail:'Passed 1 test'}]}
]});

test('worker observations are durable, receipt-bound, incrementally ordered and safe to replay',async t=>{
  const {run,sqlite}=fixture(t);
  const worker_id=crypto.randomUUID(), receipt=crypto.randomUUID();
  const {body:{review}}=await run({op:'enroll',task_id,attempt_id,revision});
  const {body:{claim}}=await run({op:'claim',receipt,worker_id},'worker',1100);
  assert.equal(claim.id,review.id);
  const observation={id:crypto.randomUUID(),kind:'objective_started',criterion_id:'proof-1'};
  const request={op:'events',id:review.id,receipt,worker_id,events:[observation]};
  assert.equal((await run(request,'owner',1200)).status,403);
  assert.equal((await run({...request,receipt:crypto.randomUUID()},'worker',1200)).status,404);
  assert.equal((await run({...request,events:[{...observation,criterion_id:'another-task'}]},'worker',1200)).status,400);
  assert.equal((await run({...request,events:[{...observation,output:'native private stream'}]},'worker',1200)).status,400);
  assert.equal((await run(request,'worker',1200)).status,200);
  assert.equal((await run(request,'worker',1300)).status,200);
  assert.equal((await run({...request,events:[{id:observation.id,kind:'worker_started'}]},'worker',1300)).status,409);
  const observed={...request,events:[{id:crypto.randomUUID(),kind:'worker_started',observed_at:1150}]};
  assert.equal((await run(observed,'worker',1300)).status,200);
  const heartbeat={op:'heartbeat',id:review.id,receipt,worker_id,version:'test-1'};
  assert.equal((await run(heartbeat,'worker',1350)).status,200);
  assert.equal(sqlite.prepare('SELECT last_seen_at FROM verifier_workers').get().last_seen_at,1350);
  const pinned={...request,events:[{id:crypto.randomUUID(),kind:'candidate_validated',tree}]};
  assert.equal((await run(pinned,'worker',1351)).status,200);
  const result=successful();
  result.criteria[0].finding='A credential sk-fixture-secret01234567890123 was redacted';
  assert.equal((await run({op:'report',receipt,id:review.id,report:{...result,tree:'d'.repeat(40)}},'worker',1390)).status,409);
  assert.equal((await run({op:'report',receipt,id:review.id,report:result},'worker',1400)).status,200);
  assert.equal((await run(pinned,'worker',1410)).status,200);
  assert.equal((await run({...pinned,events:[{id:crypto.randomUUID(),kind:'candidate_validated',tree}]},'worker',1411)).status,409);
  assert.equal((await run({op:'interrupt',id:review.id,receipt,worker_id,reason:'execution_stopped'},'worker',1412)).status,409);
  assert.equal((await run({...heartbeat},'worker',1413)).status,409);
  assert.equal((await run({op:'cancel',id:review.id},'owner',1414)).status,409);
  assert.deepEqual(sqlite.prepare('SELECT kind FROM verifier_run_events ORDER BY sequence').all().map(x=>x.kind),
    ['queued','assigned','objective_started','worker_started','candidate_validated','objective_completed','finalized']);
  const row=sqlite.prepare('SELECT * FROM verifier_reviews').get();
  assert.equal(row.requested_at,1000);
  assert.equal(row.assigned_at,1100);
  assert.equal(row.started_at,1150);
  assert.equal(row.completed_at,1400);
  assert.equal(row.heartbeat_at,1350);
  assert.doesNotMatch(row.report,/fixture-secret/);
});

test('legacy report replay redacts its projection without changing the original report or digest',async t=>{
  const {run,sqlite}=fixture(t);
  const key=await claim(run);
  const report=successful();
  report.criteria[0].finding='A credential sk-fixture-secret01234567890123 was redacted';
  const bytes=JSON.stringify({criteria:report.criteria,tree:report.tree,session_id:report.session_id,outcome:report.outcome});
  const digest=await sha256(bytes);
  sqlite.prepare("UPDATE verifier_reviews SET state='passed',report=?,report_digest=? WHERE id=?").run(bytes,digest,key.id);
  const replay=await run({op:'report',...key,report},'worker',1300);
  assert.equal(replay.status,200);
  assert.doesNotMatch(JSON.stringify(replay.body),/fixture-secret/);
  const row=sqlite.prepare('SELECT report,report_digest,completed_at FROM verifier_reviews WHERE id=?').get(key.id);
  assert.deepEqual({...row},{report:bytes,report_digest:digest,completed_at:null});
});

test('structured advisory findings preserve exact scope and cannot replace a blocking criterion',async t=>{
  const {run,sqlite}=fixture(t);
  const key=await claim(run);
  const report=successful();
  report.criteria[0].severity=null;
  report.criteria[0].category='performance';
  const finding={id:'slow-path',criterion_id:'proof-1',summary:'Optional follow-up sk-fixture-secret01234567890123',
    severity:'low',category:'performance',evidence:[{type:'source',path:'src/path.mjs',detail:'Bounded extra lookup'}]};
  for (const invalid of [{...finding,criterion_id:'unrelated'},{...finding,severity:'critical'},
    {...finding,category:'unrecognized'}, {...finding,evidence:[]}]) {
    assert.equal((await run({op:'report',...key,report:{...report,nonblocking_findings:[invalid]}},'worker',1150)).status,400);
  }
  assert.equal((await run({op:'report',...key,report:{...report,nonblocking_findings:[finding,finding]}},'worker',1150)).status,400);
  assert.equal((await run({op:'report',...key,report:{...report,nonblocking_findings:[finding],
    criteria:[{...report.criteria[0],category:'fabricated'}]}},'worker',1150)).status,400);
  assert.equal((await run({op:'report',...key,report:{...report,outcome:'repair-required',nonblocking_findings:[finding]}},'worker',1150)).status,400);
  const saved=await run({op:'report',...key,report:{...report,nonblocking_findings:[finding]}},'worker',1200);
  assert.equal(saved.status,200);
  assert.equal(saved.body.review.nonblocking_findings[0].id,'slow-path');
  assert.equal(saved.body.review.nonblocking_findings[0].criterion_id,'proof-1');
  assert.equal(saved.body.review.criteria[0].category,'performance');
  assert.doesNotMatch(sqlite.prepare('SELECT report FROM verifier_reviews WHERE id=?').get(key.id).report,/fixture-secret/);
});

test('a bounded real rejection with checkout-wide Git inventory is accepted, not mistaken for an invalid report', async t=>{
  const {run,sqlite}=fixture(t);
  const key=await claim(run);
  const report=successful();
  report.outcome='repair-required';
  const failed=report.criteria[0];
  Object.assign(failed,{status:'failed',finding:'A reverse sub-millisecond interval is treated as measured zero.',
    repair:'Compare fractional endpoints exactly and add a reverse-interval fixture.'});
  failed.evidence=[
    {type:'artifact',path:'.',detail:'git diff --name-status confirmed only the scoped script and test changed.'},
    {type:'test',path:'scripts/aerynth-ci.test.mjs:191',detail:'Reproduced the incorrect zero in the focused CLI fixture.'},
  ];
  const result=await run({op:'report',...key,report},'worker',1200);
  assert.equal(result.status,200,JSON.stringify(result.body));
  assert.equal(result.body.review.outcome,'repair-required');
  for (const bad of [
    {type:'artifact',path:'../outside'},
    {type:'artifact',path:'/outside'},
    {type:'artifact',path:'C:/outside'},
    {type:'artifact',path:'fixtures/./wrong'},
    {type:'test',path:'.'},
    {type:'native',path:'.'},
  ]) {
    const invalid={...report,criteria:[{...failed,evidence:[{...bad,detail:'Invalid evidence reference'}]}]};
    assert.equal((await run({op:'report',...key,report:invalid},'worker',1100)).status,400);
  }
  const row=sqlite.prepare('SELECT state,report FROM verifier_reviews WHERE id=?').get(key.id);
  assert.equal(row.state,'repair-required');
  assert.deepEqual(JSON.parse(row.report).criteria[0].evidence,failed.evidence);
});


for(const reason of ['execution_stopped','storage_reserve_lost','model_unavailable'])test('a worker interruption releases its claim and cannot become application evidence: '+reason,async t=>{
  const {run,sqlite}=fixture(t);
  const worker_id=crypto.randomUUID(), receipt=crypto.randomUUID();
  const {body:{review}}=await run({op:'enroll',task_id,attempt_id,revision});
  await run({op:'claim',receipt,worker_id},'worker',1100);
  const interruption={op:'interrupt',id:review.id,receipt,worker_id,reason};
  assert.equal((await run(interruption,'worker',1300)).status,200);
  assert.equal((await run(interruption,'worker',1310)).status,200);
  assert.equal((await run({op:'report',id:review.id,receipt,report:successful()},'worker',1400)).status,409);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM verifier_run_events WHERE kind='execution_interrupted'").get().n,1);
  const row=sqlite.prepare('SELECT interrupted_at,interruption_reason,report FROM verifier_reviews').get();
  assert.equal(row.interrupted_at,1300);
  assert.equal(row.interruption_reason,reason);
  assert.equal(row.report,null);
});

test('queued cancellation is owner-only, idempotent, and prevents acquisition',async t=>{
  const {run,sqlite}=fixture(t);
  const {body:{review}}=await run({op:'enroll',task_id,attempt_id,revision});
  const request={op:'cancel',id:review.id};
  assert.equal((await run(request,'worker',1200)).status,403);
  assert.equal((await run(request,'owner',1200)).body.review.state,'cancelled');
  assert.equal((await run(request,'owner',1250)).body.review.state,'cancelled');
  assert.equal((await run({op:'claim',receipt:crypto.randomUUID()},'worker',1300)).body.claim,null);
  assert.equal(sqlite.prepare('SELECT cancelled_at FROM verifier_reviews').get().cancelled_at,1200);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM verifier_run_events WHERE kind='cancelled'").get().n,1);
});

test('diagnostic reverification binds the exact prior candidate, replays one request and preserves prior evidence',async t=>{
  const {run,sqlite}=fixture(t);
  const key=await claim(run);
  assert.equal((await run({op:'cancel',id:key.id})).status,409);
  const first=successful();
  assert.equal((await run({op:'report',...key,report:first},'worker',1200)).status,200);
  const request={op:'reverify',id:key.id,operation_id:crypto.randomUUID()};
  assert.equal((await run(request,'worker',1250)).status,403);
  const contenders=await Promise.all([run(request,'owner',1250),
    run({...request,operation_id:crypto.randomUUID()},'owner',1250)]);
  assert.equal(contenders.filter(result=>result.status===200).length,1);
  const winner=contenders[0].status===200?request:
    {op:'reverify',id:key.id,operation_id:sqlite.prepare('SELECT diagnostic_request_id FROM verifier_reviews WHERE diagnostic_request_id IS NOT NULL').get().diagnostic_request_id};
  const created=contenders.find(result=>result.status===200).body.review;
  assert.ok(created.id!==key.id);
  assert.equal(created.previous_review_id,key.id);
  assert.equal(created.diagnostic,true);
  assert.equal((await run(winner,'owner',1251)).body.review.id,created.id);
  assert.equal((await run({...request,operation_id:crypto.randomUUID()},'owner',1252)).status,409);
  const receipt=crypto.randomUUID();
  assert.equal((await run({op:'claim',receipt},'worker',1300)).body.claim.id,created.id);
  assert.equal((await run({op:'report',id:created.id,receipt,report:successful()},'worker',1400)).status,200);
  assert.equal(sqlite.prepare('SELECT diagnostic_request_id FROM verifier_reviews WHERE id=?').get(created.id).diagnostic_request_id,winner.operation_id);
  assert.equal(JSON.parse(sqlite.prepare('SELECT report FROM verifier_reviews WHERE id=?').get(key.id).report).session_id,first.session_id);
  sqlite.prepare('UPDATE proposals SET version=2').run();
  assert.equal((await run({...request,operation_id:crypto.randomUUID()},'owner',1450)).status,409);
  assert.equal((await run(winner,'owner',1450)).body.review.id,created.id);
});

test('manual is default; scoped enrollment is explicit and a verifier never grants human acceptance',async t=>{
  const {run,sqlite}=fixture(t);
  assert.deepEqual((await run({op:'list'})).body.reviews,[]);
  assert.equal((await run({op:'enroll',task_id,attempt_id,revision},'worker')).status,403);
  const key=await claim(run);
  assert.equal((await run({op:'report',...key,report:successful()})).status,403);
  assert.equal((await run({op:'report',...key,report:successful()},'worker',1001,{repository:'Kgray44/Aetherwake'})).status,404);
  const report=successful();
  assert.equal((await run({op:'report',...key,report},'worker')).status,200);
  assert.equal((await run({op:'report',...key,report},'worker')).status,200);
  assert.equal((await run({op:'report',...key,report:{...report,tree:'d'.repeat(40)}},'worker')).status,409);
  assert.equal((await run({op:'list'})).body.reviews[0].state,'passed');
  const task=JSON.parse(sqlite.prepare('SELECT record FROM proposals').get().record);
  assert.equal(task.owner_acceptance,'pending');
});
test('missing criterion, same implementation session, stale source and expired claim cannot pass',async t=>{
  const {run,sqlite,engine}=fixture(t);
  const key=await claim(run);
  for (const fields of [{criteria:[]},{session_id},{criteria:[{id:'proof-1',status:'failed',finding:'Missing test',evidence:[]}]}]) {
    assert.equal((await run({op:'report',...key,report:{...successful(),...fields}},'worker')).status,400);
  }
  assert.equal((await run({op:'report',...key,report:successful()},'worker',99_999_999)).status,409);
  engine.event={operation_id:crypto.randomUUID()};engine.spec_version=3;
  sqlite.prepare('UPDATE proposals SET engine=?,version=2').run(JSON.stringify(engine));
  assert.equal((await run({op:'report',...key,report:successful()},'worker')).status,409);
  assert.equal((await run({op:'list'})).body.reviews[0].state,'superseded');
});

test('opt-in admits the existing exact candidate without changing Task identity or retrying it',async t=>{
  const {run,sqlite}=fixture(t);
  const policy={op:'policy',task_id,mode:'independent',expires_at:60_000,model:'gpt-6.2-sol',thinking:'low'};
  assert.equal((await run(policy,'worker')).status,403);
  assert.equal((await run(policy)).status,200);
  const first=await run({op:'claim',receipt:crypto.randomUUID()},'worker');
  assert.equal(first.status,200);
  assert.equal(first.body.claim.task_id,task_id);
  assert.equal(first.body.claim.revision,revision);
  assert.equal(first.body.claim.policy.model,policy.model);
  assert.equal(JSON.parse(sqlite.prepare('SELECT engine FROM proposals').get().engine).attempts.length,1);
  assert.equal((await run({op:'policy',task_id,mode:'manual'})).status,200);
  assert.equal((await run({op:'report',id:first.body.claim.id,receipt:crypto.randomUUID(),report:successful()},'worker')).status,404);
});

for(const purpose of ['full','completion'])test('bounded '+purpose+' continuations reuse the same Task and prior conversation',async t=>{
  const {run,db,sqlite,task,engine}=fixture(t);
  task.prerequisites={task_ids:[],capabilities:[]};
  engine.executor='codex';
  Object.assign(engine.attempts.at(-1),{branch:'codex/original',finished_at:'2026-12-10T00:00:01Z'});
  engine.event={operation_id:crypto.randomUUID()};
  sqlite.prepare('UPDATE proposals SET record=?,engine=?,version=2').run(JSON.stringify(task),JSON.stringify(engine));
  if(purpose==='completion')sqlite.prepare("INSERT INTO integration_delivery_settings(owner_id,repository,version,settings) VALUES(?,?,1,?)")
    .run('owner',repository,JSON.stringify({pre_pr_completion_check:true}));
  const transport=(body,access='owner')=>run(body,access,1000,{taskValidate:()=>true,reviewDeliveryAccess:purpose==='completion'?stagedAccess:undefined});
  assert.equal((await transport({op:'policy',task_id,mode:'independent',max_repairs:1,expires_at:60_000})).status,200);
  const receipt=crypto.randomUUID();
  const {claim}= (await transport({op:'claim',receipt,...(purpose==='completion'?stagedWorker:{})},'worker')).body;
  assert.equal(claim.purpose??'full',purpose);
  const report={...successful(),outcome:'repair-required',criteria:[{id:'proof-1',status:'failed',
    finding:'Missing edge case',repair:'Add tested behavior for a zero input.',category:'incomplete-implementation',
    evidence:[{type:'artifact',path:'.',detail:'Git inventory of the whole pinned checkout confirms the relevant change set.'}]}]};
  assert.equal((await transport({op:'report',id:claim.id,receipt,report},'worker')).status,200);
  assert.equal((await transport({op:'claim',receipt:crypto.randomUUID()},'worker')).status,200);
  const after=JSON.parse(sqlite.prepare('SELECT engine FROM proposals').get().engine);
  assert.equal(after.state,'queued');
  assert.equal(after.resume_attempt_id,attempt_id);
  assert.equal(after.followup_revision,revision);
  assert.equal(after.event.actor,'verifier');
  assert.equal(after.event.review_id,claim.id);
  assert.equal(after.attempts.length,1);
  await transport({op:'claim',receipt:crypto.randomUUID()},'worker');
  assert.equal(JSON.parse(sqlite.prepare('SELECT engine FROM proposals').get().engine).verifier_repairs.length,1);
  if(purpose==='completion') {
    const executed=await taskOperation({db,owner:'owner',namespace:'live',repository,access:'worker',now:1100,
      validate:()=>true,body:{op:'claim',operation_id:crypto.randomUUID(),separate_execution_notes:true,conversation_continuation:true}});
    const {claim:augmented}=await augmentExecutionClaim({db,scope:{owner:'owner',namespace:'live',repository},
      claim:executed.body.claim,separateNotes:true,now:1101});
    assert.equal(augmented.task.objective,task.objective);
    assert.equal(augmented.attempt.resume_session_id,session_id);
    const notes=augmented.execution_notes.join('\n');
    assert.match(notes,/Add tested behavior for a zero input/u);
    assert.match(notes,/Missing edge case/u);
    assert.match(notes,/incomplete-implementation/u);
    assert.match(notes,/inventory of the whole pinned checkout/u);
    assert.ok(notes.includes(claim.id) && notes.includes(revision));
  }
});

test('retains actual native reviewer root-tree evidence without reopening execution',async t=>{
  const {run}=fixture(t);
  const key=await claim(run);
  const report=successful();
  report.criteria[0].evidence.push({type:'source',path:'.',detail:'Git head and tree match the exact Task candidate.'});
  const saved=await run({op:'report',...key,report},'worker');
  assert.equal(saved.status,200);
  assert.equal(saved.body.review.criteria[0].evidence.at(-1).path,'.');
  assert.equal((await run({op:'report',...key,report},'worker')).status,200);
});

test('accepts native source evidence for a missing file with a canonical directory path',async t=>{
  const {run}=fixture(t);
  const key=await claim(run);
  const report={...successful(),outcome:'repair-required',criteria:[{
    id:'proof-1',status:'failed',category:'missing-functionality',
    finding:'The pinned receipts directory has no secondary receipt.',
    repair:'Add receipts/secondary.txt.',
    evidence:[{type:'source',path:'receipts/',detail:'Git lists only the primary receipt in this directory.'}],
  }]};
  for(const path of ['/receipts/','../receipts/','receipts/../','C:/receipts/','receipts//','./']){
    const invalid=structuredClone(report);
    invalid.criteria[0].evidence[0].path=path;
    assert.equal((await run({op:'report',...key,report:invalid},'worker')).status,400,path);
  }
  const saved=await run({op:'report',...key,report},'worker');
  assert.equal(saved.status,200);
  assert.equal(saved.body.review.criteria[0].evidence[0].path,'receipts');
  report.criteria[0].evidence[0].path='receipts';
  assert.equal((await run({op:'report',...key,report},'worker')).status,200);
});


test('repair review keeps the original Task baseline, immediate base and exact native CI evidence distinct',async t=>{
  const {run,sqlite,task,engine}=fixture(t);
  const original='d'.repeat(40), firstCandidate='e'.repeat(40);
  const first={...engine.attempts[0],id:'attempt_'+crypto.randomUUID(),state:'checkpointed',revision:original,candidate_revision:firstCandidate,branch:'candidate/one'};
  const second={...engine.attempts[0],id:'attempt_'+crypto.randomUUID(),state:'checkpointed',revision:firstCandidate,candidate_revision:base,branch:first.branch};
  const latest={...engine.attempts[0],branch:first.branch};
  const ci={integration_id:crypto.randomUUID(),pr_number:919,base_sha:original,revision:firstCandidate,
    paths:['tests/brightwork/text-integrity.test.mjs'],jobs:[{run_id:48829148573,workflow_id:425305009,run_attempt:1,job_id:150139136373}]};
  const stored={...engine,event:{operation_id:crypto.randomUUID()},attempts:[first,second,latest],ci_source_repair:{...ci,private_blob:'never in reviewer input'}};
  sqlite.prepare('UPDATE proposals SET record=?,engine=?,version=2 WHERE task_id=?')
    .run(JSON.stringify({...task,revision:original}),JSON.stringify(stored),task_id);
  assert.equal((await run({op:'enroll',task_id,attempt_id,revision,ci_source_repair:{...ci,pr_number:999}})).status,200);
  const response=await run({op:'claim',receipt:crypto.randomUUID()},'worker',1100);
  const active=response.body.claim;
  assert.equal(active.base_revision,base);
  assert.equal(active.task_base_revision,original);
  assert.deepEqual(active.ci_source_repair,{...ci,source_attempt_id:first.id});
  assert.equal((await run({op:'report',receipt:sqlite.prepare('SELECT receipt FROM verifier_reviews').get().receipt,
    id:active.id,report:successful()},'worker',1200)).status,200);
});

test('non-repair reviews cannot gain native CI evidence from caller input or unrelated attempt history',async t=>{
  const {run,sqlite,engine}=fixture(t);
  const forged={integration_id:crypto.randomUUID(),pr_number:919,base_sha:'d'.repeat(40),revision:'e'.repeat(40),
    paths:['tests/example.test.mjs'],jobs:[{run_id:11,workflow_id:22,run_attempt:1,job_id:33}]};
  sqlite.prepare('UPDATE proposals SET engine=?,version=2 WHERE task_id=?').run(JSON.stringify({...engine,event:{operation_id:crypto.randomUUID()},ci_source_repair:forged}),task_id);
  assert.equal((await run({op:'enroll',task_id,attempt_id,revision,ci_source_repair:forged})).status,200);
  const {body:{claim:active}}=await run({op:'claim',receipt:crypto.randomUUID()},'worker');
  assert.equal(active.ci_source_repair,undefined);
});

test('an interrupted automatic review receives one scoped successor and rejects stale verdicts',async t=>{
  const {run,sqlite}=fixture(t);
  const worker_id=crypto.randomUUID(), receipt=crypto.randomUUID();
  assert.equal((await run({op:'policy',task_id,mode:'independent',model:'gpt-6.2-sol',thinking:'medium',expires_at:60_000})).status,200);
  const {body:{claim:first}}=await run({op:'claim',receipt,worker_id},'worker',1100);
  assert.ok(first);
  assert.equal((await run({op:'claim',receipt:crypto.randomUUID(),worker_id},'worker',1150)).body.claim,null);
  const original={op:'interrupt',id:first.id,receipt,worker_id,reason:'execution_stopped'};
  assert.equal((await run(original,'worker',1200)).body.accepted,true);
  const nextReceipt=crypto.randomUUID();
  const request={op:'claim',receipt:nextReceipt,worker_id};
  const {body:{claim:next}}=await run(request,'worker',1300);
  assert.ok(next);
  assert.notEqual(next.id,first.id);
  for(const k of ['task_id','attempt_id','revision','base_revision','spec_version','implementation_session']) assert.equal(next[k],first[k]);
  assert.equal(next.recovery_of,first.id);
  assert.equal(next.previous_review_id,first.id);
  assert.equal((await run(request,'worker',1400)).body.claim.id,next.id);
  assert.equal((await run({op:'report',id:first.id,receipt,report:successful()},'worker',1450)).status,409);
  assert.equal((await run({...original,id:next.id,receipt:nextReceipt},'worker',1500)).body.accepted,true);
  assert.equal((await run({op:'claim',receipt:crypto.randomUUID(),worker_id},'worker',1600)).body.claim,null);
  assert.equal(sqlite.prepare('SELECT COUNT(*) as n FROM verifier_reviews').get().n,2);
});

test('completion-first policy pins purpose, then separately assesses the exact published candidate', async t=>{
  const {run:fixtureRun,sqlite,task,engine}=fixture(t);
  const run=(body,actor,time)=>fixtureRun(body,actor,time,{reviewDeliveryAccess:stagedAccess});
  const now=1200;
  sqlite.prepare("INSERT INTO integration_delivery_settings(owner_id,repository,version,settings) VALUES(?,?,1,?)")
    .run('owner',repository,JSON.stringify({auto_ci:true,auto_pr:true,auto_merge:true,pre_pr_completion_check:true}));
  const policy=await run({op:'policy',task_id,mode:'independent',model:'gpt-6.2-sol',thinking:'low',expires_at:99_999,max_repairs:1},'owner',now);
  assert.equal(policy.body.policy.delivery_sequence,'completion_first');
  sqlite.prepare("UPDATE integration_delivery_settings SET settings='{}'").run();
  const first=await run({op:'enroll',task_id,attempt_id,revision},'scheduler',now);
  assert.equal(first.status,200,JSON.stringify(first.body));
  assert.equal(first.body.review.purpose,'completion');
  const receipt=crypto.randomUUID();
  assert.equal((await run({op:'claim',receipt:crypto.randomUUID()},'worker',now)).body.claim,null);
  const claim=await run({op:'claim',receipt,...completionWorker},'worker',now);
  assert.equal(claim.body.claim.purpose,'completion');
  await run({op:'report',receipt,id:claim.body.claim.id,report:successful()},'worker',now+1);
  const staged=await run({op:'enroll',task_id,attempt_id,revision},'scheduler',now+2);
  assert.equal(staged.body.review.id,first.body.review.id,'no duplicate completion review or early full review');
  const runId=crypto.randomUUID(), event={operation_id:crypto.randomUUID()};
  const integration={id:runId,repository,head_sha:revision,pr_number:7,state:'checking',publication:{tree_sha:tree},
    policy:{approval:'verified_delivery_defaults',sequence:'completion_first',verifier_policy_id:sqlite.prepare('SELECT id FROM verifier_policies').get().id},
    task:{id:task_id,attempt_id,delivery_task_version:1,tree_sha:tree}};
  sqlite.prepare("INSERT INTO integration_runs(owner_id,namespace,id,task_id,task_attempt_id,head_sha,pr_number,state,version,updated_at,record,event) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
    .run('owner','live',runId,task_id,attempt_id,revision,7,'checking',1,new Date(now).toISOString(),JSON.stringify({...integration,repository:'wrong/repo'}),JSON.stringify(event));
  const still=await run({op:'enroll',task_id,attempt_id,revision},'scheduler',now+3);
  assert.equal(still.body.review.id,first.body.review.id,'another repo cannot unlock the full review');
  sqlite.prepare("UPDATE integration_runs SET record=?,version=version+1,event=? WHERE id=?")
    .run(JSON.stringify(integration),JSON.stringify({operation_id:crypto.randomUUID()}),runId);
  assert.equal((await run({op:'claim',receipt:crypto.randomUUID()},'worker',now+4)).body.claim,null);
  assert.equal((await run({op:'claim',receipt:crypto.randomUUID(),...completionWorker},'worker',now+4)).body.claim,null);
  const second=await run({op:'claim',receipt:crypto.randomUUID(),...stagedWorker},'worker',now+4);
  assert.equal(second.body.claim.purpose,'full');
  assert.notEqual(second.body.claim.id,first.body.review.id);
  assert.equal(second.body.claim.revision,revision);
  assert.equal(second.body.claim.attempt_id,attempt_id);
  assert.equal(second.body.claim.published_binding.integration_id,runId);
  assert.equal(second.body.claim.published_binding.pr_number,7);
  assert.equal(second.body.claim.published_binding.head_sha,revision);
});
test('PR-first custody cannot report a semantic pass or start a full review before publication',async t=>{
  const {run,sqlite}=fixture(t);
  const access={automatic_delivery_enabled:true,automatic_delivery_tasks:[task_id],publish_enabled:true,
    automatic_delivery_verifier_grant:{task_id,repository,spec_version:2,lane_ruleset_id:73,expires_at:99_999}};
  const scoped=(body,actor,now)=>run(body,actor,now,{reviewDeliveryAccess:access});
  const policy=await scoped({op:'policy',task_id,mode:'independent',model:'gpt-6.2-sol',thinking:'low',expires_at:60_000,max_repairs:1},'owner',1200);
  assert.equal(policy.body.policy.delivery_sequence,'pr_first');
  assert.equal((await scoped({op:'claim',receipt:crypto.randomUUID()},'worker',1201)).body.claim,null,
    'older worker may not consume a custody-only lease');
  const receipt=crypto.randomUUID(), worker_id=crypto.randomUUID();
  const acquired=await scoped({op:'claim',receipt,worker_id,supports_custody:true},'worker',1202);
  const {claim}=acquired.body;
  assert.equal(claim.purpose,'custody');
  assert.deepEqual(claim.criteria,[]);
  const id=claim.id;
  assert.equal((await scoped({op:'report',id,receipt,report:successful()},'worker',1203)).status,400);
  const sealed={kind:'custody_sealed',base,revision,tree};
  assert.equal((await scoped({op:'report',id,receipt,report:sealed},'worker',1203)).status,409,
    'the exact validated tree event is required');
  const observation={id:crypto.randomUUID(),kind:'candidate_validated',tree};
  assert.equal((await scoped({op:'events',id,receipt,worker_id,events:[observation]},'worker',1203)).status,200);
  assert.equal((await scoped({op:'report',id,receipt,report:{...sealed,tree:'e'.repeat(40)}},'worker',1204)).status,409);
  const reported=await scoped({op:'report',id,receipt,report:sealed},'worker',1204);
  assert.equal(reported.body.review.outcome,'custody-sealed');
  assert.notEqual(reported.body.review.outcome,'passed');
  assert.equal((await scoped({op:'claim',receipt:crypto.randomUUID(),worker_id,supports_custody:true},'worker',1205)).body.claim,null);
});

test('a published full Verifier rejection continues the same Task only with the current authorized lane and paths',async t=>{
  const {run,sqlite,task,engine}=fixture(t);
  engine.executor='codex'; engine.event={operation_id:crypto.randomUUID()}; task.prerequisites={task_ids:[],capabilities:[]};
  Object.assign(engine.attempts[0],{branch:'codex/aads-task-'+task_id.slice(5),finished_at:'2026-12-10T00:00:01Z'});
  sqlite.prepare('UPDATE proposals SET record=?,engine=?,version=2').run(JSON.stringify(task),JSON.stringify(engine));
  const grant={task_id,repository,spec_version:2,lane_ruleset_id:73,expires_at:99_999};
  const reviewDeliveryAccess={automatic_delivery_enabled:true,automatic_delivery_tasks:[task_id],publish_enabled:true,automatic_delivery_verifier_grant:grant};
  const transport=(body,actor='owner',now=1000)=>run(body,actor,now,{taskValidate:()=>true,reviewDeliveryAccess});
  assert.equal((await transport({op:'policy',task_id,mode:'independent',max_repairs:2,expires_at:60_000})).body.policy.delivery_sequence,'pr_first');
  const policyId=sqlite.prepare('SELECT id FROM verifier_policies').get().id;
  const integration_id=crypto.randomUUID(), pr_number=7;
  const integration={id:integration_id,repository,head_sha:revision,pr_number,state:'checking',publication:{tree_sha:tree},
    published_branch:'aads/repair-pr/'+integration_id,same_pull_lane:{ruleset_id:grant.lane_ruleset_id},
    evidence:{base_sha:base,observed_head:revision},
    policy:{approval:'verified_delivery_defaults',sequence:'pr_first',verifier_policy_id:policyId},
    task:{id:task_id,attempt_id,delivery_task_version:2,tree_sha:tree}};
  sqlite.prepare("INSERT INTO integration_runs(owner_id,namespace,id,task_id,task_attempt_id,head_sha,pr_number,state,version,updated_at,record,event) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
    .run('owner','live',integration_id,task_id,attempt_id,revision,pr_number,'checking',1,new Date(1000).toISOString(),JSON.stringify(integration),JSON.stringify({operation_id:crypto.randomUUID()}));
  const receipt=crypto.randomUUID();
  const {body:{claim}}=await transport({op:'claim',receipt,...stagedWorker},'worker',1200);
  assert.equal(claim.purpose,'full');
  assert.deepEqual(claim.published_binding,{integration_id,pr_number,head_sha:revision,base_sha:base,lane_ruleset_id:73});
  const report={...successful(),outcome:'repair-required',criteria:[{id:'proof-1',status:'failed',
    finding:'Feature absent',repair:'Finish the existing assigned behavior.',evidence:[]}]};
  assert.equal((await transport({op:'report',id:claim.id,receipt,report},'worker',1201)).status,200);
  const recheck=now=>transport({op:'claim',receipt:crypto.randomUUID()},'worker',now);
  const state=()=>JSON.parse(sqlite.prepare('SELECT engine FROM proposals').get().engine);
  await recheck(1202);
  assert.equal(state().state,'verifying','a full finding alone grants no published-lane continuation');
  grant.verifier_continuation_paths=['src/example.mjs'];
  await recheck(1203);
  assert.equal(state().state,'queued');
  assert.equal(state().resume_attempt_id,attempt_id);
  assert.equal(state().attempts[0].session_id,session_id);
  assert.equal(state().followup_revision,revision);
  assert.equal(state().verifier_repairs[0].review_id,claim.id);
  assert.equal(state().ci_source_repair,undefined);
  await recheck(1204);
  assert.equal(state().verifier_repairs.length,1,'the same finding cannot enqueue twice');
  async function finishedContinuation(candidate,now){
    const value=state(), prior=value.attempts.at(-1), id='attempt_'+crypto.randomUUID();
    value.state='verifying'; prior.state='checkpointed';
    value.attempts.push({...prior,id,state:'verifying',revision:prior.candidate_revision,candidate_revision:candidate});
    value.event={operation_id:crypto.randomUUID()};
    sqlite.prepare('UPDATE proposals SET engine=?,version=version+2').run(JSON.stringify(value));
    const receipt=crypto.randomUUID();
    const {body:{claim}}=await transport({op:'claim',receipt,...stagedWorker},'worker',now);
    assert.equal(claim.purpose,'full');
    assert.equal(claim.published_binding.head_sha,revision);
    assert.equal(claim.attempt_id,id);
    assert.equal((await transport({op:'report',id:claim.id,receipt,
      report:{...report,base:prior.candidate_revision,revision:candidate,session_id:crypto.randomUUID()}},'worker',now+1)).status,200);
    return {id,claim};
  }
  const next=await finishedContinuation('d'.repeat(40),1210);
  await recheck(1212);
  assert.equal(state().state,'queued','a distinct reviewed revision may remain incomplete on the same criterion');
  assert.equal(state().verifier_repairs.length,2);
  assert.equal(state().resume_attempt_id,next.id);
  assert.equal(state().attempts[1].session_id,session_id);
  const exhausted=await finishedContinuation('e'.repeat(40),1220);
  assert.equal(exhausted.claim.repair_count,2);
  await recheck(1222);
  assert.equal(state().state,'verifying','the reviewed evidence remains, but no third turn is dispatched');
  assert.equal(state().verifier_repairs.length,2);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM integration_runs').get().n,1);
});

for(const scenario of ['repeat','duplicate','revoked','legacy'])test('completion continuation: '+scenario,async t=>{
  const {run,sqlite,task,engine}=fixture(t);
  task.prerequisites={task_ids:[],capabilities:[]};
  engine.executor='codex';
  const branch='codex/aads-task-'+task_id.slice(5);
  Object.assign(engine.attempts[0],{branch,executor:'codex',finished_at:'2026-12-10T00:00:01Z'});
  engine.event={operation_id:crypto.randomUUID()};
  sqlite.prepare('UPDATE proposals SET record=?,engine=?,version=2').run(JSON.stringify(task),JSON.stringify(engine));
  if(scenario!=='legacy')sqlite.prepare('INSERT INTO integration_delivery_settings(owner_id,repository,version,settings) VALUES(?,?,1,?)')
    .run('owner',repository,JSON.stringify({pre_pr_completion_check:true}));
  const transport=(body,access='owner')=>run(body,access,1000,{taskValidate:()=>true,reviewDeliveryAccess:scenario==='legacy'?undefined:stagedAccess});
  assert.equal((await transport({op:'policy',task_id,mode:'independent',max_repairs:2,expires_at:60_000})).status,200);
  const load=()=>JSON.parse(sqlite.prepare('SELECT engine FROM proposals').get().engine);
  const reject=async (revision,base)=>{
    const receipt=crypto.randomUUID();
    const {claim}= (await transport({op:'claim',receipt,...stagedWorker},'worker')).body;
    assert.equal(claim.revision,revision);
    const report={...successful(),revision,base,outcome:'repair-required',criteria:[{id:'proof-1',status:'failed',
      finding:'Still incomplete',repair:'Finish the missing edge case.',
      evidence:[{type:'source',path:'.',detail:'Inspected exact candidate'}]}]};
    assert.equal((await transport({op:'report',id:claim.id,receipt,report},'worker')).status,200);
    return claim.id;
  };
  const add=(candidate,base)=>{
    const next=load();
    Object.assign(next.attempts.at(-1),{state:'checkpointed'});
    next.attempts.push({...next.attempts.at(-1),id:'attempt_'+crypto.randomUUID(),state:'verifying',
      revision:base,candidate_revision:candidate});
    Object.assign(next,{state:'verifying',event:{operation_id:crypto.randomUUID()}});
    sqlite.prepare('UPDATE proposals SET engine=?,version=version+1').run(JSON.stringify(next));
    return next.attempts.at(-1).id;
  };
  const previousReport=await reject(revision,base);
  await transport({op:'claim',receipt:crypto.randomUUID()},'worker');
  assert.equal(load().verifier_repairs.length,1);
  const changed=scenario==='duplicate'?revision:'d'.repeat(40);
  const id=add(changed,revision);
  if(scenario==='revoked')sqlite.prepare('UPDATE verifier_reviews SET cancelled_at=990 WHERE id=?').run(previousReport);
  if(scenario==='duplicate'){
    await transport({op:'claim',receipt:crypto.randomUUID()},'worker');
    assert.equal(load().verifier_repairs.length,1);
    return;
  }
  await reject(changed,revision);
  await transport({op:'claim',receipt:crypto.randomUUID()},'worker');
  assert.equal(load().verifier_repairs.length,scenario==='repeat'?2:1);
  if(scenario==='repeat'){
    assert.equal(load().resume_attempt_id,id);
    assert.equal(load().attempts[0].id,attempt_id);
    const third='e'.repeat(40);
    add(third,changed);
    await reject(third,changed);
    await transport({op:'claim',receipt:crypto.randomUUID()},'worker');
    assert.equal(load().verifier_repairs.length,2);
    assert.equal(load().state,'verifying');
  }
});

for(const kind of ['no grant','other specification','auto PR off','revoked after pin'])test('completion setting stays independent when '+kind,async t=>{
  const {sqlite,run}=fixture(t);
  const now=1200;
  const settings={pre_pr_completion_check:true,auto_pr:kind!=='auto PR off'};
  sqlite.prepare('INSERT INTO integration_delivery_settings(owner_id,repository,version,settings) VALUES(?,?,1,?)')
    .run('owner',repository,JSON.stringify(settings));
  const reviewDeliveryAccess=kind==='no grant'?undefined:kind==='other specification'?
    {...stagedAccess,automatic_delivery_verifier_grant:{...stagedAccess.automatic_delivery_verifier_grant,spec_version:9}}:stagedAccess;
  const response=await run({op:'policy',task_id,mode:'independent',expires_at:60_000},'owner',now,{reviewDeliveryAccess});
  if(kind==='revoked after pin'){
    assert.equal(response.body.policy.delivery_sequence,'completion_first');
    sqlite.prepare('UPDATE integration_delivery_settings SET settings=?').run(JSON.stringify({...settings,auto_pr:false}));
    const revoked=await run({op:'enroll',task_id,attempt_id,revision},'scheduler',now+1);
    assert.equal(revoked.status,409);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM verifier_reviews').get().n,0);
    return;
  }
  assert.equal(response.body.policy.delivery_sequence,undefined);
  assert.equal(response.body.sequence_status,kind==='auto PR off'?'automatic_pr_off':'no_matching_delivery_grant');
  const {body:{claim}}=await run({op:'claim',receipt:crypto.randomUUID()},'worker',now+1,{reviewDeliveryAccess});
  assert.equal(claim.purpose??'full','full');
});

test('live Verifier scheduler consumes only the remaining mixed CI budget and intersects file authority',async t=>{
  const {run,sqlite,task,engine}=fixture(t);
  task.prerequisites={task_ids:[],capabilities:[]};
  engine.executor='codex';
  Object.assign(engine.attempts[0],{branch:'codex/aads-task-'+task_id.slice(5),finished_at:'2026-12-10T00:00:01Z',executor:'codex'});
  const grant={...stagedAccess.automatic_delivery_verifier_grant,verifier_continuation_paths:['src/no-intersection.mjs']};
  const reviewDeliveryAccess={...stagedAccess,automatic_delivery_verifier_grant:grant};
  const channel=(body,access='owner',now=1200)=>run(body,access,now,{reviewDeliveryAccess,taskValidate:()=>true});
  assert.equal((await channel({op:'policy',task_id,mode:'independent',max_repairs:2,expires_at:60_000})).body.policy.delivery_sequence,'pr_first');
  const policyId=sqlite.prepare('SELECT id FROM verifier_policies').get().id;
  const integration_id=crypto.randomUUID(), pr_number=7, successor='d'.repeat(40), id='attempt_'+crypto.randomUUID();
  const published_source={attempt_id,task_version:2,lane_ruleset_id:73,policy_id:policyId};
  const ci_source_repair={integration_id,pr_number,revision,base_sha:base,published_source,
    paths:['src/fixture.mjs'],jobs:[{run_id:7,workflow_id:8,run_attempt:1,job_id:9}]};
  const integration={id:integration_id,repository,head_sha:revision,pr_number,state:'blocked',publication:{tree_sha:tree},
    published_branch:'aads/repair-pr/'+integration_id,same_pull_lane:{ruleset_id:73},evidence:{base_sha:base,observed_head:revision},
    policy:{approval:'verified_delivery_defaults',sequence:'pr_first',verifier_policy_id:policyId},
    task:{id:task_id,attempt_id,delivery_task_version:2,tree_sha:tree}};
  sqlite.prepare("INSERT INTO integration_runs(owner_id,namespace,id,task_id,task_attempt_id,head_sha,pr_number,state,version,updated_at,record,event) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
    .run('owner','live',integration_id,task_id,attempt_id,revision,pr_number,'blocked',1,new Date(1000).toISOString(),JSON.stringify(integration),JSON.stringify({operation_id:crypto.randomUUID()}));
  Object.assign(engine,{feedback_origin:'github_ci',ci_source_repair,event:{operation_id:crypto.randomUUID()}});
  engine.attempts[0].state='checkpointed';
  engine.attempts.push({...engine.attempts[0],id,state:'verifying',revision,candidate_revision:successor});
  sqlite.prepare('UPDATE proposals SET record=?,engine=?,version=4').run(JSON.stringify(task),JSON.stringify(engine));
  const reject=async (prior,candidate,now)=>{
    const receipt=crypto.randomUUID();
    const {body:{claim}}=await channel({op:'claim',receipt,...stagedWorker},'worker',now);
    assert.equal(claim.purpose,'full');
    assert.equal(claim.published_binding.pr_number,pr_number);
    assert.equal(claim.published_binding.head_sha,revision);
    assert.equal(claim.ci_source_repair.jobs[0].run_id,7);
    assert.equal((await channel({op:'report',id:claim.id,receipt,report:{...successful(),base:prior,revision:candidate,
      outcome:'repair-required',criteria:[{id:'proof-1',status:'failed',finding:'unfinished',repair:'Continue assigned work',evidence:[]}]}},'worker',now+1)).status,200);
    return claim;
  };
  assert.equal((await reject(revision,successor,1210)).repair_count,1);
  const state=()=>JSON.parse(sqlite.prepare('SELECT engine FROM proposals').get().engine);
  await channel({op:'claim',receipt:crypto.randomUUID()},'worker',1212);
  assert.equal(state().state,'verifying','neither scoped source may broaden the authorized paths');
  grant.verifier_continuation_paths=['src/fixture.mjs','src/no-intersection.mjs'];
  await channel({op:'claim',receipt:crypto.randomUUID()},'worker',1213);
  assert.equal(state().state,'queued');
  assert.equal(state().resume_attempt_id,id);
  assert.deepEqual(state().ci_source_repair,ci_source_repair);
  assert.match(state().feedback,/src\/fixture\.mjs/u);
  assert.doesNotMatch(state().feedback,/no-intersection/u);
  const queued=state(), candidate='e'.repeat(40);
  queued.state='verifying';
  queued.attempts.push({...queued.attempts.at(-1),id:'attempt_'+crypto.randomUUID(),state:'verifying',revision:successor,candidate_revision:candidate});
  queued.event={operation_id:crypto.randomUUID()};
  sqlite.prepare('UPDATE proposals SET engine=?,version=version+2').run(JSON.stringify(queued));
  assert.equal((await reject(successor,candidate,1220)).repair_count,2);
  await channel({op:'claim',receipt:crypto.randomUUID()},'worker',1222);
  assert.equal(state().state,'verifying');
  assert.equal(state().verifier_repairs.length,1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM integration_runs').get().n,1);
});

test('idle/proposed claims expose only a bounded phase and safe provider class on storage failure',async t=>{
  const {run,db,sqlite,engine}=fixture(t);
  sqlite.prepare('UPDATE proposals SET engine=?,version=2 WHERE task_id=?').run(JSON.stringify({...engine,state:'proposed',
    attempts:[],event:{operation_id:crypto.randomUUID()}}),task_id);
  assert.equal((await run({op:'policy',task_id,mode:'independent',expires_at:20_000},'owner',1000,
    {reviewDeliveryAccess:stagedAccess})).status,200);
  const options={reviewDeliveryAccess:stagedAccess,taskValidate:()=>true};
  const msg={op:'claim',receipt:crypto.randomUUID(),worker_id:crypto.randomUUID(),supports_custody:true,
    supports_completion_review:true,supports_staged_reviews:true,supports_delivery_generations:true};
  assert.deepEqual(await run(msg,'worker',1000,options),{status:200,body:{claim:null}});
  for(const [needle,phase] of [["SET interrupted_at=?",'expired_sweep'],["WITH eligible_purposes AS MATERIALIZED",'eligible_list'],["SET state='active',receipt=?",'queue_reservation']]){
    let hit=0;
    const failing={prepare(sql){
      if(sql.includes(needle)){
        hit++;
        // A real SQLite compilation error includes identifiers that must not be exposed.
        return db.prepare('SELECT * FROM secret_fixture_identifier');
      }
      return db.prepare(sql);
    }};
    const result=await run(msg,'worker',1000,{...options,db:failing});
    assert.equal(hit,1);
    assert.deepEqual(result,{status:409,body:{error:'Verifier claim deferred by storage diagnostics',phase,
      storage_class:'schema_unavailable',retryable:false}});
    assert.doesNotMatch(JSON.stringify(result),/secret_fixture_identifier|SELECT|UPDATE/);
  }
  const failing={prepare(sql){
    if(sql.includes("WITH eligible_purposes AS MATERIALIZED"))
      throw Object.assign(Error('opaque provider error; confidential SQL not returned'),{code:'D1_ERROR'});
    return db.prepare(sql);
  }};
  const response=await mcp(new Request('https://site.fixture/mcp',{method:'POST',headers:{
    'content-type':'application/json','oai-authenticated-user-id':'owner'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'verifier_v1',arguments:{request:msg,verifier_key:'a'.repeat(64)}}}),
  }),{DB:failing,OBSERVATORY_TASK_ENGINE_OWNER_ID:'owner',OBSERVATORY_VERIFIER_WORKER_KEY:'a'.repeat(64)},
  {application:{repository},validate:()=>true});
  const {result}=await response.json();
  assert.equal(result.isError,true);
  assert.deepEqual(result.structuredContent,{status:409,error:'Verifier claim deferred by storage diagnostics',
    phase:'eligible_list',storage_class:'unclassified',retryable:false});
  assert.doesNotMatch(JSON.stringify(result),/confidential|opaque|D1_ERROR/);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM verifier_reviews').get().n,0);
});

test('a transient claim readback failure does not destroy or consume a second indexed lease', async t=>{
  const {run,db,sqlite}=fixture(t);
  assert.equal((await run({op:'enroll',task_id,attempt_id,revision})).status,200);
  const req={op:'claim',receipt:crypto.randomUUID(),worker_id:crypto.randomUUID()};
  let reservations=0;
  const failing={prepare(sql){
    if(sql.includes("SET state='active',receipt=?"))reservations++;
    if(sql.includes('AND receipt=?')&&sql.startsWith('SELECT')&&reservations>0)
      throw Object.assign(Error('opaque D1 transport details'),{code:'SQLITE_BUSY'});
    return db.prepare(sql);
  }};
  const result=await run(req,'worker',1000,{db:failing});
  assert.deepEqual(result,{status:503,body:{error:'Verifier claim deferred by storage diagnostics',
    phase:'claim_readback',storage_class:'database_busy',retryable:true}});
  const count=()=>sqlite.prepare('SELECT count(*) n FROM verifier_reviews WHERE receipt=?').get(req.receipt).n;
  assert.equal(count(),1);
  const replay=await run(req,'worker',1000);
  assert.equal(replay.status,200);assert.equal(replay.body.claim.task_id,task_id);
  assert.equal(count(),1);
});

test('eligible Verifier scan prepares one exact publication predicate for both delivery orders', async t=>{
  const {run,db,sqlite,engine}=fixture(t);
  sqlite.prepare('UPDATE proposals SET engine=?,version=2 WHERE task_id=?').run(
    JSON.stringify({...engine,state:'proposed',attempts:[],event:{operation_id:crypto.randomUUID()}}),task_id);
  assert.equal((await run({op:'policy',task_id,mode:'independent',expires_at:20_000},'owner',1000,
    {reviewDeliveryAccess:stagedAccess})).status,200);
  const scans=[];
  const capture={prepare(sql){
    if(sql.includes('WITH eligible_purposes AS MATERIALIZED')) scans.push(sql);
    return db.prepare(sql);
  }};
  const result=await run({op:'claim',receipt:crypto.randomUUID(),worker_id:crypto.randomUUID(),supports_custody:true,
    supports_completion_review:true,supports_staged_reviews:true,supports_delivery_generations:true},'worker',1000,
    {db:capture,reviewDeliveryAccess:stagedAccess,taskValidate:()=>true});
  assert.deepEqual(result,{status:200,body:{claim:null}});
  assert.equal(scans.length,1);
  assert.match(scans[0],/^WITH eligible_purposes AS MATERIALIZED[\s\S]*SELECT 1 FROM integration_runs i[\s\S]*FROM eligible_purposes e[\s\S]*WHERE NOT EXISTS \(SELECT 1 FROM verifier_reviews v/,
    'compute the exact publication purpose before the review anti-join');
  assert.equal([...scans[0].matchAll(/SELECT 1 FROM integration_runs i/g)].length,1,
    'the deeply nested publication predicate must not be compiled twice');
});

test('scoped worker can isolate an opaque eligible-list rejection without reporting provider data or reserving a review', async t=>{
  const {run,db,sqlite,engine}=fixture(t);
  sqlite.prepare('UPDATE proposals SET engine=?,version=2 WHERE task_id=?').run(
    JSON.stringify({...engine,state:'proposed',attempts:[],event:{operation_id:crypto.randomUUID()}}),task_id);
  assert.equal((await run({op:'policy',task_id,mode:'independent',expires_at:20_000},'owner',1000,
    {reviewDeliveryAccess:stagedAccess})).status,200);
  let steps=0,reservations=0;
  const failing={prepare(sql){
    if(sql.includes("SET state='active',receipt=?")) reservations++;
    if(sql.includes('/* ecc_eligible_probe') || sql.includes('WITH eligible_purposes AS MATERIALIZED')){
      if(sql.includes('/* ecc_eligible_probe')) steps++;
      if(sql.includes('ecc_eligible_probe:publication_plan') || sql.includes('WITH eligible_purposes AS MATERIALIZED'))
        throw Error('provider refused restricted SQL containing sensitive fixture data');
    }
    return db.prepare(sql);
  }};
  const request={op:'claim',receipt:crypto.randomUUID(),worker_id:crypto.randomUUID(),supports_custody:true};
  const options={db:failing,reviewDeliveryAccess:stagedAccess,taskValidate:()=>true};
  assert.deepEqual(await run(request,'worker',1000,options),{status:409,body:{
    error:'Verifier claim deferred by storage diagnostics',phase:'eligible_list',storage_class:'unclassified',retryable:false}});
  assert.equal(steps,0,'regular worker claims must not run the probes');
  const diagnostics=await run({...request,diagnose_eligible_storage:true},'worker',1000,options);
  assert.equal(diagnostics.status,409);
  assert.equal(diagnostics.body.probe_phase,'publication_plan');
  assert.doesNotMatch(JSON.stringify(diagnostics),/sensitive|SELECT|restricted SQL/);
  assert.equal(steps,4);
  assert.equal(reservations,0);
});

// A capacity stop does not spend the one crash recovery or extend policy.
test('storage wait parks and resumes the same scoped review and retains crash recovery',async t=>{
  const {run,sqlite}=fixture(t);
  const worker_id=crypto.randomUUID(),receipt=crypto.randomUUID(),profile='d'.repeat(64);
  const duration=45*60_000, expires_at=3*duration+5000;
  assert.equal((await run({op:'policy',task_id,mode:'independent',model:'gpt-6.2-sol',thinking:'medium',expires_at})).status,200);
  const {body:{claim}}=await run({op:'claim',receipt,worker_id},'worker',1100);
  assert.ok(claim);
  const key={id:claim.id,receipt,worker_id,storage_profile:profile,operation_id:crypto.randomUUID()};
  const park={op:'storage_wait',...key,lease_until:claim.lease_until,required_bytes:28361383536};
  assert.equal((await run(park,'owner',1200)).status,403);
  assert.equal((await run({...park,worker_id:crypto.randomUUID()},'worker',1200)).status,409);
  assert.equal((await run(park,'worker',1200)).body.waiting,true);
  assert.equal((await run(park,'worker',1250)).body.waiting,true);
  assert.equal((await run({op:'report',id:claim.id,receipt,worker_id,report:successful()},'worker',1300)).status,409);
  assert.equal((await run({op:'list'},'owner',1400)).body.reviews[0].storage_wait.required_bytes,park.required_bytes);
  const resumedAt=duration+2000;
  assert.equal((await run({op:'claim',worker_id,receipt:crypto.randomUUID()},'worker',resumedAt)).body.claim,null);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM verifier_reviews').get().n,1);
  const resume={op:'storage_resume',...key};
  assert.equal((await run({...resume,storage_profile:'a'.repeat(64)},'worker',resumedAt)).status,409);
  const active=(await run(resume,'worker',resumedAt)).body.claim;
  assert.equal(active.id,claim.id);
  assert.equal(active.revision,claim.revision);
  assert.equal((await run(resume,'worker',resumedAt+100)).body.claim.lease_until,active.lease_until);
  assert.equal((await run(park,'worker',resumedAt+100)).status,409);
  const afterCrash=(await run({op:'claim',worker_id,receipt:crypto.randomUUID()},'worker',resumedAt+duration+100)).body.claim;
  assert.notEqual(afterCrash.id,claim.id);
  assert.equal(afterCrash.previous_review_id,claim.id);
  assert.ok(Date.parse(afterCrash.lease_until)<=expires_at);
});

test('parked capacity review leaves both admission slots available, can resume only with a free slot',async t=>{
  const {run,sqlite,task,engine}=fixture(t);
  const worker_id=crypto.randomUUID(),receipt=crypto.randomUUID(),expiry=4*45*60_000;
  await run({op:'policy',task_id,mode:'independent',model:'gpt-6.2-sol',thinking:'medium',expires_at:expiry});
  const found=(await run({op:'claim',worker_id,receipt},'worker',1100)).body.claim;
  const key={id:found.id,receipt,worker_id,storage_profile:'a'.repeat(64),operation_id:crypto.randomUUID()};
  assert.equal((await run({op:'storage_wait',...key,lease_until:found.lease_until,required_bytes:240000},'worker',1200)).status,200);
  assert.equal((await run({op:'interrupt',id:found.id,receipt,worker_id,reason:'execution_stopped'},'worker',1210)).status,409);
  for(let offset=0;offset<2;offset++) {
    const task_id='task_'+crypto.randomUUID(), attempt_id='attempt_'+crypto.randomUUID();
    sqlite.prepare('INSERT INTO proposals (owner_id,namespace,task_id,created_at,record,engine,version) VALUES (?,?,?,?,?,?,?)')
      .run('owner','live',task_id,'2026-12-10T00:00:00Z',JSON.stringify({...task,id:task_id}),
        JSON.stringify({...engine,event:{operation_id:crypto.randomUUID()},attempts:[{...engine.attempts[0],id:attempt_id}]}),1);
    const enroll=await run({op:'enroll',task_id,attempt_id,revision},'owner',1300+offset);
    assert.equal(enroll.status,200);
    const ordinary=(await run({op:'claim',receipt:crypto.randomUUID()},'worker',1330+offset)).body.claim;
    assert.equal(ordinary.task_id,task_id);
  }
  const resume={op:'storage_resume',...key};
  assert.deepEqual((await run(resume,'worker',1400)).body,{claim:null,waiting:true});
  assert.equal((await run(resume,'worker',45*60_000+2000)).body.claim.id,found.id);
});

test('capacity wait cannot outlive its policy, source revision, owner cancellation, or worker identity',async t=>{
  for(const changed of ['expired','superseded','cancelled','worker','policy-revoked']) await t.test(changed,async t=>{
    const {run,sqlite}=fixture(t);
    const worker_id=crypto.randomUUID(),receipt=crypto.randomUUID(), expires_at=5*60_000;
    await run({op:'policy',task_id,mode:'independent',model:'gpt-6.2-sol',thinking:'medium',expires_at});
    const claim=(await run({op:'claim',worker_id,receipt},'worker',1200)).body.claim;
    const key={id:claim.id,receipt,worker_id,storage_profile:'d'.repeat(64),operation_id:crypto.randomUUID()};
    const park={op:'storage_wait',...key,lease_until:claim.lease_until,required_bytes:40000};
    assert.equal((await run(park,'worker',1250)).status,200);
    const when=changed==='expired'?expires_at:1400;
    if(changed==='superseded') sqlite.exec('UPDATE proposals SET version=2');
    if(changed==='cancelled') assert.equal((await run({op:'cancel',id:claim.id},'owner',1350)).status,200);
    if(changed==='policy-revoked') assert.equal((await run({op:'policy',mode:'manual',task_id},'owner',1350)).status,200);
    assert.equal((await run({op:'storage_resume',...key,...(changed==='worker'?{worker_id:crypto.randomUUID()}:{})},'worker',when)).status,409);
    assert.equal(sqlite.prepare('SELECT lease_until FROM verifier_reviews WHERE id=?').get(claim.id).lease_until,0);
  });
});

test('durable worker and real verifier scheduler survive a capacity stop and record exactly one verdict',async t=>{
  const {run,sqlite}=fixture(t);
  const {runVerifierCycle}=await import('../../../scripts/agent/ecc-verifier-worker.mjs');
  const {mkdtemp,readFile,writeFile,unlink,rmdir}=await import('node:fs/promises');
  const {join}=await import('node:path');
  const {tmpdir}=await import('node:os');
  const directory=await mkdtemp(join(tmpdir(),'ecc-exact-storage-wait-'));
  const file=join(directory,'supervisor.json');
  t.after(async()=>{await unlink(file);await rmdir(directory);});
  const store=()=>({load:async()=>{try{return JSON.parse(await readFile(file,'utf8'));}
    catch(error){if(error.code==='ENOENT')return null;throw error;}},
    save:value=>writeFile(file,JSON.stringify(value),'utf8')});
  const workerId=crypto.randomUUID(), storageScope='a'.repeat(64), duration=45*60_000;
  let now=Date.now(),available=false,prep=0,executed=0,reportWrites=0;
  const clock=t.mock.method(Date,'now',()=>now);
  t.after(()=>clock.mock.restore());
  assert.equal((await run({op:'policy',task_id,mode:'independent',model:'gpt-6.2-sol',
    thinking:'medium',expires_at:now+2*duration},'owner',now)).status,200);
  let lost=0;
  const transport=async request=>{
    const response=await run(request,'worker',now);
    if(response.status!==200)throw Object.assign(Error('Review request withheld'),{status:response.status});
    if(request.op==='report'&&reportWrites++===0)throw Object.assign(Error('Lost report reply'),{status:503});
    if(request.op==='storage_resume'&&lost++===0)throw Object.assign(Error('Lost resume reply'),{status:503});
    return response.body;
  };
  const invoke=()=>runVerifierCycle({workerId,storageScope,transport,store:store(),checkStorage:async()=>available,
    resolveWorkspace:async(_claim,observe)=>{prep++;if(available)return {cwd:directory};
      await observe({kind:'workspace_storage_denied',required_bytes:28361383536});return null;},
    execute:async()=>{executed++;return successful();}});
  assert.equal((await invoke()).status,'workspace_storage_wait');
  const first=await store().load();
  assert.equal(first.phase,'storage_wait');
  now+=duration+1000;
  assert.equal((await run({op:'claim',receipt:crypto.randomUUID(),worker_id:crypto.randomUUID()},'worker',now)).body.claim,null);
  assert.equal((await invoke()).status,'workspace_storage_wait');
  assert.equal(prep,1);assert.equal(executed,0);
  available=true;
  assert.equal((await invoke()).status,'workspace_storage_wait');
  assert.equal((await invoke()).status,'receipt_deferred');
  assert.equal((await invoke()).status,'reported');
  const rows=sqlite.prepare('SELECT id,state,report_digest FROM verifier_reviews').all();
  assert.equal(rows.length,1);assert.equal(rows[0].id,first.claim.id);assert.equal(rows[0].state,'passed');assert.ok(rows[0].report_digest);
  assert.equal(reportWrites,2);assert.equal(executed,1);assert.equal(prep,2);
});


test('a task-scoped worker never reserves an unrelated earlier queue entry or reuses its receipt',async t=>{
  const {run,sqlite,task,engine}=fixture(t);
  const unrelated='task_20000000-0000-4000-8000-000000000001';
  const unrelatedAttempt='attempt_20000000-0000-4000-8000-000000000002';
  sqlite.prepare('INSERT INTO proposals (owner_id,namespace,task_id,created_at,record,engine,version) VALUES (?,?,?,?,?,?,?)')
    .run('owner','live',unrelated,'2026-12-09T00:00:00Z',JSON.stringify({...task,id:unrelated}),
    JSON.stringify({...engine,attempts:[{...engine.attempts[0],id:unrelatedAttempt}],event:{operation_id:crypto.randomUUID()}}),1);
  await run({op:'enroll',task_id:unrelated,attempt_id:unrelatedAttempt,revision},'owner',1000);
  await run({op:'enroll',task_id,attempt_id,revision},'owner',1001);
  const absent='task_30000000-0000-4000-8000-000000000001';
  const different=await run({op:'claim_task',receipt:crypto.randomUUID(),worker_id:crypto.randomUUID(),task_id:absent},'worker',1002);
  assert.equal(different.body.claim,null);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM verifier_reviews WHERE state='active'").get().n,0);
  const worker_id=crypto.randomUUID(), receipt=crypto.randomUUID();
  const request={op:'claim_task',receipt,worker_id,task_id};
  assert.equal((await run({...request,op:'claim'},'worker',1002)).status,400);
  assert.equal((await run({...request,worker_id:undefined},'worker',1002)).status,400);
  const selected=await run(request,'worker',1003);
  assert.equal(selected.body.claim.task_id,task_id);
  assert.equal((await run(request,'worker',1004)).body.claim.id,selected.body.claim.id);
  assert.equal((await run({...request,task_id:unrelated},'worker',1005)).body.claim,null);
  assert.equal((await run({...request,task_id:'not-a-task'},'worker',1006)).status,400);
  assert.equal(sqlite.prepare('SELECT state FROM verifier_reviews WHERE task_id=?').get(unrelated).state,'queued');
});


test('task-scoped sweep neither mutates nor dispatches unrelated expired recovery',async t=>{
  const {run,sqlite}=fixture(t);
  const worker_id=crypto.randomUUID();
  const policy={op:'policy',task_id,mode:'independent',expires_at:4_000_000,model:'gpt-6.2-sol',thinking:'low'};
  assert.equal((await run(policy)).status,200);
  const {body:{claim:first}}=await run({op:'claim',receipt:crypto.randomUUID(),worker_id},'worker',1100);
  const later=Date.parse(first.lease_until)+1;
  const other='task_20000000-0000-4000-8000-000000000001';
  const noMatch=await run({op:'claim_task',receipt:crypto.randomUUID(),worker_id,task_id:other},'worker',later);
  assert.equal(noMatch.body.claim,null);
  const rows=sqlite.prepare('SELECT interrupted_at FROM verifier_reviews').all();
  assert.equal(rows.length,1);
  assert.equal(rows[0].interrupted_at,null);
  const exact=await run({op:'claim_task',receipt:crypto.randomUUID(),worker_id,task_id},'worker',later+1);
  assert.equal(exact.body.claim.task_id,task_id);
  assert.equal(exact.body.claim.recovery_of,first.id);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM verifier_reviews').get().n,2);
});

test('task-scoped poll cannot enroll or queue repair for another independently authorized task',async t=>{
  const {run,sqlite,task,engine}=fixture(t);
  task.prerequisites={task_ids:[],capabilities:[]}; engine.executor='codex';
  Object.assign(engine.attempts[0],{branch:'codex/original',finished_at:'2026-12-10T00:00:01Z'});
  engine.event={operation_id:crypto.randomUUID()};
  sqlite.prepare('UPDATE proposals SET record=?,engine=?,version=2').run(JSON.stringify(task),JSON.stringify(engine));
  assert.equal((await run({op:'policy',task_id,mode:'independent',max_repairs:1,expires_at:60_000})).status,200);
  const worker_id=crypto.randomUUID(), other='task_20000000-0000-4000-8000-000000000001';
  const transport=(body,now)=>run(body,'worker',now,{taskValidate:()=>true});
  assert.equal((await transport({op:'claim_task',receipt:crypto.randomUUID(),worker_id,task_id:other},1100)).body.claim,null);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM verifier_reviews').get().n,0);
  const receipt=crypto.randomUUID();
  const {body:{claim:review}}=await transport({op:'claim_task',receipt,worker_id,task_id},1200);
  assert.equal(review.task_id,task_id);
  const report={...successful(),outcome:'repair-required',criteria:[{id:'proof-1',status:'failed',
    finding:'Missing edge case',repair:'Add tested behavior for a zero input.',category:'incomplete-implementation',
    evidence:[{type:'artifact',path:'.',detail:'Git inventory of the whole pinned checkout confirms the relevant change set.'}]}]};
  assert.equal((await transport({op:'report',id:review.id,receipt,worker_id,report},1300)).status,200);
  const poll=scope=>transport({op:'claim_task',receipt:crypto.randomUUID(),worker_id,task_id:scope},1400);
  assert.equal((await poll(other)).body.claim,null);
  assert.equal(JSON.parse(sqlite.prepare('SELECT engine FROM proposals').get().engine).state,'verifying');
  assert.equal((await poll(task_id)).body.claim,null);
  const continued=JSON.parse(sqlite.prepare('SELECT engine FROM proposals').get().engine);
  assert.equal(continued.state,'queued');
  assert.equal(continued.resume_attempt_id,attempt_id);
});
