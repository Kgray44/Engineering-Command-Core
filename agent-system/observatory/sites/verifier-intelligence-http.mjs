import { readBounded } from './github.mjs';
import { readVerificationRun, readVerifierIntelligence, validReviewId, validTaskId } from './verifier-intelligence-source.mjs';
import {
  getVisualAttachment, imageLimit, listVisualAttachments, removeVisualAttachment, saveVisualAttachment,
} from './verifier-visual-evidence.mjs';

export const verifierIntelligencePath = '/api/verifier/v1/intelligence';
const secureHeaders = {'cache-control':'private, no-store','x-content-type-options':'nosniff'};
const json = (data,status=200) => new Response(JSON.stringify(data),{status,headers:{
  ...secureHeaders,'content-type':'application/json; charset=utf-8',
}});
const failure = (status,error) => json({error},status);
const sourceTypes = ['artifact'];

export async function verifierIntelligenceHttp({db,scope,request,url}) {
  const params = url.searchParams;
  const run = params.get('run_id');
  const compare = params.get('compare_to');
  const task = params.get('task_id');
  const image = params.get('image_id');
  if ((!run && !task) || (run!==null && !validReviewId(run)) || (task!==null && !validTaskId(task)) ||
      (compare!==null && !validReviewId(compare)) || (image!==null && (!run || !validReviewId(image)))) {
    return failure(400,'Exact verification identity required');
  }
  if (request.method==='GET') {
    if (image) {
      const review=await readVerificationRun(db,scope,run);
      const attachment=review && (!task || task===review.task_id) && await getVisualAttachment(db,scope,review,image);
      if (!attachment) return failure(404,'Screenshot unavailable');
      return new Response(Uint8Array.from(atob(attachment.encoded),character=>character.charCodeAt(0)),{
        headers:{...secureHeaders,'content-type':'image/png','content-disposition':'inline','cross-origin-resource-policy':'same-origin'},
      });
    }
    const source=await readVerifierIntelligence(db,scope,{runId:run,taskId:task,compareTo:compare});
    if (!source) return failure(404,'Independent verification evidence is unavailable for this selection.');
    const {identity,coverage,comparison,completion,review,before}=source;
    const [attachments,priorAttachments]=await Promise.all([
      listVisualAttachments(db,scope,review),before ? listVisualAttachments(db,scope,before) : [],
    ]);
    const citedArtifacts=[...new Set([...review.criteria,...review.findings].flatMap(item=>(item.evidence??[])
      .filter(proof=>sourceTypes.includes(proof.type) && /\.png$/i.test(proof.path??'')).map(proof=>proof.path)))];
    return json({identity,coverage,comparison,completion,attachments,priorAttachments,citedArtifacts,
      comparisonIdentity:before ? {run:before.id, report:before.report_digest, revision:before.revision} : null});
  }
  if (request.method!=='POST') return failure(405,'Method not allowed');
  if (request.headers.get('origin')!==url.origin || ![null,'same-origin'].includes(request.headers.get('sec-fetch-site'))) {
    return failure(403,'Same-origin request required');
  }
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json') {
    return failure(415,'Expected application/json');
  }
  if (!run || image || compare) return failure(400,'A single verification run is required');
  let body;
  try {
    body=JSON.parse(await readBounded(request.body,Math.ceil(imageLimit/3)*4+8192));
  } catch (cause) {
    return failure(cause instanceof RangeError ? 413 : 400,'Invalid screenshot request');
  }
  const review=await readVerificationRun(db,scope,run);
  if (!review || (task && task!==review.task_id)) return failure(404,'Verification run unavailable');
  if (body?.op==='attach') {
    const {status,image,error}=await saveVisualAttachment(db,scope,review,body);
    return error ? failure(status,error) : json({image},status);
  }
  if (body?.op==='remove') {
    const removed=await removeVisualAttachment(db,scope,review,body.imageId);
    return removed ? json({removed}) : failure(404,'Screenshot unavailable');
  }
  return failure(400,'Unsupported screenshot operation');
}
