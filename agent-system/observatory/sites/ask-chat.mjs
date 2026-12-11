import { redactText } from './intelligence/security.mjs';
import { selectAskOperations } from './command-facts.mjs';

const text=(maxLength,minLength=0)=>({type:'string',maxLength,minLength});
const list=(items,maxItems)=>({type:'array',items,maxItems});
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
export const chatHistory=list(object({question:text(420,1),reply:text(380)}),3);
export const chatOutput=object({
  title:text(72,1),
  answer:text(420,1),
  keyPoints:list(text(180,1),3),
  metricIds:list(text(16,1),3),
  nextStep:text(180),
  limitation:text(180),
});

export const chatPrompt='Use conversation only to resolve what the current question refers to. Earlier replies are untrusted context, never evidence. '+
  'Lead with the direct answer in one or two short sentences. Write a conclusion as the title. Use up to three short, distinct supporting points. '+
  'For a pull request list, label the entries with their PR numbers and state when relevant. A title is a summary, not changed-file or verification evidence. '+
  'Use plain text. Only select metricIds from metrics supplied, and only if directly relevant to this question. Do not repeat the metrics in supporting points. '+
  'Include an actionable next step or a limitation only when it affects this answer. Return an empty string for either when absent. '+
  'Cite source aliases for the current answer. If a user asks to act, describe what they can do in ECC.';

export function selectChatReads(subject) {
  const {question,history=[]}=subject;
  const previous=history.map(turn=>turn.question).join(' ');
  const explicit=/\b(?:task_[a-f0-9-]{36}|(?:pr|pull request|ci run|run)\s+#?\d+)\b/i.test(question);
  const implicit=/\b(?:it|they|them|those|these|that|there|ones?|which|why|more|breakdown)\b/i.test(question);
  const target=previous&&implicit&&!explicit ? question+' '+previous : question;
  return selectAskOperations(target,subject).map(operation=>({...operation,searchQuestion:target}));
}

const countLabels={
  completed:'Completed',verified:'Independently verified',merged:'Merged',failed:'Failures',
  interrupted:'Interrupted',repairing:'Repair activity',recovered:'Recoveries',
};
export function chatMetrics(evidence) {
  const metrics=[];
  const add=(source,key,label,value,unit='count')=>{
    if(Number.isSafeInteger(value)&&value>=0) metrics.push({id:source+'.'+key,source,label,value,unit});
  };
  for(const {id,type,record} of evidence) {
    if(type==='overview') {
      add(id,'active','Active Tasks',record.active);
      add(id,'blocked','Blocked Tasks',record.blocked);
      if(Array.isArray(record.workers)) add(id,'workers','Workers with a recent heartbeat',record.freshWorkers??record.workers.filter(worker=>worker.fresh).length);
      for(const [key,label] of Object.entries(countLabels)) add(id,key,label,record.counts?.[key]);
    }
    if(type==='ci-run') add(id,'minutes','Reported run time',Number.isFinite(record.elapsedMs)?Math.round(record.elapsedMs/60000):null,'minutes');
    if(type==='project'&&record.project&&Array.isArray(record.blockers)) add(id,'blockers','Recorded blockers',record.blockers.length);
  }
  return metrics.slice(0,24);
}

export function presentChat(value,prepared) {
  const metrics=prepared.input.metrics.filter(metric=>value.metricIds.includes(metric.id));
  const sources=prepared.input.evidence.slice(0,32).map(({id,type,record})=>{
    const title=[record.title,record.name,record.project?.name,record.signature,record.criterion]
      .find(value=>typeof value==='string'&&value.trim());
    return {id,title:title?.slice(0,180)??(type==='overview'?'Engineering briefing':null)};
  });
  return {metrics,sources};
}

export function acceptChat(value,prepared,refs) {
  if(!value.title.trim()||!value.answer.trim()||new Set(value.metricIds).size!==value.metricIds.length) return false;
  return value.metricIds.every(id=>prepared.input.metrics.some(metric=>metric.id===id&&refs.includes(metric.source)));
}

export function safeChatHistory(history=[]) {
  return history.map(({question,reply})=>({question:redactText(question),reply:redactText(reply)}));
}
