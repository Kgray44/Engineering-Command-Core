import { readExecutionTask } from './execution-readers.mjs';
import { prepareExecutionInference, validateExecutionResult } from './intelligence/execution.mjs';

const scopeForCore = scope => ({
  applicationId:scope.application_id,repository:scope.repository,owner:scope.owner,namespace:scope.namespace,
});

export function createExecutionRuntime({service,store}) {
  const enabled=async ({db,scope})=>{
    const settings=await store(db,scopeForCore(scope)).settings();
    const active=settings.enabled && settings.consent && settings.enabledGroups.execution===true;
    return {repair:active && settings.enabledCapabilities['INT-04']===true,
      context:active && settings.enabledCapabilities['INT-07']===true,
      memory:active && settings.enabledCapabilities['INT-31']===true};
  };

  const cachedRepair=async ({db,scope,repair})=>{
    const current=await readExecutionTask({db,scope,taskId:repair.task_id,reviewId:repair.source.review_id});
    if (current.repair?.source.report_digest!==repair.source.report_digest ||
        current.repair?.source.candidate_revision!==repair.source.candidate_revision) return null;
    const prepared=prepareExecutionInference('INT-04',current);
    if (!prepared) return null;
    const result=await service.analyze({db,scope:scopeForCore(scope),capability:'INT-04',cacheOnly:true,
      subject:{key:repair.task_id+':'+repair.source.review_id},
      adapters:{execution:()=>prepared}});
    return result.state==='READY' ? {...result,value:validateExecutionResult(result.value,prepared)} : result;
  };

  const inference=provider=>Object.assign(args=>service.analyze({
    ...args,scope:scopeForCore(args.scope),provider,
  }),{cachedRepair});
  return {enabled,inference,cachedRepair};
}
