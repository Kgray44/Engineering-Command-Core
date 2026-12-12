import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright';
import { applyMigrations, openPartition } from './sqlite-runtime.mjs';
import { startStage } from './staging-fixture.mjs';
import './execution-intelligence.e2e.mjs';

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
  const reorderCategory = page.getByRole('button', { name: 'Reorder Device systems', exact: true });
  await reorderCategory.press('Space');
  await reorderCategory.press('ArrowUp');
  await reorderCategory.press('Space');
  await page.waitForFunction(() => [...document.querySelectorAll('.project-category')]
    .map(item => item.getAttribute('aria-label'))[0] === 'Device systems');
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Synthetic browser project');
  await page.getByLabel('Objective', { exact: true }).fill('Prove a Project owns its newly registered Tasks');
  await page.getByLabel('Project category', { exact: true }).selectOption({ label: 'Spatial systems' });
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  await page.getByRole('heading', { name: 'Synthetic browser project', exact: true }).waitFor();
  const projectHash = new URL(page.url()).hash;
  await page.getByRole('navigation', { name: 'Project sections' }).getByRole('link', { name: 'Subprojects' }).click();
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
  const sectionNav = page.getByRole('navigation', { name: 'Project sections' });
  const historyHeading = page.locator('#project-history h2');
  assert.equal(await historyHeading.count(), 1, 'Section content mounts so its filters and forms remain stable');
  const projectRequests = [];
  const collectRequests = request => {
    if (new URL(request.url()).pathname.startsWith('/api/projects')) projectRequests.push(request.url());
  };
  page.on('request', collectRequests);
  await sectionNav.getByRole('link', { name: 'History' }).click();
  await page.waitForURL(/#projects\/[^/]+\/history$/);
  await historyHeading.waitFor({ state: 'visible' });
  assert.equal(await sectionNav.getByRole('link', { name: 'History' }).getAttribute('aria-current'), 'page');
  await page.goBack();
  await page.locator('#project-overview h2').waitFor({ state: 'visible' });
  page.off('request', collectRequests);
  assert.equal(projectRequests.length, 0, 'Section navigation does not fetch additional Project data');
  await page.getByText('Manage project', { exact: true }).click();
  const result = page.waitForResponse(response => response.url().endsWith('/api/projects') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Activate', exact: true }).click();
  assert.equal((await result).status(), 200);
  await page.getByText('Manage project', { exact: true }).click();
  await sectionNav.getByRole('link', { name: 'Milestones' }).click();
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
  await page.getByText('0 of 1 Tasks complete · 0 running · 0 blocked · 0 verifying', { exact: true }).filter({ visible: true }).waitFor();
  await page.getByRole('link', { name: 'All projects' }).click();
  await page.getByText('0/1 Tasks complete · 0 running · 0 blocked · 0/1 milestones accepted', { exact: true }).waitFor();
  const presentation = page.getByRole('group', { name: 'Project presentation' });
  await presentation.getByRole('button', { name: 'List', exact: true }).click();
  await page.getByRole('link', { name: 'Synthetic browser project', exact: true }).waitFor();
  await presentation.getByRole('button', { name: 'Roadmap', exact: true }).click();
  await page.getByRole('heading', { name: 'Unscheduled projects' }).waitFor();
  await page.reload();
  assert.equal(await presentation.getByRole('button', { name: 'Roadmap', exact: true }).getAttribute('aria-pressed'), 'true');
  await presentation.getByRole('button', { name: 'Tree', exact: true }).click();
  await page.getByRole('button', { name: 'Subprojects of Synthetic browser project' }).click();
  await page.getByRole('link', { name: 'Synthetic subproject', exact: true }).waitFor();
  await presentation.getByRole('button', { name: 'Grid', exact: true }).click();
  const category = page.getByRole('combobox', { name: 'Category' });
  await category.selectOption({ label: 'Uncategorized' });
  await page.getByText('No Projects match these filters.', { exact: true }).waitFor();
  await category.selectOption({ label: 'Spatial systems' });
  const group = page.getByRole('region', { name: 'Spatial systems', exact: true });
  const child = group.getByRole('link', { name: 'Synthetic subproject', exact: true });
  const subprojects = group.getByRole('button', { name: 'Subprojects of Synthetic browser project', exact: true });
  await subprojects.click();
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
  await page.locator('.project-card').getByText('Synthetic browser project', { exact: true }).waitFor();
  const refresh = page.waitForResponse(response => response.url().endsWith('/api/projects') && response.request().method() === 'GET');
  await page.getByRole('button', { name: 'Refresh records' }).click();
  assert.equal((await refresh).status(), 200);
  assert.equal(await search.inputValue(), 'synthetic');
  await page.getByRole('button', { name: 'Reset filters' }).click();
  const deviceGroup = page.getByRole('region', { name: 'Device systems', exact: true });
  await group.getByRole('link', { name: /Synthetic browser project/ })
    .dragTo(deviceGroup.getByRole('button', { name: 'Device systems', exact: true }));
  await deviceGroup.getByRole('link', { name: /Synthetic browser project/ }).waitFor();
  const targetDrawer = deviceGroup.getByRole('button', { name: 'Subprojects of Synthetic browser project', exact: true });
  await targetDrawer.click();
  await deviceGroup.getByRole('link', { name: 'Synthetic subproject', exact: true }).waitFor();
  await page.reload();
  await deviceGroup.getByRole('link', { name: 'Synthetic subproject', exact: true }).waitFor();
  assert.equal(await targetDrawer.getAttribute('aria-expanded'), 'true');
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

test('Project Task association searches by title and protects a concurrent Task update', { timeout: 40_000 }, async t => {
  const { stage, page, part } = await browserStage(t, { browser: { viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' } });
  const projectId = crypto.randomUUID();
  const created = await stage.run('/api/projects', {
    op: 'create', id: projectId, fields: { name: 'Project association', objective: 'Attach unassigned Tasks safely' },
  });
  assert.equal(created.status, 201);
  const registered = await stage.run('/api/task-engine/v1', {
    op: 'register', operation_id: crypto.randomUUID(),
    fields: { title: 'Synthetic compatible record', objective: 'Verify version protection', primary: 'research',
      profile_id: 'backend', criteria: ['Reject an old version'] },
  });
  assert.equal(registered.status, 201);
  const id = registered.body.task.id;
  const versions = [];
  await page.route('**/api/projects', async route => {
    if (route.request().method() === 'POST') {
      const request = route.request().postDataJSON();
      if (request.op === 'link_task') {
        versions.push(request.expected_version);
        if (versions.length === 1) part.sqlite.prepare('UPDATE proposals SET version = version + 1 WHERE task_id = ?').run(id);
      }
    }
    await route.continue();
  });
  await page.goto(stage.origin + '/#projects/' + projectId + '/tasks');
  await page.getByText('Associate an existing Task', { exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search unassigned Tasks' }).fill('compatible');
  const chooser = page.getByRole('combobox', { name: 'Task to associate' });
  await chooser.selectOption(id);
  await page.getByRole('button', { name: 'Link Task', exact: true }).click();
  await page.getByText('Task association changed', { exact: true }).waitFor();
  assert.deepEqual(versions, [registered.body.version]);
  assert.equal(part.sqlite.prepare('SELECT project_id FROM proposals WHERE task_id = ?').get(id).project_id, null);
  await page.getByRole('button', { name: 'Link Task', exact: true }).click();
  await page.getByRole('link', { name: 'Synthetic compatible record', exact: true }).waitFor();
  assert.deepEqual(versions, [registered.body.version, registered.body.version + 1]);
  assert.equal(part.sqlite.prepare('SELECT project_id FROM proposals WHERE task_id = ?').get(id).project_id, projectId);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
});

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
    await page.goto(stage.origin+'/#tasks/'+id+'?section=execution');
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
test('Category cards keep compact branches and preview cross-row reorder before saving', { timeout: 60_000 }, async t => {
  const { page, stage } = await browserStage(t, { browser: { viewport: { width: 1250, height: 1450 } } });
  const category = crypto.randomUUID();
  assert.equal((await stage.run('/api/projects', { op: 'category_create', id: category,
    fields: { name: 'Reorder test' } })).status, 201);
  const ids = Array.from({ length: 9 }, () => crypto.randomUUID());
  for (const [index, id] of ids.entries()) {
    assert.equal((await stage.run('/api/projects', { op: 'create', id, fields: {
      name: 'Reorder card ' + index, objective: 'Exercise scoped sibling ordering',
      ...(index === 7 ? { parent_project_id: ids[0] } : { category_id: category }),
    } })).status, 201);
  }
  const hidden = await stage.run('/api/projects/' + ids[8]);
  assert.equal((await stage.run('/api/projects', { op: 'update', id: ids[8], expected_version: hidden.body.project.version,
    status: 'archived' })).status, 200);
  await page.goto(stage.origin + '/#projects');
  const scope = page.getByRole('region', { name: 'Reorder test', exact: true });
  await scope.getByText('Reorder card 0', { exact: true }).waitFor();
  assert.equal(await scope.getByText('Reorder card 7', { exact: true }).count(), 0, 'Nested cards are collapsed by default');
  assert.equal(await scope.getByRole('button', { name: /^Move Reorder card/ }).count(), 0, 'No permanent per-card arrows');
  const cards = scope.locator('.project-card-name');
  assert.equal(await cards.count(), 7);
  const start = await cards.first().boundingBox(), end = await cards.last().boundingBox();
  assert.ok(end.y > start.y + 100, 'Drag crosses a genuine grid row boundary');
  const before = await cards.allTextContents();
  const saving = page.waitForResponse(r => r.request().method() === 'POST' && r.request().postDataJSON().op === 'project_reorder');
  await page.mouse.move(start.x + 4, start.y + 4);
  await page.mouse.down();
  await page.mouse.move(end.x + 8, end.y + 5, { steps: 30 });
  await page.mouse.move(end.x + 11, end.y + 6);
  await scope.locator('[data-reorder-shifting]').first().waitFor();
  assert.deepEqual(await cards.allTextContents(), before, 'Preview does not persist a partial drag');
  await page.mouse.up();
  const saved = await saving;
  assert.equal(saved.status(), 200);
  assert.deepEqual(saved.request().postDataJSON().project_ids.slice(-1), [ids[8]], 'Retains the archived sibling slot');
  await page.waitForFunction(name => [...document.querySelectorAll('section[aria-label="Reorder test"] .project-card-name')].at(-1).textContent === name, before[0]);
  await page.reload();
  await cards.last().getByText(before[0], { exact: true }).waitFor();
  const keyboard = scope.getByRole('button', { name: 'Reorder ' + before[0], exact: true });
  await keyboard.focus();
  await keyboard.press('Space');
  await keyboard.press('ArrowLeft');
  await scope.locator('[data-reorder-shifting]').first().waitFor();
  await keyboard.press('Escape');
  assert.equal(await scope.locator('[data-reorder-shifting]').count(), 0);
  await scope.getByRole('button', { name: /Subprojects of Reorder card 0/ }).click();
  await scope.getByRole('link', { name: 'Reorder card 7', exact: true }).waitFor();
});


test('Category drag reorders sections and does not treat Uncategorized as a movable category', { timeout: 40_000 }, async t => {
  const { page, stage } = await browserStage(t, { browser: { viewport: { width: 1400, height: 1000 }, reducedMotion: 'reduce' } });
  for (const name of ['Moveable one', 'Moveable two', 'Moveable three']) {
    assert.equal((await stage.run('/api/projects', { op: 'category_create', id: crypto.randomUUID(), fields: { name } })).status, 201);
  }
  await page.goto(stage.origin + '/#projects');
  const headings = page.locator('.project-category-toggle strong');
  await page.getByRole('region', { name: 'Moveable one', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: /^Move Moveable / }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Reorder Uncategorized', exact: true }).count(), 0);
  const before = await headings.allTextContents();
  const start = await headings.first().boundingBox(), end = await headings.nth(2).boundingBox();
  const saved = page.waitForResponse(r => r.request().method() === 'POST' && r.request().postDataJSON().op === 'category_reorder');
  await page.mouse.move(start.x + 4, start.y + 5);
  await page.mouse.down();
  await page.mouse.move(end.x + 8, end.y + 5, { steps: 20 });
  await page.mouse.move(end.x + 12, end.y + 7);
  await page.locator('.project-category-order > [data-reorder-shifting]').first().waitFor();
  await page.mouse.up();
  assert.equal((await saved).status(), 200);
  await page.reload();
  await headings.nth(2).getByText(before[0], { exact: true }).waitFor();
  assert.equal(await headings.last().textContent(), 'Uncategorized');
  await page.getByRole('button', { name: 'Edit category Moveable one', exact: true }).click();
  const picker = page.getByRole('group', { name: 'Category icon', exact: true });
  await picker.getByRole('searchbox', { name: 'Search category icons' }).fill('brain');
  await picker.getByRole('button', { name: 'Brain', exact: true }).click();
  const iconSaved = page.waitForResponse(r => r.request().method() === 'POST' && r.request().postDataJSON().op === 'category_update');
  await page.getByRole('button', { name: 'Save category', exact: true }).click();
  assert.equal((await iconSaved).status(), 200);
  await page.reload();
  const edited = page.getByRole('region', { name: 'Moveable one', exact: true });
  await edited.locator('.project-category-toggle [aria-hidden="true"]').filter({ hasText: '🧠' }).waitFor();
});
test('Phone touch grip can cancel and commit a scoped Project reorder', { timeout: 40_000 }, async t => {
  const { page, stage } = await browserStage(t, { browser: {
    hasTouch: true, isMobile: true, reducedMotion: 'reduce', viewport: { width: 390, height: 1640 },
  } });
  const category = crypto.randomUUID();
  assert.equal((await stage.run('/api/projects', { op: 'category_create', id: category,
    fields: { name: 'Phone reorder' } })).status, 201);
  for (const name of ['Phone first', 'Phone second']) {
    assert.equal((await stage.run('/api/projects', { op: 'create', id: crypto.randomUUID(), fields: {
      name, category_id: category, objective: 'Qualify mobile reorder input',
    } })).status, 201);
  }
  await page.goto(stage.origin + '/#projects');
  const scope = page.getByRole('region', { name: 'Phone reorder', exact: true });
  const cards = scope.locator('.project-card-name');
  await cards.first().waitFor();
  const before = await cards.allTextContents();
  const grip = scope.getByRole('button', { name: 'Reorder ' + before[0], exact: true });
  await grip.evaluate(el => el.scrollIntoView({ block: 'center' }));
  assert.equal(await grip.evaluate(el => getComputedStyle(el).opacity), '1');
  const start = await grip.boundingBox();
  const end = await cards.last().boundingBox();
  assert.ok(end.y > start.y && end.y < 1640, JSON.stringify({ start, end }));
  const session = await page.context().newCDPSession(page);
  const sendTouch = (type, point) => session.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
  const from = { x: start.x + start.width / 2, y: start.y + start.height / 2 };
  const to = { x: end.x + 8, y: end.y + 5 };
  await sendTouch('touchStart', from);
  await sendTouch('touchMove', to);
  const shifted = scope.locator('[data-reorder-shifting]');
  await shifted.first().waitFor();
  assert.equal(await shifted.first().evaluate(el => getComputedStyle(el).transitionDuration), '0s');
  await sendTouch('touchCancel');
  await shifted.first().waitFor({ state: 'detached' });
  assert.deepEqual(await cards.allTextContents(), before);
  const saved = page.waitForResponse(r => r.request().method() === 'POST' && r.request().postDataJSON().op === 'project_reorder');
  await sendTouch('touchStart', from);
  await sendTouch('touchMove', to);
  await sendTouch('touchEnd');
  assert.equal((await saved).status(), 200);
  await page.reload();
  await cards.last().getByText(before[0], { exact: true }).waitFor();
});

test('CI detail shows one repository-scoped action area after refresh and navigation', { timeout: 60_000 }, async t => {
  const repository = 'Kgray44/treasurehuntSoT';
  const runId = 45012565380;
  const jobId = 137177887327;
  const runUrl = 'https://github.com/' + repository + '/actions/runs/' + runId;
  const { stage, page } = await browserStage(t, {
    applicationId: 'voyagewright', applicationRepository: repository, trustedWorkerOwnsCI: true,
    browser: { viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' },
  });
  const detail = {
    id: runId, kind: 'run', title: 'Source-bound development', workflow_id: 34, attempt: 1,
    created_at: new Date().toISOString(), status: 'completed', conclusion: 'failure',
    head: { sha: 'a'.repeat(40), ref: 'candidate' }, url: runUrl, repository_owned_head: true,
    jobs: [{ id: jobId, name: 'Focused browser development (no mainline decision)', status: 'completed',
      conclusion: 'failure', steps: [{ number: 1, name: 'Prepare source-bound development', conclusion: 'failure' },
        { number: 2, name: 'Run focused browser tests', conclusion: 'skipped' }] }],
  };
  let detailReads = 0;
  const responseTitle = sequence => detail.title + ' — read ' + sequence;
  await page.route('**/api/github/runs/' + runId, route => route.fulfill({
    json: { detail: { ...detail, title: responseTitle(++detailReads) }, status: 'available' },
  }));
  const url = stage.origin + '/#ci-runs/' + runId;
  const actions = page.getByRole('region', { name: 'Run actions', exact: true });
  for (const operation of [
    async () => page.goto(url),
    async () => page.getByRole('button', { name: 'Refresh details', exact: true }).click(),
    async () => {
      await page.goto(stage.origin + '/#ci-runs');
      await page.getByRole('heading', { name: 'CI runs', exact: true, level: 1 }).waitFor();
      await page.goto(url);
    },
    async () => page.reload(),
  ]) {
    const freshTitle = responseTitle(detailReads + 1);
    await operation();
    await page.getByRole('heading', { name: freshTitle, exact: true }).waitFor();
    await actions.getByText(/read-only for manual CI actions/).waitFor();
    assert.equal(await actions.count(), 1);
    assert.equal(await page.getByRole('heading', { name: 'CI controls', exact: true }).count(), 0);
    assert.equal(await actions.getByRole('button').count(), 0);
    assert.equal(await page.getByText(/a separate repository-scoped GitHub Actions write credential/i).count(), 0);
    assert.equal(await page.getByRole('link', { name: 'Open on GitHub', exact: true }).getAttribute('href'), runUrl);
    const failedLink = page.getByRole('link', { name: detail.jobs[0].name, exact: true });
    assert.equal(await failedLink.getAttribute('href'), runUrl + '/job/' + jobId);
    assert.equal(await page.getByRole('heading', { name: 'Failure investigation', exact: true }).count(), 1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }

  // Browser-only authorized response fixture: no POST is required or allowed in this check.
  await page.route('**/api/github/actions', async route => {
    assert.equal(route.request().method(), 'GET');
    await route.fulfill({ json: { access: { enabled: true, diagnostics: [] }, operations: [] } });
  });
  await page.setViewportSize({ width: 1200, height: 850 });
  await page.reload();
  const rerun = actions.getByRole('button', { name: 'Rerun failed workflow', exact: true });
  await rerun.waitFor();
  assert.equal(await actions.getByRole('button', { name: /Rerun/ }).count(), 3);
  await rerun.focus();
  await page.keyboard.press('Enter');
  const confirmation = page.getByRole('region', { name: 'Confirm GitHub Actions operation' });
  await confirmation.getByText(repository + ' · Run ' + runId + ', attempt 1').waitFor();
  await confirmation.getByRole('button', { name: 'Back', exact: true }).click();
  await rerun.waitFor();
  assert.equal(await actions.count(), 1);
});
