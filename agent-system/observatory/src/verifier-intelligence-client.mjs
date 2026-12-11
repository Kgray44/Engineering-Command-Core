const evidencePath='/api/verifier/v1/intelligence';
const analysisPath='/api/intelligence/v1';

export const evidenceUrl = ({runId,taskId,compareTo,imageId}) => {
  const params=new URLSearchParams();
  if (runId) params.set('run_id',runId);
  if (taskId) params.set('task_id',taskId);
  if (compareTo) params.set('compare_to',compareTo);
  if (imageId) params.set('image_id',imageId);
  return evidencePath+'?'+params;
};

async function request(url,headers,signal,body) {
  const response=await fetch(url,{headers:{...headers,...(body?{'content-type':'application/json'}:{})},
    method:body?'POST':'GET',cache:'no-store',signal,...(body?{body:JSON.stringify(body)}:{})});
  if (response.status===404 && !body) return null;
  const result=await response.json();
  if (!response.ok) throw Error(result.error || 'The request could not be completed.');
  return result;
}

export const readVerificationIntelligence = (selection,headers,signal) => request(evidenceUrl(selection),headers,signal);
export const changeVisualAttachment = (runId,body,headers) => request(evidenceUrl({runId}),headers,undefined,body);
export const readIntelligenceSettings = (headers,signal) => request(analysisPath,headers,signal);
export const requestVerificationAnalysis = (body,headers,signal) => request(analysisPath,headers,signal,body);

export function analysisSubject(identity, options = {}) {
  return identity?.report ? {runId:identity.run,revision:identity.revision,report:identity.report,...options} : null;
}
