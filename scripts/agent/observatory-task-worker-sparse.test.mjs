import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { provisionTaskWorkspace } from './observatory-task-worker.mjs';

test('VoyageWright pinned sparse provisioning retains source, defers heavy paths, and remains clean', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'ecc-sparse-'));
  try {
    const origin = join(temp, 'origin'), root = join(temp, 'workspace');
    mkdirSync(origin); mkdirSync(root);
    const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).trim();
    git(origin,'init','-q'); git(origin,'config','user.name','Test'); git(origin,'config','user.email','test@example.invalid');
    git(origin,'config','uploadpack.allowFilter','true');
    mkdirSync(join(origin,'src')); mkdirSync(join(origin,'heavy'));
    writeFileSync(join(origin,'AGENTS.md'),'rules\n');
    writeFileSync(join(origin,'src','good.mjs'),'export default 1;\n');
    writeFileSync(join(origin,'heavy','omitted.txt'),'optional fixtures\n');
    git(origin,'add','.'); git(origin,'commit','-qm','fixture');
    const revision = git(origin,'rev-parse','HEAD');
    const repository = 'Kgray44/treasurehuntSoT';
    const task = { id:'task_12345678-1234-4234-8234-123456789abc', repository };
    const options={root, task, attempt:{revision}, author:{name:'Test',email:'test@example.invalid'},
      repository, cloneOrigin:pathToFileURL(origin).href};
    await assert.rejects(provisionTaskWorkspace({...options, sparseDirectories:['../outside']}), /sparse/i);
    const target = await provisionTaskWorkspace({...options, sparseDirectories:['src']});
    assert.equal(git(target,'rev-parse','HEAD'),revision);
    assert.equal(git(target,'status','--porcelain'),'');
    assert.equal(git(target,'remote','get-url','origin'),'https://github.com/Kgray44/treasurehuntSoT.git');
    assert.equal(readFileSync(join(target,'src','good.mjs'),'utf8').trim(),'export default 1;');
    assert.ok(existsSync(join(target,'AGENTS.md')));
    assert.equal(existsSync(join(target,'heavy','omitted.txt')),false);
    assert.equal(git(target,'config','--get','remote.origin.promisor'),'true');
    assert.equal(await provisionTaskWorkspace({...options, sparseDirectories:['src']}),target);
  } finally { rmSync(temp,{recursive:true,force:true,maxRetries:4}); }
});

test('a timed-out pinned fetch with a retained shallow lock retries from a fresh private checkout', async t => {
  const temp=mkdtempSync(join(tmpdir(),'ecc-fresh-fetch-'));
  t.after(()=>rmSync(temp,{recursive:true,force:true,maxRetries:4}));
  const origin=join(temp,'origin'),root=join(temp,'work');
  mkdirSync(origin);mkdirSync(root);
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git(origin,'init','-q');git(origin,'config','user.name','Test');git(origin,'config','user.email','test@example.invalid');
  writeFileSync(join(origin,'fixture.txt'),'test\n');git(origin,'add','.');git(origin,'commit','-qm','fixture');
  const revision=git(origin,'rev-parse','HEAD'),repository='Kgray44/Aetherwake';
  const task={id:'task_12345678-1234-4234-8234-123456789abc',repository};
  const attempt={id:'attempt_42345678-1234-4234-8234-123456789abc',revision};
  const workspaces=[];
  let poisoned;
  const target=await provisionTaskWorkspace({root, task, attempt, repository, cloneOrigin:pathToFileURL(origin).href,
    author:{name:'Test',email:'test@example.invalid'},
    gitCommand:async (binary,args,options)=>{
      assert.equal(binary,'git');
      if(args[0]==='fetch'){
        const path=join(options.cwd,'.git','shallow.lock');
        workspaces.push(options.cwd);
        if(workspaces.length===1){
          poisoned=options.cwd;
          writeFileSync(path,'incomplete transaction');
          throw Object.assign(Error('deadline'),{killed:true});
        }
        if(existsSync(path))throw Object.assign(Error('incomplete transaction'),{code:128,stderr:'shallow.lock: File exists'});
        assert.notEqual(options.cwd,poisoned);
      }
      return {stdout:git(options.cwd,...args)};
    }});
  assert.equal(workspaces.length,2);
  assert.equal(git(target,'rev-parse','HEAD'),revision);
  assert.equal(git(target,'status','--porcelain'),'');
  assert.equal(git(target,'remote','get-url','origin'),'https://github.com/Kgray44/Aetherwake.git');
  assert.equal(existsSync(poisoned),false);
});


