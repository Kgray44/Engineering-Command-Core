import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';

const build = new URL('./dist/', import.meta.url);
const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' };

test('Verifier renders immutable evidence and real blockers without exposing actions', {timeout:30_000}, async t => {
  const server = createServer(async (request, response) => {
    const path = new URL(request.url,'http://localhost').pathname;
    const filename = path === '/' ? 'index.html' : path.slice(1);
    if (filename.includes('..') || !/^[\w./-]+$/.test(filename)) { response.writeHead(404).end(); return; }
    try {
      const bytes = await readFile(fileURLToPath(new URL(filename,build)));
      response.writeHead(200, {'content-type':types[filename.match(/\.[a-z]+$/)?.[0]] ?? 'application/octet-stream'}).end(bytes);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const browser = await chromium.launch({headless:true,...(process.env.OBSERVATORY_BROWSER_EXECUTABLE ?
    {executablePath:process.env.OBSERVATORY_BROWSER_EXECUTABLE} : {})});
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:1360,height:820},reducedMotion:'reduce'});
  const origin = 'http://127.0.0.1:'+server.address().port;
  const taskId = 'task_10000000-0000-4000-8000-000000000001';
  const attemptId='attempt_10000000-0000-4000-8000-000000000002';
  const submitted=[];
  let mode = 'live';
  const requests=[];
  const record = {task_id:taskId,attempt_id:attemptId,title:'Sample transfer candidate',revision:'a'.repeat(40),tree:'b'.repeat(40),
    base_revision:'c'.repeat(40),state:'repair_required',policy_mode:'verify',repair_count:1, repair_limit:3,
    telemetry:{source:'codex_exec_json',duration_ms:2000,usage:{input_tokens:42},selection:{model:'example-verifier'}},
    updated_at:'2026-12-10T04:45:00Z',criteria:[{criterion_id:'CR-1',status:'failed',severity:'high',
      finding:'Keyboard navigation did not restore focus.',repair:'Restore focus to the caller.',
      evidence:[{type:'test',path:'out/results.json',detail:'Browser log'}]}]};
  await page.route('**/api/task-engine/v1',route=>route.fulfill({json:{
    task:{id:taskId},lifecycle:{state:'verifying'},attempts:[{id:attemptId,state:'verifying',revision:'c'.repeat(40),candidate_revision:'d'.repeat(40)}],
  }}));
  await page.route('**/api/verifier/v1', route => {
    if(route.request().method()==='POST'){
      const form=route.request().postDataJSON();submitted.push(form);
      return route.fulfill({json:{review:{id:'review',...form,state:'queued'}}});
    }
    requests.push(route.request().method());
    return mode === 'unavailable' ? route.fulfill({status:404,json:{error:'not found'}}) :
      route.fulfill({json:{access:{enabled:true},reviews:[record,{...record,task_id:'task_other',title:'Out of scope review',state:'passed'}]}});
  });
  await page.goto(origin+'/#verifier/'+taskId);
  await page.getByRole('heading',{name:'The Verifier',exact:true}).waitFor({timeout:5000});
  await page.getByText(record.revision,{exact:true}).waitFor({timeout:5000});
  await page.getByText(record.tree,{exact:true}).waitFor({timeout:5000});
  await page.getByText('Keyboard navigation did not restore focus.').waitFor({timeout:5000});
  await page.getByText('Restore focus to the caller.').waitFor({timeout:5000});
  await page.getByText('out/results.json',{exact:true}).waitFor({timeout:5000});
  await page.getByText('Browser log',{exact:true}).waitFor({timeout:5000});
  await page.getByText('Review telemetry',{exact:true}).click();
  await page.getByText('42',{exact:true}).waitFor({timeout:5000});
  assert.equal(await page.getByText('Observed verifier model',{exact:true}).count(),0);
  assert.equal(await page.getByRole('link',{name:'Inspect implementation attempt'}).getAttribute('href'),'#tasks/'+taskId+'?attempt='+attemptId);
  assert.equal(await page.getByRole('main').getByRole('button',{name:/publish|merge|approve|repair now/i}).count(),0);
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.getByRole('combobox',{name:'Filter reviews'}).selectOption('passed');
  await page.getByText('No reviews match this filter.').waitFor({timeout:5000});
  assert.equal(await page.getByText('Out of scope review',{exact:true}).count(),0);
  await page.getByRole('link',{name:'All verification reviews'}).click();
  await page.getByText('Out of scope review',{exact:true}).waitFor({timeout:5000});
  await page.goto(origin+'/#verifier/'+taskId);
  await page.getByRole('button',{name:'Queue independent review'}).click();
  await page.getByText('Review queued for this exact candidate.').waitFor({timeout:5000});
  assert.deepEqual(submitted,[{op:'enroll',task_id:taskId,attempt_id:attemptId,revision:'d'.repeat(40)}]);
  await page.getByRole('button',{name:'Review already recorded'}).waitFor({timeout:5000});
  assert.equal(await page.getByRole('button',{name:'Review already recorded'}).isEnabled(),false);
  mode='unavailable';
  await page.reload();
  await page.getByText('Verifier is not available in this application.').waitFor({timeout:5000});
  assert.equal(await page.getByText(record.revision,{exact:true}).count(),0);
  assert.ok(requests.length>=2);
  assert.ok(requests.every(method=>method==='GET'));
});
