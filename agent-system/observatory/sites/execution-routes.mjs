import { readBounded } from './github.mjs';
import { engineeringMemoryOperation } from './engineering-memory.mjs';
import { readEngineeringKnowledgeHealth, readEngineeringNotes } from './engineering-knowledge.mjs';
import { prepareExecutionInference, validateExecutionResult } from './intelligence/execution.mjs';
import { executionText } from './execution-ci-evidence.mjs';
import { readExecutionCI, readExecutionLogSearch, readExecutionTask, scopedExecutionTaskID, validCISubject } from './execution-readers.mjs';

export const executionIntelligencePath = '/api/execution-intelligence/v1';
const taskCapabilities={
  progress:'INT-03', repair:'INT-04', context:'INT-07', conflicts:'INT-20', stall:'INT-21', repair_loop:'INT-22', memory:'INT-31', search_execution_logs:'INT-24',
};
const ciCapabilities={diagnose_ci:'INT-02',search_logs:'INT-24'};
const taskOps = ['overview',...Object.keys(taskCapabilities)];
const ciOps = Object.keys(ciCapabilities);
const failure=(status,error)=>({status,body:{error}});
const outcome=(body,status=200)=>({status,body});
const cleanQuestion = value => typeof value==='string' && value.length>0 && value.length<=240 ? executionText(value,240) : '';
const allowedReadKeys=new Set(['task_id','op']);
const allowedWriteKeys=new Set(['task_id','op','review_id','run_id','attempt','workflow_id','revision','question']);

async function bodyFor(request, limit) {
  try {
    const body=JSON.parse(await readBounded(request.body,limit));
    return body && typeof body==='object' && !Array.isArray(body) ? body : null;
  } catch { return null; }
}

export function executionScope(application,owner,namespace) {
  return Object.freeze({application_id:application.id,repository:application.repository,owner,namespace});
}

export async function executionMemoryRoute({request,url,db,scope,now=Date.now()}) {
  let body;
  if (request.method==='GET') {
    if ([...url.searchParams].some(([key])=>!['q','status','limit','id','task_id'].includes(key))) return failure(400,'Invalid Engineering Memory query');
    const query=Object.fromEntries(url.searchParams);
    const {id,q,status,limit,task_id}=query;
    if (task_id!==undefined) {
      if (Object.keys(query).length!==1 || !scopedExecutionTaskID(task_id)) return failure(400,'An exact Task is required');
      return outcome(await readEngineeringNotes(db,scope,task_id));
    }
    if (id!==undefined && Object.keys(query).length!==1) return failure(400,'Lesson detail requires only its identity');
    body=id!==undefined?{op:'get_lesson',id}:{op:'list_lessons',q,status,limit:limit===undefined?undefined:Number(limit)};
  } else body=await bodyFor(request,8192);
  if (!body) return failure(400,'Invalid Engineering Memory request');
  const result=await engineeringMemoryOperation({db,scope,body,now});
  if (result.status===200 && body.op==='list_lessons') {
    try { result.body.health=await readEngineeringKnowledgeHealth(db,scope,now); }
    catch { result.body.health={state:'unavailable'}; }
  }
  return result;
}

export async function executionIntelligenceRoute({request,url,db,scope,fetcher,token,infer,now=Date.now()}) {
  const explicit=request.method==='POST';
  const body=explicit ? await bodyFor(request,4096) : Object.fromEntries(url.searchParams);
  if (!body || Object.keys(body).some(key=>!(explicit?allowedWriteKeys:allowedReadKeys).has(key))) return failure(400,'Invalid execution analysis request');
  const op=body.op ?? 'overview';
  const isCI=ciOps.includes(op);
  if (isCI && (!explicit || !validCISubject(body)) || !isCI && (!taskOps.includes(op) || !scopedExecutionTaskID(body.task_id)))
    return failure(400,'An exact Task or CI run attempt is required');
  if (body.review_id!==undefined && (op!=='repair' || !/^[a-z0-9_-]{1,100}$/i.test(body.review_id))) return failure(400,'Invalid review identity');
  const logSearch=['search_logs','search_execution_logs'].includes(op);
  const question=logSearch?cleanQuestion(body.question):null;
  if (logSearch && (!explicit || !question || question==='[withheld untrusted content]')) return failure(400,'Enter a log investigation question');
  const load = async () => {
    if (isCI) return readExecutionCI({db,scope,fetcher,token,subject:body,question,signal:request.signal,now});
    const current=await readExecutionTask({db,scope,taskId:body.task_id,reviewId:body.review_id,now});
    if (op==='search_execution_logs') return {...readExecutionLogSearch(current,question),version:current.version};
    const {traces,...view}=current;
    return view;
  };
  const result=await load();
  if (result.state!=='READY') return outcome(result,result.state==='STALE'?409:result.state==='SOURCE_UNAVAILABLE'?404:200);

  const capability=isCI?ciCapabilities[op]:taskCapabilities[op];
  let inference={state:'NOT_REQUESTED'};
  if (explicit && capability) {
    const subject={key:isCI?'run:'+body.run_id+':'+body.attempt+':'+body.workflow_id+':'+body.revision:
      body.task_id+(op==='repair' && result.repair ? ':'+result.repair.source.review_id : ''),...(question?{question}:{})};
    const prepared=prepareExecutionInference(capability,result,question);
    if (prepared) {
      let reads=0;
      try {
        const returned = await infer?.({db,scope,capability,subject,signal:request.signal,adapters:{
          execution:async (id,expected)=>{
            if (id!==capability || expected.key!==subject.key || expected.question!==subject.question) return null;
            if (reads++===0) return prepared;
            const fresh=await load();
            if (fresh.version!==result.version || fresh.state!=='READY') return null;
            return prepareExecutionInference(capability,fresh,question);
          },
        }});
        inference={state:returned?.state ?? 'NOT_CONFIGURED'};
        if (inference.state==='READY') {
          const advice=validateExecutionResult(returned.value,prepared);
          inference=advice?{state:'READY',advisory:true,value:advice,id:returned.id ?? null,cached:returned.cached===true,
            synthetic:returned.synthetic===true,model:returned.model ?? null}: {state:'INVALID_OUTPUT'};
        }
      } catch { inference={state:'UNAVAILABLE'}; }
    } else inference={state:'SOURCE_UNAVAILABLE'};
  }
  return outcome({...result,inference});
}
