import assert from 'node:assert/strict';
import {execFile, execFileSync} from 'node:child_process';
import {mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import {join, resolve, relative, isAbsolute, dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {chromium} from 'playwright';
import {runVerifierCycle, executeVerifier} from '../../../scripts/agent/ecc-verifier-worker.mjs';
import {applyMigrations, openPartition} from './sqlite-runtime.mjs';
import {startStage} from './staging-fixture.mjs';
import {proposedTask} from '../intake.mjs';

const runFile = promisify(execFile);
const owner = 'synthetic-staging-owner';
const repository = 'synthetic/observatory';
const verifierKey = 'v'.repeat(64);
const endpoint = '/api/verifier/v1';
const localFixtureTest = "import {test} from 'node:test'; import assert from 'node:assert/strict'; import {readFileSync} from 'node:fs';\ntest('candidate receipt', () => assert.equal(readFileSync(new URL('./receipt.txt',import.meta.url),'utf8').trim(),'ready'));\n";
const timestampFixtureTest = "import {test} from 'node:test'; import assert from 'node:assert/strict';\nimport {ordered} from './ordering.mjs';\ntest('reject backwards movement before conversion to milliseconds',()=>{assert.equal(ordered(1000n,999n),false);assert.equal(ordered(999n,1000n),true);});\n";
const timestampSources={base:'export const ordered = () => true;',broken:'export const ordered = (before, after) => (after - before) / 1000n >= 0n;',
  repaired:'export const ordered = (before, after) => after >= before;'};

async function candidate(t, value, timestampBoundary = false) {
  const root = resolve(tmpdir());
  const cwd = await mkdtemp(join(root,'ecc-verifier-stage-'));
  t.after(async()=>{
    const path = relative(root,cwd);
    if (path && !path.startsWith('..') && !isAbsolute(path)) await rm(cwd,{recursive:true,force:true});
  });
  const git = (...args) => execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,timeout:10000}).trim();
  git('init','-b','main');
  git('config','user.name','Verifier Stage');
  git('config','user.email','stage@invalid.example');
  const sourcePath=timestampBoundary?'ordering.mjs':'receipt.txt';
  await writeFile(join(cwd,sourcePath),(timestampBoundary?timestampSources.base:'base')+'\n');
  await writeFile(join(cwd,'candidate.test.mjs'),timestampBoundary?timestampFixtureTest:localFixtureTest);
  git('add','.');git('commit','-m','Stage base');
  const base=git('rev-parse','HEAD');
  await writeFile(join(cwd,sourcePath),(timestampBoundary?timestampSources.broken:value)+'\n');
  git('add',sourcePath);git('commit','-m','Stage candidate');
  const snapshot=base=>({cwd,base,timestampBoundary,head:git('rev-parse','HEAD'),tree:git('rev-parse','HEAD^{tree}')});
  return {...snapshot(base),async repair() {
    const parent=git('rev-parse','HEAD');
    await writeFile(join(cwd,sourcePath),(timestampBoundary?timestampSources.repaired:'ready')+'\n');
    git('add',sourcePath);git('commit','-m','Repair staged receipt');
    return snapshot(parent);
  }};
}

function insertTask(part, source, title, attempts) {
  const task_id='task_'+crypto.randomUUID(),attempt_id='attempt_'+crypto.randomUUID();
  const objective=source.timestampBoundary?'Reject backwards timestamp movement even below one millisecond.':
    'Verify that the candidate receipt is ready by running the exact checkout candidate.test.mjs.';
  const record=proposedTask({title,objective,primary:'backend',profile_id:'backend',
    criteria:[source.timestampBoundary?objective:'The candidate receipt contains ready and the focused node:test check passes.']},
    source.base,()=>task_id.slice(5),repository);
  record.state='running';
  record.acceptance.criteria[0].id='receipt';
  const engine={state:'verifying',executor:'codex',spec_version:1,event:{operation_id:crypto.randomUUID()},
    attempts:attempts??[{id:attempt_id,state:'verifying',revision:source.base,candidate_revision:source.head,
      session_id:crypto.randomUUID(),spec_version:1,branch:'codex/synthetic',finished_at:new Date().toISOString()}]};
  part.sqlite.prepare('INSERT INTO proposals(owner_id,namespace,task_id,created_at,record,engine,version) VALUES(?,?,?,?,?,?,1)')
    .run(owner,'live',task_id,new Date().toISOString(),JSON.stringify(record),JSON.stringify(engine));
  return {task_id,attempt_id,revision:source.head};
}

