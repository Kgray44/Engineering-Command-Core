import assert from 'node:assert/strict';
import test from 'node:test';
import { createCodexCloudModernAdapter } from './codex-cloud-modern-adapter.mjs';

const binding = { environmentId: 'a'.repeat(8)+'-aaaa-aaaa-aaaa-aaaaaaaaaaaa~asenvcfg_'+'a'.repeat(32), repository: 'Owner/Repo', branch: 'main' };
const input = { attemptId: 'attempt-1', repository: 'owner/repo', revision: 'a'.repeat(40), prompt: '--not a flag' };
const threadId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const emit = (opts, event) => opts.onLine(JSON.stringify(event));
const start = opts => emit(opts, { type:'thread.started', thread_id:threadId });
const turn = opts => emit(opts, { type:'turn.started' });
const complete = opts => emit(opts, { type:'turn.completed', usage:{} });
function harness(run, options={}) {
  const records = new Map();
  const calls = [];
  const adapter = createCodexCloudModernAdapter({
    executable:process.execPath,cwd:process.cwd(),binding,
    journal:{
      reserve(id,request){if(records.has(id))return false;records.set(id,{request});return true},
      record(id,receipt){records.get(id).receipt=receipt},
      read(id){return records.get(id)}
    },
    run:async(exe,args,opts)=>{calls.push({exe,args,opts});return run(opts,records)},
    ...options,
  });
  return {adapter,records,calls};
}

test('streams native JSON, records thread before turn completion, and returns review-only evidence', async () => {
  let observed;
  const {adapter,calls} = harness(async(opts,records) => {
    await start(opts);
    assert.equal(records.get(input.attemptId).receipt.state,'submitted');
    assert.equal(observed,threadId);
    await turn(opts);
    await emit(opts,{type:'item.completed',item:{type:'command_execution',aggregated_output:'untrusted log'}});
    await emit(opts,{type:'item.completed',item:{type:'agent_message',text:'Review only'}});
    await complete(opts);
    return {code:0};
  });
  const result=await adapter.submit({...input,onSubmitted:r=>{observed=r.threadId}});
  assert.deepEqual(calls[0].args,['exec','--cloud','--env',binding.environmentId,'--json','-']);
  assert.equal(calls[0].opts.input,input.prompt);
  assert.deepEqual(result,{threadId,taskId:threadId,state:'ready',candidateEligible:false,reason:'exact_provider_base_unattested',summary:'Review only'});
  assert.deepEqual(await adapter.submit(input),result);
  assert.equal(calls.length,1);
});

test('on disconnect after recognizable receipt, never launch or resume the reserved attempt', async () => {
  const {adapter,calls}=harness(async opts=>{await start(opts);throw Error('transport disconnected')});
  const unknown={code:'CLOUD_SUBMISSION_UNCERTAIN',taskId:threadId};
  await assert.rejects(adapter.submit(input),unknown);
  await assert.rejects(adapter.submit(input),unknown);
  assert.equal(calls.length,1);
});

test('invalid bindings, task IDs, and unconfirmed JSON are not actionable', async () => {
  const {adapter,calls}=harness(async opts=>{
    await emit(opts,{type:'thread.started',thread_id:'-malicious'});
    return {code:0};
  });
  await assert.rejects(adapter.submit({...input,repository:'Owner/Other'}),/repository/);
  await assert.rejects(adapter.submit(input),{code:'CLOUD_SUBMISSION_UNCERTAIN'});
  await assert.rejects(adapter.submit({...input,prompt:'different'}),{code:'CLOUD_BINDING_MISMATCH'});
  assert.equal(calls.length,1);
});

test('provider terminal failure is reportable, not eligible for candidates', async () => {
  const {adapter}=harness(async opts=>{
    await start(opts);
    await turn(opts);
    await emit(opts,{type:'turn.failed',error:{message:'internal detail'}});
    return {code:1};
  });
  assert.deepEqual(await adapter.submit(input),{
    threadId,taskId:threadId,state:'error',candidateEligible:false,
    reason:'exact_provider_base_unattested',summary:'',
  });
});

test('injected transport cannot bypass stream bounds', async () => {
  const {adapter}=harness(async opts=>{
    await start(opts);
    await emit(opts,{type:'item.completed',item:{type:'agent_message',text:'x'.repeat(250)}});
    return {code:0};
  },{maxOutputBytes:128});
  await assert.rejects(adapter.submit(input),{code:'CLOUD_SUBMISSION_UNCERTAIN',taskId:threadId});
});

test('after terminal event, process failures cannot masquerade as success', async () => {
  const {adapter}=harness(async opts=>{
    await start(opts);await turn(opts);await complete(opts);
    return {code:1};
  });
  await assert.rejects(adapter.submit(input),{code:'CLOUD_SUBMISSION_UNCERTAIN',taskId:threadId});
});

test('two contenders cannot launch the same attempt while the first waits for a receipt', async () => {
  let release, announce;
  const waiting=new Promise(resolve=>{announce=resolve});
  const gate=new Promise(resolve=>{release=resolve});
  const {adapter,calls}=harness(async opts=>{
    announce(); await gate;
    await start(opts); await turn(opts); await complete(opts);
    return {code:0};
  });
  const running=adapter.submit(input);
  await waiting;
  await assert.rejects(adapter.submit(input),{code:'CLOUD_SUBMISSION_UNCERTAIN'});
  release();
  assert.equal((await running).taskId,threadId);
  assert.equal(calls.length,1);
});

test('uses typed Cloud model override and ties retry receipt to the original choice',async()=>{
  const {adapter,calls}=harness(async opts=>{await start(opts);await turn(opts);await complete(opts);return {code:0};});
  await assert.rejects(adapter.submit({...input,model:'--unsupported'}),/unavailable/);
  const settings={...input,model:'gpt-6.2-astra'};
  await adapter.submit(settings);
  assert.deepEqual(calls[0].args,['exec','--cloud','--env',binding.environmentId,'--model','gpt-6.2-astra','--json','-']);
  await assert.rejects(adapter.submit({...input,model:'gpt-6.2-sol'}),{code:'CLOUD_BINDING_MISMATCH'});
  await assert.rejects(adapter.submit(input),{code:'CLOUD_BINDING_MISMATCH'});
  assert.equal(calls.length,1);
});
