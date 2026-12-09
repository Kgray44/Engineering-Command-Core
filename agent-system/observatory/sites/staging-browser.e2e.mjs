import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright';
import { applyMigrations, openPartition } from './sqlite-runtime.mjs';
import { startStage } from './staging-fixture.mjs';

test('Projects workspace performs live project and Task mutations through the shared worker', async t => {
  const part = openPartition(':memory:');
  t.after(() => part.sqlite.close());
  applyMigrations(part.sqlite);
  part.sqlite.prepare('INSERT INTO application_partition VALUES (1, ?, ?, ?)').run('aetherwake', 'synthetic/observatory', 'engineering');
  const dist = new URL('../dist/', import.meta.url);
  const assets = { '/': { type: 'text/html', content: await readFile(new URL('index.html', dist), 'utf8') } };
  for (const file of await readdir(new URL('assets/', dist))) {
    assets['/assets/' + file] = { type: file.endsWith('.css') ? 'text/css' : 'text/javascript',
      content: await readFile(new URL('assets/' + file, dist), 'utf8') };
  }
  const stage = await startStage(part, { assets });
  t.after(() => stage.close());
  const browser = await chromium.launch({ headless: true, executablePath: process.env.OBSERVATORY_BROWSER_EXECUTABLE });
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: 'no-preference', viewport: { width: 1080, height: 780 },
    extraHTTPHeaders: { authorization: 'Bearer ' + stage.proof } });
  page.setDefaultTimeout(7000);
  await page.goto(stage.origin);
  const enteredWithBlur = page.waitForFunction(() => {
    const card = document.querySelector('.project-portfolio .metric');
    return card && getComputedStyle(card).filter.startsWith('blur(');
  });
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await enteredWithBlur;
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.project-portfolio .metric')).filter === 'none');
  assert.equal(await page.locator('.sidebar').evaluate(node => getComputedStyle(node).backdropFilter), 'blur(22px)');
  await page.getByRole('button', { name: 'New category', exact: true }).click();
  await page.getByLabel('Category name', { exact: true }).fill('Spatial systems');
  await page.getByLabel('Category description', { exact: true }).fill('Related projects');
  await page.getByRole('button', { name: 'Create category', exact: true }).click();
  await page.getByRole('button', { name: 'Spatial systems', exact: true }).waitFor();
  await page.getByRole('button', { name: 'New category', exact: true }).click();
  await page.getByLabel('Category name', { exact: true }).fill('Device systems');
  await page.getByRole('button', { name: 'Create category', exact: true }).click();
  await page.getByRole('region', { name: 'Device systems', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Move Device systems up' }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.project-category')]
    .map(item => item.getAttribute('aria-label'))[0] === 'Device systems');
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Synthetic browser project');
  await page.getByLabel('Objective', { exact: true }).fill('Prove a Project owns its newly registered Tasks');
  await page.getByLabel('Project category', { exact: true }).selectOption({ label: 'Spatial systems' });
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  await page.getByRole('heading', { name: 'Synthetic browser project', exact: true }).waitFor();
  const projectHash = new URL(page.url()).hash;
  await page.getByRole('button', { name: 'New subproject', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Synthetic subproject');
  await page.getByLabel('Objective', { exact: true }).fill('Prove independent child project records');
  await page.getByRole('button', { name: 'Create subproject', exact: true }).click();
  await page.getByRole('heading', { name: 'Synthetic subproject', exact: true }).waitFor();
  const childHash = new URL(page.url()).hash;
  await page.getByRole('button', { name: 'New project task', exact: true }).click();
  await page.getByLabel('Task title').fill('Synthetic subproject task');
  await page.getByLabel('Tangible objective').fill('Prove the child owns a task independently');
  await page.getByLabel('Acceptance criteria').fill('The task appears directly in the child project');
  await page.getByRole('button', { name: 'Create Task', exact: true }).click();
  await page.waitForURL(/#tasks\/task_/);
  await page.goto(stage.origin + '/' + childHash);
  await page.getByRole('link', { name: 'Synthetic subproject task', exact: true }).waitFor();
  await page.getByRole('navigation', { name: 'Project hierarchy' }).getByRole('link', { name: 'Synthetic browser project' }).click();
  await page.getByRole('heading', { name: 'Synthetic browser project', exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Synthetic subproject task', exact: true }).count(), 0);
  const sectionNav = page.getByRole('navigation', { name: 'Jump to Project section' });
  const historyHeading = page.locator('#project-history h2');
  assert.equal(await historyHeading.count(), 1, 'Below-fold content mounts before scrolling');
  const projectRequests = [];
  const collectRequests = request => {
    if (new URL(request.url()).pathname.startsWith('/api/projects')) projectRequests.push(request.url());
  };
  page.on('request', collectRequests);
  await sectionNav.getByRole('button', { name: 'History' }).click();
  await page.waitForFunction(() => document.activeElement === document.querySelector('#project-history h2') && window.scrollY > 0);
  page.off('request', collectRequests);
  assert.equal(projectRequests.length, 0, 'Scrolling does not fetch additional Project data');
  const result = page.waitForResponse(response => response.url().endsWith('/api/projects') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Activate', exact: true }).click();
  assert.equal((await result).status(), 200);
  await page.getByRole('button', { name: 'New milestone', exact: true }).click();
  await page.getByLabel('Milestone name').fill('Synthetic acceptance milestone');
  await page.getByLabel('Acceptance evidence required').fill('A real browser submission receipt');
  const milestoneReceipt = page.waitForResponse(response => response.url().endsWith('/api/projects') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Add milestone', exact: true }).click();
  const milestoneResponse = await milestoneReceipt;
  assert.equal(milestoneResponse.status(), 201, await milestoneResponse.text());
  await page.locator('summary').filter({ hasText: 'Synthetic acceptance milestone' }).waitFor();
  await page.getByRole('button', { name: 'New project task', exact: true }).click();
  await page.getByLabel('Task title').fill('Synthetic browser task');
  await page.getByLabel('Tangible objective').fill('Prove linked Task creation using the existing workspace');
  await page.getByLabel('Acceptance criteria').fill('A Task registration is visible within its Project');
  await page.getByRole('button', { name: 'Create Task', exact: true }).click();
  await page.waitForURL(/#tasks\/task_/, { timeout: 7000 });
  await page.goto(stage.origin + '/' + projectHash);
  await page.getByRole('link', { name: 'Synthetic browser task', exact: true }).waitFor();
  await page.getByText('0 of 1 Tasks complete · 0 running · 0 blocked · 0 verifying', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'All projects' }).click();
  await page.getByText('0/1 Tasks complete · 0 running · 0 blocked · 0/1 milestones accepted', { exact: true }).waitFor();
  const category = page.getByRole('combobox', { name: 'Category' });
  await category.selectOption({ label: 'Uncategorized' });
  await page.getByText('No Projects match these filters.', { exact: true }).waitFor();
  await category.selectOption({ label: 'Spatial systems' });
  const group = page.getByRole('region', { name: 'Spatial systems', exact: true });
  const child = group.getByRole('link', { name: /Synthetic subproject/ });
  await child.waitFor();
  await group.getByRole('button', { name: 'Spatial systems', exact: true }).click();
  await child.waitFor({ state: 'hidden' });
  await group.getByRole('button', { name: 'Spatial systems', exact: true }).click();
  await child.waitFor();
  await page.getByRole('button', { name: 'Reset filters' }).click();
  const explorer = page.getByRole('navigation', { name: 'Project activity views' });
  const search = page.getByRole('searchbox', { name: 'Search projects' });
  await explorer.getByRole('button', { name: /Archived/ }).click();
  await page.getByText('No Projects match these filters.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Reset filters' }).click();
  await search.fill('wrong name');
  await page.getByText('No Projects match these filters.', { exact: true }).waitFor();
  await search.fill('synthetic');
  await page.locator('.task-row').filter({ hasText: 'Synthetic browser project' }).waitFor();
  const refresh = page.waitForResponse(response => response.url().endsWith('/api/projects') && response.request().method() === 'GET');
  await page.getByRole('button', { name: 'Refresh records' }).click();
  assert.equal((await refresh).status(), 200);
  assert.equal(await search.inputValue(), 'synthetic');
  await page.getByRole('button', { name: 'Reset filters' }).click();
  const deviceGroup = page.getByRole('region', { name: 'Device systems', exact: true });
  await group.getByRole('link', { name: /Synthetic browser project/ })
    .dragTo(deviceGroup.getByRole('button', { name: 'Device systems', exact: true }));
  await deviceGroup.getByRole('link', { name: /Synthetic browser project/ }).waitFor();
  await deviceGroup.getByRole('link', { name: /Synthetic subproject/ }).waitFor();
  await page.reload();
  await deviceGroup.getByRole('link', { name: /Synthetic subproject/ }).waitFor();
  assert.equal(part.sqlite.prepare("SELECT count(*) AS count FROM proposals WHERE project_id IS NOT NULL").get().count, 2);
});

async function browserStage(t, options = {}) {
  const part = openPartition(':memory:');
  let stage;
  let browser;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      try { await stage?.close(); } finally { part.sqlite.close(); }
    }
  });
  applyMigrations(part.sqlite);
  part.sqlite.prepare('INSERT INTO application_partition VALUES (1, ?, ?, ?)')
    .run(options.applicationId ?? 'aetherwake', options.applicationRepository ?? 'synthetic/observatory', 'engineering');
  const dist = new URL('../dist/', import.meta.url);
  const assets = { '/': { type: 'text/html', content: await readFile(new URL('index.html', dist), 'utf8') } };
  for (const file of await readdir(new URL('assets/', dist))) {
    assets['/assets/' + file] = { type: file.endsWith('.css') ? 'text/css' : 'text/javascript',
      content: await readFile(new URL('assets/' + file, dist), 'utf8') };
  }
  stage = await startStage(part, { assets, ...options });
  browser = await chromium.launch({ headless: true, executablePath: process.env.OBSERVATORY_BROWSER_EXECUTABLE });
  const page = await browser.newPage({ reducedMotion: 'no-preference', viewport: { width: 1080, height: 780 }, ...options.browser,
    extraHTTPHeaders: { authorization: 'Bearer ' + stage.proof } });
  page.setDefaultTimeout(7000);
  return { stage, page, part, browser };
}

test('execution selectors save distinct Local and Cloud settings from task admission', {timeout:40_000}, async t=>{
  const {stage,page}=await browserStage(t,{cloudEnabled:true,selectorsEnabled:true});
  const route='/api/task-engine/v1';
  const register=async title=>(await stage.run(route,{op:'register',operation_id:crypto.randomUUID(),
    fields:{title,objective:'Read source without changes',primary:'research',profile_id:'backend',criteria:['Read exact source']}})).body.task.id;
  const pulse=(await stage.run('/mcp',{jsonrpc:'2.0',id:9,method:'tools/call',params:{
    name:'task_engine_v1',arguments:{worker_key:'w'.repeat(64),application_id:'aetherwake',request:{
      op:'worker_pulse',worker_id:crypto.randomUUID(),worker_state:'available',executor:'codex_cloud',
    }},
  }})).body.result.structuredContent;
  assert.equal(pulse.status,200);
  const one=await register('Model selector Local');
  const two=await register('Model selector Cloud');
  const admit=async(id)=>{
    await page.goto(stage.origin+'/#tasks/'+id);
    await page.getByRole('button',{name:'Admit to Codex queue',exact:true}).click();
    return page.getByRole('form',{name:'Admit to Codex queue'});
  };
  const local=await admit(one);
  const displayed=await local.locator('select[name=execution_model] option').evaluateAll(options=>options.map(o=>o.value));
  assert.deepEqual(displayed,['','gpt-6.2-sol','gpt-6.2-astra','gpt-6.1-terra','gpt-6.1-sol','gpt-6-astra','gpt-6-sol','gpt-6-luna','gpt-5.6-luna']);
  await local.locator('select[name=execution_model]').selectOption('gpt-6.2-sol');
  assert.equal(await local.locator('option[value=ultra]').count(),1);
  await local.locator('select[name=execution_model]').selectOption('gpt-5.6-luna');
  assert.equal(await local.locator('option[value=ultra]').count(),0);
  await local.locator('select[name=execution_thinking]').selectOption('low');
  await local.getByRole('button',{name:'Confirm',exact:true}).click();
  await page.getByText(/Recorded at version/).waitFor();
  let record=(await stage.run(route,{op:'get',task_id:one})).body;
  assert.equal(record.lifecycle.execution_model,'gpt-5.6-luna');
  assert.equal(record.lifecycle.execution_thinking,'low');
  const cloud=await admit(two);
  await cloud.locator('select[name=execution_target]').selectOption('codex_cloud');
  await cloud.getByText('Thinking level is managed by Codex Cloud.').waitFor();
  assert.deepEqual(await cloud.locator('select[name=execution_model] option').evaluateAll(options=>options.map(o=>o.value)),displayed);
  assert.equal(await cloud.locator('select[name=execution_thinking]').count(),0);
  await cloud.locator('select[name=execution_model]').selectOption('gpt-6.2-astra');
  await cloud.getByRole('button',{name:'Confirm',exact:true}).click();
  await page.getByText(/Recorded at version/).waitFor();
  record=(await stage.run(route,{op:'get',task_id:two})).body;
  assert.equal(record.lifecycle.execution_model,'gpt-6.2-astra');
  assert.equal(record.lifecycle.execution_thinking,undefined);
});
