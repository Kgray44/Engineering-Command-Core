import assert from 'node:assert/strict';
import { mkdir,readdir,readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { observedCheckout,prepareFailingRepair,startExecutionFixture,testedRun } from './execution-intelligence-fixture.mjs';

async function builtAssets() {
  const dist=new URL('../dist/',import.meta.url);
  const assets={'/':{type:'text/html',content:await readFile(new URL('index.html',dist),'utf8')}};
  for (const file of await readdir(new URL('assets/',dist))) {
    assets['/assets/'+file]={type:file.endsWith('.css')?'text/css':'text/javascript',content:await readFile(new URL('assets/'+file,dist),'utf8')};
  }
  return assets;
}

test('owner can analyze an exact failed run, recover from AI outage, and read Task evidence in the live ECC browser',async t=>{
  const {stage,state,taskId}=await startExecutionFixture(t,{assets:await builtAssets(),running:true});
  const browser=await chromium.launch({headless:true,executablePath:process.env.OBSERVATORY_BROWSER_EXECUTABLE});
  t.after(()=>browser.close());
  const capture=process.env.OBSERVATORY_EXECUTION_CAPTURE_DIR;
  if (capture) await mkdir(capture,{recursive:true});
  for (const viewport of [{width:1280,height:900},{width:390,height:844}]) {
    const page=await browser.newPage({viewport,reducedMotion:'reduce',extraHTTPHeaders:{authorization:'Bearer '+stage.proof}});
    page.setDefaultTimeout(12000);
    const calls=state.calls;
    try {
      await page.goto(stage.origin+'/#ci-runs/'+testedRun.run_id);
      const analysis=page.getByRole('button',{name:'Analyze failure',exact:true});
      await page.getByRole('button',{name:'Investigate run',exact:true}).press('Enter');
      await page.waitForFunction(()=>document.activeElement?.textContent==='Analyze this run');
      await analysis.waitFor();
      assert.equal(state.calls,calls,'Opening the existing run does not trigger inference');
      await analysis.press('Enter');
      const results=page.getByLabel('CI analysis results');
      await results.getByText('Fixture evidence interpretation',{exact:true}).waitFor();
      await results.getByText(observedCheckout,{exact:true}).waitFor();
      assert.equal(await results.getByText('test-sentinel',{exact:false}).count(),0);
      assert.ok((await results.getByRole('link',{name:'GitHub run 55, attempt 2'}).getAttribute('href')).endsWith('/runs/55/attempts/2'));
      if (capture) await page.screenshot({path:join(capture,'ci-'+viewport.width+'.png'),fullPage:true,animations:'disabled'});
      const search=page.getByLabel('Question about the run logs');
      await search.fill('Where did the database initialization fail?');
      state.outage=true;
      await page.getByRole('button',{name:'Search logs',exact:true}).click();
      await results.getByText('AI analysis is temporarily unavailable.',{exact:true}).waitFor();
      await results.getByText(/database initialization failed: connection refused/).waitFor();
      if (capture) await page.screenshot({path:join(capture,'log-fallback-'+viewport.width+'.png'),fullPage:true,animations:'disabled'});
      state.outage=false;
      await page.goto(stage.origin+'/#tasks/'+taskId);
      const task=page.getByLabel('Task execution intelligence');
      await page.getByRole('navigation',{name:'Task sections'}).getByRole('link',{name:'Telemetry',exact:true}).press('Enter');
      await page.waitForFunction(()=>document.activeElement?.textContent==='Telemetry');
      await task.getByRole('button',{name:'Read execution evidence',exact:true}).click();
      await task.getByText('No candidate has been submitted for independent verification.',{exact:true}).waitFor();
      await task.getByText(/Last pulse/).waitFor();
      await task.getByText('Observed execution milestones',{exact:true}).click();
      const source=task.getByRole('link',{name:/^Open timeline record for /}).last();
      const eventId=decodeURIComponent((await source.getAttribute('href')).split('?event=')[1]).slice('audit:'.length);
      await source.click();
      await page.waitForURL(/event=audit%3A/);
      await page.waitForFunction(()=>document.activeElement?.closest('#task-timeline-details'));
      await page.getByLabel('Selected timeline event').getByText(eventId,{exact:true}).waitFor();
      await page.goBack();
      const before=state.calls;
      await task.getByRole('button',{name:'Summarize progress',exact:true}).click();
      await task.getByText('Fixture evidence interpretation',{exact:true}).waitFor();
      assert.equal(state.calls,before+(viewport.width===1280?1:0));
      if (viewport.width===390) await task.getByText('Reused analysis for the same evidence.',{exact:true}).waitFor();
      await task.getByLabel('Question about Task execution logs').fill('When did the worker claim this Task?');
      await task.getByRole('button',{name:'Search Task logs',exact:true}).click();
      const logs=task.getByLabel('Task trace search results');
      await logs.getByRole('link',{name:/Open matching record/}).first().waitFor();
      await logs.getByText('Raw executor output is unavailable in this projection',{exact:true}).waitFor();
      if (capture) {
        await page.screenshot({path:join(capture,'task-'+viewport.width+'.png'),fullPage:true,animations:'disabled'});
        await page.locator('#task-execution-intelligence').screenshot({path:join(capture,'task-panel-'+viewport.width+'.png'),animations:'disabled'});
      }
    } finally {
      state.outage=false;
      await page.close();
    }
  }
});

test('the existing Task screen keeps original Verifier findings visible with candidate repair advice',async t=>{
  const fixture=await startExecutionFixture(t,{assets:await builtAssets(),running:true});
  const {stage,taskId}=fixture;
  const {review,criterion}=await prepareFailingRepair(fixture);
  const browser=await chromium.launch({headless:true,executablePath:process.env.OBSERVATORY_BROWSER_EXECUTABLE});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1280,height:900},reducedMotion:'reduce',extraHTTPHeaders:{authorization:'Bearer '+stage.proof}});
  t.after(()=>page.close());
  await page.goto(stage.origin+'/#tasks/'+taskId+'?section=telemetry');
  const task=page.getByLabel('Task execution intelligence');
  await task.getByRole('button',{name:'Read execution evidence'}).click();
  await task.getByText(criterion+' · failed',{exact:true}).waitFor();
  await task.getByText('Database bootstrap did not open the fixture.',{exact:true}).waitFor();
  await task.getByRole('button',{name:'Analyze repair findings',exact:true}).click();
  await task.getByText('Fixture evidence interpretation',{exact:true}).waitFor();
  await task.getByText(/Verifier’s proposed repair/).waitFor();
  assert.equal(await task.getByRole('link',{name:'Original findings'}).getAttribute('href'),'#verifier/run/'+review.id);
});
