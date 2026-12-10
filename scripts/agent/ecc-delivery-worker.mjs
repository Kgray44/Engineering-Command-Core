import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const sites=Object.freeze({
  aetherwake:'https://ecc-aetherwake-stage.kgamazing44.chatgpt.site/worker/mcp',
  voyagewright:'https://ecc-voyagewright-stage.kgamazing44.chatgpt.site/worker/mcp',
});
const application=process.argv[2];
if (!Object.hasOwn(sites,application)||process.argv.slice(3).some(value=>value!=='--once')) throw Error('Specify a known delivery application');
const token=process.env.ECC_DELIVERY_SITE_TOKEN;
const credential=process.env.ECC_DELIVERY_WORKER_KEY;
if (!token || !credential || token===credential) throw Error('Distinct Site and delivery credentials are required');
const controller=new AbortController();
for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>controller.abort());
const {signal}=controller;
let pause=30_000;
while (!signal.aborted) {
  const id=randomUUID();
  try {
    const response=await fetch(sites[application],{
      method:'POST',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(25_000)]),
      headers:{'Content-Type':'application/json','OAI-Sites-Authorization':'Bearer '+token,Authorization:'Bearer '+credential},
      body:JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name:'delivery_v1',arguments:{
        application_id:application,request:{op:'delivery_tick',operation_id:id},
      }}}),
    });
    if (!response.ok) await response.body?.cancel();
    const wire=response.ok?await response.json():null;
    const data=wire?.id===id?wire.result?.structuredContent:null;
    if (!data || data.status>=400) {
      const status=data?.status??response.status;
      console.error('Delivery poll unavailable ('+status+'); prior mutations must reconcile before retry.');
      if (status===403||status===401||process.argv.includes('--once')) {process.exitCode=1;break;}
      pause=Math.min(300_000,pause*2);
    } else {
      if (data.step) console.log(JSON.stringify({application,step:data.step,run:data.run?.id,state:data.run?.state}));
      pause=30_000;
    }
  } catch(error) {
    if (signal.aborted) break;
    console.error('Delivery connection unavailable; retry will read durable state first.');
    if (process.argv.includes('--once')) {process.exitCode=1;break;}
    pause=Math.min(300_000,pause*2);
  }
  if (process.argv.includes('--once')) break;
  await sleep(pause,undefined,{signal}).catch(()=>{});
}