async function assetsFromBuild() {
  const dist = new URL('../dist/',import.meta.url);
  const assets={'/':{type:'text/html',content:await readFile(new URL('index.html',dist),'utf8')}};
  for (const file of await readdir(new URL('assets/',dist))) {
    assets['/assets/'+file]={type:file.endsWith('.css')?'text/css':'text/javascript',
      content:await readFile(new URL('assets/'+file,dist),'utf8')};
  }
  return assets;
}

function fixtureExecutor(source, continued = Promise.resolve()) {
  return async ({claim,onEvent}) => {
    assert.equal(claim.revision,source.head);
    assert.equal(claim.base_revision,source.base);
    const git = (...args) => execFileSync('git',args,{cwd:source.cwd,encoding:'utf8',windowsHide:true}).trim();
    assert.equal(git('rev-parse','HEAD'),claim.revision);
    assert.equal(git('rev-parse','HEAD^{tree}'),source.tree);
    await onEvent({kind:'candidate_validated',tree:source.tree});
    await onEvent({kind:'investigation_started'});
    await onEvent({kind:'objective_started',criterion_id:'receipt'});
    await continued;
    const commandId=crypto.randomUUID(),start=Date.now();
    await onEvent({kind:'command_started',command_id:commandId,suite:'node_test'});
    const env={...process.env};
    delete env.NODE_TEST_CONTEXT;
    const exit=await runFile(process.execPath,['--test','candidate.test.mjs'],{cwd:source.cwd,env})
      .then(()=>0,error=>{
        if (error.code!==1) throw error;
        return error.code;
      });
    assert.ok([0,1].includes(exit));
    await onEvent({kind:'command_completed',command_id:commandId,suite:'node_test',exit_code:exit,duration_ms:Date.now()-start});
    await onEvent({kind:'report_prepared'});
    return {base:source.base,revision:source.head,tree:source.tree,session_id:crypto.randomUUID(),
      outcome:exit===0?'passed':'repair-required',criteria:[{id:'receipt',status:exit===0?'passed':'failed',
        finding:source.timestampBoundary?
          (exit===0?'The exact candidate rejected the backward timestamp.':'A backward timestamp below one millisecond was accepted after truncation rounded the duration to zero.') :
          (exit===0?'The candidate receipt check exited successfully.':'The actual receipt differs from the required ready value.'),
        ...(exit===0?{}:{repair:source.timestampBoundary?'Compare the original timestamps before converting units.':
          'Set the fixture receipt to ready and run the receipt test.'}),
        evidence:[{type:'test',path:'candidate.test.mjs',detail:'Independent node:test exit code '+exit}]}]};
  };
}

const newWorker = (stage, source, execute) => {
  let checkpoint;
  return ()=>runVerifierCycle({workerId:crypto.randomUUID(),workerVersion:'stage-fixture',execute,
    transport:async request=>{
      const result=await stage.verifier(request);
      if (result.status!==200) throw Error('Verifier worker error '+result.status+' during '+request.op);
      return result;
    },
    store:{load:async()=>structuredClone(checkpoint),save:async value=>{checkpoint=structuredClone(value);}},
    resolveWorkspace:async()=>({cwd:source.cwd}),
  });
};

async function enqueue(stage, task) {
  const queued = await stage.run(endpoint,{op:'enroll',...task});
  assert.equal(queued.status,200,JSON.stringify(queued.body));
  return queued.body.review;
}

function partition(t, application) {
  const part=openPartition(':memory:');
  t.after(()=>part.sqlite.close());
  applyMigrations(part.sqlite);
  part.sqlite.prepare('INSERT INTO application_partition VALUES(1,?,?,?)').run(application,repository,'engineering');
  return part;
}

