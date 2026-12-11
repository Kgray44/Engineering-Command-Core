import test from 'node:test';
import assert from 'node:assert/strict';
import { verifierDiscoveryAdmission } from './ecc-verifier-worker.mjs';
import { openCommandCoreStageConnector } from './command-core-stage-connector.mjs';

test('isolated discovery errors defer without claims, then a good connection resets the durable budget', async () => {
  let value=0;
  const store={load:async()=>value,save:async next=>{value=next;}};
  const fail=async()=>{throw Error('private diagnostic text');};
  for(let attempt=1;attempt<=2;attempt++) {
    const result=await verifierDiscoveryAdmission(fail,store);
    assert.deepEqual(result,{ready:false,reason:'unclassified',consecutive_failures:attempt});
  }
  assert.deepEqual(await verifierDiscoveryAdmission(async()=>{},store),{ready:true});
  assert.equal(value,0);
  assert.equal((await verifierDiscoveryAdmission(fail,store)).consecutive_failures,1);
});

test('discovery budget stops at the third missed cycle and survives reentry', async()=>{
  let value=0,calls=0;
  const store={load:async()=>value,save:async next=>{value=next;}};
  const fail=async()=>{calls++;throw Object.assign(Error('private'),{cause:{code:'ECONNRESET'}});};
  for(let i=0;i<2;i++) await verifierDiscoveryAdmission(fail,store);
  await assert.rejects(verifierDiscoveryAdmission(fail,store),/private/);
  assert.equal(value,3);
  await assert.rejects(verifierDiscoveryAdmission(fail,store),/budget exhausted/i);
  assert.equal(calls,3);
});

test('auth, negotiated incompatible protocol, explicit TLS and invalid durable state fail closed', async()=>{
  for(const error of [Object.assign(Error('denied'),{status:403}),Object.assign(Error('version'),{code:'ecc_protocol_unsupported'}),Object.assign(Error('tls'),{cause:{code:'CERT_HAS_EXPIRED'}})]) {
    let writes=0;
    await assert.rejects(verifierDiscoveryAdmission(async()=>{throw error;},{load:async()=>0,save:async()=>{writes++;}}),error);
    assert.equal(writes,0);
  }
  let calls=0;
  await assert.rejects(verifierDiscoveryAdmission(async()=>{calls++;},{load:async()=>999,save:async()=>{}}),/state invalid/i);
  assert.equal(calls,0);
});

test('protocol discovery distinguishes malformed gateway results, and valid incompatible versions',async()=>{
  const open=result=>openCommandCoreStageConnector({
    endpoint:'https://service.chatgpt.site/worker/mcp',application:'aetherwake',workerKey:'worker',siteServiceToken:'site',
    fetcher:async(_,o)=>({ok:true,json:async()=>({jsonrpc:'2.0',id:JSON.parse(o.body).id,result})}),
  });
  await assert.rejects(open({supportedVersions:'2026-07-28'}).ready(),{code:'ecc_invalid_rpc_envelope'});
  await assert.rejects(open({supportedVersions:['2099-01-01']}).ready(),{code:'ecc_protocol_unsupported'});
  await open({supportedVersions:['2026-07-28']}).ready();
});
