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
    assert.equal(await tiles.count(), 7);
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
    assert.equal(await page.locator('.ecc-shell').getAttribute('data-density'),'compact');
    if(applicationId==='aetherwake'){
      await page.clock.install();
      const refresh=page.getByLabel('Background refresh');
      const save=()=>page.getByRole('button',{name:'Save changes'}).click();
      await refresh.selectOption('0');
      await save();
      await page.getByText('Settings saved.',{exact:true}).waitFor();
      const backgroundRequests=[];
      const watch=request=>{if(new URL(request.url()).pathname==='/api/overview')backgroundRequests.push(request.url());};
      page.on('request',watch);
      await page.clock.fastForward(35_000);
      assert.equal(backgroundRequests.length,0,'Off disables periodic workspace refresh');
      await refresh.selectOption('15');
      await save();
      await page.getByText('Settings saved.',{exact:true}).waitFor();
      assert.equal((await stage.run('/api/settings')).body.preferences.values.background_refresh_seconds,'15');
      await Promise.all([page.waitForRequest(request=>new URL(request.url()).pathname==='/api/overview'),
        page.clock.fastForward(16_000)]);
      assert.equal(backgroundRequests.length,1,'the saved interval drives the actual refresh request');
      page.off('request',watch);
    }
    if (output) await page.screenshot({ path: join(output, applicationId + '-settings-general.png'), fullPage: true });
    await page.getByRole('link', { name: 'Back to all settings' }).click();
    for(const label of ['GitHub', 'Connections', 'Repository onboarding', 'Security', 'Data & Backup'])
      assert.equal(await tiles.filter({has:page.getByRole('heading',{name:label,exact:true})}).count(),0);
    await tiles.filter({hasText:'Codex & Workers'}).click();
    const localLimit=page.getByLabel('Execution slots');
    assert.equal(await localLimit.inputValue(),'4');
    await localLimit.selectOption('5');
    await page.getByRole('button',{name:'Save changes'}).click();
    await page.getByText('Settings saved.', {exact:true}).waitFor();
    await page.reload();
    assert.equal(await localLimit.inputValue(),'5');
    await page.goto(stage.origin+'/#settings/scheduling');
    assert.equal(await page.getByLabel('Time limit per attempt for new tasks').inputValue(),'30');
    await page.goto(stage.origin+'/#settings/integration');
    await page.getByRole('switch',{name:'Open pull requests automatically'}).waitFor();
    await page.getByLabel('Default pull request sort').selectOption('newest');
    await page.getByRole('button',{name:'Save changes'}).click();
    await page.getByText('Settings saved.',{exact:true}).waitFor();
    await page.goto(stage.origin+'/#settings/notifications');
    await page.getByLabel('Failure alerts').waitFor();
    await page.goto(stage.origin+'/#settings/projects');
    await page.getByLabel('Project layout').waitFor();
    await page.goto(stage.origin+'/#settings/intelligence');
    await page.getByRole('button',{name:'Save Intelligence settings'}).waitFor();
    await page.goto(stage.origin+'/#settings/onboarding');
    await page.waitForURL('**/#system/onboarding');
    await page.getByRole('heading', { name: 'Repository onboarding', exact: true }).first().waitFor();
    assert.deepEqual(errors, []);
    await page.close();
  }
});
