import assert from 'node:assert/strict';
import {mkdtemp,readdir,readFile,rmdir,unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {chromium} from 'playwright';
import {applyMigrations,openPartition} from './sites/sqlite-runtime.mjs';
import {startStage} from './sites/staging-fixture.mjs';

test('delivery preferences default on and persist independently on the Merge page',{timeout:30_000},async t=>{
  const dist=new URL('./dist/',import.meta.url);
  const assets={'/':{type:'text/html',content:await readFile(new URL('index.html',dist),'utf8')}};
  for(const file of await readdir(new URL('assets/',dist))) {
    assets['/assets/'+file]={type:file.endsWith('.css')?'text/css':'text/javascript',
      content:await readFile(new URL('assets/'+file,dist),'utf8')};
  }
  const directory=await mkdtemp(join(tmpdir(),'ecc-delivery-'));
  const path=join(directory,'staging.sqlite');
  let activePartition;
  let stage;
  t.after(async()=>{
    await stage?.close();
    activePartition?.sqlite.close();
    await unlink(path);
    await rmdir(directory);
  });
  activePartition=openPartition(path);
  applyMigrations(activePartition.sqlite);
  activePartition.sqlite.prepare('INSERT INTO application_partition VALUES (1, ?, ?, ?)')
    .run('aetherwake','synthetic/observatory','engineering');
  stage=await startStage(activePartition,{assets});
  const browser=await chromium.launch({headless:true,...(process.env.OBSERVATORY_BROWSER_EXECUTABLE?
    {executablePath:process.env.OBSERVATORY_BROWSER_EXECUTABLE}:{})});
  t.after(()=>browser.close());
  const composer=await browser.newPage({viewport:{width:390,height:844},
    extraHTTPHeaders:{authorization:'Bearer '+stage.proof}});
  const capture=process.env.ECC_DELIVERY_CAPTURE_DIR;
  async function openComposer() {
    await composer.goto(stage.origin);
    await composer.getByRole('button',{name:'New task',exact:true}).last().click();
  }
  await openComposer();
  const preview=composer.getByRole('region',{name:'Delivery defaults'});
  await preview.getByText('Inherits repository defaults.',{exact:false}).waitFor();
  assert.equal(await preview.getByText('On · unavailable',{exact:true}).count(),3);
  await preview.getByText('Automatic delivery is not configured for this repository.',{exact:false}).waitFor();
  const title=composer.getByLabel('Task title');
  await title.fill('Preserve the active Task draft');
  if(capture) await preview.screenshot({path:join(capture,'composer-defaults-mobile.png'),animations:'disabled'});
  const [page]=await Promise.all([composer.waitForEvent('popup'),
    preview.getByRole('link',{name:'Delivery settings (opens in a new tab)'}).click()]);
  const ci=page.getByRole('switch',{name:'Run CI automatically'});
  const pr=page.getByRole('switch',{name:'Open pull requests automatically'});
  const merge=page.getByRole('switch',{name:'Merge to main automatically'});
  await page.getByText('Repository authority is not configured.',{exact:false}).first().waitFor();
  assert.equal(await ci.isChecked(),true);
  assert.equal(await pr.isChecked(),true);
  assert.equal(await merge.isChecked(),true);
  const completion=page.getByRole('switch',{name:'Check completion before opening a PR'});
  assert.equal(await completion.isChecked(),false);
  const automaticLimit=page.getByRole('spinbutton',{name:'Simultaneous deliveries'});
  assert.equal(await automaticLimit.inputValue(),'10');
  assert.ok((await automaticLimit.boundingBox()).width>=64);
  await automaticLimit.fill('11');
  assert.equal(await page.getByRole('button',{name:'Save delivery settings'}).isEnabled(),false);
  await automaticLimit.fill('6');
  await completion.check();
  await merge.uncheck();
  await page.getByRole('button',{name:'Save delivery settings'}).click();
  await page.getByText('Delivery settings saved.').waitFor();
  await preview.getByText('Inherits saved repository settings.',{exact:false}).waitFor();
  await preview.getByText('6',{exact:true}).waitFor();
  assert.equal(await title.inputValue(),'Preserve the active Task draft');
  if(capture) await page.locator('form.delivery-settings').screenshot({path:join(capture,'settings-saved-mobile.png'),animations:'disabled'});
  await stage.close();
  stage=null;
  activePartition.sqlite.close();
  activePartition=openPartition(path);
  stage=await startStage(activePartition,{assets,publishToken:'github_pat_'+'p'.repeat(32)});
  await page.goto(stage.origin+'/#merge?view=settings');
  await page.getByText('Repository authority is not configured.',{exact:false}).first().waitFor();
  assert.equal(await ci.isChecked(),true);
  assert.equal(await pr.isChecked(),true);
  assert.equal(await merge.isChecked(),false);
  assert.equal(await completion.isChecked(),true);
  assert.equal(await automaticLimit.inputValue(),'6');
  const persisted=await stage.run('/api/integrations/v1?delivery_policy');
  const {readiness,...savedPolicy}=persisted.body;
  assert.deepEqual({status:persisted.status,body:savedPolicy},{status:200,body:{version:1,
    settings:{auto_ci:true,auto_pr:true,auto_merge:false,pre_pr_completion_check:true,automatic_delivery_limit:6},
    capabilities:{ci:false,pr:true,merge:false}}});
  assert.deepEqual(readiness,{scope:'repository',state:'held',reason:'automatic_delivery_unconfigured'});
  await page.getByText('Automatic delivery is not configured for this repository.',{exact:false}).waitFor();
  await composer.setViewportSize({width:1280,height:900});
  await openComposer();
  await preview.getByText('Eligible Tasks with an active publication grant get a focused completion check before their pull request.',{exact:false}).waitFor();
  assert.equal(await preview.getByText('On',{exact:true}).count(),2);
  assert.equal(await preview.getByText('Off',{exact:true}).count(),1);
  if(capture) await preview.screenshot({path:join(capture,'composer-completion-desktop.png'),animations:'disabled'});
});
