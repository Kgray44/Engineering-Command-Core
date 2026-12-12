import assert from 'node:assert/strict';
import test from 'node:test';
import { checkRepositoryOnboarding } from './repository-onboarding.mjs';

const origin='https://aetherwake.example.chatgpt.site';
const application={id:'aetherwake',repository:'Kgray44/Aetherwake',name:'Aetherwake',portfolio_id:'engineering'};
const ready={
  '/api/applications':{applications:[application]},
  '/api/status':{status:'ready',application},
  '/api/verifier/v1':{access:{enabled:true},reviews:[]},
  '/api/integrations/v1':{access:{publish_enabled:true,merge_enabled:false,ci_enabled:true}},
};
const fixture=(bodies=ready)=>{
  const calls=[];
  return {calls,fetcher:async(path,request)=>{
    calls.push({path,request});
    const body=bodies[path];
    return typeof body==='number' ? Response.json({error:'test service detail must not be returned'},{status:body}) :
      body ? Response.json(body) : Response.json({error:'missing fixture'},{status:404});
  }};
};

test('validates repository scope and reports configured capabilities without requesting or returning credentials', async()=>{
  const {calls,fetcher}=fixture({...ready,'/api/verifier/v1':{access:{enabled:true,token:'redact me'},reviews:[{private:'ignore me'}]}});
  const result=await checkRepositoryOnboarding({repository:'https://github.com/kgray44/aetherwake.git',origin,fetcher});
  assert.deepEqual(result,{state:'connected',repository:'Kgray44/Aetherwake',application_id:'aetherwake',
    capabilities:{independent_review:'configured',pull_request_publication:'configured',
      ci_controls:'configured',protected_integration:'unconfigured'}});
  assert.equal(calls.length,4);
  assert(calls.every(({path,request})=>path.startsWith('/api/') && request.method==='GET' &&
    request.credentials==='same-origin' && request.redirect==='error' && !request.headers));
});

test('unregistered, ambiguous or malformed targets never reach an application readiness check',async()=>{
  const {calls,fetcher}=fixture();
  assert.equal((await checkRepositoryOnboarding({repository:'Kgray44/Missing',origin,fetcher})).state,'not_registered');
  assert.deepEqual(calls.map(x=>x.path),['/api/applications']);
  const duplicate=fixture({'/api/applications':{applications:[application,{...application,id:'alias'}]}});
  assert.equal((await checkRepositoryOnboarding({repository:'Kgray44/Aetherwake',origin,fetcher:duplicate.fetcher})).state,'ambiguous_registration');
  assert.equal(duplicate.calls.length,1);
  for(const repository of ['git@github.com:owner/repo','https://github.com@attacker.test/owner/repo','https://github.com/owner/repo?access_token=no','https://github.com/owner/../repo','owner/repo/extra']){
    await assert.rejects(()=>checkRepositoryOnboarding({repository,origin,fetcher}),{code:'invalid_repository'});
  }
  assert.equal(calls.length,1);
});

test('identifies the registered application to switch to without guessing its address',async()=>{
  const other={id:'voyagewright',repository:'Kgray44/treasurehuntSoT',name:'Voyagewright',portfolio_id:'engineering'};
  const {calls,fetcher}=fixture({...ready,'/api/applications':{applications:[application,other]}});
  assert.deepEqual(await checkRepositoryOnboarding({repository:other.repository,origin,fetcher}),
    {state:'open_application',repository:other.repository,application_id:other.id});
  assert.deepEqual(calls.map(x=>x.path),['/api/applications','/api/status']);
});

test('fails closed on auth, partition and scope; unavailable capability reads are unknown',async()=>{
  let client=fixture({'/api/applications':401});
  assert.equal((await checkRepositoryOnboarding({repository:application.repository,origin,fetcher:client.fetcher})).state,'sign_in_required');
  client=fixture({...ready,'/api/status':503});
  assert.deepEqual(await checkRepositoryOnboarding({repository:application.repository,origin,fetcher:client.fetcher}),
    {state:'setup_pending',repository:application.repository,application_id:application.id});
  assert.deepEqual(client.calls.map(x=>x.path),['/api/applications','/api/status']);
  client=fixture({...ready,'/api/status':{status:'ready',application:{...application,repository:'other/repo'}}});
  assert.equal((await checkRepositoryOnboarding({repository:application.repository,origin,fetcher:client.fetcher})).state,'registration_unverified');
  client=fixture({...ready,'/api/verifier/v1':503,'/api/integrations/v1':403});
  assert.deepEqual((await checkRepositoryOnboarding({repository:application.repository,origin,fetcher:client.fetcher})).capabilities,
    {independent_review:'unverified',pull_request_publication:'unverified',ci_controls:'unverified',protected_integration:'unverified'});
});
