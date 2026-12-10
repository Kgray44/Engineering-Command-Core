import {readBounded} from './github.mjs';

const encode=bytes=>btoa(String.fromCharCode(...bytes)).replace(/=+$/,'').replaceAll('+','-').replaceAll('/','_');
const json=value=>encode(new TextEncoder().encode(JSON.stringify(value)));
const readPermissions=Object.freeze({actions:'read',administration:'read',checks:'read',contents:'read',pull_requests:'read',statuses:'read'});
const isNumber=value=>typeof value==='string'&&/^[1-9]\d{0,18}$/.test(value);

export function githubAppRepositoryReader({issuer,installation,secret,repository,now=Date.now,fetcher=fetch,diagnostic=()=>{}}) {
  const material=typeof secret==='string' ? secret.trim() : '';
  const claim=material.length<12000 && (/^[A-Za-z0-9+/=]{1500,12000}$/.test(material)?[null,material]:null);
  const pem=typeof secret==='string'&&secret.length<12000 && secret.match(/^-----BEGIN PRIVATE KEY-----\s+([A-Za-z0-9+/=\r\n]+)\s+-----END PRIVATE KEY-----\s*$/);
  if (!isNumber(issuer)||!isNumber(installation)||!(claim||pem)||!/^Kgray44\/(Aetherwake|treasurehuntSoT)$/.test(repository??'')) return async()=>{diagnostic('configuration_invalid');return null;};
  let cached=null, pending=null, key=null;
  async function mint() {
    let stage='key_import';
    try {
      key??=await crypto.subtle.importKey('pkcs8',Uint8Array.from(atob((claim??pem)[1].replace(/\s/g,'')),c=>c.charCodeAt(0)),
        {name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
      stage='jwt_sign';
      const current=Math.floor(now()/1000);
      const unsigned=json({alg:'RS256',typ:'JWT'})+'.'+json({iss:issuer,iat:current-30,exp:current+300});
      const signature=encode(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key,new TextEncoder().encode(unsigned))));
      stage='github_transport';
      const response=await fetcher('https://api.github.com/app/installations/'+installation+'/access_tokens',{
        method:'POST',redirect:'manual',signal:AbortSignal.timeout(8000),headers:{'Content-Type':'application/json',
          Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2026-03-10','User-Agent':'ECC-Checks-Reader',Authorization:'Bearer '+unsigned+'.'+signature},
        body:JSON.stringify({repositories:[repository.split('/')[1]],permissions:readPermissions}),
      });
      if (response.status!==201) {diagnostic('github_http_'+response.status);await response.body?.cancel().catch(()=>{});return null;}
      stage='github_response';
      const data=JSON.parse(await readBounded(response.body,12000));
      const expires=Date.parse(data.expires_at);
      if (!/^ghs_[A-Za-z0-9_.-]{20,2000}$/.test(data.token??'')||!Array.isArray(data.repositories)||data.repositories.length!==1||
          data.repositories[0]?.full_name?.toLowerCase()!==repository.toLowerCase()||data.permissions?.checks!=='read'||
          Object.entries(data.permissions).some(([key,val])=>val!=='read'||(!Object.hasOwn(readPermissions,key)&&key!=='metadata'))||
          !(expires>now()+120_000&&expires<=now()+3700_000)) {diagnostic('scope_or_expiry_invalid');return null;}
      cached={token:data.token,expires};
      return cached.token;
    } catch(error) {
      diagnostic(stage==='github_transport' && ['TimeoutError','AbortError'].includes(error?.name) ? 'github_transport_timeout' : stage);
      return null;
    }
  }
  return async function currentToken() {
    if (cached?.expires>now()+120_000) return cached.token;
    pending??=mint().finally(()=>{pending=null;});
    return pending;
  };
}