test('private staging supports explicit owner-admitted dispatch without permitting automation or verification bypass', async () => {
  const { checkStagingDispatch } = await import('./observatory-task-worker.mjs');
  const base = { application:'voyagewright', repository:'Kgray44/treasurehuntSoT',
    workerId:'139e5604-31d8-4a91-bca4-1f36b72431dd', appServer:true, author:true };
  const id = 'task_12345678-1234-4234-8234-123456789abc';
  assert.doesNotThrow(() => checkStagingDispatch({ ...base, scope:[id] }));
  assert.throws(() => checkStagingDispatch(base), /explicit/i);
  const admitted = {...base, mode:'owner_admitted'};
  assert.doesNotThrow(() => checkStagingDispatch(admitted));
  for (const rejected of [
    {scope:[id]}, {author:false}, {verification:'test'}, {appServer:false}, {workerId:null},
    {repairEnabled:true}, {ciAutomation:true}, {integrationGit:true}, {repository:'Kgray44/Aetherwake'}
  ]) assert.throws(() => checkStagingDispatch({...admitted,...rejected}), /staged worker/i);
});

test('VoyageWright lifecycle admission plans a fixed, bounded host call and rejects path or repository drift', async () => {
  const { planVoyagewrightLifecycle } = await import('./observatory-task-worker.mjs');
  const id='task_12345678-1234-4234-8234-123456789abc';
  const root=join(tmpdir(),'allowed-root'), registry=join(tmpdir(),'registry.json'), cli=join(tmpdir(),'cli.mjs');
  const task={id,repository:'Kgray44/treasurehuntSoT'};
  const attempt={revision:'1'.repeat(40)};
  const input={root,registry,cli,task,attempt,sparseDirectories:['src'],peakBytes:2*1024**3};
  const plan=planVoyagewrightLifecycle(input);
  assert.equal(plan.workspace,join(root,id));
  assert.equal(plan.branch,'codex/aads-task-'+id.slice(5));
  assert.deepEqual(plan.args,[cli,'create','--state',tmpdir(),'--path',plan.workspace,'--task',id,'--branch',plan.branch,
    '--peak-bytes',String(2*1024**3),'--sparse','src','--generated','node_modules,.next']);
  for (const bad of [{task:{...task,id:'../elsewhere'}},{task:{...task,repository:'Kgray44/Aetherwake'}},
    {peakBytes:13*1024**3},{cli:'relative.mjs'},{attempt:{revision:'main'}}]) {
    assert.throws(() => planVoyagewrightLifecycle({...input,...bad}), /lifecycle/i);
  }
});

test('lifecycle admission serializes checkouts and skips aborted waiting attempts', async () => {
  const { serializeVoyagewrightAdmission } = await import('./observatory-task-worker.mjs');
  const admit = serializeVoyagewrightAdmission();
  const calls = [];
  let release;
  const blocker = new Promise(ready => { release = ready; });
  const cancelled = new AbortController();
  const on = new AbortController().signal;
  const a = admit(on, async () => { calls.push('a:start'); await blocker; calls.push('a:end'); throw Error('rejected admission'); });
  const failed = assert.rejects(a, /rejected admission/);
  const b = admit(cancelled.signal, () => calls.push('b'));
  const aborted = assert.rejects(b, { name: 'AbortError' });
  const c = admit(on, () => calls.push('c'));
  cancelled.abort();
  await aborted;
  assert.deepEqual(calls, ['a:start']);
  release();
  await Promise.all([failed,c]);
  assert.deepEqual(calls, ['a:start','a:end','c']);
});

