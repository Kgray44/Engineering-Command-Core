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