test('rendered Verifier dispatches through the persisted queue, workers, live inspection and immutable history', {timeout:75_000}, async t=>{
  const part=partition(t,'voyagewright');
  const [good,bad,assets]=await Promise.all([candidate(t,'ready'),candidate(t,'controlled-failure'),assetsFromBuild()]);
  const stage=await startStage(part,{assets,applicationId:'voyagewright',applicationName:'Voyagewright',verifierKey});
  t.after(()=>stage.close());
  const goodTask=insertTask(part,good,'Fixture receipt validation');
  const badTask=insertTask(part,bad,'Controlled failed receipt');
  const browser=await chromium.launch({headless:true,executablePath:process.env.OBSERVATORY_BROWSER_EXECUTABLE});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:1050},reducedMotion:'reduce',
    extraHTTPHeaders:{authorization:'Bearer '+stage.proof}});
  const pageErrors=[];
  page.on('pageerror',error=>pageErrors.push(error.message));
  page.setDefaultTimeout(12_000);
  await page.goto(stage.origin+'/#verifier');
  await page.getByRole('heading',{name:'The Verifier',exact:true}).waitFor();
  await page.getByRole('button',{name:'Engineering Command Core home',exact:true}).waitFor();
  await page.getByLabel('Repository scope: '+repository).waitFor();
  assert.equal((await stage.run(endpoint+'?view=history')).body.total,0);
  assert.equal((await stage.run(endpoint+'?view=operations')).body.workers.length,0);
  await page.getByRole('button',{name:/new verification/i}).click();
  const modal=page.getByRole('dialog');
  await modal.getByRole('button',{name:/Fixture receipt validation/}).click();
  await modal.getByText(good.head,{exact:true}).waitFor();
  const posted=page.waitForResponse(response=>response.url().endsWith(endpoint)&&response.request().method()==='POST');
  await modal.getByRole('button',{name:'Queue independent review',exact:true}).click();
  const dispatch=await (await posted).json();
  const id=dispatch.review.id;
  assert.equal(dispatch.review.revision,good.head);
  const duplicate=await enqueue(stage,goodTask);
  assert.equal(duplicate.id,id);
  assert.equal((await stage.run(endpoint+'?view=operations')).body.queue[0].id,id);
  assert.equal((await stage.verifier({op:'claim',receipt:crypto.randomUUID()},'x'.repeat(64))).status,403);
  const gate=Promise.withResolvers();
  const worker=newWorker(stage,good,fixtureExecutor(good,gate.promise))();
  t.after(()=>gate.resolve());
  worker.catch(()=>{});
  await page.goto(stage.origin+'/#verifier/run/'+id);
  const detailQuery=()=>stage.run(endpoint+'?run_id='+id);
  try {
    let active;
    const deadline=Date.now()+12_000;
    do {
      active=await detailQuery();
      if (active.body.review?.objectives.running===1) break;
      await delay(80);
    } while (Date.now()<deadline);
    assert.equal(active.body.review.objectives.running,1,JSON.stringify({criteria:active.body.review.criteria,events:active.body.events}));
    assert.equal(active.body.review.tree,good.tree);
    await page.getByText('Fixture receipt validation',{exact:true}).waitFor();
    await page.reload();
    await page.getByText('Fixture receipt validation',{exact:true}).waitFor();
    assert.equal((await detailQuery()).body.review.state,'active');
  } finally {
    gate.resolve();
    await worker.catch(()=>{});
  }
  assert.equal((await worker).review.state,'passed');
  const goodDetail=(await detailQuery()).body;
  assert.equal(goodDetail.review.tests[0].exit_code,0);
  assert.equal(goodDetail.review.criteria[0].status,'passed');
  const badRun=await enqueue(stage,badTask);
  assert.equal((await newWorker(stage,bad,fixtureExecutor(bad))()).review.state,'repair-required');
  await page.goto(stage.origin+'/#verifier/run/'+badRun.id);
  await page.getByText('Controlled failed receipt',{exact:true}).waitFor();
  const failed=(await stage.run(endpoint+'?run_id='+badRun.id)).body;
  assert.equal(failed.review.findings[0].finding,'The actual receipt differs from the required ready value.');
  assert.equal(failed.review.tests[0].exit_code,1);
  assert.equal((await stage.run(endpoint+'?view=dashboard')).body.metrics.pass_rate,0.5);
  const profileScreenshot=process.env.OBSERVATORY_VERIFIER_STAGE_PROFILE_SCREENSHOT;
  if (profileScreenshot) await page.screenshot({path:profileScreenshot,fullPage:true});
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.setViewportSize({width:1440,height:1050});
  await page.goto(stage.origin+'/#verifier');
  await page.getByText('Fixture receipt validation',{exact:true}).waitFor();
  await page.getByText('Controlled failed receipt',{exact:true}).waitFor();
  const screenshot=process.env.OBSERVATORY_VERIFIER_STAGE_DASHBOARD_SCREENSHOT;
  if (screenshot) await page.screenshot({path:screenshot,fullPage:true});
  assert.deepEqual(pageErrors,[]);
});