test('only an exact pre-mutation registry-busy receipt is retried', async () => {
  const { createVoyagewrightCheckout } = await import('./observatory-task-worker.mjs');
  const signal = new AbortController().signal;
  const busy = Object.assign(Error('busy'), { code:1, stderr:'{"operation":"create","error":"REGISTRY_BUSY"}\n' });
  let calls = 0, waits = 0;
  const delays = async () => { waits++; };
  assert.equal(await createVoyagewrightCheckout(async () => {
    if (++calls < 3) throw busy;
    return 'created';
  }, {signal, pause:delays}), 'created');
  assert.deepEqual([calls,waits], [3,2]);
  for (const receipt of ['{"operation":"create","error":"AGGREGATE_LIMIT"}','other REGISTRY_BUSY error','{"operation":"retire","error":"REGISTRY_BUSY"}']) {
    calls = 0;
    await assert.rejects(createVoyagewrightCheckout(async () => {
      calls++; throw Object.assign(Error('stop'), {code:1, stderr:receipt});
    }, {signal,pause:delays}), /stop/);
    assert.equal(calls,1);
  }
});

test('exhausted registry admission is a valid retryable diagnostic without a recovery obligation', async () => {
  const { createVoyagewrightCheckout, checkoutDiagnostic } = await import('./observatory-task-worker.mjs');
  const { validCheckoutDiagnostic } = await import('../../agent-system/observatory/checkout-diagnostic.mjs');
  const busy = Object.assign(Error('busy'), { code:1, stderr:'{"operation":"create","error":"REGISTRY_BUSY"}\n' });
  await assert.rejects(createVoyagewrightCheckout(async () => { throw busy; }, {budgetMs:0}), checkout => {
    const diagnostic = checkoutDiagnostic(checkout, 0);
    assert.equal(validCheckoutDiagnostic(diagnostic), true);
    assert.equal(diagnostic.category, 'git_lock_contention');
    assert.equal(diagnostic.retryable, true);
    assert.equal(diagnostic.recovery_required, false);
    assert.match(checkout.message, /workspace registry remained busy.*No checkout was created/);
    return true;
  });
});

test('claim burst is bounded and a later healthy poll replays the original ID', async () => {
  const { createLocalClaimDispatch } = await import('./observatory-task-worker.mjs');
  const calls = [];
  let ids = 0;
  const dispatch = createLocalClaimDispatch({ makeRequest: () => ({ request: { op:'claim', operation_id:'claim-'+(++ids) }, recoveryKey:'key-'+ids }),
    send:async request=>{
      calls.push(request.operation_id);
      if (calls.length < 4) throw Object.assign(Error('connection lost'), {code:'connector_tool_timeout'});
      return { claim: calls.length===4 ? { attempt:{ id:'exact-attempt' } } : null };
    }, pause:async()=>{}, signal:new AbortController().signal });
  await assert.rejects(dispatch(), /connection lost/);
  assert.deepEqual(calls, ['claim-1','claim-1','claim-1']);
  const resolved = await dispatch();
  assert.equal(resolved.recoveryKey, 'key-1');
  assert.equal(resolved.result.claim.attempt.id, 'exact-attempt');
  assert.equal((await dispatch()).result.claim, null);
  assert.deepEqual(calls, ['claim-1','claim-1','claim-1','claim-1','claim-2']);
});

test('local checkout refresh retries temporary Git errors, never credentials or reserve errors', async () => {
  const { refreshVoyagewrightMain } = await import('./observatory-task-worker.mjs');
  const reset=()=>Object.assign(Error('fetch failed'),{code:128,stderr:'connection reset'});
  let calls=0;
  const observed=[];
  await refreshVoyagewrightMain(async()=>{
    if (++calls<3) throw reset();
  },{pause:async ms=>observed.push(ms)});
  assert.deepEqual([calls,observed],[3,[500,1000]]);
  for (const stderr of ['Authentication failed','No space left on device','not our ref','unrecognized failure']) {
    calls=0;
    await assert.rejects(refreshVoyagewrightMain(async()=>{
      calls++; throw Object.assign(Error('fetch failed'),{code:128,stderr});
    },{pause:async()=>{throw Error('unexpected retry');}}), error=>error.operation==='fetch from configured origin'&&error.tries===1);
    assert.equal(calls,1);
  }
  calls=0;
  await assert.rejects(refreshVoyagewrightMain(async()=>{calls++;throw reset();},{pause:async()=>{}}),
    error=>error.category==='temporary_transport'&&error.tries===3);
  assert.equal(calls,3);
});

