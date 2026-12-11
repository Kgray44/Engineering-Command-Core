import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {chromium} from 'playwright';

test('delivery preferences default on and persist independently on the Merge page',{timeout:30_000},async t=>{
  const types={js:'text/javascript',css:'text/css',html:'text/html'};
  const server=createServer(async(req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname;
    const file=path==='/'?'index.html':path.slice(1);
    if(!/^[a-zA-Z0-9_/.-]+$/.test(file)||file.includes('..')) return res.writeHead(404).end();
    try {
      const body=await readFile(new URL('./dist/'+file,import.meta.url));
      res.writeHead(200,{'content-type':types[file.split('.').at(-1)]??'application/octet-stream'}).end(body);
    } catch {res.writeHead(404).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const browser=await chromium.launch({headless:true,...(process.env.OBSERVATORY_BROWSER_EXECUTABLE?
    {executablePath:process.env.OBSERVATORY_BROWSER_EXECUTABLE}:{})});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844}});
  let settings={auto_ci:true,auto_pr:true,auto_merge:true};
  let version=0;
  await page.route('**/api/integrations/v1**',route=>{
    const request=route.request();
    if(request.method()==='POST'){
      const body=request.postDataJSON();
      assert.equal(body.op,'save_delivery_policy');
      assert.equal(body.expected_version,version);
      settings=body.settings;
      version++;
    } else if(!new URL(request.url()).searchParams.has('delivery_policy')) return route.fulfill({json:{access:{},runs:[]}});
    return route.fulfill({json:{settings,version,capabilities:{ci:false,pr:false,merge:false}}});
  });
  await page.goto('http://127.0.0.1:'+server.address().port+'/#merge');
  const ci=page.getByRole('switch',{name:'Run CI automatically'});
  const pr=page.getByRole('switch',{name:'Open pull requests automatically'});
  const merge=page.getByRole('switch',{name:'Merge to main automatically'});
  await page.getByText('Repository authority is not configured.',{exact:false}).first().waitFor();
  assert.equal(await ci.isChecked(),true);
  assert.equal(await pr.isChecked(),true);
  assert.equal(await merge.isChecked(),true);
  const completion=page.getByRole('switch',{name:'Check completion before opening a PR'});
  assert.equal(await completion.isChecked(),false);
  await completion.check();
  await merge.uncheck();
  await page.getByRole('button',{name:'Save delivery settings'}).click();
  await page.getByText('Delivery settings saved.').waitFor();
  await page.reload();
  await page.getByText('Repository authority is not configured.',{exact:false}).first().waitFor();
  assert.equal(await ci.isChecked(),true);
  assert.equal(await pr.isChecked(),true);
  assert.equal(await merge.isChecked(),false);
  assert.equal(await completion.isChecked(),true);
  assert.equal(version,1);
});