test('timestamp boundary repair preserves and reuses source-linked engineering knowledge', {timeout:55_000}, async t=>{
  const [source,assets]=await Promise.all([candidate(t,'controlled-failure',true),assetsFromBuild()]);
  const part=partition(t,'aetherwake');
  const stage=await startStage(part,{verifierKey,assets});
  t.after(()=>stage.close());
  const {task_id,attempt_id}=insertTask(part,source,'Automatic repair receipt');
  const policy=await stage.run(endpoint,{op:'policy',task_id,mode:'independent',model:'gpt-6.2-sol',thinking:'low',
    expires_at:Date.now()+60_000,max_repairs:1});
  assert.equal(policy.status,200,JSON.stringify(policy.body));
  const first=await newWorker(stage,source,fixtureExecutor(source))();
  assert.equal(first.review.state,'repair-required');
  const firstId=first.review.id;
  await stage.waitForBackground();
  const memory='/api/engineering-memory/v1';
  const initial=(await stage.run(memory)).body;
  assert.equal(initial.lessons[0].status,'proposed');
  assert.equal(initial.lessons[0].evidence[0].id,firstId);
  assert.equal((await stage.run(memory+'?task_id='+task_id)).body.notes[0].href,'#verifier/run/'+firstId);
  await stage.verifier({op:'claim',receipt:crypto.randomUUID()});
  const repairing=await stage.run('/api/task-engine/v1',{op:'get',task_id});
  assert.equal(repairing.body.lifecycle.stored_state,'queued',JSON.stringify(repairing.body.lifecycle));
  assert.equal(repairing.body.lifecycle.verifier_repairs[0].review_id,firstId);
  assert.equal(repairing.body.lifecycle.resume_attempt_id,attempt_id);
  const acquired=await stage.taskWorker({op:'claim',operation_id:crypto.randomUUID(),task_ids:[task_id],
    conversation_continuation:true,separate_execution_notes:true});
  assert.equal(acquired.status,200,JSON.stringify(acquired));
  const {claim}=acquired;
  assert.equal(claim.attempt.revision,source.head);
  const repaired=await source.repair();
  const submitted=await stage.taskWorker({op:'report',task_id,operation_id:crypto.randomUUID(),attempt_id:claim.attempt.id,
    lease:claim.lease,report:{type:'finished',result:'candidate',revision:repaired.head,
      session_id:claim.attempt.resume_session_id,branch:claim.attempt.branch}});
  assert.equal(submitted.status,200,JSON.stringify(submitted));
  const second=await newWorker(stage,repaired,fixtureExecutor(repaired))();
  assert.equal(second.review.state,'passed');
  await stage.waitForBackground();
  const lesson=(await stage.run(memory+'?id='+initial.lessons[0].id)).body.lesson;
  assert.equal(lesson.status,'corroborated');
  assert.equal(lesson.cause,null);
  assert.equal(lesson.resolution,null);
  assert.equal(lesson.evidence.find(item=>item.kind==='verification').revision,repaired.head);
  assert.notEqual(second.review.id,firstId);
  const old=(await stage.run(endpoint+'?run_id='+firstId)).body;
  const latest=(await stage.run(endpoint+'?run_id='+second.review.id)).body;
  assert.equal(old.review.current,false);
  assert.equal(old.review.outcome,'repair-required');
  assert.equal(old.review.revision,source.head);
  assert.equal(old.review.findings.length,1);
  assert.deepEqual(old.review.findings[0].resolved_by,{run_id:second.review.id,revision:repaired.head});
  assert.equal(latest.review.revision,repaired.head);
  assert.equal(latest.review.trigger,'reverification');
  assert.equal(latest.review.prior_review_id,firstId);
  assert.ok(latest.lineage.some(item=>item.kind==='repair_requested'&&item.run_id===firstId));
  const analytics=(await stage.run(endpoint+'?view=dashboard&task_id='+task_id)).body.metrics;
  assert.equal(analytics.first_pass_rate,0);
  assert.equal(analytics.eventual_pass_rate,1);
  assert.equal(analytics.repair_success_rate,1);
  const next=await stage.run('/api/task-engine/v1',{op:'register',operation_id:crypto.randomUUID(),fields:{
    title:'Timestamp ordering regression coverage',objective:'Test backward sub-millisecond timestamps in the input adapter.',
    primary:'backend',profile_id:'backend',criteria:['The adapter rejects backward timestamps.'],
  }});
  assert.equal(next.status,201,JSON.stringify(next.body));
  const nextId=next.body.task.id;
  assert.equal((await stage.run('/api/task-engine/v1',{op:'command',task_id:nextId,
    expected_version:next.body.version,operation_id:crypto.randomUUID(),action:{type:'admit',executor:'codex'}})).status,200);
  const nextClaim=await stage.taskWorker({op:'claim',operation_id:crypto.randomUUID(),task_ids:[nextId],separate_execution_notes:true});
  assert.match(nextClaim.claim.execution_notes.join('\n'),new RegExp(lesson.id));
  await stage.waitForBackground();
  assert.equal((await stage.run(memory+'?task_id='+nextId)).body.context[0].lesson_ids[0],lesson.id);

  const browser=await chromium.launch({headless:true,executablePath:process.env.OBSERVATORY_BROWSER_EXECUTABLE});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:1050},reducedMotion:'reduce',
    extraHTTPHeaders:{authorization:'Bearer '+stage.proof}});
  page.setDefaultTimeout(10_000);
  await page.goto(stage.origin+'/#tasks/'+task_id);
  await page.getByRole('navigation',{name:'Task sections'}).getByRole('link',{name:'Activity',exact:true}).click();
  const notes=page.locator('#task-development-notes');
  const finding=notes.locator('summary').filter({hasText:'Independent Verifier found a failed requirement'});
  await finding.click().catch(async error=>{
    throw Error((await page.locator('main').innerText()).slice(0,2100),{cause:error});
  });
  await notes.getByText(/truncation rounded the duration to zero/).waitFor();
  const screenshot=process.env.OBSERVATORY_KNOWLEDGE_NOTES_SCREENSHOT;
  if(screenshot)await notes.screenshot({path:screenshot});
  const directMemory=notes.locator('details[open]').getByRole('link',{name:'Open Engineering Memory record'});
  await directMemory.click();
  await page.getByRole('heading',{name:'Original Verifier suggestion'}).waitFor();
  await page.goBack();
  await finding.press('Enter');
  await notes.locator('a[href="#verifier/run/'+firstId+'"]').click();
  await page.waitForURL('**/#verifier/run/'+firstId);
  await page.getByText(/truncation rounded the duration to zero/).filter({visible:true}).first().waitFor();
  await page.goto(stage.origin+'/#memory');
  await page.getByLabel('Search lessons').fill('timestamp');
  await page.getByRole('button',{name:'Search',exact:true}).click();
  await page.getByRole('link',{name:/backward timestamp below one millisecond/}).click();
  await page.getByRole('heading',{name:'Original Verifier suggestion'}).waitFor();
  await page.getByRole('heading',{name:'Supporting evidence'}).waitFor();
  if(process.env.OBSERVATORY_KNOWLEDGE_MEMORY_SCREENSHOT)await page.screenshot({path:process.env.OBSERVATORY_KNOWLEDGE_MEMORY_SCREENSHOT});
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
});