test('repeated registry contention has a hard attempt limit even when pauses are immediate', async () => {
  const { createVoyagewrightCheckout } = await import('./observatory-task-worker.mjs');
  const busy = Object.assign(Error('busy'), { code:1, stderr:'{"operation":"create","error":"REGISTRY_BUSY"}' });
  let attempts=0;
  await assert.rejects(createVoyagewrightCheckout(async()=>{
    if (++attempts>20) throw Error('attempt limit exceeded');
    throw busy;
  },{pause:async()=>{}}),/registry remained busy/);
  assert.equal(attempts,20);
});

test('a forbidden claim stops immediately and never retries credentials', async () => {
  const { createLocalClaimDispatch } = await import('./observatory-task-worker.mjs');
  let calls=0;
  const dispatch=createLocalClaimDispatch({makeRequest:()=>({request:{op:'claim'}}),send:async()=>{
    calls++;
    throw Object.assign(Error('forbidden'),{status:403});
  },pause:async()=>{throw Error('unexpected retry');}});
  await assert.rejects(dispatch(), /forbidden/);
  assert.equal(calls,1);
});

test('candidate handoff reports typed storage and the exact Git step without leaking paths', async () => {
  const {verifyCandidateHandoff}=await import('./observatory-task-worker.mjs');
  assert.equal(typeof verifyCandidateHandoff,'function');
  const base='a'.repeat(40), branch='codex/aads-task-example';
  const dirty={branch,revision:base,dirty:true};
  const options={base,branch,hasDeliverables:true,read:async()=>dirty,
    admitStorage:async()=>{},checkpoint:async()=>{}};
  const blocked=await verifyCandidateHandoff({...options,admitStorage:async()=>{
    throw Object.assign(Error('D:/private/scratch secret argument'),{code:'storage_reserve_denied'});
  }});
  assert.deepEqual(blocked.failure,{failure_kind:'storage',
    failure:'Storage reserve denied saving the candidate checkpoint. Checkout edits were retained.'});
  const stage=await verifyCandidateHandoff({...options,checkpoint:async()=>{
    throw Object.assign(Error('D:/private/scratch secret argument'),{candidateStep:'write_tree',exitCode:128});
  }});
  assert.deepEqual(stage.failure,{failure_kind:'git',
    failure:'Git could not write the candidate tree (exit 128). Checkout edits were retained.'});
  const readback=await verifyCandidateHandoff({...options,read:async()=>({branch,revision:base,dirty:false})});
  assert.equal(readback.failure.failure_kind,'verification');
  assert.match(readback.failure.failure,/without a new revision/i);
  const denied=await verifyCandidateHandoff({...options,commandPolicyDenied:true,read:async()=>({branch,revision:base,dirty:false})});
  assert.equal(denied.failure.failure_kind,'provider');
  assert.match(denied.failure.failure,/Windows blocked a Codex command/);
  const preserved=await verifyCandidateHandoff({...options,commandPolicyDenied:true,
    read:async()=>({branch,revision:'b'.repeat(40),dirty:false})});
  assert.equal(preserved.candidate.revision,'b'.repeat(40));
});

