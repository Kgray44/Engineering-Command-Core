import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inspectVerifierTrace, verifierCommand, retryVerifierPoll, verifierFailureClass} from './ecc-verifier-worker.mjs';

const start={type:'thread.started',thread_id:'22222222-2222-4222-8222-222222222222'};
const done={type:'item.completed',item:{type:'agent_message',text:JSON.stringify({outcome:'passed',criteria:[]})}};
const turn={type:'turn.completed',usage:{input_tokens:90,cached_input_tokens:40,output_tokens:10,reasoning_output_tokens:2}};
test('review always uses a fresh headless read-only session with structured output',()=>{
  const {args,env}=verifierCommand({cwd:'/tmp/pin',schema:'/tmp/schema.json',model:'gpt-6.2-sol',thinking:'low',parentEnv:{
    PATH:'/bin',HOME:'/home/test',OBSERVATORY_VERIFIER_WORKER_KEY:'secret',GH_TOKEN:'github',
  }});
  assert.ok(args.includes('read-only'));
  assert.ok(args.includes('--output-schema'));
  assert.ok(!args.includes('resume'));
  assert.equal(env.OBSERVATORY_VERIFIER_WORKER_KEY,undefined);
  assert.equal(env.GH_TOKEN,undefined);
});
test('trace requires an independent completed native session and real non-overlapping usage totals',()=>{
  const events=[start,done,turn];
  assert.deepEqual(inspectVerifierTrace(events, '11111111-1111-4111-8111-111111111111').usage, {
    input_tokens:90,cached_input_tokens:40,output_tokens:10,reasoning_output_tokens:2,
  });
  assert.throws(()=>inspectVerifierTrace(events,start.thread_id),/Independent/);
  assert.throws(()=>inspectVerifierTrace([start,done],''),/completed/);
  assert.throws(()=>inspectVerifierTrace([...events,{type:'turn.failed'}],''),/failed/);
});

test('an explicit provider model rejection is actionable but ordinary tool and agent text is not authority',()=>{
  const provider={type:'error',status:400,error:{type:'invalid_request_error',code:'model_not_found',
    subreason:'model_not_in_accessible_catalog',message:'Internal provider response must stay private'}};
  for(const event of [{type:'error',message:JSON.stringify(provider)},{type:'turn.failed',error:{message:JSON.stringify(provider)}}]){
    assert.throws(()=>inspectVerifierTrace([start,event],''),error=>
      verifierFailureClass(error)==='model_unavailable' &&
      !error.message.includes('Internal provider response'));
  }
  for(const event of [{type:'turn.failed',error:{message:'model_not_found'}},
    {type:'item.completed',item:{type:'command_execution',aggregated_output:JSON.stringify(provider)}}]){
    assert.throws(()=>inspectVerifierTrace([start,event],''),error=>verifierFailureClass(error)!=='model_unavailable');
  }
});

test('lost result response replays identical report without launching another review',async()=>{
  const {runVerifierCycle}=await import('./ecc-verifier-worker.mjs');
  let record, launches=0, sends=0, released=0;
  const store={load:async()=>record,save:async value=>{record=structuredClone(value);}};
  const claim={id:'review',task_id:'task',repository:'owner/repo'};
  const transport=async body=>{
    if(body.op==='claim') return {claim};
    sends++;
    assert.equal(released,1,'checkout lock released before network mutation');
    if(sends===1) throw Error('lost report response');
    assert.deepEqual(body.report,{outcome:'passed'});
    return {review:{state:'passed'}};
  };
  const options={store,transport,releaseWorkspace:async()=>{released++;},resolveWorkspace:async()=>'/tmp/pin',execute:async()=>{launches++;return {outcome:'passed'};}};
  await assert.rejects(runVerifierCycle(options),/lost report/);
  assert.equal(record.phase,'report');
  assert.equal((await runVerifierCycle(options)).review.state,'passed');
  assert.equal(launches,1);
});
test('uncertain native start is left for reconciliation and is not resubmitted',async()=>{
  const {runVerifierCycle}=await import('./ecc-verifier-worker.mjs');
  const store={load:async()=>({phase:'starting',receipt:'prior',claim:{id:'review'}}),save:async()=>assert.fail('unexpected write')};
  const result=await runVerifierCycle({store,transport:()=>assert.fail('unexpected dispatch'),resolveWorkspace:()=>assert.fail('unexpected checkout')});
  assert.equal(result.status,'reconciliation_required');
});

test('Windows selects explicit MXC and the narrow named profile, never generic fallback',()=>{
  const ROOT=String.raw`C:\Windows`, GIT=String.raw`C:\Program Files\Git`, NODE=String.raw`C:\Program Files\nodejs`;
  const {args,env}=verifierCommand({cwd:'D:/isolated',schema:'D:/answer.json',windowsIsolation:{gitRoot:GIT,nodeRoot:NODE},
    parentEnv:{SystemRoot:ROOT,PATH:'system',ECC_VERIFIER_WORKER_KEY:'never share this'}});
  assert.ok(args.includes('windows.sandbox="mxc"'));
  assert.ok(args.includes('default_permissions="ecc-review"'));
  assert.match(args.find(x=>x.startsWith('permissions.ecc-review.filesystem=')), /":root" = "deny"/);
  assert.ok(args.includes('permissions.ecc-review.network.enabled=false'));
  assert.ok(!args.includes('--sandbox'));
  assert.equal(env.ECC_VERIFIER_WORKER_KEY,undefined);
  assert.throws(()=>verifierCommand({cwd:'D:/isolated',schema:'D:/answer.json',windowsIsolation:{gitRoot:GIT,nodeRoot:NODE},parentEnv:{}}),/tool roots/);
});