test('native Windows Codex independently checks an exact staged candidate', {
  skip:!process.env.OBSERVATORY_VERIFIER_NATIVE_CODEX,timeout:240_000,
},async t=>{
  const source=await candidate(t,'ready');
  const part=partition(t,'aetherwake');
  const stage=await startStage(part,{verifierKey});
  t.after(()=>stage.close());
  const task=insertTask(part,source,'Native exact candidate receipt');
  const queued=await enqueue(stage,task);
  const git=process.env.OBSERVATORY_VERIFIER_NATIVE_GIT;
  const codex=process.env.OBSERVATORY_VERIFIER_NATIVE_CODEX;
  const execute=options=>executeVerifier({...options,codex,git,timeoutMs:180_000,
    schema:fileURLToPath(new URL('../../../scripts/agent/verifier-answer.schema.json',import.meta.url)),
    ...(process.platform==='win32'?{windowsIsolation:{gitRoot:dirname(dirname(git)),nodeRoot:dirname(process.execPath)}}:{})});
  const outcome=await newWorker(stage,source,execute)();
  assert.equal(outcome.status,'reported',JSON.stringify(outcome));
  assert.equal(outcome.review.state,'passed',JSON.stringify(outcome.review.criteria));
  const saved=await stage.run(endpoint+'?run_id='+queued.id);
  assert.equal(saved.body.review.tree,source.tree);
  assert.equal(saved.body.review.telemetry.source,'codex_exec_json');
  assert.ok(saved.body.events.some(event=>event.kind==='candidate_validated'));
  if (process.env.OBSERVATORY_VERIFIER_NATIVE_EVIDENCE) {
    const {review,events}=saved.body;
    const receipt={
      qualification:'Isolated Windows Codex candidate verification',
      run_id:review.id,revision:review.revision,tree:review.tree,outcome:review.outcome,
      requested_at:review.requested_at,started_at:review.started_at,completed_at:review.completed_at,
      report_digest:review.report_digest,objectives:review.objectives,
      observed_test_receipts:review.tests,
      events:events.map(({sequence,kind,category,recorded_at})=>({sequence,kind,category,recorded_at})),
    };
    await writeFile(process.env.OBSERVATORY_VERIFIER_NATIVE_EVIDENCE,JSON.stringify(receipt,null,2)+'\n');
  }
  console.log('Native verification persisted for '+queued.id+' at '+source.head);
});
