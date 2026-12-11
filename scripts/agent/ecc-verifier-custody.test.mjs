import assert from 'node:assert/strict';
import {execFile,execFileSync} from 'node:child_process';
import {mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import test from 'node:test';
import {promisify} from 'node:util';
import {prepareVerifierCustody,verifierCustodyBudget} from './ecc-verifier-custody.mjs';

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
for (const scenario of ['complete','missing','wrong-scope','linked-cache']) {
  test('registered VoyageWright partial store requires full offline closure: '+scenario, async t=>{
    const f=await fixture(t);
    const voyage='Kgray44/treasurehuntSoT', scoped=scenario==='wrong-scope'?repository:voyage;
    const common=join(f.workspace,'.git'), linkedTask='task_00000000-0000-4000-8000-000000000033';
    const linked=join(f.sourceRoot,linkedTask), branch='codex/aads-task-'+linkedTask.slice(5);
    const registryPath=join(f.sourceRoot,'registry.json');
    git(f.workspace,'worktree','add','-b',branch,linked,f.revision);
    const row={path:linked,task:linkedTask,id:'test-voyage-closure',token:'fixture-only-owner',kind:'worktree',state:'ACTIVE',branch};
    await writeFile(registryPath,JSON.stringify({config:{repository:scoped,commonDir:common},records:[row]}));
    await writeFile(join(linked,'.voyagewright-workspace.json'),JSON.stringify(row));
    if(scenario==='missing') {
      const blob=git(f.workspace,'rev-parse',f.revision+':item.txt');
      await rm(join(common,'objects',blob.slice(0,2),blob.slice(2)));
    }
    const packDir=join(common,'objects','pack');
    const pack=(await readdir(packDir)).find(name=>name.endsWith('.pack'));
    assert.ok(pack);
    const marker=join(packDir,pack.replace(/\.pack$/,'.promisor'));
    await writeFile(marker,'', {flag:'wx'});
    if(scenario==='complete') {
      const graphs=join(common,'objects','info','commit-graphs');
      await mkdir(graphs);
      await writeFile(join(graphs,'commit-graph-chain'),'not trusted as Git object evidence');
    }
    if(scenario==='linked-cache') await symlink(f.upstream,join(common,'objects','info','commit-graphs'),'junction');
    git(f.workspace,'config','remote.origin.promisor','true');
    git(f.workspace,'remote','set-url','origin','https://must-not-contact.invalid/never');
    const telemetry=[];
    const run=async(bin,args,options)=>{
      assert.equal(options.env.GIT_NO_LAZY_FETCH,'1');
      assert.ok(args.includes('protocol.allow=never'));
      const cwd=args[args.indexOf('-C')+1];
      assert.ok(cwd.startsWith(f.targetRoot));
      telemetry.push(args.slice(args.indexOf('-C')+2));
      return promisify(execFile)(bin,args,options);
    };
    const options={...f.options,application:scoped===voyage?'voyagewright':'aetherwake',
      repository:scoped,registryPath,claim:{...f.claim,repository:scoped,task_id:linkedTask},run};
    if(scenario!=='complete') {
      await assert.rejects(prepareVerifierCustody(options),scenario==='missing'?/Git|unsafe path/i:scenario==='linked-cache'?/linked Git object/i:/promisor/i);
      assert.ok(!telemetry.some(args=>args[0]==='fetch'));
      assert.deepEqual(await readdir(join(f.targetRoot,options.application)),[]);
    } else {
      const result=await prepareVerifierCustody(options);
      assert.equal(git(result.cwd,'rev-parse','HEAD^{tree}'),f.tree);
      assert.equal(git(result.cwd,'remote'),'');
      assert.ok(!(await readdir(join(result.cwd,'.git','objects','pack'))).some(name=>name.endsWith('.promisor')));
      await assert.rejects(readFile(join(result.cwd,'.git','objects','info','alternates')),{code:'ENOENT'});
      assert.equal(await readFile(marker,'utf8'),'');
      assert.equal(git(f.workspace,'config','remote.origin.promisor'),'true');
      const sealedPacks=join(result.cwd,'.git','objects','pack');
      await writeFile(join(sealedPacks,'unexpected.promisor'),'');
      await assert.rejects(prepareVerifierCustody(options),/independent clean detached checkout/i);

    }
  });
}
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

const nativeExec=promisify(execFile);
const busy=()=>Object.assign(Error('Synthetic Windows busy directory'),{code:'EBUSY'});
test('bounded custody allows the observed large-pack time without using the review reserve', ()=>{
  const now=Date.UTC(2026,11,10,18,0,0);
  const lease=ms=>new Date(now+ms).toISOString();
  assert.equal(verifierCustodyBudget(lease(45*60_000),now),480_000);
  assert.equal(verifierCustodyBudget(lease(5*60_000),now),178_000);
  assert.equal(verifierCustodyBudget(lease(60_000),now),0);
  assert.equal(verifierCustodyBudget('invalid',now),0);
});
test('an interrupted Git fetch and busy cleanup never overwrite or remove the old attempt', async t=>{
  const f=await fixture(t);
  let fetches=0,removals=0;
  const run=async(bin,args,options)=>{
    if(!args.includes('fetch'))return nativeExec(bin,args,options);
    fetches++;
    assert.equal(options.timeout,480_000);
    // Actual Git finishes writing the exact object pack/ref. Simulate loss of
    // its parent completion while a Windows pack helper still owns the trees.
    await nativeExec(bin,args,options);
    throw Object.assign(Error('synthetic timeout/lost completion'),{killed:true});
  };
  const options={...f.options,run,remove:async()=>{removals++;throw busy();}};
  await assert.rejects(prepareVerifierCustody(options),{code:'custody_interrupted',custodyStage:'fetch'});
  const app=join(f.targetRoot,'aetherwake');
  const entries=await readdir(app);
  assert.equal(entries.length,2);
  assert.ok(entries.some(name=>name.startsWith('.transport-')));
  const retained=join(app,entries.find(name=>!name.startsWith('.transport-')));
  assert.equal(JSON.parse(await readFile(join(retained,'interrupted.json'),'utf8')).stage,'fetch');
  assert.equal(git(join(retained,'checkout'),'rev-parse','refs/ecc/candidate'),f.revision);
  await assert.rejects(readFile(join(retained,'seal.json')),{code:'ENOENT'});
  await assert.rejects(prepareVerifierCustody(options),{code:'custody_reconciliation_required'});
  assert.equal(fetches,1);
  assert.equal(removals,0);
});
test('known failure still reports Git stage even if cleanup is busy', async t=>{
  const f=await fixture(t);
  let removals=0;
  const run=(bin,args,options)=>args.includes('fetch')?
    Promise.reject(Object.assign(Error('synthetic Git failure'),{code:128})):nativeExec(bin,args,options);
  await assert.rejects(prepareVerifierCustody({...f.options,run,remove:async()=>{removals++;throw busy();}}),
    {message:'Verifier custody Git validation failed: fetch',custodyStage:'fetch'});
  assert.equal(removals,2);
});
