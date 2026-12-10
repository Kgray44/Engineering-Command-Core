import { randomUUID, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { atomicWriteFile } from './ecc-cloud-worker-fs.mjs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createCodexCloudModernAdapter } from './codex-cloud-modern-adapter.mjs';
import { openCommandCoreStageConnector } from './command-core-stage-connector.mjs';

const exec=promisify(execFile);
const hostRepos={ aetherwake:'Kgray44/Aetherwake', voyagewright:'Kgray44/treasurehuntSoT' };
const target='codex_cloud';
const sha=value=>createHash('sha256').update(value).digest('hex');
const boundId=/^[A-Za-z0-9_-]{6,128}$/;
const freshUuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const revisionId=/^[a-f0-9]{40}$/;
const sleepWithSignal=(ms,signal)=>sleep(ms,undefined,{signal});
const safeMessage = error => ({
  CLOUD_SUBMISSION_UNCERTAIN:'Cloud submission was not confirmed. Check Codex Cloud before trying this Task again.',
  CLOUD_BASE_DRIFT:'The remote branch no longer matches the Task revision. This Task was not submitted.',
  CLOUD_BOUNDARY:'Cloud worker could not confirm the approved application and claim. Nothing was submitted.',
  CLOUD_PROVIDER_ERROR:'Codex Cloud reported an error; review the Cloud task for details.',
  CLOUD_WAIT_EXPIRED:'The ECC time limit expired. If the Cloud task is still active, manage it in Codex Cloud.',
})[error?.code] ?? 'Cloud execution could not be verified. Check whether a Cloud task exists before retrying.';
const classified=code=>Object.assign(Error(code),{code});

export async function runCloudAttempt({claim, repository, adapter, report, peekBranch,
  signal, now=Date.now}) {
  const { task,attempt }=claim;
  let taskId, keeper, heartbeat=Promise.resolve();
  let stopHeartbeat;
  let dispatchStarted=false, providerFailed=false;
  const observe = () => report('heartbeat', taskId ? {cloud_task_id:taskId} : {});
  try {
    signal?.throwIfAborted();
    if (task.repository!==repository || attempt.executor!==target || !revisionId.test(attempt.revision) ||
        !Number.isSafeInteger(attempt.deadline)||attempt.deadline<=now()) throw classified('CLOUD_BOUNDARY');
    if (await peekBranch(signal)!==attempt.revision) throw classified('CLOUD_BASE_DRIFT');
    await observe();
    const ctl=new AbortController();
    stopHeartbeat=()=>ctl.abort();
    keeper=(async()=>{
      while(!ctl.signal.aborted){
        await sleepWithSignal(12_000,ctl.signal);
        heartbeat=observe();await heartbeat;
      }
    })().catch(()=>{ if(!ctl.signal.aborted) ctl.abort(); });
    const activeSignal=signal ? AbortSignal.any([signal,ctl.signal]) : ctl.signal;
    const prompt=[
      task.title,task.objective,'',
      'Work only in this Codex Cloud isolated checkout. The expected repository is '+repository+
      ' and exact base is '+attempt.revision+'. Before changing anything run git rev-parse HEAD; stop if it differs.',
      'Do not publish, push, merge, apply the patch elsewhere, request broader access, or access credentials.',
      'ECC will treat this result as review-only; completion does not authorize integration.',
      'Acceptance criteria:',...(task.acceptance?.criteria??[]).map(item=>item.description),
    ].join('\n');
    const deadlineSignal=AbortSignal.timeout(Math.min(attempt.deadline-now(), 2_147_483_647));
    const submitted=async ({taskId:id})=>{
      taskId=id;
      await heartbeat;
      await observe();
    };
    if(attempt.execution_thinking!=null)throw classified('CLOUD_BOUNDARY');
    dispatchStarted=true;
    const result=await adapter.submit({model:attempt.execution_model,attemptId:attempt.id,repository,revision:attempt.revision,prompt,
      signal:AbortSignal.any([activeSignal,deadlineSignal]),onSubmitted:submitted});
    if(!taskId)await submitted(result);
    providerFailed=result.state==='error' && Boolean(taskId);
    if(result.state!=='ready')throw classified('CLOUD_PROVIDER_ERROR');
    if (typeof result.summary!=='string'||!result.summary.trim()||Buffer.byteLength(result.summary)>2_000_000)
      throw classified('CLOUD_PROVIDER_ERROR');
    stopHeartbeat();await keeper;
    await report('finished',{result:'cloud_review',cloud_task_id:taskId,
      cloud_summary_sha256:sha(result.summary),cloud_summary_bytes:Buffer.byteLength(result.summary)});
  } catch(error) {
    taskId??=error?.taskId;
    stopHeartbeat?.();await keeper;
    if(signal?.aborted)return;
    const cloud_outcome=providerFailed?'provider_failed':dispatchStarted?'uncertain':'not_submitted';
    await report('failed',{failure_kind:'provider',failure:safeMessage(error),cloud_outcome,
      ...(taskId?{cloud_task_id:taskId}:{})});
  }
}

async function journalAt(directory) {
  await mkdir(directory,{recursive:true,mode:0o700});
  const file=id=>{if(!boundId.test(id))throw Error('Invalid journal key');return join(directory,id+'.json');};
  async function read(id){try{return JSON.parse(await readFile(file(id),'utf8'));}catch(error){if(error.code==='ENOENT')return undefined;throw error;}}
  return { read,
    async reserve(id,request){
      try{await writeFile(file(id),JSON.stringify({request}),{flag:'wx',mode:0o600});return true;}
      catch(error){if(error.code==='EEXIST')return false;throw error;}
    },
    async record(id,receipt){
      const row=await read(id);
      if(!row || (row.receipt && (row.receipt.threadId!==receipt.threadId || row.receipt.state!=='submitted' || receipt.state==='submitted')))
        throw Error('Cloud journal already settled or missing');
      await atomicWriteFile(file(id),JSON.stringify({...row,receipt}));
    },
  };
}

async function main(configFile) {
  if(!isAbsolute(configFile??''))throw Error('Supply an absolute approved Cloud relay profile');
  const cfg=JSON.parse(await readFile(configFile,'utf8'));
  const repository=hostRepos[cfg.application_id];
  if(cfg.enabled!==true||!repository||repository!==cfg.repository||!freshUuid.test(cfg.worker_id??'')||
      !isAbsolute(cfg.journal_directory??'')||!isAbsolute(cfg.checkout_directory??'')||!isAbsolute(cfg.codex_bin??'')||cfg.branch!=='main'||
      (cfg.verification_id!==undefined&&!freshUuid.test(cfg.verification_id)))throw Error('Cloud relay profile must bind exactly one qualified repository');
  const journal=await journalAt(cfg.journal_directory);
  const adapter=createCodexCloudModernAdapter({executable:cfg.codex_bin,cwd:cfg.checkout_directory,
    binding:{environmentId:cfg.environment_id,repository,branch:cfg.branch},journal});
  const provider=await exec(cfg.codex_bin,['--version'],{windowsHide:true,maxBuffer:8192});
  if(!/\bcodex-cli 0\.175\.0\b/.test(provider.stdout))throw Error('Qualify the installed Cloud CLI version before activation');
  const connector=openCommandCoreStageConnector({endpoint:cfg.worker_mcp_url,application:cfg.application_id,
    workerKey:process.env.AADS_TASK_WORKER_KEY,siteServiceToken:process.env.COMMAND_CORE_SITE_SERVICE_TOKEN});
  const controller=new AbortController();
  for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>controller.abort());
  const {signal}=controller;
  const invoke=request=>connector.call({request,...(cfg.verification_id?{verification:cfg.verification_id}:{})},'task_engine_v1',{signal});
  const pulse=state=>invoke({op:'worker_pulse',executor:target,worker_id:cfg.worker_id,worker_state:state});
  const peekBranch=async signal=>{
    const env={...process.env,GIT_TERMINAL_PROMPT:'0'};
    for(const key of ['AADS_TASK_WORKER_KEY','COMMAND_CORE_SITE_SERVICE_TOKEN','AADS_INTEGRATION_PUSH_TOKEN'])delete env[key];
    const {stdout}=await exec('git',['ls-remote','--exit-code','https://github.com/'+repository+'.git','refs/heads/'+cfg.branch],
      {env,signal,timeout:20_000,maxBuffer:8192,windowsHide:true});
    return stdout.trim().split(/\s+/)[0];
  };
  try{
    await connector.ready(signal);
    while(!signal.aborted){
      await pulse('available');
      const {claim}=await invoke({op:'claim',executor:target,execution_selectors:true,worker_id:cfg.worker_id,operation_id:randomUUID()});
      if(!claim){await sleepWithSignal(10_000,signal);continue;}
      await pulse('busy');
      const report=async(type,fields)=>{
        const request={op:'report',task_id:claim.task.id,attempt_id:claim.attempt.id,lease:claim.lease,
          operation_id:randomUUID(),report:{type,...fields}};
        try{return await invoke(request);}catch(error){if(signal.aborted||error.status===403||error.status===409)throw error;return invoke(request);}
      };
      await runCloudAttempt({claim,repository,adapter,report,peekBranch,signal});
    }
  }finally{connector.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  main(process.argv[2]).catch(()=>{console.error('ECC Cloud relay stopped; inspect the private worker profile and qualification.');process.exitCode=1;});
}
