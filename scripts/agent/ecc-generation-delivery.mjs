import {githubExactRefPublisher} from './github-exact-ref.mjs';

const id=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value);
const sha=value=>typeof value==='string'&&/^[a-f0-9]{40}$/u.test(value)&&!/^0{40}$/u.test(value);

// Only start from a capability-authenticated queue reference. No Task work,
// local Git fallback, credential widening, repeated provider write, or merge.
export async function transferGenerationAdvance({rpc,reference,worker_id,repository,token,signal,storageReady,
  publisher=githubExactRefPublisher}) {
  if(!id(reference?.id)||!id(reference.generation_id)||!id(worker_id)||signal?.aborted||!await storageReady())
    return {status:'unavailable'};
  const scope={id:reference.id,generation_id:reference.generation_id,worker_id,supports_delivery_generations:true};
  let job, publish;
  try {
    ({job}=await rpc('generation_advance_claim',scope));
    if(!job||job.id!==scope.id||job.generation_id!==scope.generation_id||
      job.branch!=='aads/repair-pr/'+scope.id||!id(job.reservation_id)||!Number.isSafeInteger(job.expected_version)||
      job.expected_version<1||![job.prior,job.candidate,job.tree].every(sha)||job.prior===job.candidate)return {status:'unavailable'};
    publish=await publisher({repository,token,signal});
    if(typeof publish!=='function'||signal?.aborted||!await storageReady())return {status:'unavailable'};
  }catch {return {status:'unavailable'};}
  const lease={...scope,reservation_id:job.reservation_id,expected_version:job.expected_version,tree:job.tree};
  try {
    const {send}=await rpc('generation_advance_begin',lease);
    if(send!==true||signal?.aborted)return {status:'awaiting_readback'};
    await publish({branch:job.branch,prior:job.prior,candidate:job.candidate});
  }catch { /* The authenticated permit and ref update must not be replayed. */ }
  try {
    const result=await rpc('generation_advance_readback',lease);
    return {status:result?.observed===true?'observed':'awaiting_readback'};
  }catch {return {status:'awaiting_readback'};}
}
