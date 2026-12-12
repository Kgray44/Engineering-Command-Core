import {crc32,deflateSync} from 'node:zlib';

export const owner='synthetic-staging-owner';
export const repository='synthetic/observatory';
export const applicationId='voyagewright';
export const namespace='live';
export const scope={owner,repository,applicationId,namespace};
export const taskId='task_20100000-0000-4000-8000-000000000001';
export const beforeId='20100000-0000-4000-8000-000000000002';
export const runId='20100000-0000-4000-8000-000000000003';
export const attemptId='attempt_20100000-0000-4000-8000-000000000004';
export const previousAttempt='attempt_20100000-0000-4000-8000-000000000005';
export const revision='9'.repeat(40);
export const priorRevision='8'.repeat(40);
export const digest='5'.repeat(64);
export const priorDigest='6'.repeat(64);
export const capturedAt=new Date(Date.now()-10_000).toISOString();
const earlier=new Date(Date.now()-60_000).toISOString();
const base='7'.repeat(40);
const tree='b'.repeat(40);

function chunk(key,bytes) {
  const result=Buffer.alloc(12+bytes.length);
  result.writeUInt32BE(bytes.length);
  result.write(key,4);
  bytes.copy(result,8);
  result.writeUInt32BE(crc32(result.subarray(4,-4)),result.length-4);
  return result;
}
export function testPng() {
  const ihdr=Buffer.alloc(13);
  ihdr.writeUInt32BE(1,0);
  ihdr.writeUInt32BE(1,4);
  ihdr[8]=8; ihdr[9]=2;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),
    chunk('IDAT',deflateSync(Buffer.from([0,24,95,175]))),chunk('IEND',Buffer.alloc(0))]);
}

export function attachment({prior=false,encoded=testPng().toString('base64'),width=1,height=1,synthetic=false}={}) {
  return {op:'attach',revision:prior?priorRevision:revision,report:prior?priorDigest:digest,
    artifactPath:'evidence/capture.png',approvedForStorage:true,encoded,metadata:{
      route:'/workspace',profile:'desktop',theme:'dark',state:'empty results',scale:1,width,height,capturedAt,
      synthetic,acceptedBaseline:prior,
    }};
}

