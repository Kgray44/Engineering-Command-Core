import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright';

const build = new URL('./dist/', import.meta.url);
const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' };
const taskId = 'task_10000000-0000-4000-8000-000000000001';
const attemptId = 'attempt_10000000-0000-4000-8000-000000000002';
const activeId = '10000000-0000-4000-8000-000000000003';
const completedId = '10000000-0000-4000-8000-000000000004';
const queuedId = '10000000-0000-4000-8000-000000000005';
const newId = '10000000-0000-4000-8000-000000000006';
const secondTask = 'task_10000000-0000-4000-8000-000000000009';
const projectId = '10000000-0000-4000-8000-000000000010';
const subprojectId = '10000000-0000-4000-8000-000000000011';
const access = {enabled:true, dispatch_enabled:true};

async function launch(t) {
  const server = createServer(async (request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    const file = path === '/' ? 'index.html' : path.slice(1);
    if (file.includes('..') || !/^[\w./-]+$/.test(file)) { response.writeHead(404).end(); return; }
    try {
      const bytes = await readFile(new URL(file, build));
      response.writeHead(200, {'content-type':types[file.match(/\.[a-z]+$/)?.[0]] ?? 'application/octet-stream'}).end(bytes);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const browser = await chromium.launch({headless:true, executablePath:process.env.OBSERVATORY_BROWSER_EXECUTABLE});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1420,height:950}, reducedMotion:'reduce'});
  page.setDefaultTimeout(7000);
  return {page, origin:'http://127.0.0.1:' + server.address().port};
}

