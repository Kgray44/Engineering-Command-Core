import { applyMigrations,openPartition } from './sqlite-runtime.mjs';
import { startStage } from './staging-fixture.mjs';
import { createMockProvider } from './intelligence/index.mjs';

export const testedRun={run_id:55,attempt:2,workflow_id:19,revision:'a'.repeat(40)};
export const observedCheckout='b'.repeat(40);
const repository='synthetic/observatory';
const stamp='2026-12-10T03:00:00Z';

export async function startExecutionFixture(t, options={}) {
  const part=openPartition(':memory:');
  t.after(()=>part.sqlite.close());
  applyMigrations(part.sqlite);
  part.sqlite.prepare('INSERT INTO application_partition VALUES (1, ?, ?, ?)').run('aetherwake',repository,'engineering');
  const state={calls:0,stale:false,logsAvailable:true,outage:false};
  const workflow={id:55,run_attempt:2,workflow_id:19,name:'CI',display_title:'Database integration case',
    repository:{full_name:repository,id:4},head_repository:{full_name:repository,id:4},head_sha:testedRun.revision,head_branch:'main',
    status:'completed',conclusion:'failure',event:'push',created_at:stamp,run_started_at:stamp,updated_at:stamp};
  const routes={
    '/actions/runs/55':workflow,
    '/actions/runs/55/attempts/2/jobs':{total_count:1,jobs:[{id:87,run_id:55,run_attempt:2,head_sha:testedRun.revision,
      name:'Integration suite',status:'completed',conclusion:'failure',steps:[
        {number:1,name:'Checkout',status:'completed',conclusion:'success'},
        {number:2,name:'Initialize database',status:'completed',conclusion:'failure'},
        {number:3,name:'Integration test',status:'completed',conclusion:'skipped'},
      ]}]},
    '/actions/workflows/19/runs':{total_count:0,workflow_runs:[]},
    '/git/ref/heads/main':{ref:'refs/heads/main',object:{sha:testedRun.revision}},
  };
  const fetcher=async input=>{
    const url=new URL(input);
    if (url.hostname==='pipelines.actions.githubusercontent.com') {
      const stdout=url.pathname.endsWith('/1')?'[command]/usr/bin/git log -1 --format=%H\n'+observedCheckout+'\n':
        'Starting database\nError: database initialization failed: connection refused password=test-sentinel\nnot ok 1 - database opens\n';
      return new Response(stdout,{headers:{'content-type':'text/plain'}});
    }
    const path=url.pathname.replace('/repos/'+repository,'');
    const log=/^\/actions\/jobs\/87\/steps\/([12])\/logs$/.exec(path);
    if (log && state.logsAvailable) return new Response(null,{status:302,headers:{location:
      'https://pipelines.actions.githubusercontent.com/fixture/'+log[1]+'?sig=fixture'}});
    if (path==='/actions/runs/55' && state.stale) return Response.json({...workflow,run_attempt:3});
    if (path==='/actions/runs') return Response.json({workflow_runs:[workflow],total_count:1});
    if (Object.hasOwn(routes,path)) return Response.json(routes[path]);
    if (path==='/pulls') return Response.json([]);
    return new Response('',{status:404});
  };
  const intelligenceProvider=createMockProvider(({sources})=>{
    state.calls++;
    if (state.outage) return {state:'UNAVAILABLE'};
    if (!sources.length) return {state:'FAILED'};
    return {state:'READY',output:{refs:[sources[0]],data:{
      summary:'Fixture evidence interpretation',classification:'unknown',observations:[],
      hypotheses:[{text:'A database startup dependency may be missing.',refs:[sources[0]]}],
      next_checks:['Inspect database start order.'],limitations:[],treatments:[],
    }}};
  });
  const {running=false,...stageOptions}=options;
  const stage=await startStage(part,{fetcher,githubToken:'fixture',intelligenceProvider,...(running?{verifierKey:'v'.repeat(64)}:{}),...stageOptions});
  t.after(()=>stage.close());
  const current=await stage.run('/api/intelligence');
  const {revision,...settings}=current.body.settings;
  const enabledCapabilities=Object.fromEntries(current.body.capabilities.filter(item=>item.group==='execution').map(item=>[item.id,true]));
  const enabled=await stage.run('/api/intelligence',{op:'update_settings',revision,settings:{
    ...settings,enabled:true,consent:true,enabledGroups:{execution:true},enabledCapabilities,
  }});
  if (enabled.status!==200) throw Error(JSON.stringify(enabled));
  const register=await stage.run('/api/task-engine/v1',{op:'register',operation_id:crypto.randomUUID(),
    fields:{title:'Investigate the database startup',objective:'Record the source evidence and check the startup dependency.',
      primary:'backend',profile_id:'backend',criteria:['Database startup is independently checked.']}});
  if (register.status!==201) throw Error(JSON.stringify(register));
  const taskId=register.body.task.id;
  let activeClaim;
  if (running) {
    const admitted=await stage.run('/api/task-engine/v1',{op:'command',task_id:taskId,expected_version:1,
      operation_id:crypto.randomUUID(),action:{type:'admit',executor:'codex'}});
    const worker_id=crypto.randomUUID();
    const pulse=await stage.taskWorker({op:'worker_pulse',worker_id,worker_state:'busy',task_ids:[taskId]});
    const claimed=await stage.taskWorker({op:'claim',operation_id:crypto.randomUUID(),worker_id,task_ids:[taskId]});
    if (admitted.status!==200 || pulse.status!==200 || !claimed.claim) throw Error('Running Task fixture could not be admitted and claimed');
    activeClaim=claimed.claim;
  }
  return {stage,part,state,taskId,activeClaim};
}

export async function prepareFailingRepair(fixture) {
  const {stage,taskId,activeClaim}=fixture;
  const revision='c'.repeat(40);
  const session=crypto.randomUUID();
  const branch='codex/fixture-database';
  const result=await stage.taskWorker({op:'report',task_id:taskId,operation_id:crypto.randomUUID(),
    attempt_id:activeClaim.attempt.id,lease:activeClaim.lease,
    report:{type:'finished',result:'candidate',revision,session_id:session,branch}});
  if (result.status!==200) throw Error(JSON.stringify(result));
  const policy=await stage.run('/api/verifier/v1',{op:'policy',task_id:taskId,mode:'independent',model:'gpt-6.2-sol',
    thinking:'low',expires_at:Date.now()+60_000,max_repairs:1});
  if (policy.status!==200) throw Error(JSON.stringify(policy));
  const receipt=crypto.randomUUID();
  const {claim}=await stage.verifier({op:'claim',receipt});
  if (!claim) throw Error('Verifier claim unavailable');
  const criterion=activeClaim.task.acceptance.criteria[0].id;
  const observed=await stage.verifier({op:'report',id:claim.id,receipt,report:{
    tree:'d'.repeat(40),session_id:crypto.randomUUID(),base:activeClaim.attempt.revision,revision,outcome:'repair-required',
    criteria:[{id:criterion,status:'failed',finding:'Database bootstrap did not open the fixture.',
      repair:'Start the database before opening the fixture.',evidence:[]}],
  }});
  if (observed.status!==200) throw Error(JSON.stringify(observed));
  return {review:observed.review,criterion,session,revision,branch};
}
