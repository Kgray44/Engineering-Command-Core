import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {chromium} from 'playwright';

const dist = new URL('./dist/', import.meta.url);
const types = {js:'text/javascript', css:'text/css', html:'text/html', svg:'image/svg+xml'};
const fixtures = {
  id:'f0022e1e-a2ab-488c-be28-c8c62503144f',
  diagnostic:'f0022e1e-a2ab-488c-be28-c8c625031450',
  task:'task_10000000-0000-4000-8000-000000000001',
  attempt:'attempt_10000000-0000-4000-8000-000000000002',
};
const instant = seconds => new Date(Date.UTC(2026, 11, 10, 16, 35, seconds)).toISOString();
const event = (sequence, kind, category, payload = {}) => ({
  sequence, kind, category, recorded_at:instant(sequence), payload,
});

test('Verification run profile is durable, incremental, and usable on a small screen', {timeout:40_000}, async t => {
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    const asset = pathname === '/' ? 'index.html' : pathname.slice(1);
    if (!/^[\w./-]+$/.test(asset) || asset.includes('..')) return response.writeHead(404).end();
    try {
      const content = await readFile(new URL(asset, dist));
      response.writeHead(200, {'content-type':types[asset.split('.').at(-1)] ?? 'application/octet-stream'}).end(content);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const executablePath = process.env.OBSERVATORY_BROWSER_EXECUTABLE;
  const browser = await chromium.launch({headless:true, ...(executablePath && {executablePath})});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1360,height:920}, reducedMotion:'reduce'});
  page.setDefaultTimeout(5_000);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const runPath = '/#verifier/run/' + fixtures.id;
  const urls = [];
  const actions = [];
  let finalized = false;
  let cancelled = false;
  const activeEvents = [
    event(1, 'queued', 'lifecycle'),
    event(2, 'assigned', 'lifecycle'),
    event(3, 'worker_started', 'lifecycle'),
    event(4, 'candidate_validated', 'lifecycle', {tree:'b'.repeat(40)}),
    event(5, 'objective_started', 'objective', {criterion_id:'restore-focus'}),
    event(6, 'command_started', 'command', {command_id:'focus-suite', suite:'Playwright', criterion_id:'restore-focus'}),
  ];
  const endingEvents = [
    event(7, 'command_completed', 'command', {command_id:'focus-suite', suite:'Playwright', exit_code:1, severity:'error'}),
    event(8, 'objective_completed', 'objective', {criterion_id:'restore-focus', status:'failed'}),
    event(9, 'finalized', 'lifecycle', {status:'repair-required'}),
  ];
  await page.route('**/api/verifier/v1', route => {
    if (route.request().method() !== 'POST') return route.fulfill({status:404, json:{}});
    const body = route.request().postDataJSON();
    actions.push(body);
    if (body.op === 'cancel') {
      cancelled = true;
      return route.fulfill({json:{review:{id:body.id}}});
    }
    if (actions.length === 1) return route.fulfill({status:503, json:{}});
    return route.fulfill({json:{review:{id:fixtures.diagnostic, task_id:fixtures.task, revision:'c'.repeat(40)}}});
  });
  await page.route('**/api/verifier/v1?**', route => {
    const url = new URL(route.request().url());
    urls.push(url);
    const cursor = Number(url.searchParams.get('after'));
    const requested = url.searchParams.get('run_id');
    if (requested === fixtures.diagnostic) return route.fulfill({json:{
      review:{id:requested, task_id:fixtures.task, title:'Diagnostic follow-up', state:cancelled ? 'cancelled' : 'queued',
        diagnostic:true, can_cancel:!cancelled},
    }});
    if (requested !== fixtures.id) return route.fulfill({status:404,json:{}});
    return route.fulfill({json:{
      review:{
        id:fixtures.id, task_id:fixtures.task, attempt_id:fixtures.attempt, title:'Keyboard focus restoration',
        objective:'Preserve focus after closing the inspector.', repository:'Kgray44/example',
        revision:'c'.repeat(40), base_revision:'a'.repeat(40), tree:'b'.repeat(40),
        trigger:'manual', current:true, spec_version:2, project_name:'Field tools', subproject_name:'Inspector',
        requested_at:instant(0), queued_at:instant(1), assigned_at:instant(2),
        started_at:finalized ? instant(3) : new Date(Date.now() - 2_000).toISOString(),
        state:finalized ? 'repair-required' : 'active', completed_at:finalized ? instant(9) : null,
        can_reverify:finalized,
        findings:finalized ? [{id:'focus-finding', objective_id:'restore-focus', status:'failed', blocking:true,
          finding:'Focus moved to the page header.',
          resolved_by:{run_id:fixtures.diagnostic, revision:'e'.repeat(40)}}] : [],
        criteria:[{
          id:'restore-focus', description:'Restore focus to the opening control',
          status:finalized ? 'failed' : 'pending',
          ...(finalized && {finding:'Focus moved to the page header.',repair:'Return focus to the opening control.',
            evidence:[{type:'test', path:'reports/browser.json', detail:'The browser recorded the focused element.'}]}),
        }],
      },
      related_runs:[], lineage:[{kind:'implementation', id:fixtures.attempt, attempt_id:fixtures.attempt,
        title:'Inspect implementation attempt', state:'verifying'}],
      events:[...activeEvents, ...(finalized ? endingEvents : [])]
        .filter(record => record.sequence > cursor),
      next_event_cursor:null,
    }});
  });

  await page.goto('http://127.0.0.1:' + server.address().port + runPath);
  const profile = page.getByRole('article', {name:'Verification run'});
  await profile.getByRole('heading', {name:'Keyboard focus restoration'}).waitFor();
  await profile.getByText('Restore focus to the opening control', {exact:true}).waitFor();
  assert.equal(await profile.getByRole('region',{name:'Verification checklist'}).locator('li').getByText('Checking now', {exact:true}).count(), 1);
  const duration = profile.locator('.vr-metric').filter({hasText:'Execution time'}).locator('dd');
  const initialDuration = await duration.textContent();
  await page.waitForFunction(initial => document.querySelector('.vr-metric dd')?.textContent !== initial, initialDuration);
  await page.reload();
  await profile.getByRole('heading', {name:'Keyboard focus restoration'}).waitFor();
  assert.equal(await profile.getByRole('region',{name:'Verification checklist'}).locator('li').getByText('Checking now', {exact:true}).count(), 1);

  finalized = true;
  await profile.locator('.vr-header').getByText('Repair required', {exact:true}).waitFor({timeout:10_000});
  assert.ok(urls.some(url => url.searchParams.get('after') === '6'));
  assert.equal(await duration.textContent(), '6s');
  await profile.getByRole('region',{name:'Verification checklist'}).getByText('Focus moved to the page header.', {exact:false}).waitFor();
  await profile.getByText('Blocking finding', {exact:true}).waitFor();
  await profile.getByText('Verification queued', {exact:true}).waitFor();
  await profile.getByText('Verification finalized', {exact:true}).waitFor();
  await profile.getByText('Awaiting verification', {exact:true}).waitFor();
  await profile.getByRole('button', {name:'Inspect findings'}).click();
  assert.equal(await profile.getByRole('link', {name:'View independent resolution'}).getAttribute('href'),
    '#verifier/run/' + fixtures.diagnostic);
  const sections = profile.getByRole('navigation', {name:'Verification run sections'});
  await sections.getByRole('button', {name:'Objectives', exact:true}).click();
  await profile.getByText('Restore focus to the opening control', {exact:true}).click();
  await profile.locator('.vr-objective-body').getByText('Focus moved to the page header.').waitFor();
  await sections.getByRole('button', {name:'Overview', exact:true}).click();
  assert.equal(await profile.getByRole('link', {name:'Inspect implementation attempt'})
    .getAttribute('href'), '#tasks/' + fixtures.task + '?attempt=' + fixtures.attempt);

  await sections.getByRole('button', {name:'Tests', exact:true}).focus();
  await page.keyboard.press('Enter');
  await profile.getByText('Playwright', {exact:true}).waitFor();
  await profile.getByRole('button', {name:'Inspect evidence'}).click();
  await profile.getByText('reports/browser.json', {exact:true}).waitFor();
  await sections.getByRole('button', {name:'Timeline', exact:true}).click();
  await profile.getByLabel('Category').selectOption('objective');
  assert.equal(await profile.locator('.vr-events li').count(), 2);
  await sections.getByRole('button', {name:'Logs', exact:true}).click();
  await profile.getByLabel('Search logs').fill('Playwright');
  assert.equal(await profile.locator('.vr-events li').count(), 2);
  await profile.getByLabel('Severity').selectOption('error');
  assert.equal(await profile.locator('.vr-events li').count(), 1);
  await sections.getByRole('button', {name:'Overview', exact:true}).click();
  if (process.env.OBSERVATORY_VERIFIER_PROFILE_SCREENSHOT) {
    await page.screenshot({path:process.env.OBSERVATORY_VERIFIER_PROFILE_SCREENSHOT, fullPage:true});
  }
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  assert.equal(await duration.textContent(), '6s');
  assert.equal(await profile.getByRole('link', {name:'The Verifier', exact:true}).getAttribute('href'), '#verifier');

  await profile.getByRole('button', {name:'Request diagnostic reverification'}).click();
  await profile.getByRole('status').getByText('Could not confirm the request.', {exact:false}).waitFor();
  await profile.getByRole('button', {name:'Request diagnostic reverification'}).click();
  await profile.getByRole('heading', {name:'Diagnostic follow-up'}).waitFor();
  assert.equal(actions[0].operation_id, actions[1].operation_id);
  assert.equal(actions[0].id, fixtures.id);
  await profile.getByRole('button', {name:'Cancel queued verification'}).click();
  await profile.locator('.vr-header').getByText('Cancelled', {exact:true}).waitFor();
  assert.deepEqual(actions.at(-1), {op:'cancel', id:fixtures.diagnostic});
  assert.deepEqual(pageErrors, []);
});
