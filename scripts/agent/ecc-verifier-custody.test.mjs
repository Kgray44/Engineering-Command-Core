import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, mkdir, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import test from 'node:test';
import {prepareVerifierCustody} from './ecc-verifier-custody.mjs';

const task='task_00000000-0000-4000-8000-000000000010';
const attempt='attempt_00000000-0000-4000-8000-000000000020';
const repository='Kgray44/Aetherwake';
const branch='codex/aads-task-'+task.slice(5);
const gitBin=process.env.ECC_TEST_GIT ?? (process.platform==='win32'?
  'C:\\Program Files\\Git\\cmd\\git.exe' : '/usr/bin/git');
assert.ok(isAbsolute(gitBin));
const git = (cwd,...args)=>execFileSync(gitBin,['-C',cwd,...args], {
  env:{...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null'},
  windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','pipe'],
}).trim();

async function fixture(t) {
  const scratch=await mkdtemp(join(tmpdir(),'ecc-verifier-custody-'));
  t.after(()=>rm(scratch,{recursive:true,force:true}));
  const upstream=join(scratch,'upstream'), sourceRoot=join(scratch,'worker'), targetRoot=join(scratch,'verifier');
  await Promise.all([upstream,sourceRoot,targetRoot].map(path=>mkdir(path)));
  git(upstream,'init','--initial-branch=main');
  git(upstream,'config','user.name','Test');
  git(upstream,'config','user.email','test@example.invalid');
  await writeFile(join(upstream,'item.txt'),'historical\n');
  git(upstream,'add','item.txt');git(upstream,'commit','-m','historical');
  await writeFile(join(upstream,'item.txt'),'base\n');
  git(upstream,'commit','-am','base changed');
  const base=git(upstream,'rev-parse','HEAD');
  const workspace=join(sourceRoot,task);
  git(sourceRoot,'clone','--depth=1','--no-tags',pathToFileURL(upstream).href,workspace);
  git(workspace,'remote','set-url','origin','https://github.com/'+repository+'.git');
  git(workspace,'switch','-c',branch);
  git(workspace,'config','user.name','Test');
  git(workspace,'config','user.email','test@example.invalid');
  await writeFile(join(workspace,'item.txt'),'exact candidate\n');
  git(workspace,'commit','-am','candidate');
  await writeFile(join(workspace,'untracked-credential-sentinel.txt'),'Do not copy generated workspace files.');
  const revision=git(workspace,'rev-parse','HEAD'), tree=git(workspace,'rev-parse','HEAD^{tree}');
  const claim={repository,task_id:task,attempt_id:attempt,revision,base_revision:base,lease_until:new Date(Date.now()+90_000).toISOString()};
  const options={claim,application:'aetherwake',repository,sourceRoot,targetRoot,gitBin,checkStorage:async()=>true};
  return {claim,options,workspace,sourceRoot,targetRoot,upstream,base,revision,tree};
}

test('automatic custody retains a shallow base, not source metadata, and reuses only a sealed attempt', async t=>{
  const f=await fixture(t);
  const sourceShallow=await readFile(join(f.workspace,'.git','shallow'),'utf8');
  assert.equal(sourceShallow.trim(),f.base);
  const fresh=await prepareVerifierCustody(f.options);
  assert.equal(git(fresh.cwd,'rev-parse','HEAD'),f.revision);
  assert.equal(git(fresh.cwd,'rev-parse','HEAD^{tree}'),f.tree);
  assert.equal(git(fresh.cwd,'branch','--show-current'),'');
  assert.equal(git(fresh.cwd,'merge-base','--is-ancestor',f.base,f.revision),'');
  assert.equal(await readFile(join(fresh.cwd,'item.txt'),'utf8'),'exact candidate\n');
  assert.equal(git(fresh.cwd,'status','--porcelain=v1'),'');
  assert.equal(git(fresh.cwd,'remote'),'');
  assert.equal((await readFile(join(fresh.cwd,'.git','shallow'),'utf8')).trim(),f.base);
  await assert.rejects(readFile(join(fresh.cwd,'.git','objects','info','alternates')),{code:'ENOENT'});
  await assert.rejects(readFile(join(fresh.cwd,'untracked-credential-sentinel.txt')),{code:'ENOENT'});
  assert.equal(await readFile(join(f.workspace,'.git','shallow'),'utf8'),sourceShallow);
  assert.equal((await prepareVerifierCustody(f.options)).cwd,fresh.cwd);
  const other={...f.options,claim:{...f.claim,attempt_id:'attempt_00000000-0000-4000-8000-000000000021'}};
  assert.notEqual((await prepareVerifierCustody(other)).cwd,fresh.cwd);
  await writeFile(join(fresh.cwd,'unexpected.txt'),'tampered');
  await assert.rejects(prepareVerifierCustody(f.options),/seal|clean/i);
});
test('rejects cross-scope input, unrelated base, stale commit, insufficient reserve and unsafe metadata', async t=>{
  const f=await fixture(t);
  await assert.rejects(prepareVerifierCustody({...f.options,claim:{...f.claim,repository:'Another/Repo'}}),/scope/i);
  await assert.rejects(prepareVerifierCustody({...f.options,claim:{...f.claim,task_id:'../escape'}}),/scope/i);
  assert.equal(await prepareVerifierCustody({...f.options,claim:{...f.claim,lease_until:'2000-01-01T00:00:00Z'}}),null);
  assert.equal(await prepareVerifierCustody({...f.options,checkStorage:async()=>false}),null);
  await assert.rejects(prepareVerifierCustody({...f.options,claim:{...f.claim,revision:'f'.repeat(40)}}),/candidate|HEAD/i);
  await assert.rejects(prepareVerifierCustody({...f.options,claim:{...f.claim,base_revision:'e'.repeat(40)}}),/base|git/i);
  await assert.rejects(prepareVerifierCustody({...f.options,claim:{...f.claim,tree:'e'.repeat(40)}}),/tree mismatch/i);
  await writeFile(join(f.workspace,'.git','objects','info','alternates'),join(f.upstream,'.git','objects')+'\n');
  await assert.rejects(prepareVerifierCustody(f.options),/alternate/i);
});
test('rejects redirecting source or target directories via filesystem links', async t=>{
  const f=await fixture(t);
  const path=join(f.targetRoot,'aetherwake');
  await symlink(f.sourceRoot,path,'junction');
  await assert.rejects(prepareVerifierCustody(f.options),/path|director|symbolic/i);
  const missing='task_00000000-0000-4000-8000-000000000050';
  await symlink(f.workspace,join(f.sourceRoot,missing),'junction');
  await assert.rejects(prepareVerifierCustody({...f.options,claim:{...f.claim,task_id:missing}}),/path|director|symbolic/i);
});


test('linked source requires the exact active lifecycle marker, branch and trusted common store', async t=>{
  const f=await fixture(t);
  const common=join(f.workspace,'.git');
  const linkedTask='task_00000000-0000-4000-8000-000000000030';
  const linkedBranch='codex/aads-task-'+linkedTask.slice(5);
  const linked=join(f.sourceRoot,linkedTask);
  git(f.workspace,'worktree','add','-b',linkedBranch,linked,f.revision);
  const registryPath=join(f.sourceRoot,'registry.json');
  const markerPath=join(linked,'.voyagewright-workspace.json');
  const record={path:linked,task:linkedTask,id:'test-only-attestation',token:'fixture-only-owner',kind:'worktree',
    state:'ACTIVE',branch:linkedBranch};
  await writeFile(registryPath,JSON.stringify({config:{repository,commonDir:common},records:[record]}));
  await writeFile(markerPath,JSON.stringify({...record,token:'incorrect-marker'}));
  const linkedOptions={...f.options,registryPath,claim:{...f.claim,task_id:linkedTask}};
  await assert.rejects(prepareVerifierCustody(linkedOptions),/custody mismatch/i);
  await writeFile(markerPath,JSON.stringify(record));
  const result=await prepareVerifierCustody(linkedOptions);
  assert.equal(git(result.cwd,'rev-parse','HEAD'),f.revision);
  assert.equal(git(result.cwd,'rev-parse','HEAD^{tree}'),f.tree);
  await assert.rejects(readFile(join(result.cwd,'.voyagewright-workspace.json')),{code:'ENOENT'});
});
test('rejects committed gitlinks, leaves no partial snapshot, and ignores ambient Git routing', async t=>{
  const f=await fixture(t);
  git(f.workspace,'update-index','--add','--cacheinfo','160000,'+f.base+',linked-component');
  git(f.workspace,'commit','-m','record gitlink');
  const badRevision=git(f.workspace,'rev-parse','HEAD');
  await assert.rejects(prepareVerifierCustody({...f.options,claim:{...f.claim,revision:badRevision}}),/submodule/i);
  git(f.workspace,'reset','--hard',f.revision);
  const old=process.env.GIT_CONFIG_COUNT;
  process.env.GIT_CONFIG_COUNT='999x'; // Would make any inherited Git invocation fail.
  try {
    const result=await prepareVerifierCustody(f.options);
    assert.equal(await readFile(join(result.cwd,'item.txt'),'utf8'),'exact candidate\n');
  } finally { if(old===undefined)delete process.env.GIT_CONFIG_COUNT; else process.env.GIT_CONFIG_COUNT=old; }
});
