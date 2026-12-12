import {transferReviewedCandidate} from './integration-transfer.mjs';
import {join} from 'node:path';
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

// The native transfer helper verifies the isolated Git object/tree, original
// parent and actual authorized changed files before asking for a send lease.
export async function freezeGenerationProof({rpc,reference,worker_id,repository,token,signal,storageReady,
  root,gitBin,application,verifierCustodyRoot,transfer=transferReviewedCandidate}) {
  if(!id(reference?.id)||!id(reference.generation_id)||!id(worker_id)||signal?.aborted||!await storageReady())
    return {status:'unavailable'};
  const scope={id:reference.id,generation_id:reference.generation_id,worker_id,supports_delivery_generations:true};
  let job;
  try {
    ({job}=await rpc('generation_proof_claim',scope));
    if(!job||job.integration_id!==scope.id||job.generation_id!==scope.generation_id||job.kind!=='repair_proof'||
      !id(job.claim_id)||!id(job.ref_id)||job.branch!=='aads/integration/'+job.ref_id||
      !Number.isSafeInteger(job.expected_version)||job.expected_version<1||
      typeof job.task?.id!=='string'||!job.task.id.startsWith('task_')||!id(job.task.id.slice(5))||
      !sha(job.task.tree_sha))return {status:'unavailable'};
  }catch {return {status:'unavailable'};}
  const lease={...scope,claim_id:job.claim_id,expected_version:job.expected_version,tree:job.task.tree_sha};
  try{
    await transfer({job,workspace:join(root,job.task.id),scratchRoot:root,token,gitBin,signal,repository,application,
      verifierCustodyRoot,authorize:async(tree,shallow_base)=>{
        if(tree!==lease.tree||signal?.aborted||!await storageReady())return false;
        const {send}=await rpc('generation_proof_begin',{...lease,...(shallow_base?{shallow_base}:{})});
        return send===true&&!signal?.aborted;
      }});
  }catch { /* Readback cannot send or retry a transfer. */ }
  try {
    const result=await rpc('generation_proof_readback',lease);
    return {status:result?.observed===true?'proof_verified':'awaiting_proof'};
  }catch {return {status:'awaiting_proof'};}
}
