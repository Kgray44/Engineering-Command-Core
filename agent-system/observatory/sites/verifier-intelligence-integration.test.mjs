import assert from 'node:assert/strict';
import {test} from 'node:test';
import {applyMigrations,openPartition} from './sqlite-runtime.mjs';
import {startStage} from './staging-fixture.mjs';
import {createCapabilityRegistry,createMockProvider,invokeCapability} from './intelligence/index.mjs';
import {registerVerifierIntelligence} from './verifier-intelligence-capabilities.mjs';
import {readVerificationRun} from './verifier-intelligence-source.mjs';
import {prepareVisualAttachment,getVisualAttachment,visualCompatibility} from './verifier-visual-evidence.mjs';
import {
  applicationId,attachment,beforeId,digest,priorDigest,revision,runId,scope,seedVerifierIntelligence,seedSamePullLanded,taskId,
} from './verifier-intelligence-fixture.mjs';

const endpoint='/api/verifier/v1/intelligence?run_id=';
const model={id:'fixture',tier:'analytical',maxOutputTokens:1000,effort:'low'};
const registry=createCapabilityRegistry();
registerVerifierIntelligence(registry);

async function fixture(t) {
  const part=openPartition(':memory:');
  t.after(()=>part.sqlite.close());
  applyMigrations(part.sqlite);
  const snapshot=seedVerifierIntelligence(part);
  const stage=await startStage(part,{applicationId});
  t.after(()=>stage.close());
  return {...part,stage,snapshot};
}

test('owner route binds application, repository, namespace, Task and exact run while preserving receipts',async t=>{
  const {stage,DB,snapshot}=await fixture(t);
  const start=snapshot();
  assert.equal((await stage.run(endpoint+runId,null,false)).status,401);
  assert.equal((await stage.run(endpoint+'malformed')).status,400);
  assert.equal((await stage.run(endpoint+crypto.randomUUID())).status,404);
  assert.equal((await stage.run(endpoint+runId+'&task_id=task_'+crypto.randomUUID())).status,404);
  const data=(await stage.run(endpoint+runId+'&compare_to='+beforeId)).body;
  assert.equal(data.identity.revision,revision);
  assert.equal(data.identity.application,applicationId);
  assert.equal(data.identity.report,digest);
  assert.equal(data.comparison.findings.find(item=>item.id==='mobile').change,'potential-regression');
  assert.equal(data.completion.delivery.candidateCI[0].conclusion,'failure');
  assert.equal(data.completion.ownerAcceptance.state,'not_reviewed');
  assert.equal((await stage.run('/api/verifier/v1/intelligence?task_id='+taskId)).body.identity.run,runId);
  for (const alter of [{namespace:'verification:'+crypto.randomUUID()},{owner:'other'},{repository:'Other/Repository'},{applicationId:'aetherwake'}]) {
    assert.equal(await readVerificationRun(DB,{...scope,...alter},runId),null);
  }
  assert.deepEqual(snapshot(),start);
});

test('completion recap follows the observed same-PR repair and retains only its terminal candidate checks',async t=>{
  const partition=openPartition(':memory:');
  t.after(()=>partition.sqlite.close());
  applyMigrations(partition.sqlite);
  const {record,saveRun,snapshot,landed}=seedSamePullLanded(partition);
  const stage=await startStage(partition,{applicationId});
  t.after(()=>stage.close());
  const start=snapshot();
  const recap=(await stage.run(endpoint+runId)).body.completion;
  assert.equal(recap.delivery.pr_number,71);
  assert.equal(recap.delivery.revision,revision);
  assert.equal(recap.delivery.merge.revision,landed);
  assert.deepEqual(recap.delivery.landedCI,{state:'passed',revision:landed});
  assert.deepEqual(recap.delivery.candidateCI,[{id:92,attempt:1,name:'Repaired candidate check',status:'completed',conclusion:'success'}]);
  assert.equal(recap.ownerAcceptance.state,'not_reviewed');
  assert.equal((await stage.run(endpoint+beforeId)).body.completion.delivery,null);
  assert.deepEqual(snapshot(),start);

  for (const invalid of [
    {...record,same_pull_advance:{...record.same_pull_advance,status:'reserved'}},
    {...record,reviewed_source:{...record.reviewed_source,tree_sha:'e'.repeat(40)}},
    {...record,landed_ci:{...record.landed_ci,head:'f'.repeat(40)}},
  ]) {
    saveRun(invalid);
    assert.equal((await stage.run(endpoint+runId)).body.completion.delivery,null);
  }
});

