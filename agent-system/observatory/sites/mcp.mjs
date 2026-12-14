import {collectLandedObservation,landedObservationReader} from './landed-observation.mjs';
import {inventoryOperations} from './automatic-delivery-inventory.mjs';
import {leaseQualificationOperation} from './automatic-delivery-qualification.mjs';
import {generationTransferOperations} from './delivery-generation-worker.mjs';
import { githubAppRepositoryReader } from './github-app-reader.mjs';
import { readBounded } from './github.mjs';
import { MAX_SYNC_BYTES, validateProjection, storeProjection } from './sync.mjs';
import { isTaskWorkerKey, taskOperation } from './task-engine.mjs';
import { ingestTaskTelemetry, telemetryBaseline, sha256 } from './task-telemetry.mjs';
import { telemetryTaskId } from '../telemetry-delta.mjs';
import { mcpOwnerCommands,taskEngineToolSchema } from './task-engine-tool-schema.mjs';
import { integrationAccess, integrationOperation, integrationWorkerOps, reviewDeliveryAccess } from './integration-runs.mjs';
import { githubIntegration } from './github-integration.mjs';
import { integrationCIRerunner } from './ci-controls.mjs';
import {automaticVerifierClaimOperation,automaticVerifierOperation} from './automatic-verifier-runtime.mjs';
import { verifierOperation } from './verifier.mjs';
import { augmentExecutionClaim, findExecutionMemory } from './execution-claim.mjs';
import { executionScope } from './execution-routes.mjs';
import { recordEngineeringContext, scheduleEngineeringKnowledge } from './engineering-knowledge.mjs';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const tools=[
 {name:'landed_ci_v1',description:'Privately collect exact post-merge native CI evidence for a current previously authorized observation. No publication, merge, approval or Task writes.',
  inputSchema:{type:'object',additionalProperties:false,required:['integration_id','operation_id'],properties:{
    integration_id:{type:'string',format:'uuid'},operation_id:{type:'string',format:'uuid'}
  }}},

 {name:'delivery_v1',description:'Advance one eligible independently reviewed Task using the live repository defaults. A dedicated delivery credential is required.',
   inputSchema:{type:'object',additionalProperties:false,required:['request'],properties:{
     request:{type:'object',required:['op','operation_id'],properties:{op:{enum:['delivery_tick','integration_claim','integration_begin','integration_report',leaseQualificationOperation,...inventoryOperations]},operation_id:{type:'string',format:'uuid'},
       task_id:{type:'string'},task_version:{type:'integer'},attempt_id:{type:'string'},spec_version:{type:'integer'},
       revision:{type:'string'},base_revision:{type:'string'},tree:{type:'string'},raw_inventory:{type:'string',maxLength:4140}}},
     delivery_key:{type:'string'}
   }}},
 {name:'verifier_v1',description:'Private scoped candidate assessment. Reports cannot authorize publication, acceptance, or merge.',
   inputSchema:{type:'object',additionalProperties:false,required:['request'],properties:{
     request:{type:'object',required:['op'],properties:{op:{enum:['list','enroll','policy','cancel','reverify','claim','claim_task',automaticVerifierClaimOperation,'report','events','heartbeat','interrupt','storage_wait','storage_resume','cleanup_eligibility']}}},
     verifier_key:{type:'string'},verification:{type:'string',format:'uuid'}
   }}},
 {name:'task_engine_v1',description:'List, inspect, register and edit canonical engineering Tasks. The authenticated owner can amend admitted Tasks, append exact-attempt addenda, schedule, dispatch, pause, resume, retry and cancel. Executor claim and reporting require a worker credential.',
  inputSchema:taskEngineToolSchema},
 {name:'project_execution_snapshot',description:'Store a bounded sanitized private execution projection. Does not execute, approve or verify work.',inputSchema:{type:'object',additionalProperties:false,required:['projection'],properties:{projection:{type:'object'},verification:{type:'string',format:'uuid'}}}},
 {name:'read_execution_projection',description:'Read the caller-owned execution projection and its digest. Imported evidence is not independent proof.',inputSchema:{type:'object',additionalProperties:false,properties:{verification:{type:'string',format:'uuid'}}}},
 {name:'sync_task_telemetry',description:'Read a private Task telemetry baseline or append a sanitized incremental update as the authenticated Site visitor. Returns a durable delivery receipt. No execution or approval.',
  inputSchema:{type:'object',additionalProperties:false,required:['task_id'],properties:{
   task_id:{type:'string',pattern:telemetryTaskId.source},verification:{type:'string',format:'uuid'},
   change:{type:'object',additionalProperties:false,required:['base','generated_at','records','events'],properties:{
    base:{type:['string','null']},generated_at:{type:'string'},records:{type:'array',items:{type:'object'}},events:{type:'array',items:{type:'object'}}
   }}
  }}}
];
async function receipt(projection){
 const bytes=new TextEncoder().encode(JSON.stringify(projection));
 const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
 return {generated_at:projection.generated_at,digest:'sha256:'+digest,records:projection.records.length,events:projection.events.length,authority:projection.authority,acceptance:'not-granted'};
}

