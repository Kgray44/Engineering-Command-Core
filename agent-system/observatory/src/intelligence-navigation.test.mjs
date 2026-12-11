import test from 'node:test';
import assert from 'node:assert/strict';
import { intelligenceActions } from './intelligence-navigation.mjs';

test('project detail opens its existing insights while the library offers an application question', () => {
  const detail=intelligenceActions({page:'projects',projectId:'scoped-project'});
  assert.deepEqual(detail.map(({label,target})=>[label,target]), [
    ['Explain project state','intelligence-project-explain'],
    ['Suggest next actions','intelligence-project-next'],
  ]);
  const library=intelligenceActions({page:'projects'});
  assert.equal(library[0].label,'Ask about Projects');
  assert.equal(library[0].target,undefined);
});

test('exact-context shortcuts preserve the current PR or CI run', () => {
  const pull=intelligenceActions({page:'github-detail',githubKind:'pulls',githubId:73});
  const run=intelligenceActions({page:'github-detail',githubKind:'runs',githubId:81});
  assert.equal(pull[0].question,'What changed in PR #73?');
  assert.equal(run[0].question,'What happened in CI run 81?');
  assert.equal(run[0].target,'ci-execution-intelligence');
});

test('settings link follows the installed shell and demo hides scoped actions', () => {
  assert.equal(intelligenceActions({page:'settings',settingsHref:'#settings/intelligence'})[0].href,'#settings/intelligence');
  assert.equal(intelligenceActions({page:'intelligence'})[0].target,'intelligence-usage');
  assert.deepEqual(intelligenceActions({page:'detail',demo:true}),[]);
  assert.equal(intelligenceActions({page:'memory',lessonId:'lesson'})[0].fallbackTarget,'intelligence-memory-detail');
  assert.equal(intelligenceActions({page:'verifier-run'})[0].activate,'intelligence-verifier-overview');
});