test('Verifier dashboard renders active, queued and retained operations and dispatches the exact candidate', {timeout:45_000}, async t => {
  const {page,origin} = await launch(t);
  await page.route(url => url.pathname === '/api/overview', route =>
    route.fulfill({json:{records:[],revision:'e'.repeat(40)}}));
  const at = Date.now() - 15_000;
  const base = {task_id:taskId,attempt_id:attemptId,revision:'a'.repeat(40),base_revision:'b'.repeat(40),
    requested_at:at - 1200,updated_at:at,project_id:projectId,project_name:'Workspace',
    subproject_id:subprojectId,subproject_name:'Transfer',current:true};
  const active = {...base,id:activeId,state:'active',title:'Transfer candidate',stage:'source_inspection',
    activity:'Inspecting candidate changes',assigned_at:at - 600,started_at:at,heartbeat_at:at,
    worker_id:'verifier-1',queue_ms:600,objectives:{declared:4,completed:2,passed:2,failed:0,blocked:0,pending:2}};
  const queued = {...base,id:queuedId,state:'queued',title:'Queued transfer validation',eligible:true,can_cancel:true,
    queue_reason:'Waiting for a verifier worker',trigger:'automatic'};
  const retained = {...base,id:completedId,state:'superseded',outcome:'repair-required',title:'Previous candidate checks',
    revision:'c'.repeat(40),current:false,completed_at:at,execution_ms:8200,worker_id:'retired-verifier',trigger:'manual',
    objectives:{declared:4,completed:4,passed:3,failed:1},blocking_findings:1,nonblocking_findings:0};
  const outside = {...retained,id:'10000000-0000-4000-8000-000000000008',task_id:secondTask,title:'Out of scope review',
    state:'passed',outcome:'passed'};
  const candidate = {...base,revision:'d'.repeat(40),title:'Source transfer verification',repository:'example/engineering',eligible:true};
  const submitted = [];
  const requests = [];
  let mode = 'empty';
  let cancelled = false;
  let persisted;
  await page.route(/\/api\/verifier\/v1(?:\?|$)/, async route => {
    const request = route.request();
    if (request.method() === 'POST') {
      const form = request.postDataJSON();
      submitted.push(form);
      if (form.op === 'cancel') {
        cancelled = true;
        return route.fulfill({json:{review:{id:form.id,state:'cancelled'}}});
      }
      persisted = {...candidate,id:newId,state:'queued',trigger:'manual'};
      return route.fulfill({json:{review:persisted}});
    }
    const params = new URL(request.url()).searchParams;
    requests.push(Object.fromEntries(params));
    if (mode === 'unavailable') return route.fulfill({status:404,json:{error:'Unavailable'}});
    const empty = mode === 'empty';
    const view = params.get('view');
    if (view === 'dashboard') return route.fulfill({json:{
      access,
      projects:[{id:projectId,name:'Workspace'},{id:subprojectId,parent_project_id:projectId,name:'Transfer'}],
      metrics:{total:empty ? 0 : 4,running:empty ? 0 : 1,queued:empty ? 0 : 1,pass_rate:empty ? null : .5,
        pass_sample:empty ? 0 : 2,average_duration_ms:empty ? null : 8200,duration_sample:empty ? 0 : 1,
        blocking_findings:empty ? 0 : 1,repair_success_rate:null,repair_sample:0},
      charts:{activity:empty ? [] : [
        {date:'2026-12-08',total:2,passed:1,failed:1,blocked:0,other:0},
        {date:'2026-12-09',total:2,passed:0,failed:0,blocked:0,other:2},
      ]},
    }});
    if (view === 'operations') return route.fulfill({json:{
      access, active:empty ? [] : [active], active_count:empty ? 0 : 1,
      queue:empty ? [] : [...(cancelled ? [] : [queued]), ...(persisted ? [persisted] : [])],
      queue_count:empty ? 0 : Number(!cancelled) + Number(Boolean(persisted)), automatic:!empty,
      workers:empty ? [] : [{worker_id:'verifier-1',status:'occupied',last_seen_at:at,active_review_id:activeId,capabilities:['Independent verification']}],
    }});
    if (view === 'candidates') {
      const candidates = (params.get('q') ?? '').toLowerCase().includes('missing') ? [] : [candidate];
      return route.fulfill({json:{access,candidates,total:candidates.length,page:1,page_size:25}});
    }
    if (view === 'history') {
      const filter = params.get('state');
      const all = empty ? [] : [retained, outside];
      const reviews = (params.get('task_id') ? all.filter(record => record.task_id === params.get('task_id')) : all)
        .filter(record => (!filter || record.state === filter) &&
          (!params.get('q') || record.title.toLowerCase().includes(params.get('q').toLowerCase())) &&
          (!params.get('worker') || record.worker_id.includes(params.get('worker'))));
      return route.fulfill({json:{access,reviews,total:reviews.length,page:1,page_size:25}});
    }
    if (view === 'run') return route.fulfill({json:{access,review:persisted ?? active,events:[],related_runs:[]}});
    return route.fulfill({status:400,json:{error:'Unsupported query'}});
  });
  await page.goto(origin + '/#verifier');
  await page.getByRole('heading',{name:'The Verifier',exact:true}).waitFor();
  await page.getByText('No verification activity was recorded in this period.',{exact:true}).waitFor();
  await page.getByText('No independent reviews have been recorded in this scope.',{exact:true}).waitFor();
  await page.getByText('No independent verifications are running in this scope.',{exact:true}).waitFor();
  await page.getByText('Verification workers',{exact:false}).first().click();
  await page.getByText('No verifier worker heartbeat has been recorded for this scope.',{exact:true}).waitFor();
  mode = 'live';
  await page.goto(origin + '/#verifier/' + taskId);
  await page.getByText('Inspecting candidate changes',{exact:false}).waitFor();
  assert.equal(await page.getByRole('progressbar',{name:'Recorded verification objectives'}).getAttribute('value'),'2');
  const timer = '.verifier-active-end > span:nth-child(2)';
  const firstElapsed = await page.locator(timer).textContent();
  await page.waitForFunction(({timer,firstElapsed}) => document.querySelector(timer)?.textContent !== firstElapsed,
    {timer,firstElapsed});
  await page.getByRole('link',{name:/Queued transfer validation/}).waitFor();
  assert.equal(await page.getByRole('link',{name:/Out of scope review/}).count(),0);
  const retainedLink = page.getByRole('link',{name:/Previous candidate checks/});
  assert.equal(await retainedLink.getAttribute('href'),'#verifier/run/' + completedId + '?task=' + taskId);
  assert.equal(await retainedLink.getByText('Historical candidate',{exact:true}).count(),1);
  assert.equal(await page.getByRole('main').getByRole('button',{name:/publish|merge|approve|repair now/i}).count(),0);
  await page.getByRole('button',{name:'Cancel queued request'}).click();
  await page.getByRole('button',{name:'Confirm cancellation'}).click();
  await page.getByRole('link',{name:/Queued transfer validation/}).waitFor({state:'hidden'});
  await page.getByRole('combobox',{name:'Outcome'}).selectOption('passed');
  await page.getByText('No runs match this page and these filters.',{exact:true}).waitFor();
  await page.getByRole('link',{name:'All verification reviews'}).click();
  await page.getByRole('link',{name:/Out of scope review/}).waitFor();
  await page.getByRole('combobox',{name:'Project',exact:true}).selectOption(projectId);
  await page.getByRole('combobox',{name:'Subproject',exact:true}).selectOption(subprojectId);
  await page.getByRole('combobox',{name:'Date range'}).selectOption('week');
  const searched = page.waitForResponse(response => {
    const query = new URL(response.url()).searchParams;
    return query.get('view') === 'history' && query.get('q') === 'previous';
  });
  await page.getByRole('searchbox',{name:'Search runs'}).fill('previous');
  await searched;
  await page.getByRole('link',{name:/Previous candidate checks/}).waitFor();
  await page.getByRole('link',{name:/Out of scope review/}).waitFor({state:'hidden'});
  assert.ok(requests.some(query => query.view === 'history' && query.q === 'previous' &&
    query.project_id === projectId && query.subproject_id === subprojectId && Number(query.from) > 0));
  await page.getByRole('searchbox',{name:'Search runs'}).clear();
  const launchButton = page.locator('.header-actions').getByRole('button',{name:'New verification',exact:true});
  assert.equal(await page.locator('.verifier-metrics .metric .metric-top').count(),6);
  await launchButton.click();
  const dialog = page.getByRole('dialog',{name:'New verification'});
  await dialog.getByRole('searchbox',{name:'Search Tasks'}).fill('missing');
  await dialog.getByText('No Tasks match these filters.',{exact:true}).waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  assert.equal(await launchButton.evaluate(button => document.activeElement === button),true);
  await launchButton.click();
  await dialog.getByRole('button',{name:/Source transfer verification/}).click();
  await dialog.getByText(candidate.revision,{exact:true}).waitFor();
  await dialog.getByRole('button',{name:'Queue independent review',exact:true}).click();
  await dialog.getByText('Verification request recorded',{exact:true}).waitFor();
  assert.equal(await dialog.getByRole('link',{name:'Open verification'}).getAttribute('href'),'#verifier/run/' + newId);
  assert.deepEqual(submitted,[{op:'cancel',id:queuedId},{op:'enroll',task_id:taskId,attempt_id:attemptId,revision:candidate.revision}]);
  await page.getByRole('button',{name:'Close new verification'}).click();
  await page.getByRole('link',{name:/Source transfer verification/}).waitFor();
  await page.reload();
  await page.getByRole('link',{name:/Source transfer verification/}).waitFor();
  await page.getByRole('link',{name:/Out of scope review/}).waitFor();
  assert.equal(await page.getByRole('combobox',{name:'Date range'}).inputValue(),'week');
  if (process.env.ECC_VERIFIER_DASHBOARD_SCREENSHOT) {
    await page.locator('main').click({position:{x:2,y:2}});
    await page.screenshot({path:process.env.ECC_VERIFIER_DASHBOARD_SCREENSHOT,fullPage:true,animations:'disabled'});
  }
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),true);
  mode = 'unavailable';
  await page.reload();
  await page.getByText('Verifier is not available in this application.',{exact:true}).waitFor();
  assert.equal(await page.getByRole('link',{name:/Previous candidate checks/}).count(),0);
  assert.ok(requests.some(query => query.view === 'operations' && query.task_id === taskId));
  assert.ok(requests.some(query => query.view === 'history' && query.task_id === taskId));
});
