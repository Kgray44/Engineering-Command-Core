import assert from 'node:assert/strict';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { applyMigrations, openPartition } from './sites/sqlite-runtime.mjs';
import { startStage } from './sites/staging-fixture.mjs';

test('Settings tiles preserve navigation, preferences and application isolation', { timeout: 60_000 }, async t => {
  const output = process.env.ECC_SETTINGS_CAPTURE_DIR;
  if (output) await mkdir(output, { recursive: true });
  const dist = new URL('./dist/', import.meta.url);
  const assets = { '/': { type: 'text/html', content: await readFile(new URL('index.html', dist), 'utf8') } };
  for (const file of await readdir(new URL('assets/', dist))) {
    assets['/assets/' + file] = { type: file.endsWith('.css') ? 'text/css' : 'text/javascript',
      content: await readFile(new URL('assets/' + file, dist), 'utf8') };
  }
  const browser = await chromium.launch({ headless: true, executablePath: process.env.OBSERVATORY_BROWSER_EXECUTABLE });
  t.after(() => browser.close());
  for (const [applicationId, applicationName, viewport] of [
    ['aetherwake', 'Aetherwake', { width: 1440, height: 1000 }],
    ['voyagewright', 'Voyagewright', { width: 390, height: 844 }],
  ]) {
    const applicationRepository = 'fixture/' + applicationId;
    const part = openPartition(':memory:');
    t.after(() => part.sqlite.close());
    applyMigrations(part.sqlite);
    part.sqlite.prepare('INSERT INTO application_partition VALUES (1, ?, ?, ?)')
      .run(applicationId, applicationRepository, 'engineering');
    const stage = await startStage(part, { applicationId, applicationName, applicationRepository, assets });
    t.after(() => stage.close());
    assert.equal((await stage.run('/api/settings', undefined, false)).status, 401);
    const discovery = await stage.run('/api/settings/discovery');
    assert.equal(discovery.status, 200);
    assert.ok(discovery.body.tools.includes('delivery_policy_v1'));
    assert.ok(discovery.body.tools.includes('projects_v1'));
    const health = await stage.run('/api/settings/data');
    assert.equal(health.status, 200);
    assert.equal(health.body.schema.status, 'current');
    const page = await browser.newPage({ viewport, reducedMotion: 'reduce',
      extraHTTPHeaders: { authorization: 'Bearer ' + stage.proof } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(15_000);
    await page.goto(stage.origin);
    if (viewport.width < 600) await page.getByRole('button', { name: 'Open workspace navigation' }).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const tiles = page.locator('.settings-card');
    await page.waitForURL('**/#settings');
    await tiles.first().waitFor().catch(async error => {
      const settings = await page.locator('main').innerText();
      throw new Error(applicationId + ' Settings failed to render: ' + settings.slice(0, 1200) + '\n' + errors.join('\n'), { cause: error });
    });
    assert.equal(await tiles.count(), 12);
    await page.waitForFunction(id => document.documentElement.dataset.engineeringApplication === id, applicationId);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (output) await page.screenshot({ path: join(output, applicationId + '-settings.png'), fullPage: true });
    await tiles.filter({ hasText: 'General' }).click();
    const density = page.getByLabel('Panel density');
    await density.waitFor();
    assert.equal(await density.inputValue(), 'comfortable');
    await density.selectOption('compact');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.getByText('Settings saved.', { exact: true }).waitFor();
    assert.equal((await stage.run('/api/settings')).body.preferences.values.density, 'compact');
    await page.reload();
    await density.waitFor();
    assert.equal(await density.inputValue(), 'compact');
    if (output) await page.screenshot({ path: join(output, applicationId + '-settings-general.png'), fullPage: true });
    await page.getByRole('link', { name: 'Back to all settings' }).click();
    await tiles.filter({ hasText: 'Repository onboarding' }).click();
    await page.getByRole('heading', { name: 'Repository onboarding', exact: true }).first().waitFor();
    assert.deepEqual(errors, []);
    await page.close();
  }
});
