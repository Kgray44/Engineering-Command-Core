import { repositoryName } from '../../agent-system/observatory/sites/application-config.mjs';

const endpoint='https://api.github.com/graphql';
const sha=/^[a-f0-9]{40}$/u;
const branchPattern=/^aads\/repair-pr\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

export async function githubExactRefPublisher({repository,token,signal,read=fetch}) {
  if(!repositoryName.test(repository??'')||!/^(github_pat_|ghs_)[A-Za-z0-9_]{20,}$/u.test(token??''))return null;
  const [owner,name]=repository.split('/');
  async function request(query,variables) {
    const deadline=AbortSignal.timeout(12_000);
    const result=await read(endpoint,{method:'POST',redirect:'error',cache:'no-store',
      signal:signal?AbortSignal.any([signal,deadline]):deadline,
      headers:{authorization:'Bearer '+token,'content-type':'application/json',accept:'application/vnd.github+json'},
      body:JSON.stringify({query,variables})});
    if(!result.ok)throw Error('GitHub GraphQL unavailable');
    const value=await result.json();
    if(!value?.data||value.errors!==undefined)throw Error('GitHub GraphQL rejected the operation');
    return value.data;
  }
  const identity=await request('query ExactRepository($owner:String!,$name:String!){repository(owner:$owner,name:$name){id nameWithOwner}}',{owner,name});
  const id=identity.repository?.id;
  if(identity.repository?.nameWithOwner!==repository||typeof id!=='string'||!/^[0-9A-Za-z_+=\/-]{1,128}$/u.test(id))return null;
  return async ({branch,prior,candidate})=>{
    if(!branchPattern.test(branch??'')||!sha.test(prior??'')||!sha.test(candidate??'')||prior===candidate||
        /^0{40}$/u.test(prior)||/^0{40}$/u.test(candidate))throw Error('Invalid exact protected ref update');
    const clientMutationId=crypto.randomUUID();
    const input={repositoryId:id,clientMutationId,refUpdates:[{name:'refs/heads/'+branch,beforeOid:prior,afterOid:candidate,force:false}]};
    const result=await request('mutation ExactHead($input:UpdateRefsInput!){updateRefs(input:$input){clientMutationId}}',{input});
    if(result.updateRefs?.clientMutationId!==clientMutationId)throw Error('Unconfirmed GitHub ref response');
  };
}