export function seedVerifierIntelligence(part) {
  const criteria=[{id:'mobile',description:'The filter controls fit the main workspace at the approved viewport.'},
    {id:'empty',description:'The empty results prompt remains visible when no rows are available.'}];
  const record={schema_version:1,record_type:'task',id:taskId,repository,revision:base,created_at:earlier,
    classification:{primary:'feature',secondary:[]},artifacts:[],title:'Workspace filter and empty state',objective:'Keep the filter and empty state readable.',
    state:'running',owner_acceptance:'not_reviewed',acceptance:{profile_id:'synthetic-visual',criteria},prerequisites:{task_ids:[],capabilities:[]}};
  const engine={state:'verifying',executor:'codex',spec_version:1,event:{operation_id:crypto.randomUUID()},
    attempts:[{id:previousAttempt,state:'verified',revision:base,candidate_revision:priorRevision},
      {id:attemptId,state:'verifying',revision:priorRevision,candidate_revision:revision,changed_paths:['src/workspace.jsx']}],
    verifier_repairs:[{review_id:beforeId,revision:priorRevision}]};
  part.sqlite.prepare('INSERT INTO application_partition VALUES(1,?,?,?)').run(applicationId,repository,'engineering');
  part.sqlite.prepare('INSERT INTO proposals(owner_id,namespace,task_id,created_at,record,engine,version) VALUES(?,?,?,?,?,?,2)')
    .run(owner,namespace,taskId,earlier,JSON.stringify(record),JSON.stringify(engine));
  const insert=part.sqlite.prepare(`INSERT INTO verifier_reviews
    (owner_id,namespace,repository,id,task_id,task_version,attempt_id,revision,state,
      snapshot,report,report_digest,requested_at,completed_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const prior of [true,false]) {
    const observedAt=Date.parse(earlier)+(prior?0:2000);
    const candidate=prior?priorRevision:revision;
    const outcome=prior?'passed':'repair-required';
    const snapshot={title:record.title,objective:record.objective,criteria,revision:candidate,base_revision:base,
      candidate_ready_at:observedAt,spec_version:1,previous_review_id:prior?null:beforeId};
    const proof={type:'artifact',path:'evidence/capture.png',detail:'Synthetic viewport screenshot'};
    const report={tree,outcome,criteria:[
      {id:'mobile',status:prior?'passed':'failed',finding:prior?'Filter fit the capture.':'The filter action clips at the right edge.',
        repair:prior?null:'Run the actual viewport check after adjusting the filter layout.',
        evidence:[proof,...(prior?[]:[{type:'artifact',path:'evidence/design.png',detail:'Synthetic design reference'}])],severity:prior?null:'high',category:prior?null:'regression'},
      {id:'empty',status:'passed',finding:'The prompt was visible.',evidence:[proof]},
    ],nonblocking_findings:prior?[]:[{id:'alignment',criterion_id:'mobile',severity:'low',category:'incorrect-behavior',
      summary:'Filter actions have inconsistent alignment.',evidence:[proof]}]};
    insert.run(owner,namespace,repository,prior?beforeId:runId,taskId,prior?1:2,prior?previousAttempt:attemptId,candidate,
      outcome,JSON.stringify(snapshot),JSON.stringify(report),prior?priorDigest:digest,observedAt,observedAt+500,observedAt+500);
  }
  const integrationId='20100000-0000-4000-8000-000000000006';
  const run={id:integrationId,repository,head_sha:revision,pr_number:71,state:'checking',
    evidence:{observed_head:revision,workflows:[{run_id:91,head_sha:revision,attempt:1,name:'Candidate checks',status:'completed',conclusion:'failure'}]}};
  part.sqlite.prepare(`INSERT INTO integration_runs
    (owner_id,namespace,id,task_id,task_attempt_id,head_sha,pr_number,state,version,updated_at,record,event)
    VALUES(?,?,?,?,?,?,?,? ,1,?,?,?)`).run(owner,namespace,integrationId,taskId,attemptId,revision,71,'checking',
      earlier,JSON.stringify(run),JSON.stringify({operation_id:integrationId}));
  return ()=>part.sqlite.prepare(`SELECT (SELECT group_concat(report) FROM verifier_reviews) AS reviews,
    (SELECT engine FROM proposals WHERE task_id=?) AS engine,
    (SELECT record FROM integration_runs WHERE task_id=?) AS delivery`).get(taskId,taskId);
}

export function seedSamePullLanded(part) {
  const snapshot = seedVerifierIntelligence(part);
  const integration = part.sqlite.prepare('SELECT id,record FROM integration_runs WHERE task_id=?').get(taskId);
  const run = JSON.parse(integration.record);
  const landed = 'c'.repeat(40);
  const lane = 77;
  const branch = 'aads/repair-pr/'+run.id;
  const repair = attemptId.slice(8);
  const review = part.sqlite.prepare('SELECT report FROM verifier_reviews WHERE id=?').get(runId);
  const report = JSON.parse(review.report);
  report.outcome='passed';
  report.criteria=report.criteria.map(item=>({...item,status:'passed',finding:'Synthetic repair independently checked.'}));
  part.sqlite.prepare("UPDATE verifier_reviews SET state='passed',report=? WHERE id=?").run(JSON.stringify(report),runId);

  const currentCheck={run_id:92,head_sha:revision,attempt:1,name:'Repaired candidate check',status:'completed',conclusion:'success'};
  const record = {...run,target:'main',state:'merged',published_branch:branch,
    task:{id:taskId,attempt_id:previousAttempt,head_sha:priorRevision,tree_sha:'d'.repeat(40)},
    reviewed_source:{id:taskId,attempt_id:attemptId,head_sha:revision,parent_sha:priorRevision,tree_sha:tree,review_id:runId,repair_id:repair},
    same_pull_lane:{ruleset_id:lane},
    same_pull_advance:{status:'observed',task_id:taskId,attempt_id:attemptId,review_id:runId,repair_id:repair,prior:priorRevision,
      base,candidate:revision,tree,pr_number:71,lane_ruleset_id:lane,branch},
    merge_attempt:{head_sha:revision,base_sha:base,checks:[{context:'verification',app:15368}]},
    workflow_history:[{...currentCheck,run_id:90,head_sha:priorRevision,name:'Earlier candidate check',conclusion:'failure'},
      currentCheck,{...currentCheck,run_id:94,same_repository:false,name:'Other repository check'}],
    evidence:{state:'merged',merged_sha:landed,observed_head:revision,
      workflows:[{...currentCheck,status:'queued',conclusion:null}]},
    landed_ci:{state:'passed',head:landed,tree,runs:[93]},
  };
  const saveRun = (value, first=false) => part.sqlite.prepare(`UPDATE integration_runs SET record=?,task_attempt_id=?,state='merged',
    version=version+1,event=? WHERE id=?`).run(JSON.stringify(value),previousAttempt,JSON.stringify({operation_id:crypto.randomUUID(),
    kind:first?'landed_ci_observed':'fixture_edit',at:capturedAt,head_sha:revision,pr_number:71}),run.id);
  saveRun(record,true);
  return {record,saveRun,snapshot,landed};
}
