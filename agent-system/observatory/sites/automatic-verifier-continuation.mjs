import {nativeInitialRoots,initialPublicationPaths,initialPublicationReceipt} from './initial-publication-scope.mjs';
import {allowedVerifierContinuationPaths} from './same-pull-verifier.mjs';
import {sha256} from './task-telemetry.mjs';

const voyage='Kgray44/treasurehuntSoT';
const sha=/^[a-f0-9]{40}$/u;
const positive=n=>Number.isSafeInteger(n)&&n>0;
const samePaths=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&JSON.stringify([...a].sort())===JSON.stringify([...b].sort());

// This is a Verifier continuation lane, not a publish/merge/transfer grant.
// It deliberately reads the immutable original inventory even when a newer
// exact candidate has failed its own independent review.
export async function pooledContinuationPaths({db,owner,namespace,repository,taskId,grant,policyId,sequence,roots,enabled,now}) {
  const approved=nativeInitialRoots(roots);
  if(enabled!==true||namespace!=='live'||repository!==voyage||!approved||
    grant?.task_id!==taskId||grant.repository!==repository||!positive(grant.lane_ruleset_id)||
    !positive(grant.spec_version)||grant.expires_at<=now||!['pr_first','completion_first'].includes(sequence)||typeof policyId!=='string')return null;
  const q=(sql,...args)=>db.prepare(sql).bind(...args);
  const keys=[owner,namespace,repository,taskId];
  const {results}=await q(`SELECT i.id,i.task_attempt_id,i.head_sha,i.pr_number,i.record,p.engine
    FROM integration_runs i JOIN proposals p ON p.owner_id=i.owner_id AND p.namespace=i.namespace AND p.task_id=i.task_id
    JOIN verifier_policies k ON k.owner_id=i.owner_id AND k.namespace=i.namespace AND k.task_id=i.task_id
      AND k.repository=json_extract(i.record,'$.repository') AND k.id=json_extract(i.record,'$.policy.verifier_policy_id')
    JOIN automatic_delivery_leases l ON l.owner_id=i.owner_id AND l.namespace=i.namespace AND l.repository=k.repository
      AND l.task_id=i.task_id AND l.task_version=p.version
    WHERE i.owner_id=? AND i.namespace=? AND k.repository=? AND i.task_id=?
      AND k.id=? AND k.expires_at>? AND json_extract(k.configuration,'$.policy_origin')='automatic_delivery_pool'
      AND json_extract(k.configuration,'$.delivery_sequence')=?
      AND l.expires_at>? AND l.spec_version=?
      AND l.attempt_id=json_extract(p.engine,'$.attempts[#-1].id')
      AND l.revision=json_extract(p.engine,'$.attempts[#-1].candidate_revision')
      AND l.base_revision=json_extract(p.engine,'$.attempts[#-1].revision')
      AND l.spec_version=json_extract(p.engine,'$.attempts[#-1].spec_version')
      AND json_extract(p.record,'$.repository')=k.repository AND json_extract(p.record,'$.owner_acceptance')='not_reviewed'
      AND json_extract(p.engine,'$.state')='verifying' AND json_extract(p.engine,'$.pending_spec') IS NULL
      AND json_extract(p.engine,'$.attempts[#-1].state')='verifying'
      AND json_extract(i.record,'$.policy.automatic_lease_pool')=1
      AND json_extract(i.record,'$.policy.approval')='verified_delivery_defaults'
      AND json_extract(i.record,'$.policy.sequence')=? AND json_extract(i.record,'$.same_pull_lane.ruleset_id')=?
      AND json_extract(i.record,'$.adopted_existing_pr') IS NULL
      AND COALESCE(json_extract(i.record,'$.stopped'),0)=0
      AND i.pr_number>0 AND i.state IN ('checking','blocked','repairing','merge_ready')
      AND NOT EXISTS(SELECT 1 FROM automatic_verifier_holds h WHERE h.owner_id=l.owner_id AND h.namespace=l.namespace
        AND h.repository=l.repository AND h.task_id=l.task_id) LIMIT 2`,
    ...keys,policyId,now,sequence,now,grant.spec_version,sequence,grant.lane_ruleset_id).all();
  if(results.length!==1)return null;
  const row=results[0], run=JSON.parse(row.record), original=run.task, engine=JSON.parse(row.engine);
  const branch='aads/repair-pr/'+row.id;
  if(!original||run.id!==row.id||run.repository!==repository||run.target!=='main'||run.pr_number!==row.pr_number||
    run.merge_attempt||run.evidence?.observed_head!==row.head_sha||!sha.test(run.evidence?.base_sha??'')||run.head_sha!==row.head_sha||run.published_branch!==branch||run.publication?.branch!==branch||
    !['opened','unknown','reserved'].includes(run.publication.status)||run.publication.tree_sha!==original.tree_sha||
    original.id!==taskId||original.attempt_id!==row.task_attempt_id||original.branch!=='codex/aads-task-'+taskId.slice(5)||
    original.authorization!=='scoped_independent_verifier'||!positive(original.delivery_task_version)||
    ![original.head_sha,original.parent_sha,original.tree_sha].every(value=>sha.test(value??'')))return null;
  const first=engine.attempts.find(a=>a.id===original.attempt_id);
  if(!first||first.revision!==original.parent_sha||first.candidate_revision!==original.head_sha||
    first.spec_version!==grant.spec_version||first.branch!==original.branch)return null;
  const event=await q(`SELECT 1 AS observed FROM integration_events e WHERE e.owner_id=? AND e.namespace=? AND e.integration_id=?
    AND json_extract(e.event,'$.head_sha')=? AND json_extract(e.event,'$.pr_number')=?
    AND json_extract(e.event,'$.base_sha')=? AND ((json_extract(e.event,'$.kind')='publication_response'
      AND json_extract(e.event,'$.actor')='github') OR (json_extract(e.event,'$.kind')='publication_observed'
      AND json_extract(e.event,'$.actor')='executor'))
    AND json_extract(e.event,'$.publication.tree_sha')=? AND json_extract(e.event,'$.publication.branch')=? LIMIT 1`,
    owner,namespace,row.id,original.head_sha,row.pr_number,run.evidence?.base_sha??null,original.tree_sha,branch).first();
  if(!event)return null;
  const stored=await q(`SELECT receipt,digest FROM automatic_delivery_inventory WHERE owner_id=? AND namespace=?
    AND repository=? AND task_id=? AND task_version=? AND attempt_id=? AND spec_version=? AND revision=?
    AND base_revision=? AND tree=?`,...keys,original.delivery_task_version,original.attempt_id,grant.spec_version,
    original.head_sha,original.parent_sha,original.tree_sha).first();
  if(!stored)return null;
  const a=JSON.parse(stored.receipt), paths=a.paths, rootDigest=await sha256(JSON.stringify(approved));
  if(a.repository!==repository||a.task_id!==taskId||a.task_version!==original.delivery_task_version||
    a.attempt_id!==original.attempt_id||a.spec_version!==grant.spec_version||a.revision!==original.head_sha||
    a.base_revision!==original.parent_sha||a.tree!==original.tree_sha||a.source_policy_digest!==rootDigest||
    !initialPublicationPaths(paths)||!allowedVerifierContinuationPaths(paths)||
    !paths.every(path=>approved.some(root=>path.startsWith(root))))return null;
  const digest=await sha256(JSON.stringify({repository,task_id:taskId,task_version:a.task_version,attempt_id:a.attempt_id,
    spec_version:a.spec_version,revision:a.revision,base_revision:a.base_revision,tree:a.tree,paths,source_policy_digest:rootDigest}));
  if(stored.digest!==digest||a.digest!==digest)return null;
  if(sequence==='pr_first'){
    const frozen=run.initial_scope_receipt;
    if(!frozen||!samePaths(frozen.allowed,paths)||!samePaths(frozen.paths,paths))return null;
    const receipt=await initialPublicationReceipt({repository,task:original,tree:a.tree,paths,allowed:paths});
    if(!receipt||receipt.digest!==frozen.digest)return null;
  }
  return paths;
}