test('expired admitted review releases its supervisor slot',async()=>{
  const {runVerifierCycle}=await import('./ecc-verifier-worker.mjs');
  const reviewId='expired-review';
  let record={
    phase:'admitted',
    receipt:'prior-receipt',
    claim:{id:reviewId,lease_until:'2000-01-01T00:00:00.000Z'},
  };
  let workspaceResolutions=0;
  const result=await runVerifierCycle({
    store:{load:async()=>structuredClone(record),save:async value=>{record=structuredClone(value);}},
    transport:async()=>assert.fail('unexpected dispatch'),
    resolveWorkspace:async()=>{workspaceResolutions++;return null;},
    execute:async()=>assert.fail('unexpected review launch'),
  });
  assert.equal(result.status,'claim_expired');
  assert.equal(record.phase,'idle');
  assert.equal(workspaceResolutions,0);
  assert.equal(result.claim_id,reviewId);
});

test('malformed admitted review lease refuses execution',async()=>{
  const {runVerifierCycle}=await import('./ecc-verifier-worker.mjs');
  const reviewId='malformed-lease-review';
  const checkpoint={
    phase:'admitted',
    receipt:'prior-receipt',
    claim:{id:reviewId,lease_until:'not-a-timestamp'},
  };
  let record=structuredClone(checkpoint);
  let workspaceResolutions=0;
  const result=await runVerifierCycle({
    store:{load:async()=>structuredClone(record),save:async value=>{record=structuredClone(value);}},
    transport:async()=>assert.fail('unexpected dispatch'),
    resolveWorkspace:async()=>{workspaceResolutions++;return null;},
    execute:async()=>assert.fail('unexpected review launch'),
  });
  assert.equal(result.status,'invalid_claim');
  assert.deepEqual(record,checkpoint);
  assert.equal(workspaceResolutions,0);
  assert.equal(result.claim_id,reviewId);
});

test('structured native observations retain attribution without carrying output, commands or reasoning',async()=>{
  const {observeVerifierTrace}=await import('./ecc-verifier-worker.mjs');
  const events=[];
  let clock=0;
  const observe=observeVerifierTrace({criteria:[{id:'proof-1'}]},event=>events.push(event),()=>clock);
  await observe({type:'turn.started'});
  await observe({type:'item.completed',item:{type:'reasoning',text:'private reasoning'}});
  await observe({type:'item.completed',item:{type:'agent_message',text:'Verification progress: {"criterion_id":"another"}'}});
  await observe({type:'item.completed',item:{type:'agent_message',text:'Verification progress: {"criterion_id":"proof-1"}'}});
  await observe({type:'item.started',item:{type:'command_execution',id:'run-1',command:'node --test tests/example.test.mjs'}});
  clock=231;
  const footer=['# tests 4','# suites 1','# pass 1','# fail 1','# cancelled 0','# skipped 1','# todo 1','# duration_ms 23.012'].join('\n');
  await observe({type:'item.completed',item:{type:'command_execution',id:'run-1',exit_code:1,
    aggregated_output:'TAP version 13\n# Bearer clear-test-secret\n'+footer+'\n'}});
  assert.deepEqual(events.map(item=>item.kind), ['investigation_started','objective_started','command_started','command_completed']);
  assert.equal(events[1].criterion_id,'proof-1');
  assert.equal(events[2].command_id,events[3].command_id);
  assert.equal(events[3].suite,'node_test');
  assert.equal(events[3].duration_ms,231);
  assert.equal(events[3].exit_code,1);
  assert.deepEqual(events[3].counts,{total:4,suites:1,passed:1,failed:1,cancelled:0,skipped:1,todo:1});
  assert.doesNotMatch(JSON.stringify(events),/private reasoning|clear-test-secret|example\.test/);
});

test('ambiguous or inconsistent native output has no inferred test counts',async()=>{
  const {nodeVerifierCounts}=await import('./ecc-verifier-worker.mjs');
  const summary=['# tests 1','# suites 0','# pass 1','# fail 0','# cancelled 0','# skipped 0','# todo 0','# duration_ms 23.012'].join('\n');
  assert.equal(nodeVerifierCounts('unmarked output\n'+summary),undefined);
  assert.equal(nodeVerifierCounts('TAP version 13\n'+summary+'\n'+summary),undefined);
  assert.equal(nodeVerifierCounts('TAP version 13\n'+summary.replace('# tests 1','# tests 2')),undefined);
  assert.deepEqual(nodeVerifierCounts(summary.replaceAll('# ', 'ℹ ')),
    {total:1,suites:0,passed:1,failed:0,cancelled:0,skipped:0,todo:0});
});

