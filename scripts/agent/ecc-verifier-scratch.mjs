import {execFile} from 'node:child_process';
import {lstat, mkdtemp, realpath, statfs} from 'node:fs/promises';
import {join,win32} from 'node:path';
import {promisify} from 'node:util';

const floor=30*1024**3, allowance=64*1024**2;
const runFile=promisify(execFile);
const localPath=path=>typeof path==='string'&&/^[A-Za-z]:[\\/]/.test(path)&&!/[\r\n;]/.test(path);
const normalized=path=>win32.normalize(path).replace(/[\\/]+$/,'').toLowerCase();
export function isolatedVerifierScratch(path, forbidden) {
  if(!localPath(path)||normalized(path)===normalized(win32.parse(path).root)) return false;
  const a=normalized(path);
  return forbidden.every(value=>{
    if(!localPath(value)) return false;
    const b=normalized(value);
    return a!==b&&!a.startsWith(b+'\\')&&!b.startsWith(a+'\\');
  });
}

export function verifierScratchAdmission(output) {
  try {
    const r=JSON.parse(output);
    return r?.allowed===true&&r.floorBytesEach===floor&&
      r.estimatedCBytes===allowance&&r.estimatedDBytes===allowance&&
      [r.cFreeBytes,r.dFreeBytes].every(n=>Number.isSafeInteger(n)&&n>floor+allowance);
  } catch {return false;}
}

export async function prepareVerifierScratch({root,guard,cwd,gitRoot,nodeRoot,systemRoot,systemDrive}) {
  if(process.platform!=='win32'||![root,guard,cwd,gitRoot,nodeRoot,systemRoot].every(localPath)||
      !/^[Cc]:$/.test(systemDrive??'')||!/^D:/i.test(root)||win32.extname(guard).toLowerCase()!=='.ps1')
    throw Error('Invalid dedicated Windows Verifier scratch or reserve guard');
  const [resolved,source,script]=await Promise.all([realpath(root),realpath(cwd),realpath(guard)]);
  if(normalized(resolved)!==normalized(root)||normalized(script)!==normalized(guard)||
      !isolatedVerifierScratch(resolved,[source,gitRoot,nodeRoot,systemRoot,script])||
      !(await lstat(resolved)).isDirectory()||!(await lstat(script)).isFile())
    throw Error('Verifier scratch must be an isolated, real directory and its guard a trusted local file');
  const shell=join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const {stdout}=await runFile(shell,['-NoProfile','-NonInteractive','-File',script,
    '-EstimatedCBytes',String(allowance),'-EstimatedDBytes',String(allowance)],{
    cwd:resolved,encoding:'utf8',timeout:10_000,maxBuffer:8192,windowsHide:true,
    env:Object.fromEntries(Object.entries(process.env).filter(([key])=>
      ['SYSTEMROOT','SYSTEMDRIVE','WINDIR','PATH','PATHEXT','COMSPEC','TEMP','TMP'].includes(key.toUpperCase()))),
  }).catch(()=>({stdout:''}));
  if(!verifierScratchAdmission(stdout)) throw Error('Verifier scratch reserve was not admitted');
  const scratch=await mkdtemp(join(resolved,'review-'));
  const stillSafe=async()=> (await Promise.all([systemDrive+'\\',scratch].map(path=>statfs(path,{bigint:true}))))
    .every(disk=>disk.bavail*disk.bsize>BigInt(floor+allowance));
  return {scratch,stillSafe};
}
