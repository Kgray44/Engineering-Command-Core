#!/usr/bin/env node
import {createHash} from 'node:crypto';
import {mkdir,open,readFile,realpath,rm,stat} from 'node:fs/promises';
import {join,isAbsolute,relative,sep,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {openCommandCoreStageConnector} from './command-core-stage-connector.mjs';
import {atomicWriteFile} from './ecc-cloud-worker-fs.mjs';
import {runVerifierCycle,retryVerifierPoll,verifierDiscoveryAdmission,verifierFailureClass,verifierJournalMatchesTask} from './ecc-verifier-worker.mjs';
import {acquireVerifierCustodyUse,prepareVerifierCustody,sweepVerifierCustody,verifierCustodyBudget,verifierStorageReady} from './ecc-verifier-custody.mjs';
import {isolatedVerifierScratch} from './ecc-verifier-scratch.mjs';

const repos={aetherwake:'Kgray44/Aetherwake',voyagewright:'Kgray44/treasurehuntSoT'};
const taskPattern=/^task_[0-9a-f-]{36}$/;


export function resolveVerifierCleanupMode(configured,supported) {
  const mode=configured??(supported?'apply':'off');
  if(!['off','audit','apply'].includes(mode)) throw Error('Invalid verifier cleanup mode');
  if(mode!=='off'&&!supported) throw Error('Verifier cleanup requires isolated D: custody and supervisor state');
  return mode;
}

export async function runVerifierCleanupSlot({mode,status,checkoutInUse,now=Date.now(),readCheckpoint,saveCheckpoint,sweep}) {
  if(!['audit','apply'].includes(mode)||checkoutInUse||!['idle','workspace_storage_wait'].includes(status))
    return null;
  try {
    const last=await readCheckpoint();
    if(last&&(!Number.isSafeInteger(last.checked_at)||last.checked_at<0||
        (last.cursor!=null&&!/^[a-f0-9]{40}$/.test(last.cursor))))
      return {status:'held',reason:'cleanup_checkpoint_unavailable'};
    if(last&&now-last.checked_at<15*60_000)return null;
    const cleanup=await sweep({apply:mode==='apply',cursor:last?.cursor});
    await saveCheckpoint({...cleanup,checked_at:now,trigger:status});
    return cleanup;
  } catch {return {status:'held',reason:'cleanup_checkpoint_unavailable'};}
}

export async function runVerifierCleanupOnly({checkpoint,runCleanup}) {
  const phase=checkpoint?.phase;
  if(checkpoint&&!['idle','complete','storage_wait'].includes(phase)) return {status:'cleanup_deferred'};
  const cleanup=await runCleanup(phase==='storage_wait'?'workspace_storage_wait':'idle');
  return {status:'cleanup_only',...(cleanup?{cleanup}:{})};
}

export async function runOnce(env=process.env) {
  const cleanupOnly=env.ECC_VERIFIER_CLEANUP_ONLY==='1';
  const taskId=env.ECC_VERIFIER_TASK_ID, automaticPool=env.ECC_VERIFIER_AUTOMATIC_LEASE_POOL==='1';
  if(!verifierJournalMatchesTask(null,taskId)||(taskId!==undefined&&cleanupOnly))throw Error('Invalid exact Verifier task scope');
  const app=env.ECC_VERIFIER_APPLICATION;
  const state=env.ECC_VERIFIER_STATE;
  const workspaces=env.ECC_VERIFIER_WORKSPACES;
  // Existing deployments retain the pre-staged fallback until a trusted worker
  // source root is explicitly configured. The existing workspaces root is then
  // the isolated snapshot destination, not the implementation checkout.
  const implementationRoot=env.ECC_VERIFIER_IMPLEMENTATION_WORKSPACES;
  const registryPath=env.ECC_VERIFIER_IMPLEMENTATION_REGISTRY;
  const gitBin=env.ECC_VERIFIER_GIT_BIN;
  const scratchRoot=env.ECC_VERIFIER_SCRATCH_ROOT, storageGuard=env.ECC_VERIFIER_STORAGE_GUARD;
  if((scratchRoot||storageGuard)&&(process.platform!=='win32'||!scratchRoot||!storageGuard||!isAbsolute(scratchRoot)||!isAbsolute(storageGuard)))
    throw Error('Verifier scratch and installed reserve guard must be configured together');
  if((implementationRoot&&!isAbsolute(implementationRoot))||(registryPath&&(!implementationRoot||!isAbsolute(registryPath)))||
      (implementationRoot&&(!gitBin||!isAbsolute(gitBin)))) throw Error('Automatic verifier custody requires trusted absolute paths');
  const codexBin=env.ECC_VERIFIER_CODEX_BIN;
  if(process.platform==='win32'&&(!gitBin||!isAbsolute(gitBin)||!codexBin||!isAbsolute(codexBin))) throw Error('Windows verifier requires explicit trusted Git and modern Codex executables');
  const url=new URL(env.ECC_VERIFIER_ENDPOINT);
  if (!Object.hasOwn(repos,app)||!state||!workspaces||
      !isAbsolute(state)||!isAbsolute(workspaces)||!url.hostname.endsWith('.chatgpt.site')) throw Error('Verifier configuration invalid');
  const key=env.ECC_VERIFIER_WORKER_KEY;
  const token=env.ECC_VERIFIER_SITE_TOKEN;
  if(!key||key.length<32||!token||key===token) throw Error('Separate Verifier credentials are required');
  if(automaticPool&&(app!=='voyagewright'||taskId!==undefined||cleanupOnly||!implementationRoot||!registryPath))
    throw Error('Automatic Verifier pool needs dedicated VoyageWright registered custody');
  let scopedParentEnv;
  if((taskId!==undefined||automaticPool)&&process.platform==='win32') {
    // Scoped runs opt into their own existing D:-managed review and Codex
    // state. Validate the resolved targets before creating a lock or journal.
    const paths=[state,workspaces,scratchRoot,env.CODEX_HOME];
    if(!paths.every(path=>typeof path==='string'&&isAbsolute(path)&&/^D:[\\/]/i.test(path)))
      throw Error('Scoped Windows Verifier requires D: state, workspaces, scratch and Codex home');
    const actual=await Promise.all(paths.map(path=>realpath(path)));
    if(actual.some(path=>!/^D:[\\/]/i.test(path)))throw Error('Scoped Windows Verifier paths must resolve to D:');
    scopedParentEnv=Object.fromEntries(Object.entries(env).filter(([key])=>!['CODEX_HOME','TEMP','TMP','TMPDIR'].includes(key.toUpperCase())));
    Object.assign(scopedParentEnv,{CODEX_HOME:actual[3],TEMP:actual[2],TMP:actual[2],TMPDIR:actual[2]});
  }
  await mkdir(state,{recursive:true,mode:0o700});
  const directory=await realpath(state), workspaceRoot=await realpath(workspaces);
  if(scratchRoot&&!isolatedVerifierScratch(await realpath(scratchRoot),[directory,workspaceRoot,...(implementationRoot?[await realpath(implementationRoot)]:[])]))
    throw Error('Verifier scratch cannot overlap review or implementation state');
  if (process.platform!=='win32'&&((await stat(directory)).mode&0o077)) throw Error('Verifier state directory must be private');
  const cleanupSupported=Boolean(implementationRoot&&process.platform==='win32'&&
    /^D:[\\/]/i.test(workspaceRoot)&&/^D:[\\/]/i.test(directory)&&
    isolatedVerifierScratch(workspaceRoot,[directory,await realpath(implementationRoot)]));
  if((taskId!==undefined||automaticPool)&&env.ECC_VERIFIER_CLEANUP_MODE&&env.ECC_VERIFIER_CLEANUP_MODE!=='off')
    throw Error('Scoped Verifier workers cannot run repository-wide cleanup');
  const cleanupMode=resolveVerifierCleanupMode(taskId===undefined&&!automaticPool?env.ECC_VERIFIER_CLEANUP_MODE:'off',cleanupSupported);
  if(cleanupOnly&&cleanupMode==='off') return {status:'cleanup_disabled'};
  const lockPath=join(directory,'supervisor.lock');
  let lock;
  try {lock=await open(lockPath,'wx',0o600);}
  catch(error){if(cleanupOnly&&error.code==='EEXIST')return {status:'cleanup_deferred'};throw error;}
  const dataPath=join(directory,app+(automaticPool?'-automatic-review.json':'-review.json'));
  let releaseCustody;
  const releaseWorkspace=async()=>{
    if(!releaseCustody)return;
    const release=releaseCustody;
    releaseCustody=undefined;
    await release();
  };
  try {
    const connector=openCommandCoreStageConnector({endpoint:url,application:app,workerKey:key,siteServiceToken:token});
    const store={
      load:async()=>{try{return JSON.parse(await readFile(dataPath,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}},
      save:value=>atomicWriteFile(dataPath,JSON.stringify(value)),
    };
    const checkpoint=await store.load();
    if(!verifierJournalMatchesTask(checkpoint,taskId))return {status:'scope_mismatch'};
    // A durable capacity wait runs no checkout. It must not prevent a bounded
    // sweep of other eligible copies. Never sweep while this turn has custody.
    const auditPath=join(directory,app+'-checkout-cleanup.json');
    const runCleanup=(status,checkoutInUse=false)=>runVerifierCleanupSlot({mode:cleanupMode,status,checkoutInUse,
      readCheckpoint:()=>readFile(auditPath,'utf8').then(JSON.parse,error=>{if(error.code==='ENOENT')return null;throw error;}),
      saveCheckpoint:value=>atomicWriteFile(auditPath,JSON.stringify(value)+'\n'),
      sweep:slot=>sweepVerifierCustody({targetRoot:workspaceRoot,application:app,repository:repos[app],gitBin,...slot,
        observe:request=>connector.call({request:{op:'cleanup_eligibility',...request}},'verifier_v1')})});
    if(cleanupOnly) return runVerifierCleanupOnly({checkpoint,runCleanup});
    const identityPath=join(directory,app+'-worker-id');
    let workerId;
    try {workerId=(await readFile(identityPath,'utf8')).trim();}
    catch(e) {
      if (e.code!=='ENOENT') throw e;
      workerId=crypto.randomUUID();
      await atomicWriteFile(identityPath,workerId+'\n');
    }
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(workerId)) {
      throw Error('Verifier worker identity is invalid');
    }
    // An exact persisted receipt can be reconciled despite a lost handshake.
    // This cycle cannot claim or launch a different review.
    const receiptOnly=['report','interrupt'].includes(checkpoint?.phase);
    if(!receiptOnly) {
      const discoveryPath=join(directory,app+'-discovery-recovery.json');
      let admission;
      try {
        admission=await verifierDiscoveryAdmission(()=>retryVerifierPoll('discover',()=>connector.ready()),{
          load:async()=>{try{return JSON.parse(await readFile(discoveryPath,'utf8'));}catch(e){if(e.code==='ENOENT')return 0;throw e;}},
          save:value=>atomicWriteFile(discoveryPath,JSON.stringify(value)+'\n'),
        });
      } catch(error){throw Object.assign(error,{verifierStage:'discovery'});}
      if(!admission.ready) return {status:'discovery_deferred',...admission};
    }
    const result=await runVerifierCycle({
      ...(implementationRoot?{checkStorage:requiredBytes=>verifierStorageReady({targetRoot:workspaceRoot,
        systemDrive:env.SystemDrive,requiredBytes:BigInt(requiredBytes)})}:{}),
      workerId,releaseWorkspace,taskId,automaticPool,
      supportsCustody:Boolean(implementationRoot&&gitBin),
      storageScope:createHash('sha256').update(JSON.stringify([workspaceRoot,implementationRoot,registryPath,env.SystemDrive])).digest('hex'),
      store,
      transport:request=>connector.call({request},'verifier_v1'),
      resolveWorkspace:async (claim,onDeferred,priorRequiredBytes)=>{
        if(claim.repository!==repos[app]||!taskPattern.test(claim.task_id??'')||(taskId!==undefined&&claim.task_id!==taskId)) throw Error('Verifier claim scope mismatch');
        if(claim.purpose==='custody'&&(!implementationRoot||!gitBin)) throw Error('Custody-only claim requires a trusted checkout origin');
        let cwd, custodyTree;
        if(implementationRoot) {
          const now=Date.now();
          const budget=Math.max(verifierCustodyBudget(claim.lease_until,now),
            app==='voyagewright'&&registryPath?verifierCustodyBudget(claim.lease_until,now,{largeVoyage:true}):0);
          if(budget<=0) return null;
          releaseCustody=await acquireVerifierCustodyUse({targetRoot:workspaceRoot,application:app,repository:repos[app],claim,waitMs:Math.min(8000,budget)});
          const snapshot=await prepareVerifierCustody({sourceRoot:implementationRoot,targetRoot:workspaceRoot,
            trackRetirement:cleanupSupported,
            gitBin,claim,application:app,repository:repos[app],registryPath,systemDrive:env.SystemDrive,
            signal:AbortSignal.timeout(budget),onDeferred,priorRequiredBytes});
          if(!snapshot) return null;
          cwd=snapshot.cwd;
          custodyTree=snapshot.tree;
        } else {
          const path=join(workspaceRoot,claim.task_id);
          try {cwd=await realpath(path);} catch(e){if(e.code==='ENOENT')return null;throw e;}
          const within=relative(workspaceRoot,cwd);
          if(!within||within==='..'||within.startsWith('..'+sep)||isAbsolute(within)) throw Error('Verifier workspace escaped its admitted root');
        }
        return {cwd,...(scopedParentEnv?{parentEnv:scopedParentEnv}:{}),...(custodyTree?{custodyTree}:{}),...(gitBin?{git:gitBin}:{}),...(codexBin?{codex:codexBin}:{}),...(process.platform==='win32'?
          {windowsIsolation:{gitRoot:dirname(dirname(gitBin)),nodeRoot:dirname(process.execPath),...(scratchRoot?{scratchRoot,storageGuard}:{})}}:{}),schema:fileURLToPath(new URL('./verifier-answer.schema.json',import.meta.url)),
          timeoutMs:Math.min(20*60_000,Math.max(1000,Date.parse(claim.lease_until)-Date.now()-2000))};
      },
    });
    const cleanup=await runCleanup(result.status,Boolean(releaseCustody));
    return {status:result.status,review_id:result.review?.id??result.claim_id??null,...(['storage_reserve_lost','model_unavailable'].includes(result.reason)?{reason:result.reason}:{}),...(cleanup?{cleanup}:{})};
  } finally {
    await releaseWorkspace().catch(()=>{});
    await lock.close();
    await rm(lockPath,{force:true});
  }
}

if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
  runOnce().then(value=>console.log(JSON.stringify(value)),error=>{
    if(error?.code==='custody_interrupted') {
      const stage=['fetch','checkout','init','update-ref','config','show','merge-base','rev-list','ls-tree','remote','rev-parse','status','fsck']
        .includes(error.custodyStage)?error.custodyStage:'unknown';
      console.error('Verifier custody interrupted during '+stage+'. Partial custody was not reused or removed.');
    } else if(error?.code==='custody_reconciliation_required') {
      console.error('Verifier custody has an unsealed prior attempt. Reconcile it before another transfer.');
    } else console.error('Verifier '+(error?.verifierStage==='discovery'?'discovery':'invocation')+' did not complete ('+verifierFailureClass(error)+'). Reconcile the private supervisor state before retrying.');
    process.exitCode=1;
  });
}
