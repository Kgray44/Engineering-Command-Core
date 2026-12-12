import assert from 'node:assert/strict';
import {mkdir,readdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import {chromium} from 'playwright';
import {createMockProvider} from './intelligence/index.mjs';
import {applyMigrations,openPartition} from './sqlite-runtime.mjs';
import {startStage} from './staging-fixture.mjs';
import {applicationId,attachment,beforeId,runId,seedVerifierIntelligence,seedSamePullLanded,taskId} from './verifier-intelligence-fixture.mjs';

const endpoint='/api/verifier/v1/intelligence?run_id=';
const providerMode=process.env.OBSERVATORY_VERIFIER_TEST_NO_PROVIDER!=='1';

async function assetsFromBuild() {
  const dist=new URL('../dist/',import.meta.url);
  const assets={'/':{type:'text/html',content:await readFile(new URL('index.html',dist),'utf8')}};
  for (const file of await readdir(new URL('assets/',dist))) {
    assets['/assets/'+file]={type:file.endsWith('.css')?'text/css':'text/javascript',
      content:await readFile(new URL('assets/'+file,dist),'utf8')};
  }
  return assets;
}

async function captureCandidate(browser,prior) {
  const page=await browser.newPage({viewport:{width:800,height:450}});
  try {
    await page.setContent(`<!doctype html><html lang="en"><title>Synthetic workbench</title><style>
    body{margin:0;background:#0f172a;color:#f8fafc;font:16px system-ui}
    header,main{padding:24px 36px} header{background:#203051}
    h1{margin:0 0 16px} section{width:100%;overflow:hidden;border:1px solid #3d5377;border-radius:10px}
    nav{box-sizing:border-box;display:flex;gap:12px;align-items:center;padding:14px 18px;background:#263a5e;width:${prior?'100%':'calc(100% + 69px)'}}
    span{margin-right:auto} button{background:#86c4ff;color:#11233c;border:none;padding:10px 22px;border-radius:6px;font-weight:700}
    p{margin:28px}</style><header>Verification fixture</header><main><h1>Workspace filters</h1>
    <section><nav><span>Status · all records</span><button type="button">Clear</button><button type="button">Apply filter</button></nav>
    <p>No results match the selected filters.</p></section></main></html>`);
    return await page.screenshot({type:'png'});
  } finally { await page.close(); }
}

function mockResult(request) {
  if (request.schemaName==='INT_10') {
    assert.equal(request.images.length,2);
    assert.match(request.images[0].dataUrl,/^data:image\/png;base64,/);
    return {output:{refs:['candidate-screenshot','baseline-screenshot'],data:{observations:[{
      category:'clipping',screenshotRef:'candidate-screenshot',region:'Right edge of the filter toolbar',
      observation:'The Apply filter control is clipped at the right edge.',expected:'Keep the full action visible.',
      impact:'moderate',uncertainty:'This is one captured viewport and state.',
      nextInspection:'Exercise Apply filter in a real browser at the recorded viewport.',difference:'potential-regression',
    }],limitations:['A static screenshot cannot establish keyboard behavior.']}}};
  }
  if (request.schemaName==='INT_25') return {output:{refs:[request.input.refs.task,request.input.refs.delivery],
    data:{observations:[{text:'The candidate has a PR and a failing GitHub check. The independent review requires repair.',
      refs:[request.input.refs.task,request.input.refs.delivery]}],limitations:['No deployment receipt.'],nextChecks:[]}}};
  const siblings=request.input.facts.findings;
  return {output:{refs:request.sources,data:{
    observations:[{text:request.input.comparison?'This earlier run passed the matching filter criterion.':
      'The independent report recorded a filter layout failure.',refs:[request.input.comparison?.ref??request.sources[0]]}],
    hypotheses:[],disagreements:[],recommendations:[],unavailable:[],
    groups:[{label:'Filter toolbar',kind:'related-behavior',findingIds:siblings.map(item=>item.id),
      refs:siblings.map(item=>item.ref),rationale:'Both observations concern the filter toolbar.',
      uncertainty:'The shared cause needs a browser inspection.'}],
  }}};
}

test('the integrated Verifier shows authoritative evidence, private visual review, comparisons and completion', {timeout:75000}, async t=>{
  const assets=await assetsFromBuild();
  const part=openPartition(':memory:');
  t.after(()=>part.sqlite.close());
  applyMigrations(part.sqlite);
  const snapshot=seedVerifierIntelligence(part);
  const original=snapshot();
  let inferenceCalls=0;
  const intelligenceProvider=createMockProvider(request=>{inferenceCalls++;return mockResult(request);});
  const stage=await startStage(part,{assets,applicationId,...(providerMode?{intelligenceProvider}:{})});
  t.after(()=>stage.close());
  const browser=await chromium.launch({headless:true,executablePath:process.env.OBSERVATORY_BROWSER_EXECUTABLE});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1360,height:950},reducedMotion:'reduce',
    extraHTTPHeaders:{authorization:'Bearer '+stage.proof}});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const artifactDir=process.env.OBSERVATORY_VERIFIER_INTELLIGENCE_EVIDENCE;
  if (artifactDir) await mkdir(artifactDir,{recursive:true});
  const capture=async name=>{if (artifactDir) await page.screenshot({path:join(artifactDir,name+'.png'),fullPage:true});};

  if (providerMode) {
    const state=await stage.run('/api/intelligence');
    assert.equal(state.status,200);
    const {revision,...settings}=state.body.settings;
    const set=await stage.run('/api/intelligence',{op:'update_settings',revision,
      settings:{...settings,enabled:true,consent:true,visual:true,enabledGroups:{...settings.enabledGroups,verification:true},
        enabledCapabilities:{...settings.enabledCapabilities,'INT-10':true,'INT-23':true,'INT-25':true}}});
    assert.equal(set.status,200,JSON.stringify(set.body));
  }

  await page.goto(stage.origin+'/#verifier/run/'+runId);
  const overview=page.getByRole('region',{name:'Verification evidence summary'});
  await overview.getByText('Current verification',{exact:false}).waitFor();
  assert.match(await overview.innerText(), /2 declared objectives/);
  if (providerMode) {
    await overview.getByRole('button',{name:'Analyze evidence'}).click();
    await overview.getByText('The independent report recorded a filter layout failure.').waitFor();
    await page.reload();
    await overview.getByText('The independent report recorded a filter layout failure.').waitFor();
    assert.equal(inferenceCalls,1,'refresh retrieves the exact cached result without inference');
  }
  await capture('01-overview');

  await page.getByRole('button',{name:'Findings',exact:true}).click();
  const findings=page.getByRole('region',{name:'Finding interpretation'});
  await findings.getByText('Finding groups',{exact:true}).waitFor();
  if (providerMode) {
    await findings.getByText('Filter toolbar · 2 findings').click();
    await findings.getByText('The filter action clips at the right edge.').waitFor();
    assert.match(await findings.innerText(),/high[\s\S]*low/i);
  }
  await capture('02-finding-groups');

  await page.getByRole('button',{name:'Related runs',exact:true}).click();
  const compare=page.getByRole('region',{name:'Compare attempts'});
  await compare.getByLabel('Earlier verification run').selectOption(beforeId);
  await compare.getByText('mobile · potential regression').waitFor();
  if (providerMode) {
    await compare.getByRole('button',{name:'Explain differences'}).click();
    await compare.getByText('This earlier run passed the matching filter criterion.').waitFor();
    await compare.getByText('Source · verification-comparison-', {exact:false}).waitFor();
    await compare.getByText('Analysis source references').click();
    await compare.getByText(beforeId+'/',{exact:false}).waitFor();
  }
  await capture('03-attempt-comparison');

  const [candidateImage,priorImage]=await Promise.all([captureCandidate(browser,false),captureCandidate(browser,true)]);
  const prior=await stage.run(endpoint+beforeId,attachment({prior:true,encoded:priorImage.toString('base64'),width:800,height:450,synthetic:providerMode}));
  assert.equal(prior.status,201,JSON.stringify(prior.body));

  await page.getByRole('button',{name:'Evidence',exact:true}).click();
  const visual=page.getByRole('region',{name:'Visual evidence'});
  await visual.getByText('Attach a cited screenshot').click();
  await visual.getByLabel('PNG file').setInputFiles({name:'capture.png',mimeType:'image/png',buffer:candidateImage});
  await visual.getByLabel('Route or surface').fill('/workspace');
  await visual.getByLabel('Device profile').fill('desktop');
  await visual.getByLabel('Theme',{exact:true}).fill('dark');
  await visual.getByLabel('Application state').fill('empty results');
  await visual.getByLabel('Viewport width').fill('800');
  await visual.getByLabel('Viewport height').fill('450');
  const captureTime=new Date(Date.now()-500);
  const localTime=new Date(captureTime-captureTime.getTimezoneOffset()*60_000).toISOString().slice(0,19);
  await visual.getByLabel('Capture time').fill(localTime);
  if (providerMode) await visual.getByLabel('Synthetic fixture').check();
  await visual.getByLabel('I checked the PNG',{exact:false}).check();
  await visual.getByRole('button',{name:'Attach screenshot',exact:true}).click();
  await visual.getByRole('img',{name:'Candidate of /workspace in empty results state'}).waitFor();
  await visual.getByLabel('Baseline run').selectOption(beforeId);
  await visual.getByRole('img',{name:'Accepted baseline of /workspace in empty results state'}).waitFor();
  if (providerMode) {
    assert.equal(await visual.getByRole('button',{name:'Review visual evidence'}).isDisabled(),true);
    await visual.getByLabel('Run mock analysis',{exact:false}).check();
    await visual.getByRole('button',{name:'Review visual evidence'}).click();
    await visual.getByText('The Apply filter control is clipped at the right edge.').waitFor();
    await visual.getByRole('button',{name:'Helpful',exact:true}).click();
    await visual.getByText('Feedback saved.').waitFor();
  }
  if (!providerMode) assert.equal(await visual.getByLabel('approve sending',{exact:false}).count(),0);
  await visual.getByText('What a screenshot can show').press('Enter');
  await visual.getByText('A static image can support visual observations.',{exact:false}).waitFor();
  await capture('04-visual-review');
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await capture('05-mobile-visual-review');

  await page.setViewportSize({width:1360,height:950});
  await page.getByRole('link',{name:'Open Task',exact:true}).click();
  await page.getByRole('navigation',{name:'Task sections'}).getByRole('link',{name:'Delivery',exact:true}).click();
  await page.locator('#task-delivery').waitFor();
  await page.getByRole('region',{name:'ECC Intelligence',exact:true})
    .getByRole('button',{name:'Completion recap',exact:true}).click();
  const recap=page.getByRole('region',{name:'Task completion recap'});
  try { await recap.getByText('PR #71').waitFor({timeout:7000}); }
  catch (error) {
    await capture('06-completion-failure');
    throw new Error(JSON.stringify({url:page.url(),errors,text:(await page.locator('main').textContent().catch(()=>''))?.slice(0,2400)}),{cause:error});
  }
  await recap.getByText('No deployment recorded').waitFor();
  await recap.getByText('not reviewed',{exact:true}).waitFor();
  if (providerMode) {
    await recap.getByRole('button',{name:'Generate completion recap'}).click();
    await recap.getByText('The candidate has a PR and a failing GitHub check.',{exact:false}).waitFor();
  }
  await capture('06-completion');
  assert.deepEqual(errors,[]);
  assert.deepEqual(snapshot(),original);
});

