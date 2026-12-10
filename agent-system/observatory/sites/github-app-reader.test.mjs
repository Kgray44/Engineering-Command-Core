import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync, verify } from 'node:crypto';
import { githubAppRepositoryReader } from './github-app-reader.mjs';

const pair=generateKeyPairSync('rsa',{modulusLength:2048});
const secret=pair.privateKey.export({format:'pem',type:'pkcs8'});
const now=Date.parse('2026-12-10T15:00Z');
test('mint signs a bounded GitHub App JWT and requests only the current repository’s read permissions',async()=>{
  let count=0;
  const call=githubAppRepositoryReader({issuer:'123',installation:'321',secret,
    repository:'Kgray44/treasurehuntSoT',now:()=>now,fetcher:async(url,init)=>{
      assert.equal(url,'https://api.github.com/app/installations/321/access_tokens');
      assert.equal(init.redirect,'manual');
      assert.equal(new Headers(init.headers).get('user-agent'),'ECC-Checks-Reader');
      const [head,payload,sig]=new Headers(init.headers).get('authorization').slice(7).split('.');
      assert.equal(verify('RSA-SHA256',Buffer.from(head+'.'+payload),pair.publicKey,Buffer.from(sig,'base64url')),true);
      const jwt=JSON.parse(Buffer.from(payload,'base64url'));
      assert.equal(jwt.iss,'123');
      assert.ok(jwt.exp-jwt.iat<=600);
      assert.deepEqual(JSON.parse(init.body),{repositories:['treasurehuntSoT'],
        permissions:{actions:'read',administration:'read',checks:'read',contents:'read',pull_requests:'read',statuses:'read'}});
      count++;
      return Response.json({token:'ghs_'+'aBc-_.XyZ12345'.repeat(27),expires_at:new Date(now+3600000).toISOString(),
        permissions:{actions:'read',checks:'read',metadata:'read'},repositories:[{full_name:'Kgray44/treasurehuntSoT'}]},{status:201});
    }});
  assert.match(await call(),/^ghs_/);
  assert.equal(await call(),'ghs_'+'aBc-_.XyZ12345'.repeat(27));
  assert.equal(count,1);
});
test('mint rejects broader, write-capable, or mismatched responses',async()=>{
  for(const bad of [
    {repositories:[{full_name:'Kgray44/Wrong'}]},
    {repositories:[{full_name:'Kgray44/Aetherwake'},{full_name:'Kgray44/treasurehuntSoT'}]},
    {permissions:{checks:'write'}},
  ]) {
    const call=githubAppRepositoryReader({issuer:'123',installation:'321',secret:pair.privateKey.export({format:'der',type:'pkcs8'}).toString('base64'),repository:'Kgray44/Aetherwake',now:()=>now,
      fetcher:async()=>Response.json({token:'ghs_'+'8'.repeat(40),expires_at:new Date(now+3600000).toISOString(),
        permissions:{checks:'read'},repositories:[{full_name:'Kgray44/Aetherwake'}],...bad},{status:201})});
    assert.equal(await call(),null);
  }
});

test('mint rejects redirects without sending credentials to the redirected host',async()=>{
  const outcomes=[];
  let requests=0;
  const call=githubAppRepositoryReader({issuer:'123',installation:'321',secret,
    repository:'Kgray44/Aetherwake',now:()=>now,diagnostic:status=>outcomes.push(status),
    fetcher:async()=>{requests++;return new Response(null,{status:302,headers:{location:'https://example.invalid/'}});}});
  assert.equal(await call(),null);
  assert.equal(requests,1);
  assert.deepEqual(outcomes,['github_http_302']);
});

test('transport diagnostics cannot leak the signing JWT or upstream exception text',async()=>{
  const outcomes=[];
  const call=githubAppRepositoryReader({issuer:'123',installation:'321',secret,
    repository:'Kgray44/Aetherwake',now:()=>now,diagnostic:status=>outcomes.push(status),
    fetcher:async()=>{throw new DOMException('private request metadata','TimeoutError');}});
  assert.equal(await call(),null);
  assert.deepEqual(outcomes,['github_transport_timeout']);
});