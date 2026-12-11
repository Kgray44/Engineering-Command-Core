import { buildRepair, prepareContext, validateAdvice } from './execution-intelligence.mjs';
import { searchEngineeringLessons } from './engineering-memory.mjs';
import { executionText } from './execution-ci-evidence.mjs';

export function exactAuthorizedRepair({claim,lifecycle,row}) {
  const attempts=lifecycle.attempts ?? [];
  const latest=attempts.at(-1);
  const previous=attempts.at(-2);
  if (lifecycle.feedback_origin!=='verifier' || lifecycle.state!=='running' || !latest || !previous ||
      latest.id!==claim.attempt.id || latest.state!=='running' || latest.spec_version!==claim.attempt.spec_version ||
      previous.state!=='checkpointed' || latest.revision!==previous.candidate_revision) return null;
  const receipt=lifecycle.verifier_repairs?.at(-1);
  if (!receipt || !row || row.state!=='repair-required' || row.id!==receipt.review_id ||
      row.task_id!==claim.task.id || row.attempt_id!==previous.id || row.revision!==latest.revision ||
      row.revision!==receipt.revision || row.report_digest!==receipt.report_digest) return null;
  return previous;
}

function renderRepair(repair, advice) {
  const treatments=new Map((advice?.treatments ?? []).map(item=>[item.finding_id,item.text]));
  return [
    'Source-linked repair context (advisory). Continue within the original Task and independently verify the new exact candidate.',
    'Independent Verifier review ' + repair.source.review_id + ' · candidate ' + repair.source.candidate_revision,
    ...repair.findings.map(item=>{
      const treatment=treatments.get(item.id) ?? item.treatment;
      return item.id + ' [' + item.status + ']: ' + (treatment ? executionText(treatment,310) :
        item.status==='passed' ? 'Preserve this result.' : 'Unresolved. Inspect the original finding in the cited review.');
    }),
    ...(advice?.next_checks ?? []).slice(0,3).map(text=>'Suggested diagnostic: ' + executionText(text,220)),
  ].join('\n');
}

function claimNotes(claim, notes, separateNotes) {
  if (!notes.length) return claim;
  return separateNotes ? {...claim,execution_notes:[...(claim.execution_notes ?? []),...notes]} :
    {...claim,task:{...claim.task,objective:[claim.task.objective,...notes].join('\n\n')}};
}

export async function augmentExecutionClaim({db,scope,claim,separateNotes,executionEnabled,infer,now=Date.now()}) {
  if (!claim || claim.task.repository!==scope.repository || typeof executionEnabled!=='function') return claim;
  const enabled=await executionEnabled({db,scope});
  if (!enabled?.repair && !enabled?.context) return claim;
  const q=(sql,...args)=>db.prepare(sql).bind(...args);
  const row=await q([
    "SELECT engine,record,project_id,version FROM proposals WHERE owner_id=? AND namespace=? AND task_id=? AND json_extract(record,'$.repository')=?",
  ].join(' '),scope.owner,scope.namespace,claim.task.id,scope.repository).first();
  if (!row?.engine) return claim;
  const lifecycle=JSON.parse(row.engine);
  if (lifecycle.state!=='running' || lifecycle.attempts?.at(-1)?.id!==claim.attempt.id) return claim;
  const authoritativeTask=JSON.parse(row.record);
  const notes=[];
  let repair;
  let advice;
  if (enabled.repair && lifecycle.feedback_origin==='verifier') {
    const receipt=lifecycle.verifier_repairs?.at(-1);
    const review=receipt && await q([
      'SELECT id,task_id,attempt_id,revision,state,report,report_digest FROM verifier_reviews',
      'WHERE owner_id=? AND namespace=? AND repository=? AND task_id=? AND id=? AND cancelled_at IS NULL',
    ].join(' '),scope.owner,scope.namespace,scope.repository,claim.task.id,receipt.review_id).first();
    const previous=exactAuthorizedRepair({claim,lifecycle,row:review});
    if (previous && review.report) repair=buildRepair({review:{...review,report:JSON.parse(review.report)},task:authoritativeTask,attempt:previous});
    // Claim never calls a provider. Scope, immutable evidence and the eligible continuation are checked even for deterministic guidance.
    if (repair && typeof infer?.cachedRepair==='function') {
      advice=await infer.cachedRepair({db,scope,repair})
        .then(value=>value?.state==='READY'?validateAdvice(value.value,repair.evidence,repair.findings,repair.affected_paths):null).catch(()=>null);
    }
    if (repair) notes.push(renderRepair(repair,advice));
  }
  if (enabled.context) {
    const lessonQuery=repair?.findings.filter(item=>item.status==='failed').map(item=>item.finding).join(' ') ??
      (lifecycle.feedback_origin==='github_ci' ? lifecycle.feedback : null);
    if (lessonQuery) {
      const lessonResult=await searchEngineeringLessons({db,scope,query:lessonQuery,
        match:{project_id:row.project_id,task_type:authoritativeTask.classification?.primary},limit:3,now});
      const supplementary=lessonResult.lessons.flatMap(lesson=>lesson.evidence.slice(0,1).map(ref=>({
        text:'Possible historical lesson ' + lesson.id + ' · ' + executionText(lesson.resolution,280) +
          '. Compare the recorded conditions before applying it. Original evidence: ' + ref.href + ' at ' + ref.revision,
        ref:ref.id,
      })));
      const packet=prepareContext({task:authoritativeTask,notes:supplementary,
        verification:[authoritativeTask.acceptance?.profile_id].filter(Boolean)});
      if (packet.notes.length) notes.push(['Supplementary engineering context (advisory).',
        ...packet.notes.map(item=>item.text)].join('\n'));
    }
  }
  return claimNotes(claim,notes,separateNotes);
}
