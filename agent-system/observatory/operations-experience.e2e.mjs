import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { applyMigrations, openPartition } from './sites/sqlite-runtime.mjs';
import { startStage } from './sites/staging-fixture.mjs';

const repository = 'synthetic/observatory';
const github = 'https://github.com/' + repository;
const revision = 'a'.repeat(40);
const earlier = 'b'.repeat(40);
const pullId = 74;
const runId = 5318;
const runId2 = 5324;
const jobId = 4001;
const followJobId = 4002;
const stageName = 'Wait for protected actions';

function observedMinutesAgo(minutes) {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

async function assetFiles(dist) {
  const files = await readdir(new URL('assets/', dist));
  const entries = await Promise.all(files.map(async file => {
    const content = await readFile(new URL('assets/' + file, dist), 'utf8');
    return ['/assets/' + file, { content, type:file.endsWith('.css') ? 'text/css' : 'text/javascript' }];
  }));
  const index = { content:await readFile(new URL('index.html',dist),'utf8'), type:'text/html' };
  return { '/': index, ...Object.fromEntries(entries) };
}

test('operations preserve source-linked inspection, job focus, landed evidence and analytics scope', {timeout:90_000}, async t => {
  const baseline = process.env.ECC_OPERATIONS_BASELINE === '1';
  const capture = process.env.ECC_OPERATIONS_CAPTURE_DIR;
  const dist = new URL(process.env.ECC_OPERATIONS_DIST || './dist/', import.meta.url);
  const partition = openPartition(':memory:');
  t.after(()=>partition.sqlite.close());
  applyMigrations(partition.sqlite);
  partition.sqlite.prepare('INSERT INTO application_partition VALUES (1, ?, ?, ?)').run('aetherwake',repository,'engineering');
  const stage = await startStage(partition,{assets:await assetFiles(dist)});
  t.after(()=>stage.close());
  const browser = await chromium.launch({headless:true,executablePath:process.env.OBSERVATORY_BROWSER_EXECUTABLE});
  t.after(()=>browser.close());
  const projectId = randomUUID();
  const create = await stage.run('/api/projects',{op:'create',id:projectId,fields:{
    name:'Execution readiness',objective:'Read the source-bound readiness record.',
  }});
  assert.equal(create.status,201,JSON.stringify(create.body));
  const registration = await stage.run('/api/projects',{op:'register_task',id:projectId,operation_id:randomUUID(),fields:{
    title:'Inspect the candidate’s runner readiness',objective:'Trace a readiness record to its origin.',
    primary:'backend',profile_id:'visual-gpu',criteria:['The authorized Task is available in the selection.'],
  }});
  assert.equal(registration.status,201,JSON.stringify(registration.body));

  const created = observedMinutesAgo(12), started = observedMinutesAgo(8), finish = observedMinutesAgo(2);
  const pull = { kind:'pull',number:pullId,title:'Improve runner readiness',state:'open',author:'synthetic-owner',
    body:'Use the attached test receipts to diagnose runner initialization.',head:{ref:'candidate/runner',sha:revision},
    base:{ref:'main',sha:earlier},created_at:created,updated_at:finish,changed_files:1,additions:9,deletions:3,commits:1,
    files:[{path:'src/runner/readiness.mjs',status:'modified',additions:9,deletions:3}],files_status:'available',
    reviews:[{id:1,author:'synthetic-reviewer',state:'COMMENTED',submitted_at:finish}],reviews_status:'available',
    commit_items:[{revision,committed_at:created}],commits_status:'available',url:github+'/pull/'+pullId, };
  const run = { kind:'run',id:runId,name:'Command Core workflow',title:'Validate build fleet',event:'pull_request',status:'completed',
    conclusion:'failure',repository_owned_head:true,attempt:1,workflow_id:108,created_at:created,started_at:started,
    updated_at:finish,pull_requests:[pullId],head:{ref:'candidate/runner',sha:revision},url:github+'/actions/runs/'+runId,
    jobs:[{ id:jobId,name:'Set up isolated worker',status:'completed',conclusion:'failure',started_at:started,completed_at:finish,
      steps:[{number:1,name:'Initialize database',status:'completed',conclusion:'failure',started_at:started,completed_at:finish}] },
    { id:followJobId,name:'Read source metadata',status:'completed',conclusion:'success',started_at:started,completed_at:finish,
      steps:[{number:1,name:'Check revision',status:'completed',conclusion:'success'}] }],
  };
  const integrationId = randomUUID();
  const delivery = {id:integrationId,repository,task:{id:registration.body.task.id,accepted_at:created},head_sha:revision,
    pr_number:pullId,state:'merged',created_at:created,version:4,policy:{repair_limit:3},
    evidence:{merged_sha:earlier,merged_at:finish,policy_observed:true,checks:[{context:'Command Core verification',state:'success'}],url:pull.url},
    landed_ci:{state:'passed',head:earlier,repository,pr_number:pullId,observed_at:finish,runs:[runId2]},
    workflow_history:[{run_id:runId,name:stageName,workflow_id:108,status:'completed',conclusion:'failure',attempt:1,head_sha:revision,url:run.url}],
    repair_attempts:[{id:'rerun-1',status:'observed',job_id:jobId,run_attempt:1}],
  };
  const activeWindow = {
    pulls:{status:'available',items:[{...pull,head_ref:pull.head.ref,base_ref:pull.base.ref,revision}]},
    ci:{status:'available',items:[
      {...run,workflow:run.name,branch:run.head.ref,revision},
      {id:runId2,workflow:'Command Core verification',title:'Protected main smoke',branch:'main',revision:earlier,
        event:'push',state:'success',created_at:finish,url:github+'/actions/runs/'+runId2},
    ]},
  };
  if (capture) await mkdir(capture,{recursive:true});
  const samples = [];
  for (const viewport of [{width:1440,height:960},{width:390,height:844}]) {
    const page = await browser.newPage({viewport,reducedMotion:'reduce',extraHTTPHeaders:{authorization:'Bearer '+stage.proof}});
    const errors = [];
    const sample = { width:viewport.width, height:viewport.height, getRequests:0, otherHttpMethods:0 };
    samples.push(sample);
    page.on('pageerror',error=>errors.push(error.message));
    page.on('request', request => {
      if (request.url().startsWith(stage.origin+'/api/')) {
        if (request.method()==='GET') sample.getRequests++;
        else sample.otherHttpMethods++;
      }
    });
    page.setDefaultTimeout(8000);
    const screenshot = async name => {
      const width = await page.evaluate(()=>document.documentElement.scrollWidth);
      if (!baseline) assert.ok(width<=viewport.width,name+' overflow at '+viewport.width+' ('+width+' observed)');
      else if (width>viewport.width) t.diagnostic(name+' baseline overflow at '+viewport.width+' ('+width+' observed)');
      if (capture) await page.screenshot({path:join(capture,name+'-'+viewport.width+'.png'),animations:'disabled'});
    };
    await page.route('**/api/overview**',async route=>{
      const response=await route.fetch();
      const body=await response.json();
      await route.fulfill({json:{...body,github:activeWindow}});
    });
    for (const [path, detail] of [['pulls/'+pullId,pull],['runs/'+runId,run]]) {
      await page.route('**/api/github/'+path,route=>route.fulfill({json:{status:'available',detail,observed_at:finish}}));
    }
    await page.route('**/api/integrations/v1**',route=>{
      assert.equal(route.request().method(),'GET');
      const query = new URL(route.request().url()).searchParams;
      if (query.has('delivery_policy')) return route.fulfill({json:{
        settings:{auto_ci:true,auto_pr:true,auto_merge:true},version:1,capabilities:{ci:false,pr:true,merge:false},
      }});
      return route.fulfill({json:query.has('id') ? {run:delivery,events:[{version:2,kind:'merged',state:'merged',at:finish}]} :
        {runs:[delivery],access:{}}});
    });

    const startedExplorer = performance.now();
    await page.goto(stage.origin+'/#pull-requests');
    const pullRow=page.locator('.github-activity-row').getByText('Improve runner readiness',{exact:true});
    await pullRow.waitFor().catch(async error => {
      if (capture) await page.screenshot({path:join(capture,'pulls-debug-'+viewport.width+'.png'),animations:'disabled'});
      const ancestors = await pullRow.evaluate(node => {
        const values = [];
        for (let el = node; el; el = el.parentElement) {
          const style = getComputedStyle(el), box = el.getBoundingClientRect();
          values.push([el.className, style.display, style.visibility, style.opacity, box.width, box.height]);
        }
        return values;
      }, null, {timeout:1000}).catch(() => []);
      t.diagnostic(JSON.stringify(ancestors));
      throw error;
    });
    sample.pullListLoadMs = Math.round(performance.now() - startedExplorer);
    await screenshot('pull-requests');
    const startedPull = performance.now();
    await pullRow.click();
    await page.getByRole('heading',{name:/#74 · Improve runner readiness/}).waitFor();
    sample.pullDetailOpenMs = Math.round(performance.now() - startedPull);
    await screenshot('pull-request');
    if (!baseline) {
      const related=page.getByRole('navigation',{name:'Pull request sections'}).getByRole('link',{name:'Related work'});
      await related.click();
      await page.getByRole('link',{name:'Validate build fleet',exact:true}).click();
    } else {
      await page.goto(stage.origin+'/#ci-runs/'+runId);
    }
    await page.getByRole('heading',{name:'Validate build fleet',exact:true}).waitFor();
    await screenshot('ci-run');
    if (!baseline) {
      await page.getByRole('link',{name:'Inspect job Read source metadata'}).click();
      await page.getByRole('region',{name:'Job inspector'}).getByRole('heading',{name:'Read source metadata'}).waitFor();
      await page.waitForFunction(()=>document.activeElement?.closest('.ops-job-inspector'));
      await page.getByRole('region',{name:'Job inspector'}).scrollIntoViewIfNeeded();
      await screenshot('ci-job');
      await page.reload();
      await page.getByRole('region',{name:'Job inspector'}).getByText('1. Check revision',{exact:true}).waitFor();
      assert.equal(new URL(page.url()).hash,'#ci-runs/'+runId+'?job='+followJobId);
      await page.getByRole('button',{name:'Refresh details'}).click();
      await page.getByRole('region',{name:'Job inspector'}).getByText('1. Check revision',{exact:true}).waitFor();
    } else {
      await page.locator('details.github-job summary').filter({hasText:'Read source metadata'}).click();
      await page.getByText('1. Check revision',{exact:true}).scrollIntoViewIfNeeded();
      await screenshot('ci-job');
    }
    await page.goto(stage.origin+'/#ci-runs');
    await page.locator('.github-activity-row').getByText('Validate build fleet',{exact:true}).waitFor();
    await screenshot('ci-runs');

    await page.goto(stage.origin+'/#merge');
    await page.getByRole('button',{name:/PR #74/}).click();
    await page.getByRole('heading',{name:'Merged into main'}).waitFor();
    await screenshot('delivery');
    if (!baseline) {
      await page.getByText('Native post-merge CI: Passed',{exact:true}).waitFor();
      await page.getByRole('navigation',{name:'Integration evidence sections'}).getByRole('button',{name:'Source & checks'}).click();
      await page.getByRole('heading',{name:'Required checks'}).waitFor();
      await page.getByRole('link',{ name:stageName+' · attempt 1' }).waitFor();
      await page.getByRole('navigation',{name:'Integration evidence sections'}).getByRole('button',{name:'Repair history'}).click();
      await page.getByRole('heading',{name:'CI rerun history'}).waitFor();
      await page.getByRole('navigation',{name:'Delivery workspace'}).getByRole('link',{name:'Delivery settings'}).click();
    }
    await page.getByRole('switch',{name:'Open pull requests automatically'}).waitFor();
    await screenshot('delivery-settings');

    if (baseline && viewport.width===390) await page.setViewportSize({width:1440,height:960});
    if (baseline) {
      await page.getByRole('button',{name:'Engineering analytics',exact:true}).click();
    } else await page.goto(stage.origin+'/#analytics');
    await page.getByRole('heading',{name:'Engineering activity',exact:true}).waitFor();
    if (baseline && viewport.width===390) await page.setViewportSize(viewport);
    await screenshot('analytics');
    if (!baseline) {
      await page.getByRole('combobox',{name:'Date range',exact:true}).selectOption('7');
      await page.getByRole('combobox',{name:'Project',exact:true}).selectOption({label:'Execution readiness'});
      await page.getByRole('link',{name:'Inspect the candidate’s runner readiness',exact:true}).waitFor();
      await page.getByRole('button',{name:'Usage & cost',exact:true}).click();
      await page.getByRole('heading',{name:'Codex token accounting',exact:true}).waitFor();
    }
    assert.deepEqual(errors,[]);
    await page.close();
  }
  if (capture) await writeFile(join(capture, 'timing.json'), JSON.stringify({
    context:'Single isolated Chromium browser sample at each viewport using synthetic records and loopback transport',
    baseline,samples,
  }, null, 2)+'\n');
});
