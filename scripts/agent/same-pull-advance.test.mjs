import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { samePullAdvanceArgs } from './same-pull-advance.mjs';

const branch = 'aads/repair-pr/756d7521-f368-4c99-85f4-ac1695de52dc';
const ref = 'refs/heads/' + branch;
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
test('advance requires an immediate reviewed child and a dedicated repair head', () => {
  const prior = 'a'.repeat(40), candidate = 'b'.repeat(40);
  assert.throws(() => samePullAdvanceArgs({ branch:'main', prior, candidate, parents:[prior], remote:'origin' }));
  assert.throws(() => samePullAdvanceArgs({ branch:'aads/integration/756d7521-f368-4c99-85f4-ac1695de52dc', prior, candidate, parents:[prior], remote:'origin' }));
  assert.throws(() => samePullAdvanceArgs({ branch, prior, candidate, parents:['c'.repeat(40)], remote:'origin' }));
  assert.throws(() => samePullAdvanceArgs({ branch, prior, candidate, parents:[prior, 'c'.repeat(40)], remote:'origin' }));
});
test('a real Git server declines a stale expected head and preserves the competing revision', t => {
  const root = mkdtempSync(join(tmpdir(), 'ecc-same-pr-git-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const remote = join(root, 'remote.git');
  git(root, 'init', '--bare', remote);
  git(root, 'init', 'source');
  const source = join(root, 'source');
  git(source, 'config', 'user.name', 'ECC fixture');
  git(source, 'config', 'user.email', 'ecc-fixture@example.invalid');
  git(source, 'commit', '--allow-empty', '-m', 'red');
  const prior = git(source, 'rev-parse', 'HEAD');
  git(source, 'push', remote, prior + ':' + ref);
  git(source, 'commit', '--allow-empty', '-m', 'reviewed repair');
  const candidate = git(source, 'rev-parse', 'HEAD');
  git(source, ...samePullAdvanceArgs({ branch, prior, candidate, parents:[prior], remote }));
  assert.equal(git(remote, 'rev-parse', ref), candidate);
  git(source, 'commit', '--allow-empty', '-m', 'competing advance');
  const competing = git(source, 'rev-parse', 'HEAD');
  git(source, 'push', remote, competing + ':' + ref);
  assert.throws(() => git(source, ...samePullAdvanceArgs({ branch, prior, candidate, parents:[prior], remote })), /stale info/);
  assert.equal(git(remote, 'rev-parse', ref), competing);
});

test('refuses mismatched retained tree before invoking authorization or push', async () => {
  const { advanceReviewedPullHead } = await import('./same-pull-advance.mjs');
  const prior = 'a'.repeat(40), candidate = 'b'.repeat(40), expectedTree = 'c'.repeat(40);
  const observed = [];
  const result = await advanceReviewedPullHead({ branch, prior, candidate, expectedTree, remote:'origin',
    read: async args => {
      observed.push(args[0]);
      return candidate + ' ' + prior + ' ' + 'd'.repeat(40);
    },
    authorize: async () => { assert.fail('wrong tree must not reach authorization'); },
    publish: async () => { assert.fail('wrong tree must not reach publication'); }
  });
  assert.deepEqual(result, { status:'failed' });
  assert.deepEqual(observed, ['show']);
});

test('lost push response can only settle from exact dedicated ref readback', async () => {
  const { advanceReviewedPullHead } = await import('./same-pull-advance.mjs');
  const prior = 'a'.repeat(40), candidate = 'b'.repeat(40), expectedTree = 'c'.repeat(40);
  for (const remoteHead of [candidate, prior, 'd'.repeat(40)]) {
    const events = [];
    const result = await advanceReviewedPullHead({ branch, prior, candidate, expectedTree, remote:'origin',
      read: async args => {
        events.push(args[0]);
        if (args[0] === 'show') return [candidate, prior, expectedTree].join(' ');
        return remoteHead + '\t' + ref;
      },
      authorize: async info => { events.push('authorize'); assert.equal(info.tree, expectedTree); return true; },
      publish: async args => {
        events.push('push');
        assert.ok(args.includes('--force-with-lease=' + ref + ':' + prior));
        throw Error('response lost');
      }
    });
    assert.deepEqual(events, ['show','authorize','push','ls-remote']);
    assert.deepEqual(result, remoteHead === candidate ? {status:'submitted',tree_sha:expectedTree} : {status:'unknown'});
  }
});