test('Task recap shows the landed repair and withholds a mismatched observation', {timeout:45_000}, async t=>{
  const part=openPartition(':memory:');
  t.after(()=>part.sqlite.close());
  applyMigrations(part.sqlite);
  const {record,saveRun,snapshot,landed}=seedSamePullLanded(part);
  const assets=await assetsFromBuild();
  const stage=await startStage(part,{assets,applicationId});
  t.after(()=>stage.close());
  const browser=await chromium.launch({headless:true,executablePath:process.env.OBSERVATORY_BROWSER_EXECUTABLE});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1360,height:950},reducedMotion:'reduce',
    extraHTTPHeaders:{authorization:'Bearer '+stage.proof}});
  const captureDirectory=process.env.OBSERVATORY_VERIFIER_INTELLIGENCE_EVIDENCE;
  if (captureDirectory) await mkdir(captureDirectory,{recursive:true});
  const start=snapshot();
  const recap=page.getByRole('region',{name:'Task completion recap'});
  await page.goto(stage.origin+'/#tasks/'+taskId);
  await page.getByRole('region',{name:'ECC Intelligence',exact:true})
    .getByRole('button',{name:'Completion recap',exact:true}).click();
  await recap.getByText('PR #71',{exact:true}).waitFor();
  await recap.getByText('Repaired candidate check · success',{exact:true}).waitFor();
  await recap.getByText('Landed CI · passed',{exact:true}).waitFor();
  await recap.getByText('Merged to main',{exact:true}).waitFor();
  await recap.getByText(landed,{exact:true}).waitFor();
  await recap.getByText('not reviewed',{exact:true}).waitFor();
  assert.equal(await recap.getByText('Earlier candidate check',{exact:false}).count(),0);
  assert.deepEqual(snapshot(),start);
  if (captureDirectory) await recap.screenshot({path:join(captureDirectory,'same-pr-repair-desktop.png')});

  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  if (captureDirectory) await recap.screenshot({path:join(captureDirectory,'same-pr-repair-mobile.png')});

  saveRun({...record,same_pull_advance:{...record.same_pull_advance,tree:'e'.repeat(40)}});
  await page.reload();
  await recap.getByText('No exact candidate PR recorded',{exact:true}).waitFor();
  await recap.getByText('No merge receipt recorded',{exact:true}).waitFor();
  await recap.getByText('not reviewed',{exact:true}).waitFor();
  if (captureDirectory) await recap.screenshot({path:join(captureDirectory,'same-pr-mismatched-observation.png')});
});