test('validated private PNG attachments are exact, immutable and independently removable',async t=>{
  const {stage,DB,snapshot}=await fixture(t);
  const start=snapshot();
  const original=attachment();
  const {metadata}=original;
  const invalid=[
    {...original,revision:'f'.repeat(40)}, {...original,report:priorDigest}, {...original,metadata:null},
    {...original,metadata:{...metadata,capturedAt:'2026-01-01T00:00:00Z'}},
    {...original,metadata:{...metadata,width:2}}, {...original,artifactPath:'evidence/other.png'},
    {...original,encoded:'AAAA'}, {...original,encoded:'A'.repeat(800000)}, {...original,approvedForStorage:false},
    {...original,metadata:{...metadata,acceptedBaseline:true}},
  ];
  const review=await readVerificationRun(DB,scope,runId);
  for (const submission of invalid) assert.equal(await prepareVisualAttachment(review,submission),null);
  assert.equal((await stage.run(endpoint+runId,original,false)).status,401);
  const response=await stage.run(endpoint+runId,original);
  assert.equal(response.status,201,JSON.stringify(response.body));
  assert.equal((await stage.run(endpoint+runId,original)).status,409);
  const image=response.body.image;
  assert.equal(image.encoded,undefined);
  assert.equal(image.sha256.length,64);
  assert.equal(await getVisualAttachment(DB,{...scope,applicationId:'aetherwake'},review,image.id),null);
  const pngEndpoint=stage.origin+endpoint+runId+'&image_id='+image.id;
  const headers={authorization:'Bearer '+stage.proof};
  assert.equal((await fetch(pngEndpoint)).status,401);
  assert.equal((await fetch(pngEndpoint,{headers:{...headers,'x-observatory-verification':crypto.randomUUID()}})).status,404);
  const png=await fetch(pngEndpoint,{headers});
  assert.equal(png.headers.get('content-type'),'image/png');
  assert.equal(png.headers.get('cache-control'),'private, no-store');
  assert.equal(Buffer.from(await png.arrayBuffer()).toString('base64'),original.encoded);
  assert.deepEqual(snapshot(),start);
  assert.equal((await stage.run(endpoint+runId,{op:'remove',imageId:image.id})).status,200);
  assert.equal((await fetch(pngEndpoint,{headers})).status,404);
});

test('shared capability validates grouped originals and rejects provider refusal, hostility and forged refs',async t=>{
  const {DB,snapshot}=await fixture(t);
  const start=snapshot();
  const subject={runId,revision,report:digest};
  const definition=registry.get('INT-23');
  const prepared=await definition.prepare({db:DB,scope,subject});
  assert.equal(definition.validateSubject({...subject,owner:'other'}),false);
  assert.equal(await definition.prepare({db:DB,scope,subject:{...subject,revision:'1'.repeat(40)}}),null);
  const expected=prepared.input.facts.findings.map(item=>item.ref);
  const findings=prepared.input.facts.findings.map(item=>item.id);
  const output={groups:[{label:'Filter control',kind:'related-behavior',findingIds:findings,refs:expected,
    rationale:'Both findings concern the filter controls.',uncertainty:'A shared cause has not been confirmed.'}],
    observations:[{text:'A filter criterion failed.',refs:[expected[0]]}],hypotheses:[],disagreements:[],
    recommendations:[{text:'Inspect the filter at the captured viewport.',refs:[expected[0]]}],unavailable:[]};
  const invoke=reply=>invokeCapability({definition,prepared,model,provider:createMockProvider(reply)});
  assert.equal((await invoke({output:{data:output,refs:expected}})).state,'READY');
  assert.equal((await invoke({state:'REFUSED'})).state,'REFUSED');
  assert.equal((await invoke({state:'UNAVAILABLE'})).state,'UNAVAILABLE');
  assert.equal((await invoke({output:{data:output,refs:['other-run']}})).state,'INVALID_OUTPUT');
  assert.equal((await invoke({output:{data:{...output,observations:[{text:'<img onerror=x>',refs:expected}]},refs:expected}})).state,'INVALID_OUTPUT');
  assert.equal((await invoke({output:{data:{...output,groups:[...output.groups,...output.groups]},refs:expected}})).state,'INVALID_OUTPUT');
  assert.equal((await invoke({output:{data:{...output,verificationStatus:'passed'},refs:expected}})).state,'INVALID_OUTPUT');
  assert.deepEqual(snapshot(),start);
});

