import {execFile} from 'node:child_process';
import {mkdtemp,realpath,rm,stat,statfs,writeFile} from 'node:fs/promises';
import {dirname,isAbsolute,join,parse,relative,sep,delimiter} from 'node:path';
import {promisify} from 'node:util';
import {acquireVerifierCustodyUse,readVerifierDeliveryObjects} from './ecc-verifier-custody.mjs';

const exe=promisify(execFile),voyage='Kgray44/treasurehuntSoT';
const floor=30n*1024n**3n;
const sha=/^[a-f0-9]{40}$/u;
const uuid='[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const task=/^task_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const attempt=new RegExp('^attempt_'+uuid+'$','u');
const inside=(parent,child)=>{const p=relative(parent,child);return !p||(!isAbsolute(p)&&p!=='..'&&!p.startsWith('..'+sep));};
const samePath=(a,b)=>!relative(a,b)&&!relative(b,a);
const floorRoots=(path)=>process.platform==='win32'?[parse(path).root,process.env.SystemDrive&&process.env.SystemDrive+'\\']:[path];
async function storageReady(scratchRoot) {
  const roots=floorRoots(scratchRoot);
  if(roots.some(root=>!root))return false;
  const stats=await Promise.all([...new Set(roots)].map(path=>statfs(path,{bigint:true})));
  return stats.every(info=>info.bavail*info.bsize>=floor);
}

function sterileEnvironment(scratch) {
  const preserved=new Set(['PATH','PATHEXT','SYSTEMROOT','WINDIR','SYSTEMDRIVE','LANG']);
  const environment=Object.fromEntries(Object.entries(process.env).filter(([key])=>preserved.has(key.toUpperCase())));
  const nothing=process.platform==='win32'?'NUL':'/dev/null';
  return {...environment,HOME:scratch,USERPROFILE:scratch,TEMP:scratch,TMP:scratch,TMPDIR:scratch,
    GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:nothing,GIT_TERMINAL_PROMPT:'0',
    GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1'};
}

export async function readNativeDeliveryInventory({candidate,custodyRoot,scratchRoot,gitBin,signal,run=exe}) {
  if(candidate?.repository!==voyage||!task.test(candidate.task_id??'')||!attempt.test(candidate.attempt_id??'')||
      ![candidate.revision,candidate.base_revision,candidate.tree].every(value=>typeof value==='string'&&sha.test(value))||
      candidate.revision===candidate.base_revision||![candidate.task_version,candidate.spec_version].every(n=>Number.isSafeInteger(n)&&n>0)||
      ![custodyRoot,scratchRoot,gitBin].every(path=>typeof path==='string'&&isAbsolute(path))||
      (process.platform==='win32'&&![custodyRoot,scratchRoot].every(path=>/^D:[\\/]/iu.test(path)))||
      [custodyRoot,scratchRoot].some(path=>samePath(path,parse(path).root))||
      inside(custodyRoot,scratchRoot)||inside(scratchRoot,custodyRoot)||inside(custodyRoot,gitBin)||inside(scratchRoot,gitBin)||signal?.aborted)
    throw Error('Invalid native inventory custody scope');
  const actual=await Promise.all([custodyRoot,scratchRoot,gitBin].map(path=>realpath(path)));
  if(!actual.every((path,i)=>samePath(path,[custodyRoot,scratchRoot,gitBin][i]))||
      !(await stat(custodyRoot)).isDirectory()||!(await stat(scratchRoot)).isDirectory()||!(await stat(gitBin)).isFile()||
      !await storageReady(scratchRoot))throw Error('Unsafe native inventory storage');
  const claim={repository:voyage,task_id:candidate.task_id,attempt_id:candidate.attempt_id,
    revision:candidate.revision,base_revision:candidate.base_revision,tree:candidate.tree};
  const source={targetRoot:custodyRoot,application:'voyagewright',repository:voyage,claim};
  const release=await acquireVerifierCustodyUse({...source,waitMs:500,signal});
  let scratch;
  try {
    const {objectDir,shallowBase}=await readVerifierDeliveryObjects(source);
    if(objectDir.includes(delimiter)||shallowBase!==candidate.base_revision)throw Error('Invalid Git object custody boundary');
    if(!await storageReady(scratchRoot)||signal?.aborted)throw Error('Unsafe native inventory storage');
    scratch=await mkdtemp(join(scratchRoot,'.ecc-native-inventory-'));
    const env=sterileEnvironment(scratch);
    const git=(args,context=env)=>run(gitBin,[
      '--no-optional-locks','-c','core.fsmonitor=false','-c','core.commitGraph=false','-c','protocol.allow=never','-C',scratch,...args,
    ],{env:context,windowsHide:true,timeout:20_000,maxBuffer:16*1024,signal});
    await git(['init','--bare','--template=']);
    await writeFile(join(scratch,'shallow'),shallowBase+'\n',{flag:'wx'});
    const readEnv={...env,GIT_ALTERNATE_OBJECT_DIRECTORIES:objectDir};
    const identity=(await git(['show','--no-patch','--format=%H %P %T',candidate.revision],readEnv)).stdout.trim();
    if(identity!==[candidate.revision,candidate.base_revision,candidate.tree].join(' ')||
      (await git(['cat-file','-t',candidate.tree],readEnv)).stdout.trim()!=='tree')throw Error('Candidate object identity changed');
    const raw_inventory=(await git(['diff-tree','-r','--raw','--abbrev=40','--no-commit-id','--no-renames','-z',
      candidate.base_revision,candidate.revision],readEnv)).stdout;
    if(!raw_inventory.endsWith('\0')||raw_inventory.length>4140)throw Error('Native inventory is empty or exceeds its scope');
    return {task_id:candidate.task_id,task_version:candidate.task_version,attempt_id:candidate.attempt_id,
      spec_version:candidate.spec_version,revision:candidate.revision,base_revision:candidate.base_revision,
      tree:candidate.tree,raw_inventory};
  } finally {
    if(scratch&&samePath(dirname(scratch),scratchRoot)&&samePath(await realpath(scratch).catch(()=>''),scratch))
      await rm(scratch,{recursive:true,force:true}).catch(()=>{});
    await release().catch(()=>{});
  }
}
