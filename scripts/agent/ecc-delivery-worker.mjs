import {readNativeDeliveryInventory} from './ecc-delivery-native-inventory.mjs';
import {freezeGenerationProof,transferGenerationAdvance} from './ecc-generation-delivery.mjs';
import { randomUUID } from 'node:crypto';
import { realpath, stat, statfs } from 'node:fs/promises';
import { isAbsolute, join, parse, relative, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { availableTransferCredential, transferReviewedCandidate } from './integration-transfer.mjs';

const sites=Object.freeze({
  aetherwake:{url:'https://ecc-aetherwake-stage.kgamazing44.chatgpt.site/worker/mcp',repository:'Kgray44/Aetherwake'},
  voyagewright:{url:'https://ecc-voyagewright-stage.kgamazing44.chatgpt.site/worker/mcp',repository:'Kgray44/treasurehuntSoT'},
});
const application=process.argv[2];
const flags=process.argv.slice(3);
if (!Object.hasOwn(sites,application)||flags.some(value=>!['--once','--qualify-leases','--preflight-inventory','--pooled-delivery'].includes(value))||
    (flags.includes('--qualify-leases')&&application!=='voyagewright')||
    (flags.includes('--preflight-inventory')&&!flags.includes('--qualify-leases'))||
    (flags.includes('--pooled-delivery')&&(application!=='voyagewright'||flags.includes('--qualify-leases')))) throw Error('Specify a known delivery application');
const qualify=flags.includes('--qualify-leases'), preflight=flags.includes('--preflight-inventory'), pooled=flags.includes('--pooled-delivery');
const {url,repository}=sites[application];
const token=process.env.ECC_DELIVERY_SITE_TOKEN;
const credential=process.env.ECC_DELIVERY_WORKER_KEY;
if (!token || !credential || token===credential) throw Error('Distinct Site and delivery credentials are required');
const transfer=[
  process.env.ECC_DELIVERY_CHECKOUT_ROOT,
  process.env.ECC_DELIVERY_TRUSTED_GIT,
  process.env.ECC_DELIVERY_TRANSFER_TOKEN,
];
let root,gitBin,transferToken;
if (!qualify&&transfer.some(Boolean)) {
  if (!transfer.every(Boolean)||!transfer.slice(0,2).every(isAbsolute)||!availableTransferCredential(transfer[2])||
      [token,credential].includes(transfer[2])) throw Error('Transfer requires a trusted checkout root, executable and separate credential');
  [root,gitBin]=await Promise.all(transfer.slice(0,2).map(value=>realpath(value)));
  transferToken=transfer[2];
  const fromRoot=relative(root,gitBin);
  if (root===parse(root).root || !fromRoot.startsWith('..') || !(await stat(root)).isDirectory() ||
      !(await stat(gitBin)).isFile()) throw Error('Transfer host configuration failed validation');
}
const verifierCustodyRoot=process.env.ECC_DELIVERY_VERIFIER_CUSTODY_ROOT;
if(!qualify&&verifierCustodyRoot) {
  const overlaps=(parent,child)=>{
    const path=relative(parent,child);
    return !path||(!isAbsolute(path)&&path!=='..'&&!path.startsWith('..'+sep));
  };
  if(application!=='voyagewright'||!root||!isAbsolute(verifierCustodyRoot)||
      verifierCustodyRoot===parse(verifierCustodyRoot).root||
      relative(verifierCustodyRoot,await realpath(verifierCustodyRoot))||
      !(await stat(verifierCustodyRoot)).isDirectory()||
      overlaps(root,verifierCustodyRoot)||overlaps(verifierCustodyRoot,root)||
      overlaps(verifierCustodyRoot,gitBin))
    throw Error('Verifier custody must use a separate trusted VoyageWright root');
}
const inventoryScratchRoot=process.env.ECC_DELIVERY_INVENTORY_SCRATCH_ROOT;
const inventoryGit=process.env.ECC_DELIVERY_TRUSTED_GIT;
if(pooled&&!root)throw Error('Pooled delivery requires a trusted transfer host');
if((preflight||pooled)&&![inventoryScratchRoot,inventoryGit,verifierCustodyRoot].every(path=>typeof path==='string'&&isAbsolute(path)))
  throw Error('Native inventory requires separate trusted custody and scratch roots and Git executable');
const generationTask=qualify?null:process.env.ECC_DELIVERY_GENERATION_TASK;
if(generationTask&&(!root||!/^task_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(generationTask)))
  throw Error('Generation delivery needs a configured transfer host and exact Task');
if(pooled&&generationTask)throw Error('Pooled delivery cannot reuse an exact generation worker scope');
const generationScope=generationTask?{task_ids:[generationTask],supports_delivery_generations:true}:
  pooled?{supports_automatic_delivery_pool:true,supports_delivery_generations:true}:{};
const worker_id=randomUUID();
const controller=new AbortController();
for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>controller.abort());
const {signal}=controller;
async function rpc(op,values={}) {
  const id=randomUUID();
  const scope=op.startsWith('delivery_lease_')?{}:generationScope;
  const response=await fetch(url,{
    method:'POST',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(25_000)]),
    headers:{'Content-Type':'application/json','OAI-Sites-Authorization':'Bearer '+token,Authorization:'Bearer '+credential},
    body:JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name:'delivery_v1',arguments:{
      application_id:application,request:{op,operation_id:id,...scope,...values},
    }}}),
  });
  if (!response.ok) await response.body?.cancel();
  const wire=response.ok?await response.json():null;
  const data=wire?.id===id?wire.result?.structuredContent:null;
  if (!data || data.status>=400) throw Object.assign(Error('Delivery request unavailable'),{status:data?.status??response.status});
  return data;
}
async function storageReady() {
  const roots=process.platform==='win32'?[parse(root).root,process.env.SystemDrive+'\\']: [root];
  const receipts=await Promise.all([...new Set(roots)].map(path=>statfs(path,{bigint:true})));
  return receipts.every(item=>item.bavail*item.bsize>=30n*1024n**3n);
}
async function transferOne() {
  if (!root||!await storageReady()) return;
  const {job}=await rpc('integration_claim',{worker_id,supports_exact_cas:true,supports_initial_scope:true});
  if (!job) return;
  if (!/^task_[a-f0-9-]{36}$/.test(job.task?.id??'')) throw Error('Transfer job lacks a retained Task identity');
  let version=job.version, existing=false;
  const transferRpc=(op,extra)=>rpc(op,{worker_id,id:job.integration_id,claim_id:job.claim_id,expected_version:version,...extra});
  const outcome=await transferReviewedCandidate({job,workspace:join(root,job.task.id),scratchRoot:root,token:transferToken,
    gitBin,signal,repository,application,verifierCustodyRoot:verifierCustodyRoot||undefined,authorizeAdvance:async(tree_sha,shallow_base)=>{
      if(!await storageReady())return false;
      const {run,replayed}=await transferRpc('integration_begin',{tree_sha,...(shallow_base?{shallow_base}:{})});
      version=run.version;
      return !replayed&&run.transfer?.status==='sending'&&run.same_pull_advance?.status==='reserved';
    },authorize:async(tree_sha,shallow_base,initial_paths)=>{
      if (!await storageReady()) return false;
      const {run,replayed}=await transferRpc('integration_begin',{tree_sha,...(shallow_base?{shallow_base}:{}),...(initial_paths?{initial_paths}:{})});
      version=run.version;
      existing=run.transfer.status==='verified';
      return !replayed&&run.transfer.status==='sending';
    }});
  if (!existing&&!signal.aborted) await transferRpc('integration_report',{status:outcome.status});
}
async function serviceLeases(readInventory) {
  const data=await rpc('delivery_lease_tick');
  if(data.mode!=='qualification_only')throw Error('Lease qualification mode was not confirmed');
  let inventories=0;
  if(readInventory) {
    const observed=await rpc('delivery_lease_inventory_preflight');
    if(observed.mode!=='qualification_only'||!Array.isArray(observed.candidates)||observed.candidates.length>10)
      throw Error('Invalid native inventory qualification queue');
    for(const candidate of observed.candidates) {
      if(signal.aborted)break;
      let inventory;
      try {
        inventory=await readNativeDeliveryInventory({candidate,custodyRoot:verifierCustodyRoot,scratchRoot:inventoryScratchRoot,
          gitBin:inventoryGit,signal});
      } catch { continue; } // Missing/changed local custody is not a publication decision.
      try {
        const stored=await rpc('delivery_lease_inventory',inventory);
        if(stored.mode==='qualification_only'&&stored.receipt?.task_id===candidate.task_id&&
          stored.receipt?.tree===candidate.tree&&stored.receipt?.revision===candidate.revision)inventories++;
      } catch(error) { if(![400,409].includes(error.status))throw error; }
    }
  }
  return {mode:data.mode,capacity:data.capacity,active:data.active,...(readInventory?{inventories}:{})};
}

