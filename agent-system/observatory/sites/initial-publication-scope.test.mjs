import assert from 'node:assert/strict';
import {test} from 'node:test';
import {initialPublicationInventory,initialPublicationPaths,initialPublicationReceipt,qualifyNativeInitialInventory} from './initial-publication-scope.mjs';

test('initial publication accepts a finite exact set of regular additions and modifications only',async()=>{
 const head='a'.repeat(40), base='b'.repeat(40);
 const add=(file,mode='100644')=>[':000000 '+mode+' '+('0'.repeat(40))+' '+head+' A',file,''].join('\0');
 const modify=(file,status='M')=>[':100644 100644 '+base+' '+head+' '+status,file,''].join('\0');
 const allow=['src/one.txt','docs/two.md'];
 assert.deepEqual(initialPublicationInventory(add(allow[0])+modify(allow[1]),allow), [...allow].sort());
 for(const rejected of [
  add('src/sibling.txt'),add(allow[0],'100755'),add(allow[0],'120000'),add(allow[0],'160000'),
  modify(allow[0],'D'),modify(allow[0],'R100')+allow[1]+'\0',modify(allow[0])+modify(allow[0]),'',
  modify(allow[0]).slice(0,-1),modify('src/One.txt'),modify('src/../two.md'),
 ])assert.equal(initialPublicationInventory(rejected,allow),null,rejected);
 for(const forbidden of ['.github/workflows/push.yml','src/workflows/ci.yml','src/package.json','src/runner/tool.js',
    'scripts/test.mjs','agent-system/worker.config','infra/build.yml','config/runner.json','src/Dockerfile'])
   assert.equal(initialPublicationPaths([forbidden]),false,forbidden);
 const task={id:'Task A',attempt_id:'Attempt 1',parent_sha:base,head_sha:head}, repository='o/r', tree='c'.repeat(40);
 const receipt=await initialPublicationReceipt({repository,task,tree,paths:[allow[0]],allowed:allow});
 assert.equal(receipt.digest,(await initialPublicationReceipt({repository,task,tree,paths:[allow[0]],allowed:[...allow].reverse()})).digest);
 for(const tuple of [{repository:'o/other',task,tree},{repository,task:{...task,attempt_id:'Attempt 2'},tree},
    {repository,task,tree:base}])
  assert.notEqual((await initialPublicationReceipt({...tuple,paths:[allow[0]],allowed:allow})).digest,receipt.digest);
});


test('native qualification yields a finite exact inventory within owner source roots',()=>{
 const sha='a'.repeat(40);
 const addition=(path,mode='100644',head=sha)=>[':000000 '+mode+' '+('0'.repeat(40))+' '+head+' A',path,''].join('\0');
 const roots=['packages/web/src/','docs/'];
 const raw=addition('packages/web/src/one.js')+addition('docs/feature.md');
 assert.deepEqual(qualifyNativeInitialInventory(raw,roots),['docs/feature.md','packages/web/src/one.js']);
 for(const path of ['packages/web/src-sibling/out.js','packages/web/src/package.json','packages/web/src/workflows/run.yml',
    'packages/web/SRC/case.js','packages/web/src/../over.js','docs/SECURITY.md','.github/workflows/ci.yml'])
   assert.equal(qualifyNativeInitialInventory(addition(path),roots),null,path);
 for(const root of ['','./','packages','packages/web/../','/packages/','packages\\','scripts/','governance/',
    '.github/','packages/web/src/workflows/'])
   assert.equal(qualifyNativeInitialInventory(raw,[root]),null,root);
 assert.equal(qualifyNativeInitialInventory(raw,['docs/','DOCS/']),null);
 assert.equal(qualifyNativeInitialInventory(raw,['docs/','docs/notes/']),null);
 assert.equal(qualifyNativeInitialInventory(Array.from({length:13},(_,i)=>addition('docs/path'+i+'.md')).join(''),roots),null);
 assert.equal(qualifyNativeInitialInventory(addition('docs/one.md','120000'),roots),null);
 assert.equal(qualifyNativeInitialInventory(addition('docs/one.md','100755'),roots),null);
 assert.equal(qualifyNativeInitialInventory(addition('docs/one.md','100644','0'.repeat(40)),roots),null);
 assert.equal(qualifyNativeInitialInventory(addition('docs/one.md')+addition('docs/One.md'),roots),null);
});