async function withinContextBudget(work, claim) {
  let timeout;
  try {
    return await Promise.race([work.catch(()=>({claim})),new Promise(resolve=>{
      timeout=setTimeout(()=>resolve({claim}),250);
    })]);
  } finally { clearTimeout(timeout); }
}

async function saveContextReceipt(context, options, memory) {
  if (!memory) return;
  const processing=recordEngineeringContext({...options,...memory}).catch(()=>{
    console.warn('Engineering context receipt storage unavailable');
  });
  if (context?.waitUntil) context.waitUntil(processing);
  else await processing;
}

export async function mcp(request,env,{validate,validateEvent,taskRevision,fetcher = fetch,application,executionEnabled,executionInference,context}){
 const repository=application?.repository;
 const reply=(body,status=200)=>Response.json(body,{status,headers:{'cache-control':'private, no-store','x-content-type-options':'nosniff'}});
 const owner=request.headers.get('oai-authenticated-user-id');
 if(!owner)return reply({error:'Authenticated caller required'},401);
 if(request.method!=='POST')return reply({error:'Method not allowed'},405);
 const origin=request.headers.get('origin');
 if((origin!==null&&origin!==new URL(request.url).origin)||!['same-origin','none',null].includes(request.headers.get('sec-fetch-site')))return reply({error:'Cross-origin request rejected'},403);
 if(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return reply({error:'Expected JSON'},415);
 let message;
 try{message=JSON.parse(await readBounded(request.body,MAX_SYNC_BYTES));}catch{return reply({error:'Invalid or oversized request'},400);}
 const id=message?.id;
 if(!message||Array.isArray(message)||message.jsonrpc!=='2.0'||!['string','number'].includes(typeof id))return reply({error:'Invalid RPC envelope'},400);
 const rpc=result=>reply({jsonrpc:'2.0',id,result});
 const fail=(code,text)=>reply({jsonrpc:'2.0',id,error:{code,message:text}});
 if(message.method==='server/discover')return rpc({supportedVersions:['2026-07-28'],capabilities:{tools:{}}});
 const activeTools=tools.filter(t=>!['verifier_v1','delivery_v1','landed_ci_v1'].includes(t.name)||application);
 if(message.method==='tools/list')return rpc({tools:activeTools});
 if(message.method!=='tools/call')return fail(-32601,'Method not found');
 const name=message.params?.name,args=message.params?.arguments??{};
 if(!activeTools.some(t=>t.name===name))return fail(-32601,'Tool not found');
 const fields = name==='landed_ci_v1' ? ['integration_id','operation_id'] : name==='delivery_v1' ? ['request','delivery_key'] : name==='verifier_v1' ? ['request','verifier_key'] : name==='task_engine_v1' ? ['request','worker_key'] : name==='project_execution_snapshot' ? ['projection'] : name==='sync_task_telemetry' ? ['task_id','change'] : [];
 if(!args||Array.isArray(args)||typeof args!=='object'||Object.keys(args).some(k=>!['verification',...fields].includes(k)))return fail(-32602,'Invalid arguments');
 if(args.verification!==undefined&&!UUID.test(args.verification))return fail(-32602,'Invalid verification namespace');
 const namespace=args.verification?'verification:'+args.verification:'live';
 const result=(data,isError=false)=>rpc({content:[{type:'text',text:JSON.stringify(data)}],isError,
  ...(['task_engine_v1','verifier_v1','delivery_v1','landed_ci_v1'].includes(name)?{structuredContent:data}:{})});
 if(!env.DB)return result({error:'Storage unavailable'},true);
 try{
  if(name==='landed_ci_v1'){
   if(!application||args.verification!==undefined||owner!==env.OBSERVATORY_TASK_ENGINE_OWNER_ID||
      env.ECC_LANDED_RECEIPT_COLLECTION_ENABLED!=='true')
     return result({status:403,error:'Private owner landed observation unavailable'},true);
   const read=()=>landedObservationReader({env,repository,fetcher});
   const response=await collectLandedObservation({db:env.DB,owner,namespace,repository,body:args,read,enabled:true});
   if (response.status===200 && !response.body.replayed && ['passed','failed'].includes(response.body.state))
     await scheduleEngineeringKnowledge(context,env.DB,executionScope(application,owner,namespace),'delivery_outcomes');
   return result({status:response.status,...response.body},response.status>=400);
  }
  if(name==='delivery_v1'){
   const key=env.OBSERVATORY_DELIVERY_WORKER_KEY;
   if (!application||args.verification!==undefined||owner!==env.OBSERVATORY_TASK_ENGINE_OWNER_ID ||
       !isTaskWorkerKey(key)||[env.OBSERVATORY_TASK_WORKER_KEY,env.OBSERVATORY_VERIFIER_WORKER_KEY].includes(key)||
       !isTaskWorkerKey(args.delivery_key)||await sha256(args.delivery_key)!==await sha256(key) ||
       !(['delivery_tick','integration_claim','integration_begin','integration_report',leaseQualificationOperation].includes(args.request?.op)||
         generationTransferOperations.has(args.request?.op)||inventoryOperations.has(args.request?.op))) return result({status:403,error:'Separate live delivery authorization required'},true);
   const rerunJob=integrationCIRerunner({env,owner,verification:null,fetcher,repository});
   const access={...integrationAccess(env,owner,'live'),ci_enabled:Boolean(rerunJob)};
   if(generationTransferOperations.has(args.request.op)&&!access.generations_enabled)
     return result({status:403,error:'Scoped generation delivery is disabled'},true);
   if(!access.automatic_delivery_enabled)
     return result({status:403,error:'Autonomous delivery worker unavailable'},true);
   if(args.request.op===leaseQualificationOperation||inventoryOperations.has(args.request.op)) {
     let roots=null;
     if(inventoryOperations.has(args.request.op)&&typeof env.OBSERVATORY_AUTOMATIC_DELIVERY_SOURCE_ROOTS==='string'&&
       env.OBSERVATORY_AUTOMATIC_DELIVERY_SOURCE_ROOTS.length<=3600) {
       try { roots=JSON.parse(env.OBSERVATORY_AUTOMATIC_DELIVERY_SOURCE_ROOTS); } catch { /* invalid owner binding fails closed */ }
     }
     const response=await integrationOperation({db:env.DB,owner,namespace,repository,body:args.request,
       access:{...access,automatic_delivery_lease_source_roots:roots},worker:true,deliveryWorker:true});
     return result({status:response.status,...response.body},response.status>=400);
   }
   let readerStatus=null;
   const reader=githubAppRepositoryReader({issuer:env.ECC_GITHUB_CHECKS_APP_ID,installation:env.ECC_GITHUB_CHECKS_INSTALLATION_ID,
     secret:env.ECC_GITHUB_CHECKS_APP_PEM,repository,fetcher,diagnostic:status=>{readerStatus=status;}});
   const readToken=await reader();
   if (!readToken) return result({status:503,error:'Authenticated GitHub Checks reader unavailable',reason:readerStatus},true);
   const response=await integrationOperation({db:env.DB,owner,namespace,repository,body:args.request,access,worker:true,deliveryWorker:true,rerunJob,taskValidate:validate,
     github:githubIntegration(fetcher,readToken,access.merge_enabled?env.GITHUB_INTEGRATION_MERGE_TOKEN:null,
       access.publish_enabled?env.GITHUB_INTEGRATION_PUBLISH_TOKEN:null,repository)});
   if (response.status<400) {
     const landed=response.body.run?.state==='merged'||response.body.step==='merged';
     await scheduleEngineeringKnowledge(context,env.DB,executionScope(application,owner,namespace),landed?'delivery_outcomes':'integration');
   }
   return result({status:response.status,...response.body},response.status>=400);
  }
  if(name==='verifier_v1'){
   if(!application || owner!==env.OBSERVATORY_TASK_ENGINE_OWNER_ID ||
       !isTaskWorkerKey(env.OBSERVATORY_VERIFIER_WORKER_KEY) ||
       env.OBSERVATORY_VERIFIER_WORKER_KEY===env.OBSERVATORY_TASK_WORKER_KEY)
     return result({status:403,error:'Independent verifier access unavailable'},true);
   const worker=args.verifier_key!==undefined;
   if(worker && (!isTaskWorkerKey(args.verifier_key) ||
      await sha256(args.verifier_key)!==await sha256(env.OBSERVATORY_VERIFIER_WORKER_KEY)))
     return result({status:403,error:'Verifier credential required'},true);
   const reviewAccess=reviewDeliveryAccess(env,owner,namespace);
   const lane=env.OBSERVATORY_AUTOMATIC_POOL_LANE_RULESET_ID;
   let nativeRoots=null;
   if(typeof env.OBSERVATORY_AUTOMATIC_DELIVERY_SOURCE_ROOTS==='string'&&env.OBSERVATORY_AUTOMATIC_DELIVERY_SOURCE_ROOTS.length<=3600) {
     try { nativeRoots=JSON.parse(env.OBSERVATORY_AUTOMATIC_DELIVERY_SOURCE_ROOTS); } catch { /* invalid binding fails closed */ }
   }
   const route=await automaticVerifierOperation({db:env.DB,owner,namespace,repository,body:args.request,worker,
     configuration:{enabled:env.OBSERVATORY_AUTOMATIC_VERIFIER_BOOTSTRAP_ENABLED==='true'&&
       env.OBSERVATORY_AUTOMATIC_DELIVERY_LEASE_MODE==='qualify',
              laneRuleset:typeof lane==='string'&&/^\d{1,15}$/.test(lane)?Number(lane):null,
       publicationEnabled:env.OBSERVATORY_AUTOMATIC_DELIVERY_POOL_PUBLICATION_ENABLED==='true',roots:nativeRoots},
     reviewDeliveryAccess:reviewAccess,taskValidate:validate});
   const response=route??await verifierOperation({db:env.DB,owner,namespace,repository,body:args.request,access:worker?'worker':'owner',taskValidate:validate,
     reviewDeliveryAccess:reviewAccess});
   if (worker && ['claim',automaticVerifierClaimOperation,'report'].includes(args.request.op) && response.status<400)
     await scheduleEngineeringKnowledge(context,env.DB,executionScope(application,owner,namespace), args.request.op==='report'?'verifier':undefined);
   if (worker && args.request.op==='claim' && response.status===200 && response.body.claim &&
       (response.body.claim.purpose??'full')==='full') {
     const claim=response.body.claim;
     const scope=executionScope(application,owner,namespace);
     const augmented=await withinContextBudget((async()=>{
       const task=await env.DB.prepare("SELECT project_id,json_extract(record,'$.classification.primary') AS task_type FROM proposals WHERE owner_id=? AND namespace=? AND task_id=? AND json_extract(record,'$.repository')=?")
         .bind(owner,namespace,claim.task_id,repository).first();
       if (!task) return {claim};
       const found=await findExecutionMemory({db:env.DB,scope,projectId:task.project_id,taskType:task.task_type,
         query:[claim.objective,...(claim.criteria??[]).slice(0,4).map(item=>item.description)].join(' ')});
       return found?{claim:{...claim,engineering_context:found.text},memory:found.memory}:{claim};
     })(),claim);
     response.body.claim=augmented.claim;
     await saveContextReceipt(context,{db:env.DB,scope,consumer:'verifier',subjectId:claim.id,taskId:claim.task_id},augmented.memory);
   }
   return result({status:response.status,...response.body},response.status>=400);
  }
  if(name==='task_engine_v1'){
   const isOwnerOperation = ['get','list'].includes(args.request?.op) ||
    args.request?.op==='command'&&mcpOwnerCommands.has(args.request.action?.type);
   let access = owner===env.OBSERVATORY_TASK_ENGINE_OWNER_ID&&isOwnerOperation?'owner':'agent';
   if(args.worker_key !== undefined) {
    if(owner !== env.OBSERVATORY_TASK_ENGINE_OWNER_ID || !isTaskWorkerKey(args.worker_key) ||
      !isTaskWorkerKey(env.OBSERVATORY_TASK_WORKER_KEY) ||
      await sha256(args.worker_key) !== await sha256(env.OBSERVATORY_TASK_WORKER_KEY)) {
     return result({status:403,error:'Executor authorization required'},true);
    }
    access = 'worker';
   }
   const rerunJob = args.request?.op === 'ci_tick' && access === 'worker'
     ? integrationCIRerunner({env,owner,verification:args.verification ?? null,fetcher,repository}) : undefined;
   const response = integrationWorkerOps.has(args.request?.op)
     ? await integrationOperation({ db: env.DB, owner, namespace, body: args.request, worker: access === 'worker',
       access:{...integrationAccess(env,owner,namespace),ci_enabled:Boolean(rerunJob)},rerunJob,
       github:githubIntegration(fetcher,env.GITHUB_READ_TOKEN,undefined,undefined,repository),repository })
     : await taskOperation({ db: env.DB, owner, namespace, body: args.request, validate, access, revision: taskRevision, repository, projectAware:Boolean(application), cloudEnabled:env.OBSERVATORY_CODEX_CLOUD==='enabled', selectorsEnabled:env.OBSERVATORY_CODEX_SELECTORS==='enabled' });
   if (application && response.status<400 && (access==='worker' && ['claim','report','ci_tick','recover_worker_candidate'].includes(args.request?.op) ||
       access==='owner' && args.request?.op==='command'))
     await scheduleEngineeringKnowledge(context,env.DB,executionScope(application,owner,namespace),
       integrationWorkerOps.has(args.request.op)?'integration':args.request.op==='claim'?undefined:'tasks');
   if (application && access==='worker' && args.request?.op==='claim' && response.status===200 && response.body.claim) {
     const claim=response.body.claim;
     const scope=executionScope(application,owner,namespace);
     const augmented=await withinContextBudget(augmentExecutionClaim({db:env.DB,scope,claim,executionEnabled,
       infer:executionInference,separateNotes:args.request.separate_execution_notes===true}),claim);
     response.body.claim=augmented.claim;
     await saveContextReceipt(context,{db:env.DB,scope,consumer:'implementation',subjectId:claim.attempt.id,taskId:claim.task.id},augmented.memory);
   }
   return result({status:response.status,...response.body},response.status>=400);
  }
  if(name==='sync_task_telemetry'){
   if(typeof args.task_id!=='string'||!telemetryTaskId.test(args.task_id))return fail(-32602,'Invalid Task ID');
   if(args.change===undefined)return result({baseline:await telemetryBaseline(env.DB,owner,namespace,args.task_id)});
   const response=await ingestTaskTelemetry({db:env.DB,owner,namespace,id:args.task_id,body:args.change,validate,validateEvent,repository});
   if (application && owner===env.OBSERVATORY_TASK_ENGINE_OWNER_ID && response.status<400)
     await scheduleEngineeringKnowledge(context,env.DB,executionScope(application,owner,namespace),'notes');
   return result({status:response.status,...response.body},Boolean(application)&&response.status>=400);
  }
  if(name==='project_execution_snapshot'){
   const projection=validateProjection(args.projection,validate,validateEvent,Date.now(),repository);
   if(!await storeProjection(env.DB,owner,namespace,projection))return result({error:'Older/conflicting projection or verification namespace limit reached'},true);
   return result(await receipt(projection));
  }
  const row=await env.DB.prepare('SELECT payload FROM private_projection WHERE owner_id = ? AND namespace = ?').bind(owner,namespace).first();
  if(!row)return result({projection:null,acceptance:'not-granted'});
  const projection=JSON.parse(row.payload);return result({projection,receipt:await receipt(projection)});
 }catch{return name==='task_engine_v1'?result({status:503,error:'Task Engine storage unavailable. Read current state before retrying the same operation ID.'},true)
  :result({error:'Projection rejected or storage unavailable'},true);}
}
