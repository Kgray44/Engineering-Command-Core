export const deliveryKeys = Object.freeze(['auto_ci','auto_pr','auto_merge']);
export const deliveryDefaults = Object.freeze(Object.fromEntries(deliveryKeys.map(key=>[key,true])));

const result=(status,body)=>({status,body});
const fail=(status,error)=>result(status,{error});

export async function deliveryPolicy({db,owner,namespace,repository,access,worker,body}) {
  if (worker || namespace!=='live' || !owner || !repository) return fail(403,'Live delivery policy requires owner access');
  const capabilities={
    ci:access.ci_enabled===true,
    pr:access.publish_enabled===true,
    merge:access.merge_enabled===true,
  };
  const respond=row=>result(200,{version:row?.version??0,
    settings:row?JSON.parse(row.settings):deliveryDefaults,capabilities});
  const q=(sql,...args)=>db.prepare(sql).bind(...args).first();
  if (body.op==='delivery_policy') return respond(await q(
    'SELECT version,settings FROM integration_delivery_settings WHERE owner_id=? AND repository=?',owner,repository));
  const {settings,expected_version:version}=body;
  if (!Number.isSafeInteger(version)||version<0||!settings||typeof settings!=='object'||Array.isArray(settings)||
      Object.keys(settings).length!==deliveryKeys.length||
      !deliveryKeys.every(key=>Object.hasOwn(settings,key)&&typeof settings[key]==='boolean')) {
    return fail(400,'Specify all three delivery preferences and the current version');
  }
  const value=JSON.stringify(Object.fromEntries(deliveryKeys.map(key=>[key,settings[key]])));
  const changed=version===0
    ? await q(`INSERT INTO integration_delivery_settings(owner_id,repository,version,settings) VALUES(?,?,1,?)
      ON CONFLICT DO NOTHING RETURNING version,settings`,owner,repository,value)
    : await q(`UPDATE integration_delivery_settings SET version=version+1,settings=?
      WHERE owner_id=? AND repository=? AND version=? RETURNING version,settings`,value,owner,repository,version);
  return changed?respond(changed):fail(409,'Delivery settings changed. Reload before saving.');
}


export function nextDeliveryAction({run,settings,capabilities,review}) {
  if (!run||run.stopped||run.policy?.approval!=='verified_delivery_defaults'||
      !review?.tree||review.revision!==run.head_sha||run.state==='deployed') return null;
  const step=(op,rest={})=>({op,id:run.id,expected_version:run.version,...rest});
  if (run.state==='merged') return settings.auto_ci && run.evidence?.merged_sha && run.merge_attempt?.checks?.length &&
    !['passed','failed','blocked'].includes(run.landed_ci?.state) ? step('verify_landed') : null;
  if (!run.pr_number) {
    if (['queued','claimed','sending'].includes(run.transfer?.status)) return null;
    return settings.auto_pr&&capabilities.pr?step('publish',{head_sha:run.head_sha}):null;
  }
  if (run.merge_attempt && !['failed','rejected','unavailable'].includes(run.merge_attempt.status))
    return step('refresh'); // reconcile any sent request even after switches change
  if (run.state==='merge_ready') {
    if (!settings.auto_merge||!capabilities.merge||run.evidence?.tree_sha!==review.tree||!run.evidence?.base_sha||
        run.merge_attempt) return null;
    return step('merge',{head_sha:run.head_sha,base_sha:run.evidence.base_sha,method:'squash'});
  }
  if (settings.auto_ci && (run.state==='checking'||run.state==='awaiting_pr'||
      ['ci_pending','missing_checks','transport','rate_limited'].includes(run.evidence?.reason)))
    return step('refresh');
  return null;
}
