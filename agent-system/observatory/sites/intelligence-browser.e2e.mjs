import assert from 'node:assert/strict';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { applyMigrations, openPartition } from './sqlite-runtime.mjs';
import { proposedTask } from '../intake.mjs';
import { startStage } from './staging-fixture.mjs';
import { createMockProvider } from './intelligence/index.mjs';

test('owner enables Intelligence, selectively applies a draft and registers a proposed Task', { timeout: 60000 }, async t => {
  const part = openPartition(':memory:');
  applyMigrations(part.sqlite);
  part.sqlite.exec("INSERT INTO application_partition VALUES (1, 'aetherwake', 'synthetic/observatory', 'engineering')");
  t.after(() => part.sqlite.close());
  const dist = new URL('../dist/', import.meta.url);
  const assets = { '/': { type: 'text/html', content: await readFile(new URL('index.html', dist), 'utf8') } };
  for (const file of await readdir(new URL('assets/', dist))) {
    assets['/assets/' + file] = { type: file.endsWith('.css') ? 'text/css' : 'text/javascript',
      content: await readFile(new URL('assets/' + file, dist), 'utf8') };
  }
  const project = crypto.randomUUID();
  const category = crypto.randomUUID();
  const duplicate = 'task_' + crypto.randomUUID();
  const time = new Date().toISOString();
  const owner = 'synthetic-staging-owner';
  part.sqlite.prepare('INSERT INTO project_categories (owner_id,namespace,id,name,name_key,position) VALUES (?,?,?,?,?,0)')
    .run(owner, 'live', category, 'Interface Engineering', 'interface engineering');
  part.sqlite.prepare('INSERT INTO projects (owner_id,namespace,id,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
    .run(owner, 'live', project, 'active', JSON.stringify({ name: 'CI Timeline', category_id: category }), time, time);
  part.sqlite.prepare('INSERT INTO proposals (owner_id,namespace,task_id,created_at,record) VALUES (?,?,?,?,?)')
    .run(owner, 'live', duplicate, time, JSON.stringify(proposedTask({ title: 'CI record event identity',
      objective: 'Normalize repeated CI timeline messages', primary: 'bug', profile_id: 'visual-gpu',
      criteria: ['Normalize sample CI events.'] }, 'a'.repeat(40), () => duplicate.slice(5), 'synthetic/observatory')));
  let calls = 0;
  const provider = createMockProvider(({ sources, schemaName, input }) => {
    calls++;
    if (schemaName === 'INT_26') return { output: { refs: [], data: { parts: [
      { title: 'Establish CI event identity', objective: 'Define a stable key for each CI timeline event.',
        ownership: 'CI event normalization', prerequisites: [], criteria: ['Replay yields the same event key.'], conflicts: [] },
      { title: 'Render one row per event', objective: 'Deduplicate presentation using the stable key.',
        ownership: 'CI timeline presentation', prerequisites: [1], criteria: ['Browser shows a single row.'],
        conflicts: ['Coordinate changes to the timeline fixture.'] },
    ] } } };
    assert.equal(schemaName, 'INT_01');
    return { output: { refs: sources.filter(ref => ref.startsWith('project:') || ref.startsWith('task:')), data: {
      title: 'Deduplicate CI timeline messages', objective: 'Render each CI timeline message once using its stable event identity.',
      description: 'Preserve run history.', scope: ['Use existing CI event identifiers.'], nonGoals: ['Changing runner behavior.'],
      risks: ['Records sampled during a refresh may arrive out of order.'], missing: ['Which route first showed the defect?'],
      primary: 'bug', priority: 'normal', priorityReason: 'The brief describes a presentation defect.',
      project: { id: project, reason: 'This project owns the timeline.' },
      categories: [{ id: category, reason: 'The work changes an interface.' }],
      icon: { id: input.icons[0].id, reason: 'Matches the task vocabulary.' },
      related: [{ id: duplicate, reason: 'Both affect CI event identity.' }], dependencies: [],
      criteria: ['Replay repeated messages and observe one row per event.'],
    } } };
  });
  const stage = await startStage(part, { assets, intelligenceProvider: provider });
  t.after(() => stage.close());
  const browser = await chromium.launch({ headless: true,
    executablePath: process.env.ECC_INTELLIGENCE_CHROMIUM_PATH });
  t.after(() => browser.close());
  const context = await browser.newContext({ extraHTTPHeaders: { authorization: 'Bearer ' + stage.proof },
    viewport: { width: 1440, height: 1150 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const captures = process.env.ECC_INTELLIGENCE_CAPTURE_DIR;
  if (captures) await mkdir(captures, { recursive: true });

  await page.goto(stage.origin + '/#intelligence');
  await page.getByRole('heading', { name: 'Intelligence settings', level: 1 }).waitFor();
  await page.getByText('Synthetic provider', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Test connection' }).click();
  await page.getByText('Synthetic provider connection passed.').waitFor();
  await page.getByLabel('Allow selected engineering context').check();
  await page.getByRole('button', { name: 'Enable recommended capabilities' }).click();
  await page.getByLabel('Monthly database limit (USD)').fill('5.25');
  await page.getByRole('button', { name: 'Save Intelligence settings' }).click();
  await page.getByText('Intelligence settings saved.').waitFor();
  assert.equal(calls, 0);
  if (captures) await page.screenshot({ path: join(captures, 'intelligence-settings.png'), fullPage: true });

  await page.getByRole('button', { name: 'New task', exact: true }).last().click();
  await page.getByRole('heading', { name: 'Create task' }).waitFor();
  await page.getByLabel('Task title', { exact: true }).fill('Owner-written CI title');
  await page.getByRole('region', { name: 'ECC Intelligence', exact: true })
    .getByRole('button', { name: 'Draft with Intelligence', exact: true }).click();
  const intent = page.getByLabel('Describe the intended change');
  await intent.fill('Fix repeated CI timeline messages stacking under the same run.');
  const generation = page.waitForResponse(reply => reply.url().endsWith('/api/intelligence') && reply.request().method() === 'POST', { timeout: 6500 });
  await page.getByRole('button', { name: 'Generate suggestions' }).click();
  const generated = await generation;
  const response = await generated.json();
  assert.equal(response.state, 'READY', JSON.stringify({ state: response.state, error: response.error, errors }));
  await page.getByRole('region', { name: 'AI-assisted suggestions' }).waitFor();
  assert.equal(await page.getByLabel('Task title', { exact: true }).inputValue(), 'Owner-written CI title');
  assert.equal(await intent.inputValue(), 'Fix repeated CI timeline messages stacking under the same run.');
  await page.getByRole('region', { name: 'AI-assisted suggestions' }).getByText('Related Tasks', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Analyze current draft' }).click();
  await page.getByText('reused analysis', { exact: false }).waitFor();
  assert.equal(calls, 1);
  if (captures) await page.screenshot({ path: join(captures, 'task-intelligence.png'), fullPage: true });

  await page.getByLabel('Suggested tangible objective').fill('Render each CI timeline message once and preserve run order.');
  await page.getByRole('button', { name: 'Apply tangible objective' }).click();
  await page.getByRole('button', { name: 'Apply primary category' }).click();
  await page.getByRole('button', { name: 'Apply acceptance criteria' }).click();
  await page.getByRole('button', { name: 'Use this project' }).click();
  const submitted = page.waitForResponse(reply => reply.url().endsWith('/api/projects') && reply.request().method() === 'POST');
  await page.getByRole('button', { name: 'Create Task', exact: true }).click();
  const reply = await submitted;
  assert.equal(reply.status(), 201);
  const registered = await reply.json();
  assert.equal(registered.task.title, 'Owner-written CI title');
  assert.equal(registered.task.objective, 'Render each CI timeline message once and preserve run order.');
  assert.equal(registered.task.state, 'proposed');
  assert.equal(registered.lifecycle.executor ?? null, null);

  await page.getByRole('button', { name: 'New task', exact: true }).last().click();
  await page.getByRole('region', { name: 'ECC Intelligence', exact: true })
    .getByRole('button', { name: 'Draft with Intelligence', exact: true }).click();
  await page.getByLabel('Describe the intended change').fill('Split CI normalization and presentation into two workstreams.');
  await page.getByLabel('Assistance').selectOption('INT-26');
  await page.getByRole('button', { name: 'Generate suggestions' }).click();
  const workstreams = page.getByRole('button', { name: 'Use as current draft' });
  await workstreams.first().waitFor();
  assert.equal(await workstreams.nth(1).isDisabled(), true);
  await workstreams.first().click();
  await page.getByRole('button', { name: 'Review Task fields', exact: true }).click();
  assert.equal(await page.getByLabel('Task title', { exact: true }).evaluate(input => input === document.activeElement), true);
  const firstDraft = page.waitForResponse(reply => reply.url().endsWith('/api/task-engine/v1') && reply.request().method() === 'POST'
    && reply.request().postDataJSON().op === 'register');
  await page.getByRole('button', { name: 'Create Task', exact: true }).click();
  const firstId = (await (await firstDraft).json()).task.id;
  await page.getByText('Open registered Task').waitFor();
  await workstreams.first().click();
  assert.equal(await page.getByLabel('Prerequisite task IDs', { exact: true }).inputValue(), firstId);
  assert.match(await page.getByLabel('Tangible objective', { exact: true }).inputValue(), /Coordinate changes/);
  assert.equal(part.sqlite.prepare('SELECT COUNT(*) AS total FROM proposals').get().total, 3);

  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), true);
  if (captures) await page.screenshot({ path: join(captures, 'task-intelligence-mobile.png'), fullPage: true });
  await page.goto(stage.origin + '/#intelligence');
  await page.getByRole('heading', { name: 'Intelligence settings', level: 1 }).waitFor();
  await page.getByLabel('Monthly database limit (USD)').waitFor();
  assert.equal(await page.getByLabel('Monthly database limit (USD)').inputValue(), '5.25');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), true);
  if (captures) await page.screenshot({ path: join(captures, 'intelligence-mobile.png'), fullPage: true });
  assert.deepEqual(errors, []);
});
