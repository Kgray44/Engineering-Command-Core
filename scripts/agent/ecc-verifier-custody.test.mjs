import assert from 'node:assert/strict';
import {execFile,execFileSync} from 'node:child_process';
import {mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,isAbsolute, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import test from 'node:test';
import {promisify} from 'node:util';
import {readNativeDeliveryInventory} from './ecc-delivery-native-inventory.mjs';
import {qualifyNativeInitialInventory} from '../../agent-system/observatory/sites/initial-publication-scope.mjs';
import {transferReviewedCandidate} from './integration-transfer.mjs';
import {applyMigrations,openPartition} from '../../agent-system/observatory/sites/sqlite-runtime.mjs';
import {integrationOperation} from '../../agent-system/observatory/sites/integration-runs.mjs';
import {taskOperation} from '../../agent-system/observatory/sites/task-engine.mjs';
import {verifierOperation} from '../../agent-system/observatory/sites/verifier.mjs';
import {readVerifierDeliveryObjects,prepareVerifierCustody,verifierCustodyBudget} from './ecc-verifier-custody.mjs';
import {confirmVerifierCustody} from './ecc-verifier-worker.mjs';
import {advanceReviewedPullHead} from './same-pull-advance.mjs';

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
  await mkdir(join(upstream,'src'));
  await writeFile(join(upstream,'src/item.txt'),'historical\n');
  git(upstream,'add','src/item.txt');git(upstream,'commit','-m','historical');
  await writeFile(join(upstream,'src/item.txt'),'base\n');
  git(upstream,'commit','-am','base changed');
  const base=git(upstream,'rev-parse','HEAD');
  const workspace=join(sourceRoot,task);
  git(sourceRoot,'clone','--depth=1','--no-tags',pathToFileURL(upstream).href,workspace);
  git(workspace,'remote','set-url','origin','https://github.com/'+repository+'.git');
  git(workspace,'switch','-c',branch);
  git(workspace,'config','user.name','Test');
  git(workspace,'config','user.email','test@example.invalid');
  await writeFile(join(workspace,'src/item.txt'),'exact candidate\n');
  git(workspace,'commit','-am','candidate');
  await writeFile(join(workspace,'untracked-credential-sentinel.txt'),'Do not copy generated workspace files.');
  const revision=git(workspace,'rev-parse','HEAD'), tree=git(workspace,'rev-parse','HEAD^{tree}');
  const claim={repository,task_id:task,attempt_id:attempt,revision,base_revision:base,lease_until:new Date(Date.now()+45*60_000).toISOString()};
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
  assert.equal(await readFile(join(fresh.cwd,'src/item.txt'),'utf8'),'exact candidate\n');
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
for (const scenario of ['complete','large','large-short-lease','missing','wrong-scope','linked-cache']) {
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
      const blob=git(f.workspace,'rev-parse',f.revision+':src/item.txt');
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
      const step=args.slice(args.indexOf('-C')+2);
      telemetry.push({step,timeout:options.timeout});
      const result=await promisify(execFile)(bin,args,options);
      if(scenario.startsWith('large')&&step[0]==='ls-tree'){
        // Exercise measured large-closure routing while retaining a tiny real Git fixture.
        result.stdout=result.stdout.replace(/(blob [a-f0-9]{40}\s+)\d+\t/g,(_match,prefix)=>prefix+'10737418240\t');
      }
      return result;
    };
    const options={...f.options,application:scoped===voyage?'voyagewright':'aetherwake',
      repository:scoped,registryPath,claim:{...f.claim,repository:scoped,task_id:linkedTask,
        ...(scenario==='large-short-lease'?{lease_until:new Date(Date.now()+19*60_000).toISOString()}:{})},run};
    if(scenario==='large-short-lease'){
      assert.equal(await prepareVerifierCustody(options),null);
      assert.ok(!telemetry.some(({step})=>step[0]==='fetch'));
      assert.deepEqual(await readdir(join(f.targetRoot,options.application)),[]);
      return;
    }
    if(scenario!=='complete'&&scenario!=='large') {
      await assert.rejects(prepareVerifierCustody(options),scenario==='missing'?/Git|unsafe path/i:scenario==='linked-cache'?/linked Git object/i:/promisor/i);
      assert.ok(!telemetry.some(({step})=>step[0]==='fetch'));
      assert.deepEqual(await readdir(join(f.targetRoot,options.application)),[]);
    } else {
      const result=await prepareVerifierCustody(options);
      assert.equal(git(result.cwd,'rev-parse','HEAD^{tree}'),f.tree);
      assert.equal(telemetry.find(({step})=>step[0]==='fetch').timeout,(scenario==='large'?24:8)*60_000);
      if(scenario==='large')return;
      assert.equal(git(result.cwd,'remote'),'');
      assert.ok(!(await readdir(join(result.cwd,'.git','objects','pack'))).some(name=>name.endsWith('.promisor')));
      await assert.rejects(readFile(join(result.cwd,'.git','objects','info','alternates')),{code:'ENOENT'});
      assert.equal(await readFile(marker,'utf8'),'');
      assert.equal(git(f.workspace,'config','remote.origin.promisor'),'true');
      const delivery={targetRoot:f.targetRoot,application:'voyagewright',repository:voyage,
        claim:{...options.claim,tree:f.tree}};
      const objects=join(result.cwd,'.git','objects');
      assert.deepEqual(await readVerifierDeliveryObjects(delivery),{objectDir:objects,shallowBase:f.base});
      await qualifyReadOnlyNative(t,{f,options,result,linkedTask});
      const attest={claim:{...options.claim,purpose:'custody'},cwd:result.cwd,git:gitBin,custodyTree:result.tree};
      assert.deepEqual(await confirmVerifierCustody(attest),{
        kind:'custody_sealed',base:f.base,revision:f.revision,tree:f.tree,
      });
      await assert.rejects(confirmVerifierCustody({...attest,custodyTree:'a'.repeat(40)}),/tree changed/i);
      for(const [key,value] of Object.entries({tree:'a'.repeat(40),base_revision:'b'.repeat(40),
        revision:'c'.repeat(40),attempt_id:'attempt_00000000-0000-4000-8000-000000000021'})) {
        await assert.rejects(readVerifierDeliveryObjects({...delivery,claim:{...delivery.claim,[key]:value}}));
      }
      await assert.rejects(readVerifierDeliveryObjects({...delivery,application:'aetherwake'}));
      // Delivery never needs the verified worktree or runs its Git configuration.
      await writeFile(join(result.cwd,'src/item.txt'),'not the committed object');
      assert.deepEqual(await readVerifierDeliveryObjects(delivery),{objectDir:objects,shallowBase:f.base});
      await writeFile(join(result.cwd,'src/item.txt'),'exact candidate\n');
      const id='00000000-0000-4000-8000-000000000050';
      const deliveryScratch=join(f.targetRoot,'delivery');
      await mkdir(deliveryScratch);
      const bare=join(f.targetRoot,'local-remote.git');
      git(f.targetRoot,'clone','--bare',pathToFileURL(f.upstream).href,bare);
      const expectedURL='https://github.com/'+voyage+'.git';
      const fakeCredential='github_pat_'+'x'.repeat(30);
      const view={id:linkedTask,head_sha:f.revision,parent_sha:f.base,tree_sha:f.tree,branch};
      const job={integration_id:id,branch:'aads/integration/'+id,task:{...view,authorization:'scoped_independent_verifier',attempt_id:attempt}};
      let writes=0;
      const deliver=opts=>transferReviewedCandidate({
        job,workspace:linked,scratchRoot:deliveryScratch,token:fakeCredential,gitBin,
        application:'voyagewright',repository:voyage,verifierCustodyRoot:f.targetRoot,
        authorize:async (tree,boundary)=>tree===f.tree&&boundary===f.base,
        run:async(bin,args,options)=>{
          // Real object negotiation and ref update against a disposable bare Git repository.
          if(args.includes('push')||args.includes('ls-remote')) {
            if(args.includes('push')) writes++;
            assert.ok(!args.some(value=>value.includes(fakeCredential)||value==='--force'));
            args=args.map(value=>value===expectedURL?pathToFileURL(bare).href:value);
            args.splice(0,0,'-c','protocol.file.allow=always');
          }
          assert.ok(!args.some(value=>value===linked||value===result.cwd));
          return promisify(execFile)(bin,args,options);
        },...opts,
      });
      assert.deepEqual(await deliver({authorize:async()=>false}),{status:'failed'});
      assert.equal(writes,0);
      assert.deepEqual(await deliver({job:{...job,initial_scope:['src/other.txt']},
        authorize:async()=>assert.fail('out-of-scope inventory cannot request delivery authorization')}),{status:'failed'});
      assert.equal(writes,0);
      assert.deepEqual(await deliver({job:{...job,initial_scope:['src/item.txt']},authorize:async (tree,boundary,paths)=>{
        assert.deepEqual(paths,['src/item.txt']);
        return tree===f.tree&&boundary===f.base;
      }}),{status:'submitted',tree_sha:f.tree});
      assert.equal(git(bare,'rev-parse','refs/heads/'+job.branch),f.revision);
      const repairID='00000000-0000-4000-8000-000000000060';
      const proof={task_id:linkedTask,candidate_sha:f.revision,head_sha:f.base,tree_sha:f.tree,
        retained_branch:branch,attempt_id:attempt};
      const repair={...job,kind:'repair_proof',ref_id:repairID,branch:'aads/integration/'+repairID,
        task:view,proof,repair_paths:['src/item.txt']};
      assert.deepEqual(await deliver({job:{...repair,proof:{...proof,attempt_id:undefined}}}),{status:'failed'});
      assert.deepEqual(await deliver({job:repair}),{status:'submitted',tree_sha:f.tree});
      assert.equal(git(bare,'rev-parse','refs/heads/'+repair.branch),f.revision);
      const activeBranch='aads/repair-pr/'+id;
      git(bare,'update-ref','refs/heads/'+activeBranch,f.base);
      assert.deepEqual(await deliver({
        job:{...repair,kind:'repair_advance',advance:{branch:activeBranch,previous_head:f.base,tree_sha:f.tree,pr_number:12}},
        authorizeAdvance:async(tree,base,accepted)=>tree===f.tree&&base===f.base&&accepted.pr_number===12,
      }),{status:'submitted',tree_sha:f.tree});
      assert.equal(git(bare,'rev-parse','refs/heads/'+activeBranch),f.revision);
      assert.equal(writes,3);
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
    assert.equal(await readFile(join(result.cwd,'src/item.txt'),'utf8'),'exact candidate\n');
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
  assert.equal(verifierCustodyBudget(lease(45*60_000),now,{largeVoyage:true}),24*60_000);
  assert.equal(verifierCustodyBudget(lease(30*60_000),now,{largeVoyage:true}),598_000);
  assert.equal(verifierCustodyBudget(lease(20*60_000),now,{largeVoyage:true}),0);
  assert.equal(verifierCustodyBudget('invalid',now,{largeVoyage:true}),0);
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

test('native repair custody retains original Task tree while delivery keeps the immediate parent anchor', async t=>{
  const f=await fixture(t);
  const voyage='Kgray44/treasurehuntSoT';
  git(f.workspace,'remote','set-url','origin','https://github.com/'+voyage+'.git');
  await writeFile(join(f.workspace,'src/item.txt'),'repaired candidate');
  git(f.workspace,'commit','-am','repair native CI');
  const revision=git(f.workspace,'rev-parse','HEAD'), tree=git(f.workspace,'rev-parse','HEAD^{tree}');
  const claim={...f.claim,repository:voyage,revision,base_revision:f.revision,task_base_revision:f.base,
    ci_source_repair:{base_sha:f.base,revision:f.revision}};
  const options={...f.options,application:'voyagewright',repository:voyage,claim};
  const proof=await prepareVerifierCustody(options);
  assert.equal(git(proof.cwd,'cat-file','-t',f.base+'^{tree}'),'tree');
  assert.equal(git(proof.cwd,'show',f.base+':src/item.txt'),'base');
  assert.equal(git(proof.cwd,'merge-base','--is-ancestor',f.base,f.revision),'');
  assert.equal((await readFile(join(proof.cwd,'.git','shallow'),'utf8')).trim(),f.base);
  assert.equal((await prepareVerifierCustody(options)).cwd,proof.cwd);
  const deliveryClaim={repository:voyage,task_id:task,attempt_id:attempt,revision,base_revision:f.revision,tree};
  assert.deepEqual(await readVerifierDeliveryObjects({...options,claim:deliveryClaim}),
    {objectDir:join(proof.cwd,'.git','objects'),shallowBase:f.revision});
  await assert.rejects(prepareVerifierCustody({...options,claim:{...claim,task_base_revision:f.revision}}),/seal|history/i);
  await writeFile(join(proof.cwd,'.git','shallow'),f.revision);
  await assert.rejects(readVerifierDeliveryObjects({...options,claim:deliveryClaim}),/independent exact Git objects/i);
});

test('native repair rejects missing original objects and off-lineage failed Git heads', async t=>{
  const f=await fixture(t);
  await writeFile(join(f.workspace,'src/item.txt'),'repaired');
  git(f.workspace,'commit','-am','repair');
  const revision=git(f.workspace,'rev-parse','HEAD');
  const claim={...f.claim,revision,base_revision:f.revision,task_base_revision:f.base,
    ci_source_repair:{base_sha:f.base,revision:f.revision}};
  await assert.rejects(prepareVerifierCustody({...f.options,claim:{...claim,task_base_revision:'e'.repeat(40)}}),/ancestry|Git/i);
  // The source has the new candidate, but that candidate cannot attest its own prior CI failure.
  await assert.rejects(prepareVerifierCustody({...f.options,claim:{...claim,ci_source_repair:{base_sha:f.base,revision}}}),/ancestry|Git/i);
});

test('a native CI repair reaches independent review with the task and patch baselines actually readable',async t=>{
  const f=await fixture(t);
  const {sqlite,DB:db}=openPartition(':memory:');
  t.after(()=>sqlite.close());
  applyMigrations(sqlite);
  const owner='repair-contract',namespace='live',now=Date.now(),session_id=crypto.randomUUID();
  const scope={db,owner,namespace,repository,projectAware:true,validate:()=>true,revision:async()=>f.base,now};
  const execute=(access,body,deliveryRepair)=>taskOperation({...scope,access,body,...(deliveryRepair?{deliveryRepair}:{})});
  const initial={id:task,repository,revision:f.base,title:'Contract regression',objective:'Keep the original Git tree',
    owner_acceptance:'not_reviewed',acceptance:{criteria:[{id:'proof',description:'Preserve baseline'}]},
    prerequisites:{task_ids:[],capabilities:[]}};
  const engine={executor:'codex',state:'verifying',spec_version:1,attempts:[{id:attempt,executor:'codex',state:'verifying',
    revision:f.base,candidate_revision:f.revision,branch,session_id,spec_version:1,finished_at:new Date(now-1000).toISOString()}],
    event:{operation_id:crypto.randomUUID()}};
  sqlite.prepare('INSERT INTO proposals (owner_id,namespace,task_id,created_at,record,engine,version) VALUES (?,?,?,?,?,?,1)')
    .run(owner,namespace,task,new Date(now).toISOString(),JSON.stringify(initial),JSON.stringify(engine));
  const integration_id=crypto.randomUUID(),pr_number=9;
  sqlite.prepare("INSERT INTO integration_runs (owner_id,namespace,id,task_id,task_attempt_id,head_sha,pr_number,state,version,updated_at,record,event) VALUES (?,?,?,?,?,?,?,'blocked',1,?,?,?)")
    .run(owner,namespace,integration_id,task,attempt,f.revision,pr_number,new Date(now).toISOString(),'{}',JSON.stringify({operation_id:crypto.randomUUID()}));
  const jobs=[{run_id:80,workflow_id:81,run_attempt:1,job_id:82}];
  const ci={integration_id,integration_version:1,pr_number,base_sha:f.base,paths:['src/item.txt'],jobs,recheck:async()=>true};
  const request={op:'command',operation_id:crypto.randomUUID(),task_id:task,expected_version:1,
    action:{type:'continue_candidate',attempt_id:attempt,revision:f.revision}};
  const queued=await execute('delivery_ci',request,ci);
  assert.equal(queued.status,200,JSON.stringify(queued.body));
  const run=await execute('worker',{op:'claim',operation_id:crypto.randomUUID(),task_ids:[task],conversation_continuation:true});
  assert.equal(run.status,200);
  assert.ok(run.body.claim);
  const {attempt:{id:attempt_id},lease}=run.body.claim;
  await writeFile(join(f.workspace,'src/item.txt'),'repaired candidate');
  git(f.workspace,'commit','-am','repair');
  const repaired=git(f.workspace,'rev-parse','HEAD');
  const finished=await execute('worker',{op:'report',operation_id:crypto.randomUUID(),task_id:task,attempt_id,lease,
    report:{type:'finished',result:'candidate',session_id,branch,revision:repaired}});
  assert.equal(finished.status,200,JSON.stringify(finished.body));
  const verifier=(access,body)=>verifierOperation({db,owner,namespace,repository,access,body,now});
  assert.equal((await verifier('owner',{op:'policy',task_id:task,mode:'independent',
    model:'gpt-6.2-sol',thinking:'medium',expires_at:now+45*60_000})).status,200);
  const receipt=crypto.randomUUID();
  const result=await verifier('worker',{op:'claim',receipt});
  assert.equal(result.status,200);
  const claim=result.body.claim;
  assert.equal(claim.task_id,task);
  assert.equal(claim.attempt_id,attempt_id);
  assert.equal(claim.task_base_revision,f.base);
  assert.equal(claim.base_revision,f.revision);
  assert.deepEqual(claim.ci_source_repair,{integration_id,pr_number,base_sha:f.base,revision:f.revision,
    paths:ci.paths,jobs,source_attempt_id:attempt});
  const work=await prepareVerifierCustody({...f.options,claim});
  assert.equal(git(work.cwd,'diff','--name-only',claim.task_base_revision,claim.revision),'src/item.txt');
  assert.equal(git(work.cwd,'diff','--name-only',claim.base_revision,claim.revision),'src/item.txt');
  const passed=await verifier('worker',{op:'report',id:claim.id,receipt,report:{base:claim.base_revision,revision:claim.revision,
    tree:work.tree,session_id:crypto.randomUUID(),outcome:'passed',criteria:[{id:'proof',status:'passed',
      finding:'Both exact Git diffs are readable',evidence:[{type:'source',path:'src/item.txt',detail:'Scope checked from both baselines'}]}]}});
  assert.equal(passed.status,200,JSON.stringify(passed.body));
});

test('ordinary Verifier continuation retains the authenticated original baseline in bounded custody', async t=>{
  const f=await fixture(t);
  const voyage='Kgray44/treasurehuntSoT';
  git(f.workspace,'remote','set-url','origin','https://github.com/'+voyage+'.git');
  await writeFile(join(f.workspace,'src/item.txt'),'Verifier continuation');
  git(f.workspace,'commit','-am','complete missing criterion');
  const revision=git(f.workspace,'rev-parse','HEAD'),tree=git(f.workspace,'rev-parse','HEAD^{tree}');
  const {sqlite,DB:db}=openPartition(':memory:');
  t.after(()=>sqlite.close());
  applyMigrations(sqlite);
  const owner='continuation-contract',namespace='live',now=Date.now(),session_id=crypto.randomUUID();
  const initial={id:task,repository:voyage,revision:f.base,title:'Continuation',objective:'Preserve baseline',
    owner_acceptance:'not_reviewed',acceptance:{criteria:[{id:'proof',description:'Preserve baseline'}]}};
  const engine={executor:'codex',state:'verifying',spec_version:1,attempts:[{id:attempt,executor:'codex',state:'verifying',
    revision:f.revision,candidate_revision:revision,branch,session_id,spec_version:1,finished_at:new Date(now-1000).toISOString()}],
    event:{operation_id:crypto.randomUUID()}};
  sqlite.prepare('INSERT INTO proposals (owner_id,namespace,task_id,created_at,record,engine,version) VALUES (?,?,?,?,?,?,1)')
    .run(owner,namespace,task,new Date(now).toISOString(),JSON.stringify(initial),JSON.stringify(engine));
  const verifier=(access,body)=>verifierOperation({db,owner,namespace,repository:voyage,access,body,now});
  assert.equal((await verifier('owner',{op:'policy',task_id:task,mode:'independent',
    model:'gpt-6.2-sol',thinking:'medium',expires_at:now+45*60_000})).status,200);
  const receipt=crypto.randomUUID();
  const result=await verifier('worker',{op:'claim',receipt});
  assert.equal(result.status,200);
  const {claim}=result.body;
  assert.equal(claim.task_base_revision,f.base);
  assert.equal(claim.base_revision,f.revision);
  assert.equal(claim.ci_source_repair,undefined);
  const options={...f.options,application:'voyagewright',repository:voyage,claim};
  const proof=await prepareVerifierCustody(options);
  assert.equal(git(proof.cwd,'show',f.base+':src/item.txt'),'base');
  assert.equal(git(proof.cwd,'diff','--name-only',f.base,revision),'src/item.txt');
  assert.equal(git(proof.cwd,'diff','--name-only',f.revision,revision),'src/item.txt');
  assert.equal((await readFile(join(proof.cwd,'.git','shallow'),'utf8')).trim(),f.base);
  assert.equal(git(proof.cwd,'remote'),'');
  const historical=git(f.upstream,'rev-parse','HEAD^');
  assert.throws(()=>git(proof.cwd,'cat-file','-t',historical));
  assert.equal((await prepareVerifierCustody(options)).cwd,proof.cwd);
  const deliveryClaim={repository:voyage,task_id:task,attempt_id:attempt,revision,base_revision:f.revision,tree};
  assert.deepEqual(await readVerifierDeliveryObjects({...options,claim:deliveryClaim}),
    {objectDir:join(proof.cwd,'.git','objects'),shallowBase:f.revision});
  await assert.rejects(prepareVerifierCustody({...options,claim:{...claim,task_base_revision:f.revision}}),/seal/i);
  await assert.rejects(prepareVerifierCustody({...options,claim:{...claim,task_base_revision:undefined}}),/seal/i);
});

test('ordinary continuation rejects malformed, missing, unrelated or newer original baselines', async t=>{
  const f=await fixture(t);
  await writeFile(join(f.workspace,'src/item.txt'),'continued');
  git(f.workspace,'commit','-am','continue');
  const revision=git(f.workspace,'rev-parse','HEAD');
  git(f.workspace,'switch','-c','off-lineage',f.base);
  git(f.workspace,'commit','--allow-empty','-m','unrelated');
  const unrelated=git(f.workspace,'rev-parse','HEAD');
  git(f.workspace,'switch',branch);
  for(const original of [null,'not-a-sha','e'.repeat(40),unrelated,revision]){
    const claim={...f.claim,revision,base_revision:f.revision,task_base_revision:original};
    await assert.rejects(prepareVerifierCustody({...f.options,claim}),/ancestry|Git/i);
  }
  assert.equal(git(f.workspace,'remote','get-url','origin'),'https://github.com/'+repository+'.git');
});

test('two verified Git continuations preserve their first-parent chain and fast-forward without force',async t=>{
  const f=await fixture(t);
  const published=f.revision;
  const bare=join(f.targetRoot,'pr.git');
  git(f.targetRoot,'init','--bare',bare);
  const remote=pathToFileURL(bare).href, lane='aads/repair-pr/'+crypto.randomUUID(), ref='refs/heads/'+lane;
  git(f.upstream,'push',remote,'refs/heads/main:refs/heads/main');
  git(f.workspace,'push',remote,published+':'+ref);
  await writeFile(join(f.workspace,'src/item.txt'),'first unfinished revision\n');
  git(f.workspace,'commit','-am','first continuation');
  const middle=git(f.workspace,'rev-parse','HEAD');
  await writeFile(join(f.workspace,'src/item.txt'),'completed revision\n');
  git(f.workspace,'commit','-am','second continuation');
  const candidate=git(f.workspace,'rev-parse','HEAD');
  const claim={...f.claim,purpose:'full',revision:candidate,base_revision:middle,
    task_base_revision:f.base,published_binding:{head_sha:published}};
  const snapshot=await prepareVerifierCustody({...f.options,claim});
  assert.equal((await readFile(join(snapshot.cwd,'.git','shallow'),'utf8')).trim(),f.base);
  assert.equal(git(snapshot.cwd,'show',f.base+':src/item.txt'),'base');
  await assert.rejects(prepareVerifierCustody({...f.options,claim:{...claim,published_binding:{head_sha:middle}}}),/seal/i);
  const read=args=>Promise.resolve(git(snapshot.cwd,...args));
  const opts={branch:lane,prior:published,candidate,expectedTree:snapshot.tree,remote,read,chain:[middle,candidate],
    authorize:async()=>true,publish:async()=>assert.fail('no non-atomic fallback'),
    publishExact:async ({prior,candidate})=>{
      assert.equal(git(bare,'rev-parse',ref),prior);
      git(snapshot.cwd,'push',remote,candidate+':refs/heads/frozen');
      assert.equal(git(bare,'merge-base','--is-ancestor',prior,candidate),'');
      git(bare,'update-ref',ref,candidate,prior);
    }};
  assert.equal(git(bare,'rev-parse',ref),published);
  const forged={...opts,chain:[f.base,candidate],publishExact:async()=>assert.fail('forged lineage must not push')};
  assert.equal((await advanceReviewedPullHead(forged)).status,'failed');
  const drift={...opts,read:async args=>args[0]==='ls-remote'?middle+'\t'+ref:read(args),
    publishExact:async()=>assert.fail('a moved PR must not push')};
  assert.equal((await advanceReviewedPullHead(drift)).status,'failed');
  assert.equal(git(bare,'rev-parse',ref),published);
  assert.equal((await advanceReviewedPullHead(opts)).status,'submitted');
  assert.equal(git(bare,'rev-parse',ref),candidate);
  assert.deepEqual(git(bare,'rev-list','--reverse','--first-parent',published+'..'+candidate).split(/\r?\n/),[middle,candidate]);
});

test('a known storage requirement uses current stat checks before Git and still replans after enough space returns',async t=>{
  const f=await fixture(t), native=promisify(execFile);
  const inspections=[], used=[];
  let allowed=0n,required;
  const options={...f.options,run:(bin,args,opts)=>{inspections.push(args);return native(bin,args,opts);},
    checkStorage:async ({requiredBytes})=>{used.push(requiredBytes);return requiredBytes<=allowed;},
    onDeferred:async event=>{required=event.required_bytes;}};
  assert.equal(await prepareVerifierCustody(options),null);
  assert.ok(inspections.some(args=>args.includes('ls-tree')));
  assert.ok(required>0);
  inspections.length=0;used.length=0;
  assert.equal(await prepareVerifierCustody({...options,priorRequiredBytes:required}),null);
  assert.deepEqual(used,[0n,BigInt(required)]);
  assert.deepEqual(inspections,[],'do not build another Git plan while the same required bytes are unavailable');
  allowed=BigInt(required);used.length=0;
  const prepared=await prepareVerifierCustody({...options,priorRequiredBytes:required});
  assert.equal(prepared.tree,f.tree);
  assert.ok(inspections.some(args=>args.includes('ls-tree')));
  assert.ok(used.filter(n=>n===BigInt(required)).length>=2,'full planning repeats authoritative admission');
});

test('retirement audits exact private copies and removes only a newly sealed eligible checkout', async t=>{
  const f=await fixture(t);
  const {retireVerifierCustody}=await import('./ecc-verifier-custody.mjs');
  const snapshot=await prepareVerifierCustody({...f.options,trackRetirement:true});
  const proof={repository, task_id:task,attempt_id:attempt,revision:f.revision,tree:f.tree,
    review_id:crypto.randomUUID(),report_digest:'a'.repeat(64),landed_sha:'b'.repeat(40),
    pr_number:23,ci_runs:[24],observed_at:new Date().toISOString()};
  const options={targetRoot:f.targetRoot,application:'aetherwake',repository,gitBin,
    claim:{...f.claim,tree:f.tree},observe:async()=>({state:'eligible',proof})};
  assert.equal((await retireVerifierCustody({...options,observe:async()=>({state:'held',reason:'task_not_completed'})})).reason,'task_not_completed');
  assert.equal((await retireVerifierCustody({...options,observe:async()=>({state:'eligible',proof:{...proof,tree:'1'.repeat(40)}})})).reason,'proof_mismatch');
  const preview=await retireVerifierCustody(options);
  assert.equal(preview.status,'eligible');
  assert.ok(preview.logical_bytes>0);
  assert.equal(await readFile(join(snapshot.cwd,'src','item.txt'),'utf8'),'exact candidate\n');
  await writeFile(join(snapshot.cwd,'important.txt'),'not in Git');
  assert.equal((await retireVerifierCustody({...options,apply:true})).reason,'checkout_changed');
  assert.equal(await readFile(join(snapshot.cwd,'important.txt'),'utf8'),'not in Git');
});

test('retirement stores durable receipt, is replay safe, and preserves the implementation workspace', async t=>{
  const f=await fixture(t);
  const {retireVerifierCustody}=await import('./ecc-verifier-custody.mjs');
  const snapshot=await prepareVerifierCustody({...f.options,trackRetirement:true});
  const proof={repository,task_id:task,attempt_id:attempt,revision:f.revision,tree:f.tree,
    review_id:crypto.randomUUID(),report_digest:'a'.repeat(64),landed_sha:'b'.repeat(40),
    pr_number:23,ci_runs:[24],observed_at:new Date().toISOString()};
  const options={targetRoot:f.targetRoot,application:'aetherwake',repository,gitBin,
    claim:{...f.claim,tree:f.tree},observe:async()=>({state:'eligible',proof}),apply:true};
  const result=await retireVerifierCustody(options);
  assert.equal(result.status,'retired');
  assert.ok(result.logical_bytes>0);
  await assert.rejects(readFile(join(snapshot.cwd,'src','item.txt')),{code:'ENOENT'});
  assert.equal(await readFile(join(f.workspace,'src','item.txt'),'utf8'),'exact candidate\n');
  assert.equal((await retireVerifierCustody(options)).status,'already_retired');
});

test('the rolling sweep leaves legacy, busy and redirected snapshots untouched', async t=>{
  const f=await fixture(t);
  const {acquireVerifierCustodyUse,sweepVerifierCustody}=await import('./ecc-verifier-custody.mjs');
  const legacy=await prepareVerifierCustody(f.options);
  const claim={...f.claim,attempt_id:'attempt_00000000-0000-4000-8000-000000000022',tree:f.tree};
  const newer=await prepareVerifierCustody({...f.options,claim,trackRetirement:true});
  const options={...f.options,claim,apply:true};
  const proof={repository,task_id:task,attempt_id:claim.attempt_id,revision:f.revision,tree:f.tree,
    review_id:crypto.randomUUID(),report_digest:'a'.repeat(64),landed_sha:'b'.repeat(40),
    pr_number:23,ci_runs:[24],observed_at:new Date().toISOString()};
  let reads=0;
  options.observe=async()=>{reads++;return {state:'eligible',proof};};
  const release=await acquireVerifierCustodyUse(options);
  try {
    assert.equal((await sweepVerifierCustody(options)).reason,'checkout_in_use');
    assert.equal(reads,0);
  } finally {await release();}
  const junction=join(newer.cwd,'.git','unowned');
  await symlink(f.sourceRoot,junction,'junction');
  const held=await sweepVerifierCustody(options);
  assert.equal(held.reason,'checkout_changed');
  assert.equal(await readFile(join(legacy.cwd,'src','item.txt'),'utf8'),'exact candidate\n');
  assert.equal(await readFile(join(f.workspace,'src','item.txt'),'utf8'),'exact candidate\n');
});

test('retirement refuses a withdrawn proof and an interrupted prior retirement', async t=>{
  const f=await fixture(t);
  const {retireVerifierCustody}=await import('./ecc-verifier-custody.mjs');
  const snap=await prepareVerifierCustody({...f.options,trackRetirement:true});
  const claim={...f.claim,tree:f.tree};
  const proof={repository,task_id:task,attempt_id:attempt,revision:f.revision,tree:f.tree,
    review_id:crypto.randomUUID(),report_digest:'a'.repeat(64),landed_sha:'b'.repeat(40),
    pr_number:23,ci_runs:[24],observed_at:new Date().toISOString()};
  let calls=0;
  const observe=async()=>++calls===1?{state:'eligible',proof}:{state:'held',reason:'review_in_use'};
  assert.equal((await retireVerifierCustody({...f.options,claim,apply:true,observe})).reason,'review_in_use');
  assert.equal(await readFile(join(snap.cwd,'src','item.txt'),'utf8'),'exact candidate\n');
  const home=join(snap.cwd,'..');
  const key=home.split(/[\\/]/).at(-1);
  await mkdir(join(home,'..','.retired-'+key));
  const next=await retireVerifierCustody({...f.options,claim,apply:true,observe});
  assert.equal(next.reason,'retirement_reconciliation_required');
  assert.equal(calls,2);
});


test('turning cleanup off pauses disposal without losing a newly sealed managed snapshot', async t=>{
  const f=await fixture(t);
  const {resolveVerifierCleanupMode,runVerifierCleanupSlot}=await import('./ecc-verifier-cli.mjs');
  const {sweepVerifierCustody}=await import('./ecc-verifier-custody.mjs');
  const snapshot=await prepareVerifierCustody({...f.options,trackRetirement:true});
  const proof={repository,task_id:task,attempt_id:attempt,revision:f.revision,tree:f.tree,
    review_id:crypto.randomUUID(),report_digest:'a'.repeat(64),landed_sha:'b'.repeat(40),
    pr_number:23,ci_runs:[24],observed_at:new Date().toISOString()};
  let reads=0;
  const run=mode=>runVerifierCleanupSlot({mode:resolveVerifierCleanupMode(mode,true),status:'idle',
    readCheckpoint:async()=>null,saveCheckpoint:async()=>{},
    sweep:args=>sweepVerifierCustody({targetRoot:f.targetRoot,application:'aetherwake',repository,gitBin,
      observe:async()=>{reads++;return {state:'eligible',proof};},...args})});
  assert.equal(await run('off'),null);
  assert.equal(reads,0);
  assert.equal(await readFile(join(snapshot.cwd,'src','item.txt'),'utf8'),'exact candidate\n');
  assert.equal((await run(undefined)).status,'retired');
  await assert.rejects(readFile(join(snapshot.cwd,'src','item.txt')),{code:'ENOENT'});
  assert.equal(await readFile(join(f.workspace,'src','item.txt'),'utf8'),'exact candidate\n');
});


async function qualifyReadOnlyNative(t,{f,options,result,linkedTask}) {
  if(process.platform==='win32'&&!/^D:[\\/]/i.test(f.targetRoot)) {
    t.diagnostic('Native inventory path qualification requires Windows D:; configure the test temp directory there.');
    return;
  }
  const scratchRoot=join(dirname(f.targetRoot),'native-delivery-inventory');
  await mkdir(scratchRoot);
  const candidate={repository:options.repository,task_id:linkedTask,attempt_id:attempt,
    revision:f.revision,base_revision:f.base,tree:f.tree,task_version:1,spec_version:1};
  const steps=[];
  const run=async(bin,args,opts)=>{
    const current=args[args.indexOf('-C')+1], op=args[args.indexOf('-C')+2];
    assert.ok(current.startsWith(scratchRoot));
    assert.ok(!current.startsWith(result.cwd));
    assert.equal(opts.env.GIT_NO_LAZY_FETCH,'1');
    assert.equal(opts.env.GIT_CONFIG_NOSYSTEM,'1');
    assert.ok(args.includes('protocol.allow=never'));
    assert.ok(!['push','fetch','ls-remote','config','checkout'].includes(op),op);
    steps.push(op);
    return promisify(execFile)(bin,args,opts);
  };
  const {sqlite,DB:db}=openPartition(':memory:');
  t.after(()=>sqlite.close());applyMigrations(sqlite);
  const now=Date.now(), owner='fixture-owner', namespace='live', repository=options.repository;
  const session=crypto.randomUUID(), branch='codex/aads-task-'+linkedTask.slice(5);
  const taskRecord={id:linkedTask,repository,owner_acceptance:'not_reviewed'};
  const engine={state:'verifying',event:{operation_id:crypto.randomUUID()},attempts:[{
    id:attempt,state:'verifying',executor:'codex',revision:f.base,candidate_revision:f.revision,session_id:session,branch,
    spec_version:1,finished_at:new Date(now).toISOString(),
  }]};
  sqlite.prepare('INSERT INTO proposals(owner_id,namespace,task_id,created_at,record,version,engine) VALUES(?,?,?,?,?,?,?)')
    .run(owner,namespace,linkedTask,new Date(now).toISOString(),JSON.stringify(taskRecord),1,JSON.stringify(engine));
  sqlite.prepare(`INSERT INTO verifier_reviews(owner_id,namespace,repository,id,task_id,task_version,attempt_id,revision,state,snapshot,report,report_digest,updated_at)
    VALUES(?,?,?,?,?,?,?,?,'passed',?,?,?,?)`).run(owner,namespace,repository,crypto.randomUUID(),linkedTask,1,attempt,f.revision,
      JSON.stringify({purpose:'custody',spec_version:1,base_revision:f.base,revision:f.revision,branch,implementation_session:session}),
      JSON.stringify({outcome:'custody-sealed',tree:f.tree}),'e'.repeat(64),now);
  const access={automatic_delivery_enabled:true,automatic_delivery_lease_qualification:true,automatic_delivery_tasks:null,automatic_delivery_lease_source_roots:['src/'],
    automatic_delivery_since:new Date(now-1000).toISOString(),publish_enabled:true};
  const qualified=(op,body)=>integrationOperation({db,owner,namespace,repository,access,worker:true,deliveryWorker:true,
    now,body:{op,operation_id:crypto.randomUUID(),...body}});
  assert.equal((await qualified('delivery_lease_tick')).body.active,1);
  const preflight=(await qualified('delivery_lease_inventory_preflight')).body.candidates;
  assert.deepEqual(preflight,[candidate]);
  const call=(extra={})=>readNativeDeliveryInventory({candidate:preflight[0],custodyRoot:f.targetRoot,scratchRoot,gitBin,run,...extra});
  const proof=await call();
  const durable=await qualified('delivery_lease_inventory',proof);
  assert.equal(durable.status,201);
  assert.deepEqual(durable.body.receipt.paths,['src/item.txt']);
  assert.equal(durable.body.receipt.tree,f.tree);
  assert.equal((await qualified('delivery_lease_inventory_preflight')).body.candidates.length,0);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM integration_runs').get().n,0);
  assert.deepEqual({...proof,raw_inventory:undefined},{task_id:linkedTask,task_version:1,attempt_id:attempt,
    spec_version:1,revision:f.revision,base_revision:f.base,tree:f.tree,raw_inventory:undefined});
  assert.deepEqual(qualifyNativeInitialInventory(proof.raw_inventory,['src/']),['src/item.txt']);
  assert.deepEqual(steps,['init','show','cat-file','diff-tree']);
  for(const changes of [{tree:'a'.repeat(40)},{revision:'b'.repeat(40)},{base_revision:'c'.repeat(40)},
    {attempt_id:'attempt_00000000-0000-4000-8000-000000000099'},{revision:'--not-an-option'}])
    await assert.rejects(call({candidate:{...candidate,...changes}}));
  await assert.rejects(call({scratchRoot:f.targetRoot}),/custody scope/i);
  assert.deepEqual(await readdir(scratchRoot),[]);
}