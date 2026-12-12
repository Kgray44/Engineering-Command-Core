import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, readdir, rm, statfs, writeFile } from 'node:fs/promises';
import { basename, delimiter, dirname, isAbsolute, join, normalize, parse, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const sha = /^[a-f0-9]{40}$/;
const task = /^task_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const attempt = /^attempt_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const defaultRepos = Object.freeze({aetherwake:'Kgray44/Aetherwake',voyagewright:'Kgray44/treasurehuntSoT'});
const platformEnv = new Set(['PATH','PATHEXT','SYSTEMROOT','WINDIR','SYSTEMDRIVE','TMP','TEMP','TMPDIR','LANG','LC_ALL']);
const giB=1024n**3n, miB=1024n**2n, floor=30n*giB, minimumReserve=4n*giB;
const maxCustodyMs=8*60_000;
const largeVoyageCustodyMs=24*60_000;
const largeVoyageThreshold=8n*giB;
const reviewReserveMs=2*60_000+2000;

export function verifierCustodyBudget(leaseUntil,now=Date.now(),{largeVoyage=false}={}) {
  const reviewReserve=largeVoyage?20*60_000+2000:reviewReserveMs;
  const cap=largeVoyage?largeVoyageCustodyMs:maxCustodyMs;
  const left=Date.parse(leaseUntil)-now-reviewReserve;
  return Number.isFinite(left)?Math.max(0,Math.min(cap,left)):0;
}

const nullDevice = process.platform==='win32' ? 'NUL' : '/dev/null';
const samePath = (a,b) => process.platform==='win32' ? normalize(a).toLowerCase()===normalize(b).toLowerCase() : a===b;
const within = (a,b) => {
  const path=relative(a,b);
  return Boolean(path)&&path!=='..'&&!path.startsWith('..'+sep)&&!isAbsolute(path);
};

async function safeDir(path,{optional=false}={}) {
  let info;
  try {info=await lstat(path);} catch (e) {if(optional&&e.code==='ENOENT') return null; throw e;}
  if(!info.isDirectory()||info.isSymbolicLink()||!samePath(await realpath(path),path)) throw Error('Untrusted custody directory path');
  return path;
}
async function metadata(path,limit,{optional=false}={}) {
  let info;
  try {info=await lstat(path);} catch(e){if(optional&&e.code==='ENOENT')return null;throw e;}
  if(!info.isFile()||info.isSymbolicLink()||info.size>limit||!samePath(await realpath(path),path)) throw Error('Untrusted custody Git metadata');
  return (await readFile(path,'utf8')).trim();
}
async function makeDir(path) {
  try {await mkdir(path,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
  return safeDir(path);
}

export async function verifierStorageReady({targetRoot,systemDrive,requiredBytes}) {
  let paths=[targetRoot];
  if(process.platform==='win32') {
    if(!/^[a-zA-Z]:$/.test(systemDrive??'')) return false;
    paths=[parse(targetRoot).root,systemDrive+'\\'];
  }
  const receipts=await Promise.all(paths.map(path=>statfs(path,{bigint:true})));
  return receipts.every((disk,index)=>disk.bavail*disk.bsize>=floor+(index===0?requiredBytes:0n));
}
function safeGit(gitBin,signal,run) {
  const env={...Object.fromEntries(Object.entries(process.env).filter(([key])=>platformEnv.has(key.toUpperCase()))),
    GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:nullDevice, GIT_TERMINAL_PROMPT:'0', GIT_NO_REPLACE_OBJECTS:'1',
    GIT_NO_LAZY_FETCH:'1', GIT_OPTIONAL_LOCKS:'0', GIT_LFS_SKIP_SMUDGE:'1'};
  return async (cwd,args,{timeout=30_000,maxBuffer=16*1024*1024}={})=>{
    try {
      return (await run(gitBin,['--no-optional-locks','-c','core.hooksPath='+nullDevice,'-c','core.fsmonitor=false',
        '-c','core.longpaths=true','-c','core.commitGraph=false','-c','core.autocrlf=false','-c','core.protectNTFS=true','-c','core.protectHFS=true',
        '-c','protocol.allow=never','-c','protocol.file.allow=always','-c','fetch.recurseSubmodules=false',
        '-c','gc.auto=0','-c','maintenance.auto=false','-c','fetch.fsckObjects=true','-C',cwd,...args],
      {encoding:'utf8',env,signal,timeout,maxBuffer,windowsHide:true})).stdout.trimEnd();
    } catch (error) {
      // No child output or filesystem paths in diagnostic errors.
      const interrupted=error.killed===true||signal?.aborted||['ABORT_ERR','ETIMEDOUT','ERR_CHILD_PROCESS_STDIO_MAXBUFFER'].includes(error.code);
      throw Object.assign(Error('Verifier custody Git '+(interrupted?'interrupted: ':'validation failed: ')+args[0]),
        {causeCode:error.code,custodyStage:args[0],...(interrupted?{code:'custody_interrupted'}:{})});
    }
  };
}
function safeTreePath(path) {
  return !path.includes('\\')&&!path.split('/').some(segment=>segment===''||segment==='.'||segment==='..'||
    /^\.git\.?$/i.test(segment)||/[<>:"|?*\u0000-\u001f\u007f]/.test(segment)||/[. ]$/.test(segment)||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment));
}

async function registeredDirectory({source, repoPath, claim, branch, repository, registryPath}) {
  const registry = JSON.parse(await metadata(registryPath,16*1024*1024));
  const record = registry.records?.find(entry=>entry.kind==='worktree'&&entry.state==='ACTIVE'&&
    entry.task===claim.task_id&&typeof entry.path==='string'&&samePath(entry.path,source));
  const marker = JSON.parse(await metadata(join(source,'.voyagewright-workspace.json'),8192));
  if(registry.config?.repository!==repository||!isAbsolute(registry.config.commonDir??'')||
      !record||record.branch!==branch||!record.id||typeof record.token!=='string'||!record.token||
      marker.id!==record.id||marker.task!==record.task||typeof marker.path!=='string'||
      !samePath(marker.path,source)||marker.token!==record.token) throw Error('Verifier source linked checkout custody mismatch');
  const common=await safeDir(registry.config.commonDir);
  const worktrees=await safeDir(join(common,'worktrees'));
  const pointer=await metadata(repoPath,4096);
  const directory=pointer.startsWith('gitdir: ')?normalize(pointer.slice(8)):null;
  if(!directory||!isAbsolute(directory)||!samePath(dirname(directory),worktrees))
    throw Error('Verifier source worktree metadata escaped its registry');
  await safeDir(directory);
  // Git's reverse pointer pins this per-worktree metadata to the registered worker path.
  const backlink=await metadata(join(directory,'gitdir'),4096);
  if(!samePath(backlink,repoPath)||await metadata(join(directory,'commondir'),1024)!=='../..')
    throw Error('Verifier source linked checkout identity does not match its registry');
  return {directory,common};
}

async function sourceIdentity({sourceRoot,claim,repository,git,registryPath}) {
  const source=await safeDir(join(sourceRoot,claim.task_id),{optional:true});
  if(!source) return null;
  const repoPath=join(source,'.git');
  const info=await lstat(repoPath);
  const branch='codex/aads-task-'+claim.task_id.slice(5);
  let directory,common,registeredVoyage=false;
  if(info.isDirectory()&&!info.isSymbolicLink()) {
    directory=common=await safeDir(repoPath);
    const config=join(common,'config');
    await metadata(config,64*1024);
    const remote=await git(sourceRoot,['config','--file',config,'--no-includes','--get-all','remote.origin.url']);
    const expected='https://github.com/'+repository;
    if(![expected.toLowerCase(),(expected+'.git').toLowerCase()].includes(remote.toLowerCase()))
      throw Error('Verifier source repository does not match its scope');
  } else if(info.isFile()&&!info.isSymbolicLink()&&registryPath) {
    ({directory,common}=await registeredDirectory({source,repoPath,claim,branch,repository,registryPath}));
    registeredVoyage=repository===defaultRepos.voyagewright;
  } else throw Error('Verifier source is not an admitted Git checkout');
  const head=await metadata(join(directory,'HEAD'),1024);
  const ref='refs/heads/'+branch;
  if(head!=='ref: '+ref) throw Error('Verifier source HEAD does not match the task branch');
  let refDir=common;
  const refParts=ref.split('/');
  for(const part of refParts.slice(0,-1)) {
    refDir=await safeDir(join(refDir,part),{optional:true});
    if(!refDir) break;
  }
  const loose=refDir?await metadata(join(refDir,refParts.at(-1)),1024,{optional:true}):null;
  const packed=loose===null?await metadata(join(common,'packed-refs'),16*1024*1024,{optional:true}):null;
  const revision=loose??packed?.split(/\r?\n/).find(line=>line.endsWith(' '+ref))?.split(' ')[0];
  if(!sha.test(revision??'')||revision!==claim.revision)throw Error('Verifier source HEAD is not the claimed candidate');
  const objects=await safeDir(join(common,'objects'));
  if(objects.includes(delimiter)||/[\r\n]/.test(objects)) throw Error('Verifier source object path is unsafe');
  const objectInfo=await safeDir(join(objects,'info'),{optional:true});
  if(objectInfo&&(await metadata(join(objectInfo,'alternates'),4096,{optional:true})!==null||
        await metadata(join(objectInfo,'http-alternates'),4096,{optional:true})!==null)) throw Error('Verifier source alternate object stores are prohibited');
  let partial=false;
  for(const entry of await readdir(objects,{withFileTypes:true})) {
    if(entry.isSymbolicLink()) throw Error('Linked Git object paths are prohibited');
    if(!entry.isDirectory()) continue;
    const bucket=await safeDir(join(objects,entry.name));
    const entries=await readdir(bucket,{withFileTypes:true});
    for(const child of entries) {
      if(child.isFile()&&!child.isSymbolicLink()) continue;
      // The registered VoyageWright store may have a split commit-graph cache.
      // It supplies no proof: safeGit disables graph reads during custody.
      if(registeredVoyage&&entry.name==='info'&&child.name==='commit-graphs'&&child.isDirectory()&&!child.isSymbolicLink()) {
        const cache=await safeDir(join(bucket,child.name));
        if((await readdir(cache,{withFileTypes:true})).every(file=>file.isFile()&&!file.isSymbolicLink())) continue;
      }
      throw Error('Linked Git object entries are prohibited');
    }
    if(entry.name==='pack'&&(await readdir(bucket)).some(name=>name.endsWith('.promisor'))) {
      if(!registeredVoyage) throw Error('Verifier source may not depend on a promisor remote');
      partial=true;
    }
  }
  return {objects,revision,partial};
}

function custodyHistory(claim) {
  const {task_base_revision:original}=claim;
  const exact=value=>typeof value==='string' && sha.test(value);
  if(original!==undefined && (!exact(original)||original===claim.revision))
    throw Error('Verifier Task baseline ancestry is invalid');
  if(claim.ci_source_repair!==undefined) {
    const failed=claim.ci_source_repair?.revision;
    if(!exact(original)||!exact(failed)||failed===claim.revision)
      throw Error('Verifier native repair ancestry is invalid');
    return {history_base_revision:original,ci_failed_revision:failed};
  }
  const anchor=claim.published_binding?.head_sha;
  if(anchor!==undefined && !exact(anchor)) throw Error('Verifier published ancestry is invalid');
  if(anchor!==undefined && anchor!==claim.revision && anchor!==claim.base_revision) {
    if(claim.purpose!=='full') throw Error('Verifier published ancestry is invalid');
    return {history_base_revision:original??anchor,pr_anchor_revision:anchor};
  }
  return original!==undefined && original!==claim.base_revision ? {history_base_revision:original} : {};
}

async function verifyHistory(git,cwd,identity) {
  const {base_revision:base,revision,history_base_revision:original}=identity;
  const anchor=identity.ci_failed_revision??identity.pr_anchor_revision;
  if(original!==undefined) {
    await git(cwd,['merge-base','--is-ancestor',original,anchor??base]);
    if(anchor!==undefined) await git(cwd,['merge-base','--is-ancestor',anchor,base]);
  }
  await git(cwd,['merge-base','--is-ancestor',base,revision]);
}

async function planSnapshot(git,capsule,claim,seal) {
  const identity=(await git(capsule,['show','-s','--format=%H %T',claim.revision])).split(' ');
  if(identity.length!==2||identity[0]!==claim.revision||!sha.test(identity[1])||
      (claim.tree!==undefined&&claim.tree!==null&&claim.tree!==identity[1])) throw Error('Verifier source candidate tree mismatch');
  await verifyHistory(git,capsule,seal);
  const boundary=seal.history_base_revision??claim.base_revision;
  const history=(await git(capsule,['rev-list','--max-count=9',boundary+'..'+claim.revision])).split('\n').filter(Boolean);
  if(history.length>8||history.some(value=>!sha.test(value))) throw Error('Verifier source needs bounded exact ancestry');
  const snapshots=[...new Set([claim.revision,...history,boundary])];
  let checkoutBytes=0n,packBytes=0n;
  const blobs=new Set(),ids=new Set();
  for(const revision of snapshots) {
    const entries=(await git(capsule,['ls-tree','-r','-l','-z',revision])).split('\0').filter(Boolean);
    if(entries.length>100_000) throw Error('Verifier source tree exceeds its custody bound');
    for(const entry of entries) {
      const split=entry.indexOf('\t');
      const fields=entry.slice(0,split).split(/\s+/);
      const [mode,kind,id,bytes]=fields;
      const path=entry.slice(split+1);
      if(split<0||!['100644','100755'].includes(mode)||kind!=='blob'||!sha.test(id)||
          !/^\d{1,15}$/.test(bytes??'')||!safeTreePath(path)) throw Error('Verifier source contains a symlink, submodule or unsafe path');
      // Windows and macOS may map case/normalization variants to the same filesystem path.
      if(revision===claim.revision) {
        const key=path.normalize('NFC').toLowerCase();
        if(ids.has(key)) throw Error('Verifier source contains colliding checkout paths');
        ids.add(key);
        checkoutBytes+=BigInt(bytes)+4096n;
      }
      if(!blobs.has(id)){blobs.add(id);packBytes+=BigInt(bytes)+4096n;}
    }
  }
  return {tree:identity[1],checkoutBytes,required:checkoutBytes+packBytes*5n/4n+128n*miB};
}

async function standaloneObjects(gitDir) {
  const objects=await safeDir(join(gitDir,'objects'));
  const info=await safeDir(join(objects,'info'));
  const pack=await safeDir(join(objects,'pack'));
  return await metadata(join(info,'alternates'),4096,{optional:true})===null &&
    await metadata(join(info,'http-alternates'),4096,{optional:true})===null &&
    (await readdir(pack,{withFileTypes:true})).every(file=>file.isFile()&&!file.isSymbolicLink()&&!file.name.endsWith('.promisor'));
}

const custodyKey = claim => createHash('sha256')
  .update(JSON.stringify([claim.task_id,claim.attempt_id,claim.revision])).digest('hex').slice(0,40);

/** Read only verifier-created Git objects; never execute or consult its checkout config. */
export async function readVerifierDeliveryObjects({targetRoot,application,repository,claim}) {
  if(application!=='voyagewright'||repository!==defaultRepos[application]||claim?.repository!==repository||
      !isAbsolute(targetRoot??'')||samePath(parse(targetRoot).root,targetRoot)||
      !task.test(claim.task_id??'')||!attempt.test(claim.attempt_id??'')||
      ![claim.revision,claim.base_revision,claim.tree].every(value=>sha.test(value??'')))
    throw Error('Invalid delivery custody scope');
  await safeDir(targetRoot);
  const appRoot=await safeDir(join(targetRoot,application));
  const home=await safeDir(join(appRoot,custodyKey(claim)));
  const prior=JSON.parse(await metadata(join(home,'seal.json'),4096));
  const expected={application,repository,task_id:claim.task_id,attempt_id:claim.attempt_id,
    revision:claim.revision,base_revision:claim.base_revision,tree:claim.tree};
  if(!Object.entries(expected).every(([key,value])=>prior?.[key]===value)||
      await metadata(join(home,'interrupted.json'),4096,{optional:true})!==null)
    throw Error('Verifier delivery seal identity mismatch');
  const cwd=await safeDir(join(home,'checkout'));
  const gitDir=await safeDir(join(cwd,'.git'));
  const boundary=prior.history_base_revision??claim.base_revision;
  const anchors=[prior.ci_failed_revision,prior.pr_anchor_revision].filter(value=>value!==undefined);
  if(!sha.test(boundary) || (prior.history_base_revision!==undefined && (typeof prior.history_base_revision!=='string'||boundary===claim.revision)) ||
      anchors.length>1 || anchors.some(anchor=>prior.history_base_revision===undefined ||
        typeof anchor!=='string'||!sha.test(anchor)||anchor===claim.revision) ||
      await metadata(join(gitDir,'HEAD'),1024)!==claim.revision||
      await metadata(join(gitDir,'shallow'),4096)!==boundary||
      !await standaloneObjects(gitDir)) throw Error('Verifier delivery requires independent exact Git objects');
  const objectDir=join(gitDir,'objects');
  for(const entry of await readdir(objectDir,{withFileTypes:true})) {
    if(!entry.isDirectory()||entry.isSymbolicLink()||
        !/^(?:[a-f0-9]{2}|info|pack)$/.test(entry.name))
      throw Error('Untrusted verifier delivery object entry');
    const bucket=await safeDir(join(objectDir,entry.name));
    if(!(await readdir(bucket,{withFileTypes:true})).every(child=>child.isFile()&&!child.isSymbolicLink()))
      throw Error('Untrusted verifier delivery object entry');
  }
  // Delivery creates its own bare scratch repo. Keep the reviewed immediate
  // parent as its transfer boundary, not the extra history given to the reviewer.
  return {objectDir,shallowBase:claim.base_revision};
}

async function checkSealed({git,home,cwd,seal}) {
  const given=await metadata(join(home,'seal.json'),4096,{optional:true});
  if(given===null) throw Object.assign(Error('Verifier custody requires reconciliation before another transfer'),
    {code:'custody_reconciliation_required'});
  const prior=JSON.parse(given);
  if(!['application','repository','task_id','attempt_id','revision','base_revision','history_base_revision','ci_failed_revision','pr_anchor_revision'].every(key=>prior?.[key]===seal[key])||
      !sha.test(prior.tree??'')||(seal.tree!==null&&prior.tree!==seal.tree)) throw Error('Verifier custody seal identity mismatch');
  await safeDir(cwd);
  const gitDir=await safeDir(join(cwd,'.git'));
  if(!await standaloneObjects(gitDir)||
      await metadata(join(gitDir,'HEAD'),1024)!==seal.revision||
      await metadata(join(gitDir,'shallow'),4096)!==(seal.history_base_revision??seal.base_revision)||
      (await git(cwd,['remote']))!=='' || (await git(cwd,['rev-parse','HEAD^{tree}']))!==prior.tree ||
      (await git(cwd,['status','--porcelain=v1','--untracked-files=normal']))!=='') throw Error('Verifier custody seal requires an independent clean detached checkout');
  await verifyHistory(git,cwd,seal);
  return {cwd,tree:prior.tree};
}

/** Opt-in host trust: copy exact registered Git objects only; never execute candidate config, hooks or remotes. */
export async function prepareVerifierCustody({sourceRoot,targetRoot,gitBin,claim,application,repository,registryPath,
  checkStorage=verifierStorageReady,systemDrive=process.env.SystemDrive,signal,run=runFile,remove=rm,onDeferred,priorRequiredBytes}) {
  if(!Object.hasOwn(defaultRepos,application)||repository!==defaultRepos[application]||claim?.repository!==repository||
      !task.test(claim.task_id??'')||!attempt.test(claim.attempt_id??'')||!sha.test(claim.revision??'')||
      !sha.test(claim.base_revision??'')||!isAbsolute(sourceRoot)||!isAbsolute(targetRoot)||!isAbsolute(gitBin)||
      (registryPath!==undefined&&!isAbsolute(registryPath)))
    throw Error('Invalid verifier custody scope');
  const started=Date.now();
  const regular=verifierCustodyBudget(claim.lease_until,started);
  if(regular<=0||signal?.aborted) return null;
  let stageSignal=signal?AbortSignal.any([signal,AbortSignal.timeout(regular)]):AbortSignal.timeout(regular);
  const enoughTime=()=>!stageSignal.aborted;
  await Promise.all([safeDir(sourceRoot),safeDir(targetRoot)]);
  if(samePath(sourceRoot,targetRoot)||within(sourceRoot,targetRoot)||within(targetRoot,sourceRoot)||
      samePath(parse(sourceRoot).root,sourceRoot)||samePath(parse(targetRoot).root,targetRoot)||
      within(sourceRoot,gitBin)||within(targetRoot,gitBin)) throw Error('Verifier custody roots are not isolated');
  let git=safeGit(gitBin,stageSignal,run);
  const reserve=async requiredBytes=>{
    const ready=await checkStorage({targetRoot,systemDrive,requiredBytes});
    if(!ready&&requiredBytes<=BigInt(Number.MAX_SAFE_INTEGER))
      await onDeferred?.({kind:'workspace_storage_denied',required_bytes:Number(requiredBytes)});
    return ready;
  };
  if(!await reserve(0n))return null;
  const seal={application,repository,task_id:claim.task_id,attempt_id:claim.attempt_id,revision:claim.revision,
    base_revision:claim.base_revision,...custodyHistory(claim),tree:claim.tree??null};
  const appPath=await makeDir(join(targetRoot,application));
  // A full stack of long identifiers breaks valid Windows Git paths.
  const home=join(appPath,custodyKey(claim));
  const cwd=join(home,'checkout');
  if(await safeDir(home,{optional:true})) return checkSealed({git,home,cwd,seal});
  // This same-lease negative hint is only a statfs precheck. Once sufficient,
  // compute and verify the exact source plan again before allocating anything.
  if(Number.isSafeInteger(priorRequiredBytes)&&priorRequiredBytes>0&&!await reserve(BigInt(priorRequiredBytes)))return null;

  const identity=await sourceIdentity({sourceRoot,claim,repository,git,registryPath});
  if(!identity||!enoughTime()) return null;

  // Fresh capsule reads only the exact source's object directory, not its config or refs.
  // Keep one exact shallow boundary: the authorized original Task base when
  // continuing an earlier candidate, otherwise the immediate patch base.
  const capsule=await mkdtemp(join(appPath,'.transport-'));
  let ownsHome=false,complete=false,interrupted=false;
  try {
    await git(capsule,['init','--bare','--template=']);
    await writeFile(join(capsule,'objects','info','alternates'),identity.objects.replaceAll('\\','/')+'\n',{flag:'wx',mode:0o600});
    await writeFile(join(capsule,'shallow'),(seal.history_base_revision??claim.base_revision)+'\n',{flag:'wx',mode:0o600});
    await git(capsule,['update-ref','refs/heads/candidate',claim.revision]);
    // The capsule has no source config or promisor remote. Lazy fetch is
    // disabled; planning reads every tracked blob in each exact snapshot
    // and refuses missing objects before any fetch/checkout can begin.
    const plan=await planSnapshot(git,capsule,claim,seal);
    if(!enoughTime()||!await reserve(plan.required>minimumReserve?plan.required:minimumReserve))return null;
    // Large, registry-attested complete Voyage object closures may need more time to
    // move. The same absolute claim still leaves 20 minutes for independent review.
    const isLargeVoyage=application==='voyagewright'&&registryPath&&identity.partial&&plan.required>=largeVoyageThreshold;
    const custodyBudget=isLargeVoyage?verifierCustodyBudget(claim.lease_until,started,{largeVoyage:true}):regular;
    if(isLargeVoyage) {
      const remaining=started+custodyBudget-Date.now();
      if(remaining<=0||signal?.aborted)return null;
      stageSignal=signal?AbortSignal.any([signal,AbortSignal.timeout(remaining)]):AbortSignal.timeout(remaining);
      git=safeGit(gitBin,stageSignal,run);
    }
    // Directory allocation is exclusive. Never delete/overwrite another attempt's state.
    await mkdir(home,{mode:0o700});
    ownsHome=true;
    await makeDir(cwd);
    await git(cwd,['init','--template=']);
    if(process.platform==='win32') await git(cwd,['config','--local','core.longpaths','true']);
    // No source remotes, no hooks, no copied worktree metadata or environment.
    await git(cwd,['fetch','--update-shallow','--no-tags','--no-recurse-submodules','--no-write-fetch-head',
      pathToFileURL(capsule).href,'refs/heads/candidate:refs/ecc/candidate'],{timeout:custodyBudget});
    if(!enoughTime()||!await reserve(plan.checkoutBytes+64n*miB))return null;
    await verifyHistory(git,cwd,seal);
    await git(cwd,['checkout','--detach','--no-recurse-submodules',claim.revision],{timeout:custodyBudget});
    if(!enoughTime()||!await reserve(0n))return null;
    if(identity.partial) {
      if(!await standaloneObjects(await safeDir(join(cwd,'.git'))) ||
          (await git(cwd,['remote']))!=='') throw Error('Verifier snapshot must not depend on external Git objects');
      await git(cwd,['fsck','--connectivity-only','--no-reflogs','--no-dangling'],{timeout:custodyBudget});
      if(!enoughTime()||!await reserve(0n))return null;
    }
    const retained=await sourceIdentity({sourceRoot,claim,repository,git,registryPath});
    if(!retained||!samePath(retained.objects,identity.objects)||retained.revision!==identity.revision||retained.partial!==identity.partial)
      throw Error('Verifier source changed during custody transfer');
    await writeFile(join(home,'seal.json'),JSON.stringify({...seal,tree:plan.tree})+'\n',{flag:'wx',mode:0o600});
    const ready=await checkSealed({git,home,cwd,seal});
    complete=true;
    return ready;
  } catch(error) {
    interrupted=error.code==='custody_interrupted';
    if(interrupted&&ownsHome) {
      // A Windows upload-pack/index-pack child can survive an interrupted Git
      // parent. Retain both sides without reusing or deleting the prior attempt.
      await writeFile(join(home,'interrupted.json'),JSON.stringify({...seal,stage:error.custodyStage,capsule:basename(capsule)})+'\n',
        {flag:'wx',mode:0o600}).catch(()=>{});
    }
    throw error;
  } finally {
    if(!interrupted) {
      // Cleanup must never mask a primary fault. A busy private scratch
      // directory is retained; only these operation-owned paths are eligible.
      const cleanup=async path=>{
        if(await safeDir(path,{optional:true})) await remove(path,{recursive:true,force:true,maxRetries:3,retryDelay:200});
      };
      await cleanup(capsule).catch(()=>{});
      if(ownsHome&&!complete) await cleanup(home).catch(()=>{});
    }
  }
}