test('reconnect replays durable observations and a lost report response without rerunning native review',async()=>{
  const {runVerifierCycle}=await import('./ecc-verifier-worker.mjs');
  let checkpoint, launches=0, reportAttempts=0, eventAttempts=0;
  const workerId=crypto.randomUUID(), reviewId=crypto.randomUUID(), allSent=[];
  const transport=async request=>{
    if (request.op==='claim') return {claim:{id:reviewId,criteria:[],lease_until:new Date(Date.now()+60_000).toISOString()}};
    if (request.op==='events') {
      allSent.push(...request.events.map(item=>item.id));
      if (++eventAttempts<=2) throw Error('Telemetry connection interrupted');
      return {accepted:true};
    }
    if (request.op==='report') {
      if (++reportAttempts===1) throw Error('Report acknowledgment lost');
      return {review:{id:reviewId}};
    }
    return {accepted:true};
  };
  const options={workerId,transport,resolveWorkspace:async()=>({cwd:'/tmp/pin'}),
    store:{load:async()=>structuredClone(checkpoint),save:async value=>{checkpoint=structuredClone(value);}},
    execute:async({onEvent})=>{launches++;await onEvent({kind:'investigation_started'});return {outcome:'passed'};}};
  await assert.rejects(runVerifierCycle(options),/Report acknowledgment lost/);
  assert.equal(checkpoint.phase,'report');
  assert.equal((await runVerifierCycle(options)).status,'reported');
  assert.equal(launches,1);
  assert.ok((new Set(allSent)).size<allSent.length);
});
test('Windows guarded review scratch is the only added write root and shell temp location',()=>{
  const scratch='D:/verifier/scratch/review-new';
  const {args,env}=verifierCommand({cwd:'D:/verifier/source',schema:'D:/schema.json',parentEnv:{
    SYSTEMROOT:'C:/Windows',TEMP:'C:/old-temp',TMP:'C:/other-temp',GH_TOKEN:'not inherited',
  },windowsIsolation:{gitRoot:'C:/Tools/Git',nodeRoot:'C:/Tools/Node',scratch}});
  const filesystem=args.find(x=>x.startsWith('permissions.ecc-review.filesystem='));
  assert.match(filesystem, /":workspace_roots" = \{ "\." = "read" \}/);
  assert.deepEqual([...filesystem.matchAll(/"([^"]+)" = "write"/g)].map(m=>m[1]),[scratch]);
  for(const key of ['TEMP','TMP','TMPDIR']) assert.ok(args.includes('shell_environment_policy.set.'+key+'="D:/verifier/scratch/review-new"'));
  assert.ok(args.includes('permissions.ecc-review.network.enabled=false'));
  assert.equal(env.GH_TOKEN,undefined);
  assert.throws(()=>verifierCommand({cwd:'D:/verifier/source',schema:'D:/schema.json',parentEnv:{SYSTEMROOT:'C:/Windows'},
    windowsIsolation:{gitRoot:'C:/Tools/Git',nodeRoot:'C:/Tools/Node',scratch:'D:/verifier'}}),/scratch/i);
  assert.throws(()=>verifierCommand({cwd:'D:/verifier/source',schema:'D:/schema.json',parentEnv:{SYSTEMROOT:'C:/Windows'},
    windowsIsolation:{gitRoot:'C:/Tools/Git',nodeRoot:'C:/Tools/Node',scratch:'D:/verifier/source/temp'}}),/scratch/i);
});

test('installed reserve decision is denied on malformed receipt, omitted or insufficient reserve', async()=>{
  const {verifierScratchAdmission}=await import('./ecc-verifier-scratch.mjs');
  const floor=30*1024**3, write=64*1024**2, enough=floor+2*write;
  const ok={allowed:true,floorBytesEach:floor,cFreeBytes:enough,dFreeBytes:enough,estimatedCBytes:write,estimatedDBytes:write};
  assert.equal(verifierScratchAdmission(JSON.stringify(ok)),true);
  for (const change of [{allowed:false},{floorBytesEach:floor-1},{cFreeBytes:floor+write},{dFreeBytes:floor+write},{estimatedDBytes:0},{dFreeBytes:undefined}]){
    assert.equal(verifierScratchAdmission(JSON.stringify({...ok,...change})),false);
  }
  assert.equal(verifierScratchAdmission('allowed'),false);
});

test('Verifier polling absorbs bounded transient transport errors with the same receipt',async()=>{
  const seen=[], waits=[], receipt='a1ff2e67-070d-4fa7-8595-319b72a05a70';
  const result=await retryVerifierPoll('claim',async()=>{
    seen.push(receipt);
    if(seen.length===1)throw Object.assign(Error('do not disclose'),{status:503});
    if(seen.length===2)throw new DOMException('do not disclose','TimeoutError');
    return {claim:null};
  },{pause:async ms=>waits.push(ms)});
  assert.deepEqual(result,{claim:null});
  assert.deepEqual(seen,[receipt,receipt,receipt]);
  assert.deepEqual(waits,[1_000,4_000]);
  let sends=0;
  await assert.rejects(()=>retryVerifierPoll('discover',async()=>{
    sends++;
    throw Object.assign(Error('not for logs'),{status:503});
  },{pause:async()=>{}}));
  assert.equal(sends,4);
});

test('Verifier never retries auth, policy, cancellation or an uncertain mutation',async()=>{
  for(const [op,error] of [['claim',{status:401}],['claim',{status:409}],['claim',{name:'AbortError'}],
    ['report',{status:503}],['interrupt',{status:503}],['discover',{code:'EPERM'}]]) {
    let sends=0;
    await assert.rejects(()=>retryVerifierPoll(op,async()=>{sends++;throw Object.assign(Error('secret'),error)},
      {pause:async()=>assert.fail('No backoff for unsafe or terminal errors')}));
    assert.equal(sends,1);
  }
  assert.equal(verifierFailureClass(Object.assign(Error('secret'),{status:403})),'http_403');
  assert.equal(verifierFailureClass(Object.assign(Error('secret'),{cause:{code:'ECONNRESET'}})),'transport_reset');
  assert.equal(verifierFailureClass(Error('secret')),'unclassified');
});

test('Verifier recovers from unusable gateway framing without accepting a mismatched reply', async()=>{
  const {openCommandCoreStageConnector}=await import('./command-core-stage-connector.mjs');
  const seen=[];
  const connector=openCommandCoreStageConnector({
    endpoint:'https://ecc.example.chatgpt.site/worker/mcp',application:'aetherwake',workerKey:'fixture-key',siteServiceToken:'fixture-token',
    fetcher:async (_url,req)=>{
      const request=JSON.parse(req.body);seen.push(request.id);
      if(seen.length===1)return new Response('<html>gateway</html>',{status:200});
      if(seen.length===2)return Response.json({jsonrpc:'2.0',id:request.id+1,result:{supportedVersions:['2026-07-28']}});
      return Response.json({jsonrpc:'2.0',id:request.id,result:{supportedVersions:['2026-07-28']}});
    },
  });
  const waits=[];
  await retryVerifierPoll('discover',()=>connector.ready(),{pause:async ms=>waits.push(ms)});
  assert.deepEqual(seen,[1,2,3]);
  assert.deepEqual(waits,[1_000,4_000]);
  assert.equal(verifierFailureClass(Object.assign(Error('sensitive text'),{code:'ecc_invalid_rpc_envelope'})),'gateway_envelope');
});
test('Verifier does not treat a correctly correlated RPC rejection as a transient gateway frame',async()=>{
  const {openCommandCoreStageConnector}=await import('./command-core-stage-connector.mjs');
  let sends=0;
  const connector=openCommandCoreStageConnector({
    endpoint:'https://ecc.example.chatgpt.site/worker/mcp',application:'aetherwake',workerKey:'fixture-key',siteServiceToken:'fixture-token',
    fetcher:async (_url,req)=>{
      sends++;
      return Response.json({jsonrpc:'2.0',id:JSON.parse(req.body).id,error:{code:-32000,message:'policy rejection'}});
    },
  });
  await assert.rejects(()=>retryVerifierPoll('discover',()=>connector.ready(),{pause:async()=>assert.fail('should not retry')}),
    {code:'ecc_rpc_denied'});
  assert.equal(sends,1);
});

for(const interruption of [undefined,'storage_reserve_lost','model_unavailable'])test('a durable interrupted review waits out a transport outage without rerunning the model: '+(interruption??'ordinary stop'),async()=>{
  const {runVerifierCycle}=await import('./ecc-verifier-worker.mjs');
  const check={phase:'interrupt',receipt:'same-receipt',claim:{id:'same-review',lease_until:'2099-01-01T00:00:00Z'},...(interruption?{interrupt_reason:interruption}:{})};
  let record=check, calls=0;
  const options={store:{load:async()=>record,save:async value=>{record=value;}},
    workerId:'worker',resolveWorkspace:async()=>assert.fail('No checkout retry'),execute:async()=>assert.fail('No model retry'),
    transport:async value=>{
      assert.deepEqual(value,{op:'interrupt',id:'same-review',receipt:'same-receipt',worker_id:'worker',reason:interruption??'execution_stopped'});
      if(calls++===0) throw new TypeError('fetch failed');
      return {accepted:true};
    }};
  assert.equal((await runVerifierCycle(options)).status,'receipt_deferred');
  assert.deepEqual(record,check);
  assert.deepEqual(await runVerifierCycle(options),{status:'interrupted',claim_id:'same-review',...(interruption?{reason:interruption}:{})});
  assert.equal(record.phase,'complete');
});


test('expired ambiguous native start releases only the expired receipt without replaying a review',async()=>{
  const {runVerifierCycle}=await import('./ecc-verifier-worker.mjs');
  let record={phase:'starting',receipt:'prior',claim:{id:'review',lease_until:'2000-01-01T00:00:00Z'}};
  const result=await runVerifierCycle({workerId:'worker',store:{load:async()=>record,save:async v=>{record=v;}},
    transport:async()=>assert.fail('No new dispatch from an ambiguous receipt'),
    resolveWorkspace:async()=>assert.fail('No checkout'),execute:async()=>assert.fail('No native re-execution')});
  assert.equal(result.status,'claim_expired');
  assert.equal(record.phase,'complete');
  assert.equal(record.review_id,'review');
});

test('custody-only checkpoint uses no model and durably replays only the sealed tree receipt',async()=>{
  const {runVerifierCycle}=await import('./ecc-verifier-worker.mjs');
  let saved, inspections=0, reports=0;
  const claim={id:'review',purpose:'custody',base_revision:'a'.repeat(40),revision:'b'.repeat(40)};
  const report={kind:'custody_sealed',tree:'c'.repeat(40),base:claim.base_revision,revision:claim.revision};
  const cycle={store:{load:async()=>saved,save:async v=>{saved=structuredClone(v);}},resolveWorkspace:async()=>({cwd:'D:/sealed'}),
    execute:async()=>assert.fail('custody must never invoke the semantic Verifier'),
    confirmCustody:async({claim:current})=>{assert.deepEqual(current,claim);inspections++;return report;},
    transport:async body=>{
      if(body.op==='claim')return {claim};
      assert.equal(body.op,'report');
      assert.deepEqual(body.report,report);
      reports++;
      if(reports===1)throw Error('acknowledgement lost');
      return {review:{purpose:'custody',outcome:'custody-sealed'}};
    }};
  await assert.rejects(runVerifierCycle(cycle),/acknowledgement lost/);
  assert.equal(saved.phase,'report');
  assert.equal((await runVerifierCycle(cycle)).review.outcome,'custody-sealed');
  assert.equal(inspections,1);
});

test('a slow custody checkout continues heartbeating and reports its phase before a model runs', async()=>{
  const {runVerifierCycle}=await import('./ecc-verifier-worker.mjs');
  let record={phase:'admitted',receipt:'receipt',claim:{id:'review',lease_until:new Date(Date.now()+60_000).toISOString()}};
  let resolving=false,pingsDuringPreparation=0,modelStarts=0;
  const seen=[];
  const result=await runVerifierCycle({
    store:{load:async()=>record,save:async value=>{record=structuredClone(value);}},
    workerId:'worker',heartbeatIntervalMs:5,
    transport:async req=>{
      if(req.op==='heartbeat'&&resolving&&req.id==='review'&&req.receipt==='receipt')pingsDuringPreparation++;
      if(req.op==='events')seen.push(...req.events.map(e=>e.kind));
      return {accepted:true};
    },
    resolveWorkspace:async()=>{
      resolving=true;
      await new Promise(resolve=>setTimeout(resolve,45));
      resolving=false;
      return null;
    },
    execute:async()=>{modelStarts++;},
  });
  assert.equal(result.status,'workspace_unavailable');
  assert.equal(modelStarts,0);
  assert.ok(pingsDuringPreparation>=1,'the active lease must receive a heartbeat while the checkout is in progress');
  assert.deepEqual(seen,['workspace_preparing','workspace_unavailable']);
  assert.equal(record.phase,'admitted');
});

test('explicit Verifier storage denial reports the required write budget, not a generic wait',async()=>{
  const {runVerifierCycle}=await import('./ecc-verifier-worker.mjs');
  let record={phase:'admitted',receipt:'receipt',claim:{id:'review',lease_until:new Date(Date.now()+60_000).toISOString()}};
  let executes=0;
  const result=await runVerifierCycle({
    workerId:'worker',
    store:{load:async()=>record,save:async value=>{record=structuredClone(value);}},
    transport:async()=>({accepted:true}),
    resolveWorkspace:async(_claim,observe)=>{if(observe)await observe({kind:'workspace_storage_denied',required_bytes:28359906427});return null;},
    execute:async()=>{executes++;},
  });
  assert.equal(result.status,'workspace_storage_denied');
  assert.equal(executes,0);
  assert.deepEqual(record.observations.map(({kind,required_bytes})=>({kind,required_bytes})),[
    {kind:'workspace_preparing',required_bytes:undefined},{kind:'workspace_storage_denied',required_bytes:28359906427}]);
});

test('same admitted lease uses a local storage deferral hint and still heartbeats; a changed attempt cannot inherit it',async()=>{
  const {runVerifierCycle}=await import('./ecc-verifier-worker.mjs');
  const claim={id:crypto.randomUUID(),repository:'Kgray44/treasurehuntSoT',task_id:'task_'+crypto.randomUUID(),
    attempt_id:'attempt_'+crypto.randomUUID(),revision:'a'.repeat(40),base_revision:'b'.repeat(40),
    lease_until:new Date(Date.now()+45*60_000).toISOString()};
  const receipt=crypto.randomUUID();
  let record={phase:'admitted',receipt,claim}, modelStarts=0, requests=[];
  const hints=[], required=28359906427;
  const denied=async (_claim,observe,priorRequiredBytes)=>{
    hints.push(priorRequiredBytes);await observe({kind:'workspace_storage_denied',required_bytes:required});return null;
  };
  const loop={workerId:'worker',store:{load:async()=>record,save:async v=>{record=structuredClone(v);}},
    transport:async body=>{requests.push(body);return {accepted:true,review:{id:claim.id}};},
    resolveWorkspace:denied,execute:async()=>{modelStarts++;return {outcome:'passed'};}};
  assert.equal((await runVerifierCycle(loop)).status,'workspace_storage_denied');
  const same=structuredClone(record);
  assert.equal((await runVerifierCycle(loop)).status,'workspace_storage_denied');
  assert.deepEqual(hints,[undefined,required]);assert.equal(modelStarts,0);
  assert.equal(requests.filter(r=>r.op==='heartbeat'&&r.receipt===receipt&&r.id===claim.id).length,2);
  assert.equal(requests.some(r=>r.op==='claim'),false);
  assert.equal(record.observations.filter(e=>e.kind==='workspace_storage_denied').length,1);
  for(const changed of [{receipt:crypto.randomUUID()},{claim:{...claim,id:crypto.randomUUID()}},
    {claim:{...claim,attempt_id:'attempt_'+crypto.randomUUID()}},{claim:{...claim,revision:'c'.repeat(40)}},
    {claim:{...claim,lease_until:new Date(Date.now()+46*60_000).toISOString()}}]){
    record={...same,...changed};await runVerifierCycle(loop);assert.equal(hints.at(-1),undefined);
  }
  record=same;
  await runVerifierCycle({...loop,storageScope:'different configured checkout'});
  assert.equal(hints.at(-1),undefined);
  record=same;
  const outcome=await runVerifierCycle({...loop,resolveWorkspace:async(_claim,_observe,hint)=>{
    assert.equal(hint,required);return {cwd:'D:/sealed'};
  }});
  assert.equal(outcome.review.id,claim.id);
  assert.equal(modelStarts,1);
  assert.equal(requests.filter(r=>r.op==='report'&&r.receipt===receipt&&r.id===claim.id).length,1);
});

test('capacity wait survives restart past old lease and resumes one assessment only when storage is ready',async()=>{
  const workerId='worker',storageScope='c'.repeat(64),required=28361383536,receipt=crypto.randomUUID();
  const claim={id:crypto.randomUUID(),task_id:'task_'+crypto.randomUUID(),attempt_id:'attempt_'+crypto.randomUUID(),
    repository:'Kgray44/treasurehuntSoT',revision:'a'.repeat(40),base_revision:'b'.repeat(40),
    policy:{expires_at:Date.now()+5*60_000},storage_wait_supported:true,lease_until:new Date(Date.now()+2000).toISOString()};
  let record={phase:'admitted',receipt,claim}, ready=false, starts=0, prepared=0, waitOp, resumes=0, reports=0;
  const cycle={workerId,storageScope,checkStorage:async bytes=>{assert.equal(bytes,required);return ready;},
    store:{load:async()=>structuredClone(record),save:async v=>{record=structuredClone(v);}},
    resolveWorkspace:async(_claim,observe)=>{prepared++;if(ready)return {cwd:'D:/sealed'};
      await observe({kind:'workspace_storage_denied',required_bytes:required});return null;},
    execute:async()=>{starts++;return {outcome:'passed'};},
    transport:async r=>{
      if(r.op==='storage_wait') {
        assert.equal(r.receipt,receipt);assert.equal(r.storage_profile,storageScope);assert.equal(r.required_bytes,required);
        if(!waitOp){waitOp=r.operation_id;throw Object.assign(new Error('lost ack'),{status:503});}
        assert.equal(r.operation_id,waitOp);return {waiting:true};
      }
      if(r.op==='storage_resume') {resumes++;assert.equal(r.operation_id,waitOp);
        if(resumes===1)throw Object.assign(new Error('lost resume acknowledgment'),{status:503});
        return {claim:{...claim,lease_until:new Date(Date.now()+60_000).toISOString()}};}
      if(r.op==='report'){reports++;assert.equal(r.id,claim.id);assert.equal(r.receipt,receipt);
        if(reports===1)throw Object.assign(new Error('lost report acknowledgment'),{status:503});
        return {review:{id:claim.id}};}
      assert.ok(['heartbeat','events'].includes(r.op));return {accepted:true};
    }};
  const {runVerifierCycle}=await import('./ecc-verifier-worker.mjs');
  assert.equal((await runVerifierCycle(cycle)).status,'receipt_deferred');
  assert.equal(record.phase,'storage_wait_pending');
  assert.equal((await runVerifierCycle(cycle)).status,'workspace_storage_wait');
  assert.equal(record.phase,'storage_wait');
  record.claim.lease_until=new Date(Date.now()-1000).toISOString();
  assert.equal((await runVerifierCycle(cycle)).status,'workspace_storage_wait');
  assert.equal(prepared,1);assert.equal(starts,0);assert.equal(resumes,0);
  ready=true;
  assert.equal((await runVerifierCycle({...cycle,storageScope:'d'.repeat(64)})).status,'reconciliation_required');
  await assert.rejects(runVerifierCycle({...cycle,checkStorage:async()=>{throw new Error('disk probe failed');}}),/disk probe failed/);
  assert.equal(resumes,0);assert.equal(starts,0);
  assert.equal((await runVerifierCycle(cycle)).status,'workspace_storage_wait');
  assert.equal((await runVerifierCycle(cycle)).status,'receipt_deferred');
  assert.equal((await runVerifierCycle(cycle)).status,'reported');
  assert.equal(reports,2);assert.equal(resumes,2);assert.equal(starts,1);assert.equal(prepared,2);
  assert.equal(record.phase,'complete');
});

test('legacy worker behavior remains compatible with a server advertising storage wait',async()=>{
  const {runVerifierCycle}=await import('./ecc-verifier-worker.mjs');
  const workerId='legacy-worker',receipt=crypto.randomUUID(),required_bytes=456789;
  const claim={id:crypto.randomUUID(),task_id:'task_'+crypto.randomUUID(),attempt_id:'attempt_'+crypto.randomUUID(),
    repository:'Kgray44/treasurehuntSoT',revision:'a'.repeat(40),base_revision:'b'.repeat(40),
    policy:{expires_at:Date.now()+60000},storage_wait_supported:true,lease_until:new Date(Date.now()+60000).toISOString()};
  const requests=[];
  let state={phase:'admitted',receipt,claim};
  const worker={workerId,storageScope:'c'.repeat(64),
    store:{load:async()=>state,save:async v=>{state=structuredClone(v);}},
    resolveWorkspace:async(_claim,observe)=>{await observe({kind:'workspace_storage_denied',required_bytes});return null;},
    transport:async request=>{requests.push(request.op);return {accepted:true};}};
  assert.equal((await runVerifierCycle(worker)).status,'workspace_storage_denied');
  assert.equal(state.phase,'admitted');
  assert.equal(requests.some(op=>op==='storage_wait'),false);
  assert.equal(requests.includes('heartbeat'),true);
});

test('the housekeeping slot continues during a durable capacity wait, never during receipt replay or an active checkout',async()=>{
  const {runVerifierCleanupSlot}=await import('./ecc-verifier-cli.mjs');
  const now=1_000_000;
  const calls=[];
  const run=(status,more={})=>runVerifierCleanupSlot({mode:'audit',status,now,
    readCheckpoint:async()=>({checked_at:now-900_000,cursor:'a'.repeat(40)}),
    saveCheckpoint:async value=>calls.push(['checkpoint',value]),
    sweep:async options=>{calls.push(['sweep',options]);return {status:'legacy_only',cursor:'b'.repeat(40)};},...more});
  for(const status of ['reported','receipt_deferred','workspace_storage_denied','reconciliation_required'])
    assert.equal(await run(status),null);
  assert.equal(await run('workspace_storage_wait',{checkoutInUse:true}),null);
  assert.equal(await run('workspace_storage_wait',{mode:'off'}),null);
  assert.equal(await run('idle',{readCheckpoint:async()=>({checked_at:now-1})}),null);
  assert.equal(calls.length,0);
  assert.deepEqual(await run('workspace_storage_wait'),{status:'legacy_only',cursor:'b'.repeat(40)});
  assert.deepEqual(calls,[['sweep',{apply:false,cursor:'a'.repeat(40)}],
    ['checkpoint',{status:'legacy_only',cursor:'b'.repeat(40),checked_at:now,trigger:'workspace_storage_wait'}]]);
});

test('cleanup defaults ON only for isolated Windows D: custody and supports an explicit dry run or opt-out', async () => {
  const {resolveVerifierCleanupMode} = await import('./ecc-verifier-cli.mjs');
  const choose = (mode, supported = true) => resolveVerifierCleanupMode(mode, supported);
  assert.equal(choose(undefined), 'apply');
  assert.equal(choose('audit'), 'audit');
  assert.equal(choose('off'), 'off');
  assert.equal(choose(undefined, false), 'off');
  assert.equal(choose('off', false), 'off');
  assert.throws(() => choose('apply', false), /isolated D:/);
  assert.throws(() => choose('audit', false), /isolated D:/);
  assert.throws(() => choose('on'), /Invalid verifier cleanup mode/);
});


test('scheduled cleanup never resumes or claims a review and fails closed for a pending receipt', async () => {
  const {runVerifierCleanupOnly}=await import('./ecc-verifier-cli.mjs');
  for(const checkpoint of [{phase:'claim'},{phase:'starting'},{phase:'report'},{phase:'storage_wait_pending'},{}]){
    assert.deepEqual(await runVerifierCleanupOnly({checkpoint,runCleanup:()=>assert.fail('unexpected sweep')}),{status:'cleanup_deferred'});
  }
  for(const [checkpoint,trigger] of [[null,'idle'],[{phase:'idle'},'idle'],[{phase:'complete'},'idle'],[{phase:'storage_wait'},'workspace_storage_wait']]){
    assert.deepEqual(await runVerifierCleanupOnly({checkpoint,runCleanup:async status=>{
      assert.equal(status,trigger);return {status:'legacy_only'};
    }}),{status:'cleanup_only',cleanup:{status:'legacy_only'}});
  }
});


test('native cleanup-only entry point does not dispatch or allocate a worker identity', {
  skip:process.platform!=='win32'||!/^D:[\\/]/i.test(process.cwd()),
},async t=>{
  const {runOnce}=await import('./ecc-verifier-cli.mjs');
  const {mkdir,mkdtemp,readFile,rm,writeFile}=await import('node:fs/promises');
  const {join}=await import('node:path');
  const root=await mkdtemp(join(process.cwd(),'.ecc-cleanup-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const state=join(root,'state'), workspaces=join(root,'workspaces'), source=join(root,'implementation');
  await Promise.all([state,workspaces,source].map(path=>mkdir(path)));
  const env={ECC_VERIFIER_CLEANUP_ONLY:'1',ECC_VERIFIER_APPLICATION:'aetherwake',
    ECC_VERIFIER_STATE:state,ECC_VERIFIER_WORKSPACES:workspaces,ECC_VERIFIER_IMPLEMENTATION_WORKSPACES:source,
    ECC_VERIFIER_ENDPOINT:'https://not-a-real-worker.chatgpt.site/worker/mcp',
    ECC_VERIFIER_WORKER_KEY:'a'.repeat(32),ECC_VERIFIER_SITE_TOKEN:'b'.repeat(32),
    ECC_VERIFIER_GIT_BIN:process.execPath,ECC_VERIFIER_CODEX_BIN:process.execPath};
  assert.deepEqual(await runOnce(env),{status:'cleanup_only',cleanup:{status:'empty',cursor:null,legacy_skipped:0}});
  await assert.rejects(readFile(join(state,'aetherwake-worker-id')),{code:'ENOENT'});
  await assert.rejects(readFile(join(state,'aetherwake-review.json')),{code:'ENOENT'});
  await writeFile(join(state,'supervisor.lock'),'active');
  assert.deepEqual(await runOnce(env),{status:'cleanup_deferred'});
  assert.equal(await readFile(join(state,'supervisor.lock'),'utf8'),'active');
  assert.deepEqual(await runOnce({...env,ECC_VERIFIER_CLEANUP_MODE:'off'}),{status:'cleanup_disabled'});
});


test('exact task worker fences cross-task provider responses and durable journals before checkout',async()=>{
  const {runVerifierCycle}=await import('./ecc-verifier-worker.mjs');
  const taskId='task_10000000-0000-4000-8000-000000000001', other='task_20000000-0000-4000-8000-000000000001';
  let entry;
  const options={taskId,store:{load:async()=>entry,save:async v=>{entry=v;}},
    transport:async request=>{
      assert.equal(request.op,'claim_task'); assert.equal(request.task_id,taskId);
      return {claim:{id:'wrong',task_id:other}};
    },resolveWorkspace:async()=>assert.fail('out-of-scope checkout must never start')};
  const result=await runVerifierCycle(options);
  assert.equal(result.status,'scope_mismatch');
  assert.equal(entry.phase,'claim');
  assert.equal(entry.scope_task_id,taskId);
  const before=entry;
  const blocked=await runVerifierCycle({...options,taskId:other,transport:async()=>assert.fail('mismatched journal must not reach network')});
  assert.equal(blocked.status,'scope_mismatch');
  assert.equal(entry,before);
  const unscoped=await runVerifierCycle({...options,taskId:undefined,transport:async()=>assert.fail('scoped journal must not become unscoped')});
  assert.equal(unscoped.status,'scope_mismatch');
});

test('scoped Windows Verifier rejects C: state or profile before native launch', {skip:process.platform!=='win32'}, async()=>{
  const {runOnce}=await import('./ecc-verifier-cli.mjs');
  const common={ECC_VERIFIER_TASK_ID:'task_10000000-0000-4000-8000-000000000001',ECC_VERIFIER_APPLICATION:'voyagewright',
    ECC_VERIFIER_ENDPOINT:'https://fixture.chatgpt.site/worker/mcp',ECC_VERIFIER_WORKER_KEY:'x'.repeat(32),ECC_VERIFIER_SITE_TOKEN:'fixture',
    ECC_VERIFIER_GIT_BIN:'D:\\fixture\\git.exe',ECC_VERIFIER_CODEX_BIN:'D:\\fixture\\codex.exe',
    ECC_VERIFIER_STORAGE_GUARD:'D:\\fixture\\guard.ps1',ECC_VERIFIER_SCRATCH_ROOT:'D:\\fixture\\scratch',
    ECC_VERIFIER_WORKSPACES:'D:\\fixture\\workspaces',ECC_VERIFIER_STATE:'D:\\fixture\\state',CODEX_HOME:'D:\\fixture\\codex-home'};
  await assert.rejects(runOnce({...common,ECC_VERIFIER_STATE:'C:\\must-not-write'}),/requires D:/);
  await assert.rejects(runOnce({...common,CODEX_HOME:'C:\\must-not-write'}),/requires D:/);
  await assert.rejects(runOnce({...common,ECC_VERIFIER_CLEANUP_ONLY:'1'}),/Invalid exact/);
});

test('scoped worker never retries an older server as an unscoped claim',async()=>{
  const {runVerifierCycle}=await import('./ecc-verifier-worker.mjs');
  const taskId='task_10000000-0000-4000-8000-000000000001';
  let record;
  const requests=[];
  await assert.rejects(runVerifierCycle({taskId,store:{load:async()=>record,save:async v=>{record=v;}},
    transport:async request=>{requests.push(request.op);throw Object.assign(Error('Unknown Verifier operation'),{status:400});},
    resolveWorkspace:async()=>assert.fail('older server must not start a review')}),/Unknown Verifier operation/);
  assert.deepEqual(requests,['claim_task']);
  assert.equal(record.scope_task_id,taskId);
  assert.equal(record.phase,'claim');
});


test('automatic Verifier worker opts in to pool claims and refuses legacy journals or responses',async()=>{
  const {runVerifierCycle}=await import('./ecc-verifier-worker.mjs');
  let entry,polls=0;
  const options={automaticPool:true,supportsCustody:true,workerId:crypto.randomUUID(),
    store:{load:async()=>entry,save:async value=>{entry=value;}},
    transport:async request=>{
      if(request.op==='heartbeat')return {accepted:true};
      polls++;
      assert.equal(request.op,'claim_pool');
      assert.equal(request.task_id,undefined); // The trusted queue chooses the Task.
      return {claim:{id:'legacy-claim',policy:{mode:'independent'}}};
    },
    resolveWorkspace:async()=>assert.fail('legacy scope must not open a checkout'),
  };
  assert.equal((await runVerifierCycle(options)).status,'scope_mismatch');
  assert.equal(polls,1);
  assert.equal(entry.automatic_pool,true);
  assert.equal((await runVerifierCycle({...options,automaticPool:false})).status,'scope_mismatch');
  assert.equal(polls,1);
  entry={phase:'claim',receipt:crypto.randomUUID()};
  assert.equal((await runVerifierCycle(options)).status,'scope_mismatch');
  assert.equal(polls,1);
});