test('only a clean pinned continuation renews an expired owned VoyageWright worktree', async () => {
  const { prepareRetainedVoyagewrightCheckout } = await import('./observatory-task-worker.mjs');
  const temp=mkdtempSync(join(tmpdir(),'ecc-retained-lease-'));
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  try {
    const canonical=join(temp,'canonical'), workspace=join(temp,'retained'), registry=join(temp,'registry.json');
    mkdirSync(canonical);
    git(canonical,'init','-q'); git(canonical,'config','user.name','Fixture'); git(canonical,'config','user.email','fixture@example.invalid');
    const repository='Kgray44/treasurehuntSoT';
    git(canonical,'remote','add','origin',`https://github.com/${repository}.git`);
    writeFileSync(join(canonical,'payload'),'fixture\n'); git(canonical,'add','payload'); git(canonical,'commit','-qm','fixture');
    const task={id:'task_12345678-1234-4234-8234-123456789abc',repository};
    const branch='codex/aads-task-'+task.id.slice(5), revision=git(canonical,'rev-parse','HEAD');
    git(canonical,'worktree','add','-qb',branch,workspace);
    const row={id:'exact-lease',token:'owned-fixture',path:workspace,task:task.id,kind:'worktree',branch,head:revision,
      state:'HELD',outcome:'expired',lease:{expiresAt:1},processOwners:[]};
    const save=(record=row)=>writeFileSync(registry,JSON.stringify({config:{repository,commonDir:join(canonical,'.git')},records:[record]}));
    save(); writeFileSync(join(workspace,'.voyagewright-workspace.json'),JSON.stringify(row));
    const attempt={revision,resume_session_id:'retained-session',resume_requires_clean:true};
    let renewals=0;
    const renew=async id=>{assert.equal(id,row.id); renewals++; save({...row,state:'ACTIVE',outcome:null,lease:{expiresAt:Date.now()+3600000}});};
    const input={workspace,registry,task,attempt,branch,renew};
    await assert.rejects(prepareRetainedVoyagewrightCheckout({...input,attempt:{revision}}),/lease|custody/i);
    await assert.rejects(prepareRetainedVoyagewrightCheckout({...input,attempt:{...attempt,revision:'0'.repeat(40)}}));
    save({...row,retirement:{phase:'started'}});
    await assert.rejects(prepareRetainedVoyagewrightCheckout(input));
    save(); writeFileSync(join(workspace,'payload'),'unexpected changes\n');
    await assert.rejects(prepareRetainedVoyagewrightCheckout(input));
    assert.equal(renewals,0);
    git(workspace,'restore','payload');
    await prepareRetainedVoyagewrightCheckout(input);
    await prepareRetainedVoyagewrightCheckout(input);
    assert.equal(renewals,1);
    save({...row,state:'ACTIVE',outcome:null});
    await prepareRetainedVoyagewrightCheckout(input);
    assert.equal(renewals,2);
    save();
    await assert.rejects(prepareRetainedVoyagewrightCheckout({...input,renew:async()=>
      save({...row,token:'unexpected',state:'ACTIVE',outcome:null,lease:{expiresAt:Date.now()+3600000}})}), /did not match/);
    assert.equal(git(workspace,'rev-parse','HEAD'),revision);
  } finally { rmSync(temp,{recursive:true,force:true}); }
});

