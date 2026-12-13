import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test('The shared galleries select and reload exact icons on both rendered cards', {timeout:35_000}, async t=>{
  const glyph = String.fromCodePoint(0x1f9ed);
  const workspaceGlyph = String.fromCodePoint(0x1fab8);
  const {outputFiles}=await build({
    stdin:{contents:`
      import {createRoot} from 'react-dom/client';
      import {CategoryIconPicker,ProjectColorPicker,WorkspaceIconPicker,WorkspaceIcon} from './category-icon-picker.jsx';
      import {projectColorStyle} from './workspace-icon-manifest.mjs';
      const current=Object.fromEntries(new URLSearchParams(location.search));
      const workspaceIcons=[{type:'category',name:'Botany',icon:String.fromCodePoint(0x1fab8)}];
      function renderCard(kind) {
        return <div aria-label={kind+' card'} style={kind==='project'?projectColorStyle(current.color):undefined}><WorkspaceIcon id={current[kind]} type={kind}/></div>;
      }
      function save(event,kind) {
        event.preventDefault();
        const data=new FormData(event.currentTarget), next={...current};
        if(data.has('icon')) next[kind]=data.get('icon');
        if(data.has('color')) next.color=data.get('color');
        location.search=new URLSearchParams(next).toString();
      }
      createRoot(document.getElementById('root')).render(<>
        {renderCard('project')}{renderCard('category')}
        <form onSubmit={event=>save(event,'project')}><WorkspaceIconPicker type="project"
          defaultValue={current.project} preserve workspaceIcons={workspaceIcons}/><ProjectColorPicker defaultValue={current.color}/><button>Save project</button></form>
        <form onSubmit={event=>save(event,'category')}><CategoryIconPicker defaultValue={current.category}
          preserve workspaceIcons={workspaceIcons}/><button>Save category</button></form>
      </>);`,resolveDir:fileURLToPath(new URL('./src/',import.meta.url)),loader:'jsx'},
    jsx:'automatic',bundle:true,write:false,outfile:'fixture.js',
  });
  const assets = Object.fromEntries(outputFiles.map(file=>[basename(file.path),file.text]));
  const server=createServer((request,response)=>{
    const path=new URL(request.url,'http://localhost').pathname;
    if(path==='/') return response.writeHead(200,{'content-type':'text/html'}).end(
      '<meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/fixture.css"><main id="root"></main><script src="/fixture.js"></script>');
    const file=path.slice(1);
    if(!Object.hasOwn(assets,file)) return response.writeHead(404).end();
    response.writeHead(200,{'content-type':file.endsWith('.css')?'text/css':'text/javascript'}).end(assets[file]);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const browser=await chromium.launch({headless:true,...(process.env.OBSERVATORY_BROWSER_EXECUTABLE ?
    {executablePath:process.env.OBSERVATORY_BROWSER_EXECUTABLE}:{})});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:820},reducedMotion:'reduce'});
  page.on('pageerror',error=>console.error('Browser exception:',error));
  page.setDefaultTimeout(5000);
  const base='http://127.0.0.1:'+server.address().port+'/?';
  await page.goto(base+new URLSearchParams({project:'git-branch',category:'git-branch'}));
  const pg=page.getByRole('group',{name:'Project icon',exact:true});
  const cg=page.getByRole('group',{name:'Category icon',exact:true});
  const projectCard=page.locator('[aria-label="project card"]');
  const categoryCard=page.locator('[aria-label="category card"]');
  await pg.getByRole('button',{name:'Project git branch',pressed:true,exact:true}).waitFor();
  assert.equal(await projectCard.locator('svg').count(),1);
  assert.equal(await categoryCard.textContent(),'git-branch'); // An old literal is not reinterpreted.
  assert.equal(await pg.locator('input[name=icon]').isDisabled(),true);
  for(const group of [pg,cg]) {
    assert.equal(await group.getByRole('button',{name:/^Project /}).count(),13);
    assert.equal(await group.getByRole('button',{name:'Icon used by Botany'}).count(),1);
  }
  assert.deepEqual(await pg.getByRole('button').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('aria-label'))),
    await cg.getByRole('button').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('aria-label'))));

  const search = pg.getByRole('searchbox');
  await search.fill('compass');
  await search.press('ArrowDown');
  await page.keyboard.press('Space');
  await pg.getByRole('button',{name:'Compass',pressed:true,exact:true}).waitFor();
  await page.getByRole('button',{name:'Save project'}).click();
  await projectCard.getByText(glyph,{exact:true}).waitFor();
  await pg.getByRole('button',{name:'Compass',pressed:true,exact:true}).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('project'),'category-glyph:'+glyph);
  await cg.getByRole('searchbox').fill('git branch');
  await cg.getByRole('button',{name:'Project git branch',exact:true}).click();
  await page.getByRole('button',{name:'Save category'}).click();
  await categoryCard.locator('svg').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('category'),'legacy-project-icon:git-branch');
  await cg.getByRole('button',{name:'Project git branch',pressed:true,exact:true}).waitFor();
  assert.equal(await pg.getByRole('button',{name:'Icon used by Botany'}).textContent(),workspaceGlyph);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);

  await page.goto(base+new URLSearchParams({project:'monitor',category:'monitor',color:'#AB12CD'}));
  for(const gallery of [pg,cg]) await gallery.getByRole('button',{name:'Monitor line icon',pressed:true,exact:true}).waitFor();
  assert.equal(await projectCard.locator('svg').count(),1);
  assert.equal(await categoryCard.locator('svg').count(),1);
  assert.equal(await projectCard.evaluate(el=>el.style.getPropertyValue('--project-color')),'#AB12CD');
  assert.equal(await categoryCard.evaluate(el=>el.style.getPropertyValue('--project-color')),'');
  await page.getByLabel('Project color',{exact:true}).fill('#e07644');
  await page.getByRole('button',{name:'Save project'}).click();
  await pg.getByRole('button',{name:'Monitor line icon',pressed:true,exact:true}).waitFor();
  assert.equal(await projectCard.evaluate(el=>el.style.getPropertyValue('--project-color')),'#e07644');
  await page.getByRole('button',{name:'Use default color',exact:true}).click();
  await page.getByRole('button',{name:'Save project'}).click();
  await pg.getByRole('button',{name:'Monitor line icon',pressed:true,exact:true}).waitFor();
  assert.equal(await projectCard.evaluate(el=>el.style.getPropertyValue('--project-color')),'');
});