test('visual preparation requires consent, matching source, and comparable approved baseline',async t=>{
  const {stage,DB,snapshot}=await fixture(t);
  const start=snapshot();
  const candidate=(await stage.run(endpoint+runId,attachment())).body.image;
  const baseline=(await stage.run(endpoint+beforeId,attachment({prior:true}))).body.image;
  assert.ok(candidate && baseline);
  const subject={runId,revision,report:digest,imageId:candidate.id,baselineId:baseline.id,baselineRun:beforeId,approveTransmission:true};
  const definition=registry.get('INT-10');
  const prepare=(change={},privacy={visual:true})=>definition.prepare({db:DB,scope,subject:{...subject,...change},privacy});
  assert.equal(await prepare({approveTransmission:false}),null);
  assert.equal(await prepare({}, {visual:false}),null);
  assert.equal(await prepare({imageId:crypto.randomUUID()}),null);
  assert.equal(await prepare({baselineRun:runId}),null);
  assert.equal(visualCompatibility(candidate,{...baseline,metadata:{...baseline.metadata,width:800}}).comparable,false);
  assert.equal(visualCompatibility(candidate,{...baseline,metadata:{...baseline.metadata,state:'loading'}}).comparable,false);
  const prepared=await prepare();
  const design=attachment();
  design.artifactPath='evidence/design.png';
  design.metadata.designReference=true;
  design.metadata.capturedAt='2026-01-01T00:00:00Z';
  const attached=(await stage.run(endpoint+runId,design)).body.image;
  assert.equal((await prepare({referenceId:attached.id})).images[2].ref,'design-reference');
  assert.equal(await prepare({referenceId:candidate.id}),null);
  assert.deepEqual(prepared.images.map(image=>image.ref),['candidate-screenshot','baseline-screenshot']);
  assert.match(prepared.images[0].dataUrl,/^data:image\/png;base64,/);
  assert.match(prepared.input.limitations.join(' '),/keyboard.*semantic accessibility/);
  const observation={category:'overlap',screenshotRef:'candidate-screenshot',region:'filter toolbar',
    observation:'The right edge clips the Apply button.',expected:'Keep the whole control visible.',
    impact:'substantial',uncertainty:'One viewport and state.',nextInspection:'Run the filter flow at this viewport.',
    difference:'potential-regression'};
  const request=async (item,preparedInput=prepared)=>invokeCapability({definition,prepared:preparedInput,model,
    provider:createMockProvider({output:{data:{observations:[item],limitations:['Single viewport.']},refs:['candidate-screenshot']}})});
  assert.equal((await request(observation)).state,'READY');
  assert.equal((await request({...observation,screenshotRef:'unauthorized-image'})).state,'INVALID_OUTPUT');
  assert.equal((await request(observation,await prepare({baselineId:undefined,baselineRun:undefined}))).state,'INVALID_OUTPUT');
  assert.equal((await request({...observation,difference:'possibly-intentional'})).state,'READY');
  assert.deepEqual(snapshot(),start);
});