test('VoyageWright lifecycle stops before reserving a partial Git tree rather than fetching unseen blobs', async () => {
  const { provisionVoyagewrightLifecycle, checkoutDiagnostic } = await import('./observatory-task-worker.mjs');
  const { validCheckoutDiagnostic } = await import('../../agent-system/observatory/checkout-diagnostic.mjs');
  const temp = mkdtempSync(join(tmpdir(), 'ecc-voyage-no-lazy-'));
  try {
    const source=join(temp,'source'), canonical=join(temp,'canonical'), root=join(temp,'tasks');
    mkdirSync(source); mkdirSync(root);
    const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
    git(source,'init','-qb','main'); git(source,'config','user.name','Fixture');
    git(source,'config','user.email','fixture@example.invalid');
    git(source,'config','uploadpack.allowFilter','true');
    mkdirSync(join(source,'excluded'));
    writeFileSync(join(source,'excluded','asset.txt'),'unhydrated payload\n');
    writeFileSync(join(source,'root.txt'),'source metadata only\n');
    git(source,'add','-A'); git(source,'commit','-qm','fixture approved main');
    const revision=git(source,'rev-parse','HEAD');
    git(temp,'clone','--no-checkout','--filter=blob:none',pathToFileURL(source).href,canonical);
    // The root file (in every sparse checkout) is present; only the excluded
    // asset remains unbudgeted. The full-tree lifecycle sizing still needs it.
    assert.equal(git(canonical,'show','HEAD:root.txt'),'source metadata only');
    const before=git(canonical,'count-objects','-v');
    const repository='Kgray44/treasurehuntSoT';
    git(canonical,'remote','set-url','origin','https://github.com/'+repository+'.git');
    const registry=join(temp,'registry.json'), cli=join(temp,'unexpected-create.mjs'), marker=join(temp,'create-ran');
    writeFileSync(registry,JSON.stringify({config:{canonical,repository},records:[]}));
    writeFileSync(cli,"import {writeFileSync} from 'node:fs';writeFileSync("+JSON.stringify(marker)+",'unexpected');process.exitCode=3;");
    const stages=[];
    await assert.rejects(provisionVoyagewrightLifecycle({root,registry,cli,
      task:{id:'task_12345678-1234-4234-8234-123456789abc',repository}, attempt:{revision},
      sparseDirectories:['src'],peakBytes:268435456,signal:new AbortController().signal,
      observe:(name,action)=>{stages.push(name);return action();},
    }), error=>{
      assert.equal(error.category,'incomplete_cache');
      assert.equal(error.retryable,false);
      assert.match(error.message,/without fetch|local blob closure/i);
      assert.equal(validCheckoutDiagnostic(checkoutDiagnostic(error,0)),true);
      return true;
    });
    assert.notEqual(stages.indexOf('checkout_blob_closure'),-1);
    assert.equal(stages.includes('checkout_materialization'),false);
    assert.equal(existsSync(marker),false);
    assert.equal(git(canonical,'count-objects','-v'),before);

    const complete=join(temp,'complete');
    git(temp,'clone','--no-checkout','--no-local',pathToFileURL(source).href,complete);
    git(complete,'remote','set-url','origin','https://github.com/'+repository+'.git');
    const commonDir=join(complete,'.git'), task={id:'task_12345678-1234-4234-8234-123456789abc',repository};
    writeFileSync(registry,JSON.stringify({config:{canonical:complete,commonDir,repository},records:[]}));
    writeFileSync(cli,[
      "import assert from 'node:assert/strict';",
      "import {readFileSync,writeFileSync} from 'node:fs';",
      "import {join} from 'node:path';",
      "import {execFileSync} from 'node:child_process';",
      "const settings=process.argv.slice(2); const opt=k=>settings[settings.indexOf(k)+1];",
      "assert.equal(process.env.GIT_NO_LAZY_FETCH,'1');",
      "assert.equal(process.env.GIT_ALLOW_PROTOCOL??'','');",
      "const registry=join(opt('--state'),'registry.json'); const data=JSON.parse(readFileSync(registry));",
      "const path=opt('--path'); const branch=opt('--branch');",
      "execFileSync('git',['-C',data.config.canonical,'worktree','add','-qb',branch,path,'refs/remotes/origin/main']);",
      "const entry={path,branch,task:opt('--task'),kind:'worktree',state:'ACTIVE',id:'example',token:'fixture-owned'};",
      "data.records.push(entry); writeFileSync(registry,JSON.stringify(data));",
      "writeFileSync(join(path,'.voyagewright-workspace.json'),JSON.stringify(entry));",
    ].join('\n'));
    const completedStages=[];
    const prepared=await provisionVoyagewrightLifecycle({root,registry,cli,task,attempt:{revision},
      sparseDirectories:['src'],peakBytes:268435456,signal:new AbortController().signal,
      observe:(name,action)=>{completedStages.push(name);return action();},
    });
    assert.deepEqual(completedStages,['checkout_blob_closure','checkout_materialization']);
    assert.equal(prepared.workspace,join(root,task.id));
    assert.equal(git(prepared.workspace,'rev-parse','HEAD'),revision);
  } finally { rmSync(temp,{recursive:true,force:true}); }
});
