import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { applyMigrations, openPartition } from './sites/sqlite-runtime.mjs';
import { startStage } from './sites/staging-fixture.mjs';

test('workspace navigation preserves authorized context across search, history and live observations', { timeout: 45_000 }, async t => {
  const partition = openPartition(':memory:');
  t.after(() => partition.sqlite.close());
  applyMigrations(partition.sqlite);
  partition.sqlite.prepare('INSERT INTO application_partition VALUES (1, ?, ?, ?)').run('aetherwake', 'synthetic/observatory', 'engineering');
  const dist = new URL('./dist/', import.meta.url);
  const assets = { '/': { type:'text/html', content:await readFile(new URL('index.html',dist),'utf8') } };
  for (const file of await readdir(new URL('assets/',dist))) {
    assets['/assets/' + file] = { type:file.endsWith('.css')?'text/css':'text/javascript',
      content:await readFile(new URL('assets/'+file,dist),'utf8') };
  }
  const stage = await startStage(partition,{assets});
  t.after(()=>stage.close());
  const browser = await chromium.launch({ headless:true, executablePath:process.env.OBSERVATORY_BROWSER_EXECUTABLE });
  t.after(()=>browser.close());
  const projectId = randomUUID();
  const project = await stage.run('/api/projects', {
    op:'create',id:projectId,fields:{ name:'Receipt custody',objective:'Trace application receipts to their source.' },
  });
  assert.equal(project.status,201,JSON.stringify(project.body));
  const registered = await stage.run('/api/projects',{
    op:'register_task',id:projectId,operation_id:randomUUID(),
    fields:{title:'Read exact browser receipt',objective:'Keep focus stable on refresh.',primary:'backend',
      profile_id:'visual-gpu',criteria:['Opening a record retains useful navigation state.']},
  });
  assert.equal(registered.status,201,JSON.stringify(registered.body));
  const taskId = registered.body.task.id;
  const page = await browser.newPage({ viewport:{width:1440,height:960},reducedMotion:'reduce',
    extraHTTPHeaders:{authorization:'Bearer '+stage.proof} });
  const errors = [];
  page.on('pageerror',error=>errors.push(error.message));

  await page.goto(stage.origin+'/#tasks');
  await page.getByRole('link',{name:/Read exact browser receipt/}).first().waitFor();
  const taskSearch = page.getByRole('searchbox',{name:'Search',exact:true});
  await taskSearch.fill('browser receipt');
  await page.getByRole('button',{name:'Search workspace'}).click();
  const palette = page.getByRole('dialog',{name:'Search Engineering Command Core'});
  await palette.waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('button',{name:'Search workspace'}).evaluate(node=>document.activeElement===node),true);
  await page.keyboard.press('Control+k');
  const search = palette.getByRole('combobox');
  await search.fill(taskId);
  await page.getByRole('option',{name:/Read exact browser receipt/}).waitFor();
  await search.press('Enter');
  await page.waitForURL(url=>url.hash==='#tasks/'+taskId);
  await page.getByRole('navigation',{name:'Breadcrumb'}).getByRole('link',{name:'Receipt custody'}).waitFor();
  await page.goBack();
  await taskSearch.waitFor();
  await page.waitForFunction(()=>document.activeElement===document.querySelector('main h1'));
  assert.equal(await taskSearch.inputValue(),'browser receipt');
  await taskSearch.focus();
  const nextFeed = page.waitForResponse(response=>new URL(response.url()).pathname==='/api/overview');
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  assert.equal((await nextFeed).status(),200);
  assert.equal(await taskSearch.evaluate(node=>document.activeElement===node),true);
  assert.equal(await page.getByRole('link',{name:/Read exact browser receipt/}).count(),1);

  await page.getByRole('button',{name:'Collapse sidebar'}).click();
  await page.goto(stage.origin+'/#settings/general');
  const hydrated = page.waitForResponse(response=>new URL(response.url()).pathname==='/api/settings' && response.request().method()==='GET');
  await page.reload();
  assert.equal((await hydrated).status(),200);
  await page.getByLabel('Panel density').waitFor();
  const rail = page.getByRole('button',{name:'Expand sidebar',exact:true});
  assert.equal(await rail.count(),1,'The explicit rail choice survives Settings hydration');
  const sidebar = page.getByRole('combobox',{name:/^Sidebar\b/});
  assert.equal(await sidebar.inputValue(),'compact');
  // Refreshing or saving unrelated settings must not take over the browser rail.
  await page.getByLabel('Panel density').selectOption('compact');
  await page.getByRole('button',{name:'Save changes'}).click();
  await page.getByText('Settings saved.',{exact:true}).waitFor();
  assert.equal(await rail.count(),1);
  await page.getByRole('button',{name:'Refresh settings'}).click();
  await page.getByText('Settings refreshed.',{exact:true}).waitFor();
  assert.equal(await rail.count(),1);
  // A successful explicit Settings change is authoritative on this browser too.
  await sidebar.selectOption('expanded');
  await page.getByRole('button',{name:'Save changes'}).click();
  await page.getByText('Settings saved.',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Collapse sidebar',exact:true}).waitFor();
  await page.reload();
  await sidebar.waitFor();
  assert.equal(await sidebar.inputValue(),'expanded');
  assert.equal(await page.getByRole('button',{name:'Collapse sidebar',exact:true}).count(),1);
  await sidebar.selectOption('compact');
  await page.getByRole('button',{name:'Save changes'}).click();
  await page.getByText('Settings saved.',{exact:true}).waitFor();
  assert.equal((await stage.run('/api/settings')).body.preferences.values.sidebar,'compact');
  await rail.waitFor();
  await page.getByRole('button',{name:'Restore defaults'}).click();
  await page.getByRole('button',{name:'Confirm restore'}).click();
  await page.getByText('Category defaults restored.',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Collapse sidebar',exact:true}).waitFor();
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('button',{name:'Open workspace navigation'}).click();
  await page.getByRole('navigation',{name:'Workspace navigation'}).getByRole('button',{name:'Projects',exact:true}).click();
  await page.getByRole('link',{name:/Receipt custody/}).first().waitFor();
  await page.getByRole('link',{name:/Receipt custody/}).first().click();
  await page.getByRole('heading',{name:'Receipt custody',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.getByLabel('Repository scope: synthetic/observatory').click();
  await page.getByText('Current',{exact:true}).waitFor();
  await page.getByLabel('Repository scope: synthetic/observatory').click();
  for (const width of [430,768,1024,1440,1920,2560]) {
    await page.setViewportSize({width,height:900});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'Project width '+width);
  }
  await page.setViewportSize({width:390,height:844});

  await page.getByRole('button',{name:'Demo',exact:true}).click();
  await page.getByText('Simulated data',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Search workspace'}).click();
  await search.fill(taskId);
  assert.equal(await page.getByRole('option').count(),0);
  await search.fill('Vela volumetric presence');
  await page.getByRole('option',{name:/^Task Vela volumetric presence/}).waitFor();
  assert.deepEqual(errors,[]);
});
