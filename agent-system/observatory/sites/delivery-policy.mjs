const coreKeys = Object.freeze(['auto_ci','auto_pr','auto_merge']);
export const deliveryKeys = Object.freeze([...coreKeys,'pre_pr_completion_check']);
export const deliveryDefaults = Object.freeze({auto_ci:true,auto_pr:true,auto_merge:true,pre_pr_completion_check:false});

const result=(status,body)=>({status,body});
const fail=(status,error)=>result(status,{error});

export async function deliveryPolicy({db,owner,namespace,repository,access,worker,body}) {
  if (worker || namespace!=='live' || !owner || !repository) return fail(403,'Live delivery policy requires owner access');
  const capabilities={
    ci:access.ci_enabled===true,
    pr:access.publish_enabled===true,
    merge:access.merge_enabled===true,
  };
  const preferences=row=>row?{...deliveryDefaults,...JSON.parse(row.settings)}:deliveryDefaults;
  const respond=row=>result(200,{version:row?.version??0,settings:preferences(row),capabilities});
  const q=(sql,...args)=>db.prepare(sql).bind(...args).first();
  if (body.op==='delivery_policy') return respond(await q(
    'SELECT version,settings FROM integration_delivery_settings WHERE owner_id=? AND repository=?',owner,repository));
  const {settings,expected_version:version}=body;
  if (!Number.isSafeInteger(version)||version<0||!settings||typeof settings!=='object'||Array.isArray(settings)||
      !Object.keys(settings).every(key=>deliveryKeys.includes(key)&&typeof settings[key]==='boolean')||
      !coreKeys.every(key=>Object.hasOwn(settings,key))) {
    return fail(400,'Specify valid delivery preferences and the current version');
  }
  const previous=version===0?null:await q(
    'SELECT version,settings FROM integration_delivery_settings WHERE owner_id=? AND repository=?',owner,repository);
  if (version!==0&&previous?.version!==version) return fail(409,'Delivery settings changed. Reload before saving.');
  const combined={...preferences(previous),...settings};
  const value=JSON.stringify(Object.fromEntries(deliveryKeys.map(key=>[key,combined[key]])));
  const changed=version===0
    ? await q(`INSERT INTO integration_delivery_settings(owner_id,repository,version,settings) VALUES(?,?,1,?)
      ON CONFLICT DO NOTHING RETURNING version,settings`,owner,repository,value)
    : await q(`UPDATE integration_delivery_settings SET version=version+1,settings=?
      WHERE owner_id=? AND repository=? AND version=? RETURNING version,settings`,value,owner,repository,version);
  return changed?respond(changed):fail(409,'Delivery settings changed. Reload before saving.');
}


export function nextDeliveryAction({run,settings,capabilities,review,publication,now=Date.now()}) {
  if (!run||run.stopped||run.policy?.approval!=='verified_delivery_defaults'||run.state==='deployed') return null;
  const fullReview=review?.tree&&review.revision===run.head_sha&&
    (review.purpose===undefined||review.purpose==='full');
  const completion=review?.tree&&review.revision===run.head_sha&&review.purpose==='completion';
  const custody=publication?.tree&&publication.revision===run.head_sha;
  const sequence=run.policy.sequence;
  const staged=sequence==='pr_first'||sequence==='completion_first';
  // Existing runs were enrolled under the strict predecessor contract.
  if (!staged&&!fullReview) return null;
  const step=(op,rest={})=>({op,id:run.id,expected_version:run.version,...rest});
  if (run.state==='merged') return fullReview&&settings.auto_ci&&run.evidence?.merged_sha&&run.merge_attempt?.checks?.length&&
    !['passed','failed','blocked'].includes(run.landed_ci?.state) ? step('verify_landed') : null;
  if (!run.pr_number) {
    if (run.transfer?.status==='queued' || (['claimed','sending'].includes(run.transfer?.status) &&
        !(Date.parse(run.transfer.expires_at)<=now))) return null;
    const qualified=sequence==='pr_first'?custody:sequence==='completion_first'?
      custody&&completion&&publication.tree===review.tree:fullReview;
    if (!qualified||!settings.auto_pr||!capabilities.pr) return null;
    if (['sending','unknown'].includes(run.transfer?.status)) return step('reconcile_transfer');
    return step('publish',{head_sha:run.head_sha});
  }
  if (run.merge_attempt && !['failed','rejected','unavailable'].includes(run.merge_attempt.status))
    return step('refresh'); // reconcile any sent request even after switches change
  if (run.state==='merge_ready') {
    if (!fullReview||!settings.auto_merge||!capabilities.merge||run.evidence?.tree_sha!==review.tree||!run.evidence?.base_sha||
        run.merge_attempt) return null;
    return step('merge',{head_sha:run.head_sha,base_sha:run.evidence.base_sha,method:'squash'});
  }
  if (settings.auto_ci && (run.state==='checking'||run.state==='awaiting_pr'||
      ['ci_pending','missing_checks','transport','rate_limited'].includes(run.evidence?.reason)))
    return step('refresh');
  return null;
}
