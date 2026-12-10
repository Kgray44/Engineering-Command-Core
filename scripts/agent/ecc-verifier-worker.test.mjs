import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inspectVerifierTrace, verifierCommand} from './ecc-verifier-worker.mjs';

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

test('lost result response replays identical report without launching another review',async()=>{
  const {runVerifierCycle}=await import('./ecc-verifier-worker.mjs');
  let record, launches=0, sends=0;
  const store={load:async()=>record,save:async value=>{record=structuredClone(value);}};
  const claim={id:'review',task_id:'task',repository:'owner/repo'};
  const transport=async body=>{
    if(body.op==='claim') return {claim};
    sends++;
    if(sends===1) throw Error('lost report response');
    assert.deepEqual(body.report,{outcome:'passed'});
    return {review:{state:'passed'}};
  };
  const options={store,transport,resolveWorkspace:async()=>'/tmp/pin',execute:async()=>{launches++;return {outcome:'passed'};}};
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
