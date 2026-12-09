import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import test from 'node:test';
import {resolve} from 'node:path';
import {codexTaskPrompt} from './observatory-task-worker.mjs';
import {openObservatoryConnector} from './observatory-connector.mjs';

test('task title and objective precede boilerplate even with no naming API',()=>{
  const task={id:'task-1',title:'Repair chapter navigation',objective:'Keep scroll position.',acceptance:{criteria:[]}};
  const prompt=codexTaskPrompt(task,{id:'attempt-1'});
  assert.deepEqual(prompt.split('\n').slice(0,2),[task.title,task.objective]);
  assert.match(prompt,/dedicated checkout/);
  const long=codexTaskPrompt(task,{id:'attempt-1'},{objectiveSource:'.git/objective.json'});
  assert.equal(long.split('\n')[0],task.title);
  assert.match(long.split('\n')[1],/Read the complete objective/);
});

test('only fresh App Server threads receive a task title and unsupported naming is nonfatal',async()=>{
  const workspace=resolve('title-fixture');
  const title='Fix journal sync';
  const id='thread-29';
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),kill(){}});
  const requests=[];
  child.stdin.on('data',chunk=>{
    const req=JSON.parse(chunk); if(req.id===undefined)return;
    requests.push(req);
    const result=['thread/start','thread/resume'].includes(req.method) ?
      {thread:{id,ephemeral:false},sandbox:{type:'workspaceWrite',networkAccess:false,writableRoots:[workspace]}} : {};
    child.stdout.write(JSON.stringify(req.method==='thread/name/set' ?
      {id:req.id,error:{code:-32601,message:'Method not found'}} : {id:req.id,result})+'\n');
  });
  const connector=openObservatoryConnector({cwd:workspace,spawnProcess:()=>child});
  const probe=resumeSessionId=>connector.runWorkspaceTurn({cwd:workspace,prompt:title,title,resumeSessionId,
    onSession:()=>{throw Error('At model turn boundary');},signal:new AbortController().signal});
  try {
    await assert.rejects(probe(),/At model turn boundary/);
    await assert.rejects(probe(id),/At model turn boundary/);
    const names=requests.filter(req=>req.method==='thread/name/set');
    assert.equal(names.length,1);
    assert.deepEqual(names[0].params,{threadId:id,name:title});
    assert.deepEqual(requests.filter(x=>x.method.startsWith('thread/')).map(x=>x.method),
      ['thread/start','thread/name/set','thread/resume']);
  }finally{connector.close();}
});

test('fresh Codex chats can be filed under a project while the isolated cwd remains unchanged',async()=>{
  const workspace=resolve('ecc-isolated-checkout'), projectId='fd21b701-3215-417a-a413-0a17e02badbb', threadId='isolated-thread-1';
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),kill(){}});
  const requests=[];
  child.stdin.on('data',chunk=>{
    const req=JSON.parse(chunk);if(req.id===undefined)return;requests.push(req);
    const result=['thread/start','thread/resume'].includes(req.method) ?
      {cwd:workspace,thread:{id:threadId,ephemeral:false,projectId},sandbox:{type:'workspaceWrite',networkAccess:false,writableRoots:[workspace]}} : {};
    child.stdout.write(JSON.stringify({id:req.id,result})+'\n');
  });
  const connector=openObservatoryConnector({cwd:workspace,projectId,spawnProcess:()=>child});
  const probe=resumeSessionId=>connector.runWorkspaceTurn({cwd:workspace,prompt:'Smoke test',resumeSessionId,
    onSession:()=>{throw Error('At model turn boundary');},signal:new AbortController().signal});
  try {
    await assert.rejects(probe(),/At model turn boundary/);
    await assert.rejects(probe(threadId),/At model turn boundary/);
    const setup=requests.find(x=>x.method==='initialize');
    assert.equal(setup.params.capabilities?.experimentalApi,true);
    const fresh=requests.find(x=>x.method==='thread/start').params;
    assert.equal(fresh.projectId,projectId);
    assert.equal(fresh.cwd,workspace);
    assert.equal(fresh.sandbox,'workspace-write');
    assert.equal(fresh.approvalPolicy,'never');
    assert.equal(requests.find(x=>x.method==='thread/resume').params.projectId,undefined);
  } finally { connector.close(); }
});

test('worker accepts real App Server UUIDv7 project IDs without changing worker ID validation',async()=>{
  const {validCodexProjectId}=await import('./observatory-task-worker.mjs');
  assert.equal(validCodexProjectId('01a19619-4c0f-71a0-b546-a95e44143e64'),true);
  assert.equal(validCodexProjectId('fd21b701-3215-417a-a413-0a17e02badbb'),true);
  assert.equal(validCodexProjectId('g-p-example'),false);
  assert.equal(validCodexProjectId(null),false);
});

test('sends typed Local overrides and records the provider-confirmed settings only',async()=>{
  const workspace=resolve('ecc-model-check');
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),kill(){}});
  const requests=[];
  let model='gpt-5.6-luna',observed,catalog=[{model:'gpt-5.6-luna',supportedReasoningEfforts:[{reasoningEffort:'low'}]}];
  child.stdin.on('data',chunk=>{
    const req=JSON.parse(chunk);if(req.id===undefined)return;requests.push(req);
    const result=req.method==='thread/start'?{cwd:workspace,thread:{id:'test-local-thread'},model,modelProvider:'openai',
      reasoningEffort:'low',sandbox:{type:'workspaceWrite',networkAccess:false,writableRoots:[workspace]}}:
      req.method==='model/list'?{data:catalog,nextCursor:null}:{};
    child.stdout.write(JSON.stringify({id:req.id,result})+'\n');
  });
  const connector=openObservatoryConnector({cwd:workspace,spawnProcess:(_file,_args,{env})=>{
    assert.equal(env.COMMAND_CORE_SITE_SERVICE_TOKEN,undefined);return child;
  }});
  const start=()=>connector.runWorkspaceTurn({cwd:workspace,prompt:'Check override',model:'gpt-5.6-luna',thinking:'low',
    onSession:(_id,identity)=>{observed=identity;throw Error('At model turn boundary');},signal:new AbortController().signal});
  try {
    await assert.rejects(start(),/At model turn boundary/);
    assert.equal(observed.model,'gpt-5.6-luna');
    assert.equal(observed.thinking,'low');
    const params=requests.find(x=>x.method==='thread/start').params;
    assert.equal(params.model,'gpt-5.6-luna');
    assert.equal(params.config.model_reasoning_effort,'low');
    model='gpt-6-astra';
    await assert.rejects(start(),/did not confirm/);
    catalog=[];
    await assert.rejects(start(),{code:'codex_settings_unsupported'});
    assert.equal(requests.filter(x=>x.method==='thread/start').length,2);
    assert.equal(requests.filter(x=>x.method==='turn/start').length,0);
  } finally { connector.close(); }
});