let pause=30_000;
while (!signal.aborted) {
  try {
    if(qualify||pooled) {
      const admission=await serviceLeases(preflight||pooled);
      if(qualify) {
        console.log(JSON.stringify({application,...admission}));
        if(flags.includes('--once'))break;
        await sleep(30_000,undefined,{signal}).catch(()=>{});
        continue;
      }
    }
    const data=await rpc('delivery_tick');
    if (data.step) console.log(JSON.stringify({application,step:data.step,run:data.run?.id,state:data.run?.state}));
    if(root) {
      const generation=data.generation_transfer;
      const context={rpc,reference:generation,worker_id,repository,token:transferToken,signal,storageReady,
        root,gitBin,application,verifierCustodyRoot:verifierCustodyRoot||undefined};
      if(generation?.phase==='proof')await freezeGenerationProof(context);
      if(generation?.phase==='advance')await transferGenerationAdvance(context);
      if(generationTask||pooled)await rpc('generation_pending_readback',{worker_id,supports_delivery_generations:true})
        .catch(error=>{if(![400,403,404,409].includes(error.status))throw error;});
    }
    if(!generationTask)await transferOne().catch(error=>{if (![403,409].includes(error.status)) throw error;});
    pause=30_000;
  } catch(error) {
    if (signal.aborted) break;
    console.error('Delivery poll unavailable ('+(error.status??'transport')+'); prior mutations must reconcile before retry.');
    if ([401,403].includes(error.status)||process.argv.includes('--once')) {process.exitCode=1;break;}
    pause=Math.min(300_000,pause*2);
  }
  if (process.argv.includes('--once')) break;
  await sleep(pause,undefined,{signal}).catch(()=>{});
}
