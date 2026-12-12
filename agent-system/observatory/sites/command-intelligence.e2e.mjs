import assert from 'node:assert/strict';
import {mkdir,readdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {chromium} from 'playwright';
import {applyMigrations,openPartition} from './sqlite-runtime.mjs';
import {createMockProvider} from './intelligence/index.mjs';
import {DEFAULT_SETTINGS} from './intelligence/store.mjs';
import {startStage} from './staging-fixture.mjs';

const verifierId='11111111-1111-4111-8111-111111111111';
const projectId='11111111-1111-4111-8111-111111111121';

test('Command Center navigation and owner Memory controls work through a real desktop and mobile browser',async t=>{
  const part=openPartition(':memory:');
  t.after(()=>part.sqlite.close());
  applyMigrations(part.sqlite);
  part.sqlite.prepare('INSERT INTO application_partition VALUES (1,?,?,?)').run('aetherwake','synthetic/observatory','engineering');
  const dist=new URL('../dist/',import.meta.url);
  const assets={'/':{type:'text/html',content:await readFile(new URL('index.html',dist),'utf8')}};
  for(const file of await readdir(new URL('assets/',dist))){
    assets['/assets/'+file]={type:file.endsWith('.css')?'text/css':'text/javascript',content:await readFile(new URL('assets/'+file,dist),'utf8')};
  }
  const browser=await chromium.launch({headless:true,executablePath:process.env.OBSERVATORY_BROWSER_EXECUTABLE});
  t.after(()=>browser.close());
  let generated=0;
  let planned=0;
  let activeCI=true;
  const blockedReview=crypto.randomUUID();
  const handoffGate=Promise.withResolvers();
  const provider=createMockProvider(async ({sources,input,schemaName})=>{
    if(schemaName==='INT_08_plan') {
      planned++;
      assert.equal(input.evidence,undefined);
      const clarification=input.question==='Is that breakdown something we have seen before?'?'failure':'none';
      const depth=input.question==='Walk me through this initiative and the work it covers.'?'detailed':'brief';
      const view=input.context.verifierRun?'verifier-run'
        :input.context.page==='verifier'?['workers','verifier-overview','running-work','task-failures'][input.history.length]
          :input.question==='Find memory about the replacement runner receipt'?'memory':input.context.project?'project':'projects';
      const reads=clarification==='none'?[{view,scope:'context',project:'',target:'',phase:0,query:''}]:[];
      return {output:{data:{depth,cards:false,clarification,clarificationOptions:[],reads},refs:[]}};
    }
    generated++;
    if(input.clarification) return {output:{data:{title:'',answer:input.clarification,
      keyPoints:[],sections:[],metricIds:[],nextStep:'',limitation:''},refs:[]}};
    const exactRun=input.evidence?.[0]?.record.id===blockedReview?input.evidence[0]:null;
    if(exactRun) {
      assert.deepEqual(sources,[exactRun.id]);
      assert.equal(exactRun.record.outcome,'externally-blocked');
      assert.equal(exactRun.record.findings[0].summary,'The runner could not mount the qualification fixture.');
      assert.deepEqual(input.history,[]);
      return {output:{data:{title:'Blocked assessment',answer:'The runner could not mount the qualification fixture.',
        keyPoints:[],sections:[],metricIds:[],nextStep:'',limitation:''},refs:[exactRun.id]}};
    }
    const failure=input.evidence?.find(item=>item.type==='task'&&item.record.failureReason);
    if(failure) return {output:{data:{title:'Recorded Task failure',answer:failure.record.failureReason,
      keyPoints:[],sections:[],metricIds:[],nextStep:'',limitation:''},refs:[failure.id]}};
    const activity=input.evidence?.find(item=>['verifier-overview','running-work'].includes(item.type));
    if(activity) {
      assert.ok(input.history.length>0);
      const title=activity.type==='verifier-overview'?'Verifier activity':'Work underway';
      if(activity.type==='running-work') {
        assert.equal(activity.record.github_ci,1);
        activeCI=false;
      }
      return {output:{data:{title,answer:'The current scoped activity is recorded.',
        keyPoints:[],sections:[],metricIds:[],nextStep:'',limitation:''},refs:[activity.id]}};
    }
    if(input.question==='Give me an executor heartbeat readout.') return {output:{data:{title:'Task workers',
      answer:'The current task worker evidence is available.',keyPoints:[],sections:[],metricIds:[],nextStep:'',limitation:''},refs:sources.slice(0,1)}};
    if(!input.question) {
      const authorization=input.evidence.find(({record})=>record.kind==='authorization');
      assert.ok(authorization);
      return {output:{data:{observations:['Synthetic protected rollout requires authorization ['+authorization.id+'].'],
        interpretation:[],suggestedActions:[],missingEvidence:[],uncertainty:''},refs:[authorization.id]}};
    }
    const memory=input.question==='Find memory about the replacement runner receipt';
    if(memory) {
      const ref=input.evidence.find(source=>source.type==='memory');
      assert.ok(ref);
      return {output:{data:{title:'Related engineering lesson',answer:'Engineering Memory contains the recorded lesson.',
        keyPoints:[],sections:[],metricIds:[],nextStep:'',limitation:''},refs:[ref.id]}};
    }
    assert.equal(input.evidence[0].type,'project');
    if(input.question==='Show projects') await handoffGate.promise;
    else await new Promise(resolve=>setTimeout(resolve,400));
    const followUp=input.question==='Which one should I open first?';
    const sections=input.responseDepth==='detailed'?[
      {heading:'Current scope',body:'Synthetic delivery has a tracked rollout Task.',points:[]},
      {heading:'What to verify next',body:'Check the signed release receipt and the rollout gate.',points:[]}
    ]:[];
    if(followUp) {
      assert.equal(input.history.at(-1).question,'Show projects');
      assert.equal(input.history.at(-1).reply,'Synthetic delivery is in the current application.');
    }
    return {output:{data:{title:followUp?'Start with Synthetic delivery':'Project found ['+sources[0]+']',
      answer:followUp?'Open Synthetic delivery first to see its tracked dependencies.':'Synthetic delivery is in the current application ['+sources[0]+'].',
      keyPoints:[],sections,metricIds:[],nextStep:'Open the scoped Project record.',limitation:''},refs:[sources[0]]}};
  });
  const older='a'.repeat(40),tip='b'.repeat(40);
  const commit={sha:tip,commit:{message:'fix: restore receipt readback',committer:{date:new Date().toISOString()}},
    files:[{filename:'sites/receipt-reader.mjs',status:'modified',additions:1,deletions:1}]};
  const stage=await startStage(part,{assets,intelligenceProvider:provider,githubToken:'synthetic-read-token',revision:tip,fetcher:async url=>{
    const path=new URL(url).pathname.replace('/repos/synthetic/observatory','');
    if(path==='/git/ref/heads/main')return Response.json({ref:'refs/heads/main',object:{sha:tip}});
    if(path==='/commits/main'||path==='/commits/'+tip)return Response.json(commit);
    if(path==='/compare/'+older+'...'+tip)return Response.json({status:'ahead',base_commit:{sha:older},merge_base_commit:{sha:older},
      total_commits:1,commits:[commit],files:commit.files});
    if(path==='/compare/'+tip+'...'+tip)return Response.json({status:'identical',base_commit:{sha:tip},merge_base_commit:{sha:tip}});
    if(path==='/pulls/45')return Response.json({number:45,title:'Restore readback',state:'closed',merged:true,
      base:{ref:'main',sha:older,repo:{full_name:'synthetic/observatory'}},head:{ref:'fixture',sha:tip},
      changed_files:1,commits:1,merge_commit_sha:tip});
    if(path==='/pulls/45/files')return Response.json(commit.files);
    if(path==='/pulls/45/commits')return Response.json([commit]);
    if(path==='/pulls/45/reviews')return Response.json([]);
    if(path==='/actions/runs'&&new URL(url).searchParams.get('status')==='in_progress') {
      const workflow_runs=activeCI?[{id:100,name:'Fixture checks',status:'in_progress',head_sha:tip}]:[];
      return Response.json({total_count:workflow_runs.length,workflow_runs});
    }
    return new Response(null,{status:404});
  }});
  t.after(()=>stage.close());
  const created=await stage.run('/api/projects',{op:'create',id:projectId,fields:{name:'Synthetic delivery',objective:'Prove scoped command center evidence'}});
  assert.equal(created.status,201);
  const milestoneId=crypto.randomUUID();
  const dependencyProject=crypto.randomUUID();
  assert.equal((await stage.run('/api/projects',{op:'create',id:dependencyProject,fields:{name:'Evidence services',objective:'Provide independently verified receipts'}})).status,201);
  assert.equal((await stage.run('/api/projects',{op:'milestone',id:dependencyProject,milestone_id:milestoneId,status:'integrated',
    name:'Signed release receipt',acceptance:'Independent evidence recorded'})).status,201);
  const registration=await stage.run('/api/projects',{op:'register_task',id:projectId,operation_id:crypto.randomUUID(),
    fields:{title:'Synthetic protected rollout',objective:'Follow verified rollout gates',primary:'backend',profile_id:'backend',criteria:['Observe the receipt']}});
  assert.equal(registration.status,201,JSON.stringify(registration.body));
  const taskId=registration.body.task.id;
  assert.equal((await stage.run('/api/projects',{op:'milestone_gate',id:projectId,task_id:taskId,milestone_id:milestoneId})).status,200);
  assert.equal((await stage.run('/api/task-engine/v1',{op:'command',task_id:taskId,operation_id:crypto.randomUUID(),
    expected_version:1,action:{type:'admit',executor:'codex'}})).status,200);
  const at=new Date(Date.now()-120_000).toISOString();
  part.sqlite.prepare("INSERT INTO integration_runs VALUES ('synthetic-staging-owner','live',?,?,?,? ,45,'blocked',1,?,?,?)")
    .run(crypto.randomUUID(),taskId,crypto.randomUUID(),'a'.repeat(40),at,
      JSON.stringify({evidence:{reason:'permission'}}),JSON.stringify({operation_id:crypto.randomUUID(),at,kind:'inspect',state:'blocked'}));
  part.sqlite.prepare("INSERT INTO integration_runs VALUES ('synthetic-staging-owner','live',?,?,?,? ,46,'merged',1,?,?,?)")
    .run(crypto.randomUUID(),taskId,crypto.randomUUID(),'b'.repeat(40),at,
      JSON.stringify({evidence:{merged_sha:'c'.repeat(40)}}),JSON.stringify({operation_id:crypto.randomUUID(),at,kind:'inspect',state:'merged'}));
  const page=await browser.newPage({viewport:{width:1330,height:950},reducedMotion:'reduce',extraHTTPHeaders:{authorization:'Bearer '+stage.proof}});
  page.setDefaultTimeout(8000);
  const artifactPath=process.env.ECC_COMMAND_CAPTURE;
  if(artifactPath)await mkdir(artifactPath,{recursive:true});
  async function capture(name) {if(artifactPath)await page.screenshot({path:join(artifactPath,name+'.png'),animations:'disabled'});}
  const pageErrors=[];
  page.on('pageerror',error=>pageErrors.push(error.message));
  let inference=0;
  page.on('request',request=>{
    if(new URL(request.url()).pathname==='/api/intelligence'&&request.method()==='POST')inference++;
  });
  const owner='synthetic-staging-owner',repository='synthetic/observatory';
  const insertReview=part.sqlite.prepare(
    'INSERT INTO verifier_reviews (owner_id,namespace,repository,id,task_id,task_version,attempt_id,revision,state,snapshot,report,report_digest,updated_at,requested_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  function review(id,state,letter,symptom,previous=null) {
    const revision=letter.repeat(40);
    const outcomes=[{id:'runner',status:state==='passed'?'passed':'failed',finding:symptom,repair:'Restart the synthetic CI runner and inspect the receipt'}];
    insertReview.run(owner,'live',repository,id,taskId,1,crypto.randomUUID(),revision,state,
      JSON.stringify({previous_review_id:previous,spec_version:1}),JSON.stringify({tree:revision,criteria:outcomes}),
      'digest-'+id,Date.now(),Date.now());
  }
  review(verifierId,'repair-required','a','Synthetic runner lost its lease');
  const failed=crypto.randomUUID(),passed=crypto.randomUUID();
  review(failed,'repair-required','b','Replacement runner lacked a receipt');
  review(passed,'passed','c','Replacement runner recorded a pass',failed);
  const original=await stage.run('/api/engineering-memory/v1',{op:'propose_lesson',failure_review_id:verifierId});
  assert.ok(original.status<300,JSON.stringify(original.body));
  const corroborated=await stage.run('/api/engineering-memory/v1',{op:'propose_lesson',failure_review_id:failed,success_review_id:passed});
  assert.ok(corroborated.status<300,JSON.stringify(corroborated.body));
  assert.equal(corroborated.body.lesson.status,'corroborated');
  const firstLesson=original.body.lesson.id;
  const linkedLessons=await stage.run('/api/command-intelligence/v1',{question:'Find memory about the replacement runner receipt'});
  assert.ok(linkedLessons.body.sources.some(source=>source.type==='memory'&&source.canonicalId===corroborated.body.lesson.id));

  await page.goto(stage.origin);
  const briefing=page.locator('#engineering-briefing');
  await page.getByRole('heading',{name:'Engineering briefing',exact:true}).waitFor();
  await briefing.getByRole('heading',{name:'Needs attention',exact:true}).waitFor();
  await page.getByText('Authorization',{exact:true}).waitFor();
  const strip=page.getByRole('region',{name:'ECC Intelligence',exact:true});
  const askTrigger=page.getByRole('button',{name:'Ask ECC',exact:true});
  const launcher=await askTrigger.evaluate(button=>{
    const rect=button.getBoundingClientRect();
    return {label:button.textContent.trim(),fixed:getComputedStyle(button).position==='fixed',
      right:Math.round(window.innerWidth-rect.right),bottom:Math.round(window.innerHeight-rect.bottom),
      center:[rect.left+rect.width/2,rect.top+rect.height/2]};
  });
  assert.equal(launcher.label,'');
  assert.equal(launcher.fixed,true);
  assert.ok(launcher.right>0&&launcher.right<36&&launcher.bottom>0&&launcher.bottom<36);
  assert.equal(await strip.getByRole('button',{name:'Ask ECC',exact:true}).count(),0);
  assert.equal(await askTrigger.locator('canvas').count(),0);
  await page.emulateMedia({reducedMotion:'no-preference'});
  const canRenderAura=await page.evaluate(()=>Boolean(document.createElement('canvas').getContext('webgl2')));
  if(canRenderAura) {
    await askTrigger.locator('canvas').waitFor();
    await capture('ask-ecc-aura');
  }
  await page.emulateMedia({reducedMotion:'reduce'});
  await askTrigger.locator('canvas').waitFor({state:'detached'});
  await capture('overview-desktop');
  assert.equal(inference,0);
  await strip.getByRole('button',{name:'Overnight recap',exact:true}).click();
  assert.equal(await page.locator('#intelligence-overnight-recap').evaluate(details=>details.open&&document.activeElement===details.querySelector('summary')),true);
  await page.getByRole('button',{name:'Read selected interval',exact:true}).click();
  await page.getByRole('button',{name:'Explain outcomes',exact:true}).waitFor();
  assert.equal(inference,0);

  const dialog=page.getByRole('dialog',{name:'Ask ECC'});
  const dialogDOM=page.locator('.ecc-ask-dialog');
  const observeClose=async()=>{
    await dialogDOM.locator('.ecc-chat-portal-flight').waitFor({state:'attached'});
    await dialogDOM.evaluate(element=>{
      delete element.dataset.closeFlight;
      const portal=element.querySelector('.ecc-chat-portal-flight');
      const observer=new MutationObserver(()=>{
        const flight=element.querySelector('.ecc-chat-portal-flight[data-direction="closing"]');
        if(!flight)return;
        element.dataset.closeFlight=JSON.stringify({
          origin:element.style.getPropertyValue('--chat-origin-y').endsWith('px'),
          reused:flight===portal,
          inert:element.querySelector('.ecc-chat-surface')?.inert===true,
        });
        observer.disconnect();
      });
      observer.observe(element,{childList:true,attributes:true,subtree:true});
    });
  };
  const closeEvidence=async()=>{
    await page.waitForFunction(()=>document.querySelector('.ecc-ask-dialog')?.hasAttribute('data-close-flight'));
    return JSON.parse(await dialogDOM.getAttribute('data-close-flight'));
  };
  await page.emulateMedia({reducedMotion:'no-preference'});
  const outward=dialog.locator('.ecc-chat-portal-flight[data-direction="opening"]');
  await Promise.all([outward.waitFor({state:'attached'}),askTrigger.click()]);
  await page.waitForFunction(()=>document.querySelector('.ecc-ask-dialog')?.dataset.phase==='open');
  const atmosphere=dialog.locator('.ecc-chat-surface');
  const bounds=await atmosphere.boundingBox();
  await page.mouse.move(bounds.x+bounds.width*.18,bounds.y+bounds.height*.27);
  const firstLight=await atmosphere.evaluate(node=>node.style.getPropertyValue('--chat-pointer-x'));
  await page.mouse.move(bounds.x+bounds.width*.85,bounds.y+bounds.height*.71,{steps:6});
  const secondLight=await atmosphere.evaluate(node=>node.style.getPropertyValue('--chat-pointer-x'));
  assert.ok(parseFloat(firstLight)<25&&parseFloat(secondLight)>80);
  assert.equal(await dialog.getByLabel('Engineering question').evaluate(node=>document.activeElement===node),true);
  if(canRenderAura) {
    await dialog.locator('.ecc-chat-cloud canvas').waitFor();
    await dialog.locator('.ecc-chat-synaptic canvas').waitFor();
    await capture('ask-ecc-cloud');
  }
  await observeClose();
  await page.getByLabel('Engineering question').press('Escape');
  assert.deepEqual(await closeEvidence(),{origin:true,reused:true,inert:true});
  await dialog.waitFor({state:'hidden'});

  await askTrigger.and(page.locator(':focus')).waitFor();
  // Give a slow browser a deterministic interval in which to install its clock.
  const pausedAt=new Date();
  await page.clock.install({time:new Date(pausedAt.getTime()-60_000)});
  await page.clock.pauseAt(pausedAt);
  await askTrigger.click();
  await outward.waitFor({state:'attached'});
  await observeClose();
  await page.getByLabel('Engineering question').press('Escape');
  assert.deepEqual(await closeEvidence(),{origin:true,reused:true,inert:true});
  await page.clock.resume();
  // Normal-time closing is verified above; settle the interrupted fake-clock
  // flight using the reduced-motion path before checking that mode below.
  await page.emulateMedia({reducedMotion:'reduce'});
  await dialog.waitFor({state:'hidden'});
  await askTrigger.press('Alt+k');
  await dialog.waitFor();
  assert.equal(await dialog.locator('.ecc-chat-portal-flight').count(),0);
  await dialog.locator('.ecc-chat-cloud canvas').waitFor({state:'detached'});
  await dialog.locator('.ecc-chat-synaptic canvas').waitFor({state:'detached'});
  assert.equal(await dialog.evaluate(node=>{
    const rect=node.getBoundingClientRect();
    return window.innerWidth-rect.right<36&&window.innerHeight-rect.bottom<110;
  }),true);
  await page.mouse.click(...launcher.center);
  await dialog.waitFor({state:'hidden'});
  await page.keyboard.press('Alt+k');
  await dialog.waitFor();
  assert.equal(await page.getByLabel('Engineering question').evaluate(node=>document.activeElement===node),true);
  await page.getByLabel('Engineering question').fill('Show projects');
  await dialog.getByRole('button',{name:'Ask',exact:true}).click();
  const fallbackSources=dialog.locator('.ecc-chat-fallback summary');
  await fallbackSources.waitFor();
  assert.equal(await fallbackSources.evaluate(node=>node.parentElement.open),false);
  await fallbackSources.click();
  await dialog.getByRole('link',{name:'Synthetic delivery'}).waitFor();
  await capture('ask-ecc-desktop');
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  // Waiting for the dialog to hide can finish before its queued close event.
  const returnFocus=page.getByRole('button',{name:'Ask ECC',exact:true});
  await returnFocus.and(page.locator(':focus')).waitFor({timeout:3000});
  assert.equal(await returnFocus.evaluate(node=>document.activeElement===node),true);
  await page.keyboard.press('Alt+k');
  await page.emulateMedia({reducedMotion:'no-preference'});
  const source=dialog.getByRole('link',{name:'Synthetic delivery'});
  // The labelled heading becomes inert as closing starts. Sample by DOM
  // identity before the transition so accessibility lookup and close timing
  // cannot hide a regression in the inert state.
  await observeClose();
  await source.click();
  assert.deepEqual(await closeEvidence(),{origin:true,reused:true,inert:true});
  await dialog.waitFor({state:'hidden'});
  await page.locator('main h1').and(page.locator(':focus')).waitFor();
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.getByRole('heading',{name:'Project intelligence',exact:true}).waitFor();
  await page.locator('#intelligence-project-next').waitFor();
  await strip.getByRole('button',{name:'Suggest next actions',exact:true}).click();
  assert.equal(await page.locator('#intelligence-project-next').evaluate(button=>document.activeElement===button),true);
  await page.getByText('Synthetic protected rollout has prerequisites to clear.',{exact:true}).waitFor();
  assert.equal(await page.locator('#project-intelligence').getByRole('link',{name:'Signed release receipt',exact:true}).getAttribute('href'),'#projects/'+dependencyProject);
  await page.getByRole('heading',{name:'Synthetic delivery',exact:true}).scrollIntoViewIfNeeded();
  await capture('project-desktop');
  assert.equal(inference,1);
  assert.equal(generated,0);
  assert.equal(planned,0);
  const policy=await stage.run('/api/intelligence',{op:'update_settings',revision:0,settings:{...DEFAULT_SETTINGS,
    enabled:true,consent:true,enabledGroups:{command:true},enabledCapabilities:{'INT-08':true,'INT-09':true}}});
  assert.equal(policy.status,200,JSON.stringify(policy.body));
  await page.keyboard.press('Alt+k');
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.getByLabel('Engineering question').fill('Show projects');
  await dialog.getByRole('button',{name:'Ask',exact:true}).click();


  await dialog.getByRole('status',{name:'Thinking',exact:true}).waitFor();
  const replyCard=dialog.locator('.ecc-chat-turn-reply').last();
  await replyCard.evaluate(card=>{
    const bounds=()=>({height:card.getBoundingClientRect().height,width:parseFloat(getComputedStyle(card,'::before').width),
      opacity:Number(getComputedStyle(card.querySelector('.ecc-chat-response')??card).opacity)});
    const thinking=bounds();
    card.handoffWitness=new Promise(resolve=>{
      const observer=new MutationObserver(()=>{
        if(card.dataset.reply!=='answer') return;
        observer.disconnect();
        // Seek the rendered CSS timeline so a slow software renderer cannot skip intermediate frames.
        bounds();
        const pendingLayer=card.querySelector('.ecc-chat-thinking-layer');
        const transitions=card.getAnimations({subtree:true}).filter(animation=>
          ['grid-template-rows','inline-size','width'].includes(animation.transitionProperty)||animation.animationName==='ecc-chat-answer-in');
        for(const animation of transitions) animation.pause();
        const frames=[thinking,...[90,165,255,390].map(time=>{
          for(const animation of transitions) animation.currentTime=time;
          return bounds();
        })];
        for(const animation of transitions) animation.finish();
        resolve({frames,connected:card.isConnected,thinkingWasPresent:Boolean(pendingLayer)});
      });
      observer.observe(card,{attributes:true,attributeFilter:['data-reply']});
    });
  });
  handoffGate.resolve();
  const handoff=await replyCard.evaluate(card=>card.handoffWitness);
  assert.ok(handoff.thinkingWasPresent,'thinking remains visible during the start of the answer');
  assert.ok(handoff.connected,'the reply grows from the same thinking card');
  const {frames}=handoff, pendingFrame=frames[0], finalFrame=frames.at(-1);
  assert.ok(frames.some(frame=>frame.height>pendingFrame.height+4&&frame.height<finalFrame.height-4),'card grows over several frames: '+JSON.stringify(frames));
  assert.ok(frames.some(frame=>frame.width>pendingFrame.width+4&&frame.width<finalFrame.width-4),'shell opens outward without a hard swap: '+JSON.stringify(frames));
  assert.ok(frames.some(frame=>frame.opacity>0&&frame.opacity<.96),'answer fades in while the shell opens');
  await capture('ask-ecc-response-handoff');
  const firstReply=dialog.getByRole('article',{name:'Synthetic answer',exact:true}).first();
  await firstReply.getByRole('heading',{name:'Project found',exact:true}).waitFor();
  await firstReply.getByText('Synthetic delivery is in the current application.',{exact:true}).waitFor();
  await firstReply.getByText('Sources (1)',{exact:true}).click();
  assert.ok(await firstReply.getByRole('link',{name:'Synthetic delivery',exact:true}).isVisible());
  await page.getByLabel('Engineering question').fill('Which one should I open first?');
  await page.getByLabel('Engineering question').press('Enter');
  await dialog.getByRole('heading',{name:'Start with Synthetic delivery',exact:true}).waitFor();
  assert.equal(await dialog.getByRole('article',{name:'Synthetic answer',exact:true}).count(),2);

  assert.equal(generated,2);
  assert.equal(planned,2);

  await capture('ask-ecc-thread');
  await page.keyboard.press('Escape');
  await dialogDOM.and(page.locator('[data-phase="closed"]')).waitFor({state:'attached'});

  await page.setViewportSize({width:390,height:844});
  await askTrigger.click();
  await dialog.getByRole('heading',{name:'Start with Synthetic delivery',exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelector('.ecc-ask-dialog')?.dataset.phase==='open');
  assert.equal(await dialog.evaluate(node=>{
    const rect=node.getBoundingClientRect();
    return rect.left>=0&&rect.right<=window.innerWidth&&rect.top>=0&&rect.bottom<=window.innerHeight;
  }),true);
  await capture('ask-ecc-mobile');
  await dialog.getByRole('button',{name:'Close Ask ECC',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  await page.getByRole('button',{name:'Open workspace navigation'}).click();
  await page.getByRole('button',{name:'Engineering Memory',exact:true}).click();
  await page.getByRole('heading',{name:'Engineering lessons',exact:true}).waitFor();
  await strip.getByRole('button',{name:'Search lessons',exact:true}).click();
  assert.equal(await page.getByLabel('Search lessons').evaluate(input=>document.activeElement===input),true);
  await page.getByLabel('Search lessons').fill('runner');
  await page.getByRole('button',{name:'Search',exact:true}).click();
  await page.getByText('Corroborated',{exact:true}).last().waitFor();
  await page.getByRole('heading',{name:'Engineering lessons',exact:true}).scrollIntoViewIfNeeded();
  await capture('memory-search-mobile');
  await page.getByRole('link',{name:/Synthetic runner lost its lease/}).click();
  await page.getByRole('heading',{name:'Original symptoms'}).waitFor();
  await page.getByRole('heading',{name:'Synthetic runner lost its lease',exact:true}).scrollIntoViewIfNeeded();
  await capture('memory-lesson-mobile');
  await page.getByRole('link',{name:'Open failed Verifier receipt'}).waitFor();
  await page.getByText('Review applicability and retention',{exact:true}).click();
  await page.getByLabel('Runtime',{exact:true}).fill('Node 22');
  await page.getByRole('button',{name:'Save lesson review',exact:true}).click();
  await page.getByText('Lesson updated.',{exact:true}).waitFor();
  const stored=await stage.run('/api/engineering-memory/v1?id='+firstLesson);
  assert.equal(stored.body.lesson.version,2);
  assert.equal(stored.body.lesson.applicability.runtime,'Node 22');
  await page.getByText('Propose a correction',{exact:true}).click();
  await page.getByLabel('Corrected resolution',{exact:true}).fill('Confirm the CI worker has released its previous lease.');
  await page.getByRole('button',{name:'Propose correction',exact:true}).click();
  await page.getByRole('link',{name:'Open original lesson',exact:true}).waitFor();
  await capture('memory-correction-mobile');
  const correctedId=new URL(page.url()).hash.split('/')[1];
  const corrected=await stage.run('/api/engineering-memory/v1?id='+correctedId);
  assert.equal(corrected.body.lesson.status,'proposed');
  assert.equal(corrected.body.lesson.supersedes,firstLesson);
  await page.getByRole('link',{name:'Open original lesson',exact:true}).click();
  await page.getByRole('button',{name:'Revoke lesson',exact:true}).click();
  await page.getByRole('button',{name:'Confirm',exact:true}).scrollIntoViewIfNeeded();
  await askTrigger.waitFor({state:'hidden'});
  await capture('memory-confirm-mobile');
  await page.getByRole('region',{name:'Confirm Memory change'}).getByRole('button',{name:'Cancel',exact:true}).click();
  await askTrigger.waitFor({state:'visible'});
  await page.getByRole('button',{name:'Revoke lesson',exact:true}).click();
  await page.getByRole('button',{name:'Confirm',exact:true}).click();
  await page.getByText('Revoked',{exact:true}).waitFor();
  const revoked=await stage.run('/api/engineering-memory/v1?id='+firstLesson);
  assert.equal(revoked.body.lesson.status,'revoked');
  assert.equal(revoked.body.lesson.version,3);
  await strip.getByRole('button',{name:'Inspect this lesson',exact:true}).click();
  assert.equal(await page.locator('#intelligence-memory-detail').evaluate(panel=>panel.contains(document.activeElement)),true);
  await capture('memory-mobile');
  await page.getByRole('button',{name:'Delete lesson content',exact:true}).click();
  await page.getByRole('button',{name:'Confirm',exact:true}).click();
  await page.getByText('Deleted',{exact:true}).waitFor();
  const deleted=await stage.run('/api/engineering-memory/v1?id='+firstLesson);
  assert.deepEqual(deleted.body.lesson.evidence,[]);

  await page.setViewportSize({width:1260,height:900});
  await askTrigger.click();
  await dialog.getByRole('button',{name:'New chat',exact:true}).click();
  await page.getByLabel('Engineering question').fill('Find memory about the replacement runner receipt');
  await page.getByLabel('Engineering question').press('Enter');
  const memoryReply=dialog.getByRole('article',{name:'Synthetic answer',exact:true});
  await memoryReply.getByText('Sources (1)',{exact:true}).click();
  await memoryReply.locator('a[href^="#memory/"]').click();
  await dialog.waitFor({state:'hidden'});
  await page.locator('main h1').and(page.locator(':focus')).waitFor();
  assert.equal(await page.locator('main h1').innerText(),'Engineering Memory');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  assert.deepEqual(pageErrors,[]);
  assert.equal(await briefing.count(),0);
  await page.setViewportSize({width:1260,height:900});
  await page.goto(stage.origin+'/#pull-requests/45');
  await page.getByRole('button',{name:'Summarize this revision',exact:true}).waitFor();
  await page.getByRole('navigation',{name:'Pull request sections'}).getByRole('link',{name:/Changes/}).click();
  await page.getByRole('link',{name:tip,exact:true}).click();
  await page.getByRole('heading',{name:'Commit summary',exact:true}).waitFor();
  await page.getByText('sites/receipt-reader.mjs',{exact:true}).waitFor();
  await page.goto(stage.origin+'/#changelog');
  await page.getByLabel('From (exclusive)').fill(older);
  await page.getByLabel('Through (inclusive)').fill(tip);
  await page.getByRole('button',{name:'Verify merged range',exact:true}).click();
  const draft=page.getByLabel('Editable changelog');
  await draft.waitFor();
  assert.match(await draft.inputValue(),/## Fixes/);
  await capture('changelog-desktop');
  await draft.fill('Owner-edited release notes');
  assert.equal(await draft.inputValue(),'Owner-edited release notes');
  await strip.getByRole('button',{name:'Select a merged range',exact:true}).click();
  assert.equal(await page.getByLabel('From (exclusive)').evaluate(input=>document.activeElement===input),true);

  await page.goto(stage.origin+'/#overview');
  await page.getByRole('button',{name:'Engineering briefing',exact:true}).click();
  await page.getByRole('button',{name:'Explain attention items',exact:true}).click();
  const attention=page.locator('.ecc-command-analysis');
  await attention.getByText('Synthetic protected rollout requires authorization.',{exact:true}).waitFor();
  await attention.getByText('Sources (1)',{exact:true}).click();
  assert.equal(await attention.getByRole('link',{name:'Synthetic protected rollout',exact:true}).getAttribute('href'),'#merge?task='+taskId);
  await capture('attention-explanation');

  await askTrigger.click();
  await dialog.getByRole('button',{name:'New chat',exact:true}).click();
  const openingCount=generated;
  await page.getByLabel('Engineering question').fill('Is that breakdown something we have seen before?');
  await page.getByLabel('Engineering question').press('Enter');
  const clarification=dialog.getByRole('article',{name:'Synthetic answer'}).last();
  await clarification.getByRole('heading',{name:'Which failure?',exact:true}).waitFor();
  await page.waitForFunction(()=>{
    const thread=document.querySelector('.ecc-chat-thread');
    const reply=thread?.querySelector('.ecc-chat-response');
    return reply&&reply.getBoundingClientRect().bottom<=thread.getBoundingClientRect().bottom;
  });
  assert.equal(await clarification.locator('a').count(),0);
  assert.equal(generated,openingCount+1);
  await capture('ask-failure-clarification');
  await dialog.getByRole('button',{name:'Close Ask ECC',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto(stage.origin+'/#projects/'+projectId);
  await page.getByRole('heading',{name:'Synthetic delivery',exact:true}).waitFor();
  await askTrigger.click();
  const reset=dialog.getByRole('button',{name:'New chat',exact:true});
  if(await reset.isVisible()) await reset.click();
  const input=page.getByLabel('Engineering question');
  await input.fill('Walk me through this initiative and the work it covers.');
  await input.press('Enter');
  const detail=dialog.getByRole('article',{name:'Synthetic answer'}).last();
  await detail.getByRole('heading',{name:'Current scope',exact:true}).waitFor();
  await detail.getByRole('heading',{name:'What to verify next',exact:true}).waitFor();
  assert.equal(await detail.locator('..').evaluate(response=>getComputedStyle(response).animationName),'none');
  await capture('ask-detailed-desktop');
  await input.fill('In one sentence, which project is this?');
  await input.press('Enter');
  await dialog.getByRole('article',{name:'Synthetic answer'}).nth(1).waitFor();
  assert.equal(await dialog.getByRole('article',{name:'Synthetic answer'}).last().locator('.ecc-chat-sections').count(),0);
  assert.equal(await dialog.getByRole('article',{name:'Synthetic answer'}).last().getByText('Open the scoped Project record.',{exact:true}).count(),0);
  await capture('ask-brief-desktop');

  const blockedHead='c'.repeat(40);
  insertReview.run(owner,'live',repository,blockedReview,taskId,1,crypto.randomUUID(),blockedHead,'externally-blocked',
    JSON.stringify({title:'Fixture qualification run',spec_version:1,criteria:[{id:'mount',description:'Mount the fixture'}]}),
    JSON.stringify({tree:blockedHead,outcome:'externally-blocked',criteria:[{id:'mount',status:'blocked',
      finding:'The runner could not mount the qualification fixture.'}]}),'digest-'+blockedReview,Date.now(),Date.now());
  await dialog.getByRole('button',{name:'Close Ask ECC',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  await page.goto(stage.origin+'/#verifier/run/'+blockedReview);
  await page.getByRole('heading',{name:'Fixture qualification run',exact:true}).waitFor();
  await askTrigger.click();
  await input.fill('What stopped the assessment I have open?');
  await input.press('Enter');
  const blockedReply=dialog.getByRole('article',{name:'Synthetic answer'}).last();
  await blockedReply.getByText('The runner could not mount the qualification fixture.',{exact:true}).waitFor();
  await blockedReply.getByText('Sources (1)',{exact:true}).click();
  assert.equal(await blockedReply.getByRole('link',{name:'Fixture qualification run',exact:true}).getAttribute('href'),
    '#verifier/run/'+blockedReview);
  await capture('ask-open-verifier-run');
  await dialog.getByRole('button',{name:'Close Ask ECC',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  await page.goto(stage.origin+'/#verifier');
  await askTrigger.click();
  await input.fill('Give me an executor heartbeat readout.');
  await input.press('Enter');
  await dialog.getByRole('heading',{name:'Task workers',exact:true}).waitFor();
  await input.fill('And the independent reviews? Any in flight?');
  await input.press('Enter');
  const overview=dialog.getByRole('article',{name:'Synthetic answer'}).last();
  await overview.getByRole('heading',{name:'Verifier activity',exact:true}).waitFor();
  await overview.getByText('Sources (1)',{exact:true}).click();
  assert.equal(await overview.getByRole('link',{name:'Verifier dashboard',exact:true}).getAttribute('href'),'#verifier');
  const fixtureTime=new Date().toISOString(), fixtureTaskIds=Array.from({length:4},()=> 'task_'+crypto.randomUUID());
  const createRunning=part.sqlite.prepare('INSERT INTO proposals (owner_id,namespace,task_id,created_at,record,engine) VALUES (?,?,?,?,?,?)');
  const fixtureTitles=['Sensor readiness: Hardware qualification','Capture workflow: Software qualification',
    'Scene integration: Final checks','Crew logic: Test variations'];
  const execution=(state,reason)=>JSON.stringify({state,attempts:[{id:'fixture-execution',state,lease_until:Date.now()+60000,
    ...(reason&&{failure:reason,failure_kind:'checkout'})}],
    event:{operation_id:crypto.randomUUID(),at:fixtureTime,kind:state==='failed'?'failed':'started',state}});
  fixtureTaskIds.forEach((id,index)=>createRunning.run(owner,'live',id,fixtureTime,
    JSON.stringify({repository,title:fixtureTitles[index]+' — continuation',state:'running'}),execution('running')));
  await input.fill('Zoom out across engineering. What has work going through it?');
  await input.press('Enter');
  await dialog.getByRole('heading',{name:'Work underway',exact:true}).waitFor();
  const updated=dialog.getByRole('article',{name:'Synthetic answer'}).last();
  await updated.getByText('Records updated while this answer was being generated.',{exact:true}).waitFor();
  const visual=updated.getByRole('group',{name:'Work in progress'});
  await visual.getByRole('heading',{name:'In execution',exact:true}).waitFor();
  assert.equal(await visual.getByRole('link',{name:/qualification|Final checks|Test variations/}).count(),4);
  await updated.getByText(/^Sources \(\d+\)$/).click();
  assert.equal(await updated.getByRole('link',{name:'Current workspace activity',exact:true}).getAttribute('href'),'#overview');
  await updated.getByText(/^Sources \(\d+\)$/).click();
  await capture('ask-activity-visual-desktop');
  await page.setViewportSize({width:390,height:844});
  assert.ok(await visual.evaluate(element=>element.scrollWidth<=element.clientWidth));
  const updateNote=updated.getByText('Records updated while this answer was being generated.',{exact:true});
  await page.waitForFunction(element=>{
    const viewport=element.closest('.ecc-chat-thread').getBoundingClientRect();
    const note=element.getBoundingClientRect();
    return note.top>=viewport.top&&note.bottom<=viewport.bottom;
  },await updateNote.elementHandle());
  await capture('ask-activity-visual-mobile');
  await page.setViewportSize({width:1330,height:950});
  part.sqlite.prepare('UPDATE proposals SET version=version+1,engine=? WHERE owner_id=? AND namespace=? AND task_id=?')
    .run(execution('failed','The isolated checkout could not resolve its recorded baseline.'),owner,'live',fixtureTaskIds[2]);
  await input.fill('What knocked that item off track?');
  await input.press('Enter');
  const diagnosis=dialog.getByRole('article',{name:'Synthetic answer'}).last();
  await diagnosis.getByText('The isolated checkout could not resolve its recorded baseline.',{exact:true}).waitFor();
  await diagnosis.getByText(/^Sources \(\d+\)$/).click();
  assert.equal(await diagnosis.getByRole('link',{name:fixtureTitles[2]+' — continuation',exact:true}).getAttribute('href'),'#tasks/'+fixtureTaskIds[2]);
  await capture('ask-failure-follow-up');
  await diagnosis.getByRole('link',{name:fixtureTitles[2]+' — continuation',exact:true}).click();
  await page.waitForURL('**/#tasks/'+fixtureTaskIds[2]);
});

test('Verifier recurrence shortcut shows matching evidence on desktop and mobile',async t=>{
  const part=openPartition(':memory:');
  t.after(()=>part.sqlite.close());
  applyMigrations(part.sqlite);
  const owner='synthetic-staging-owner',repository='synthetic/observatory';
  part.sqlite.prepare('INSERT INTO application_partition VALUES (1,?,?,?)').run('aetherwake',repository,'engineering');
  const dist=new URL('../dist/',import.meta.url);
  const assets={'/':{type:'text/html',content:await readFile(new URL('index.html',dist),'utf8')}};
  for(const file of await readdir(new URL('assets/',dist))){
    assets['/assets/'+file]={type:file.endsWith('.css')?'text/css':'text/javascript',content:await readFile(new URL('assets/'+file,dist),'utf8')};
  }
  const finding='The checkout receipt omitted the protected base.';
  const criterion='Verify the checkout receipt';
  const at=Date.parse('2026-12-12T10:00:00Z');
  const reviewIds=[crypto.randomUUID(),crypto.randomUUID(),crypto.randomUUID()];
  const taskIds=[crypto.randomUUID(),crypto.randomUUID(),crypto.randomUUID()].map(id=>'task_'+id);
  const insertTask=part.sqlite.prepare('INSERT INTO proposals(owner_id,namespace,task_id,created_at,record) VALUES (?,?,?,?,?)');
  const insertReview=part.sqlite.prepare(`INSERT INTO verifier_reviews
    (owner_id,namespace,repository,id,task_id,task_version,attempt_id,revision,state,snapshot,report,updated_at,requested_at,completed_at)
    VALUES (?,?,?,?,?,1,?,?,'repair-required',?,?,?,?,?)`);
  for (const [index,id] of reviewIds.entries()) {
    const taskId=taskIds[index];
    const reportFinding=index===2?'The CI output omitted queue latency.':finding;
    const required=index===2?'Show queue latency':criterion;
    const criteria=[{id:'criterion-1',description:required}];
    const date=at+index*60_000;
    insertTask.run(owner,'live',taskId,new Date(date).toISOString(),JSON.stringify({id:taskId,repository,title:required}));
    insertReview.run(owner,'live',repository,id,taskId,crypto.randomUUID(),String(index+1).repeat(40),
      JSON.stringify({title:required,purpose:'full',criteria}),JSON.stringify({criteria:[
        {id:'criterion-1',status:'failed',finding:reportFinding},
      ]}),date,date,date);
  }
  const provider=createMockProvider(({input,schemaName})=>{
    if (schemaName==='INT_08_plan') return {output:{data:{depth:'brief',cards:false,clarification:'none',clarificationOptions:[],
      reads:[{view:'verification-patterns',scope:'context',project:'',target:'',phase:0,query:''}]},refs:[]}};
    const evidence=input.evidence.filter(source=>source.type==='verifier');
    assert.deepEqual(evidence.map(source=>source.record.id).sort(),reviewIds.slice(0,2).sort());
    assert.ok(evidence.every(({record})=>record.finding===finding&&record.distinctTasks===2&&
      record.firstObservedAt===new Date(at).toISOString()&&record.lastObservedAt===new Date(at+60_000).toISOString()));
    return {output:{data:{title:'Matching Verifier findings',answer:finding+' Recorded on two separate Tasks.',
      keyPoints:[],sections:[],metricIds:[],nextStep:'',limitation:'The reports do not establish a shared cause.'},
      refs:evidence.map(source=>source.id)}};
  });
  const stage=await startStage(part,{assets,intelligenceProvider:provider});
  t.after(()=>stage.close());
  const settings=await stage.run('/api/intelligence',{op:'update_settings',revision:0,settings:{...DEFAULT_SETTINGS,
    enabled:true,consent:true,enabledGroups:{command:true},enabledCapabilities:{'INT-08':true}}});
  assert.equal(settings.status,200,JSON.stringify(settings.body));
  const browser=await chromium.launch({headless:true,executablePath:process.env.OBSERVATORY_BROWSER_EXECUTABLE});
  t.after(()=>browser.close());
  const artifactPath=process.env.ECC_COMMAND_CAPTURE;
  if(artifactPath)await mkdir(artifactPath,{recursive:true});
  for (const viewport of [{width:1330,height:950},{width:390,height:844}]) {
    const page=await browser.newPage({viewport,reducedMotion:'reduce',extraHTTPHeaders:{authorization:'Bearer '+stage.proof}});
    try {
      await page.goto(stage.origin+'/#verifier');
      await page.getByRole('button',{name:'Recurring verification failures',exact:true}).click();
      const dialog=page.getByRole('dialog',{name:'Ask ECC'});
      const input=dialog.getByLabel('Engineering question');
      assert.equal(await input.inputValue(),'Which verification failures keep recurring?');
      await dialog.getByRole('button',{name:'Ask',exact:true}).click();
      await dialog.getByRole('heading',{name:'Matching Verifier findings',exact:true}).waitFor({timeout:8000});
      await dialog.getByText(finding+' Recorded on two separate Tasks.',{exact:true}).waitFor();
      await dialog.getByText('Sources (2)',{exact:true}).click();
      for (const [index,id] of reviewIds.slice(0,2).entries()) {
        const candidate=String(index+1).repeat(12);
        const link=dialog.getByRole('link',{name:'Candidate '+candidate+' · '+criterion,exact:true});
        assert.equal(await link.getAttribute('href'),'#verifier/run/'+id);
        await link.focus();
        assert.equal(await link.evaluate(element=>element===document.activeElement),true);
      }
      assert.equal(await dialog.locator('[href="#verifier/run/'+reviewIds[2]+'"]').count(),0);
      if(artifactPath)await page.screenshot({path:join(artifactPath,'recurring-verifier-'+viewport.width+'.png'),animations:'disabled'});
    } finally {
      await page.close();
    }
  }
});
