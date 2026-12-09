import assert from 'node:assert/strict';
import test from 'node:test';
import { readPublicCheckEvidence } from './public-check-evidence.mjs';
import { createWorker } from './worker.mjs';

const repository = 'Kgray44/treasurehuntSoT';
const head = 'a'.repeat(40);
const oldHead = 'b'.repeat(40);
const pull = {
  number: 899,
  base: { repo: { id: 101, full_name: repository }, ref: 'main' },
  head: { sha: head },
};
const check = { id: 123, name: 'verification', status: 'completed', conclusion: 'success', head_sha: head, app: { id: 15368 } };

function fixture({ current = pull, confirmed = current, checks = [check], count = checks.length, headers = {} } = {}) {
  const paths = [];
  let reads = 0;
  const fetcher = async (url, init) => {
    const path = new URL(url).pathname;
    paths.push(path);
    assert.ok(path.startsWith('/repos/' + repository + '/'));
    assert.equal(init.method, undefined);
    assert.equal(init.headers.Authorization, undefined);
    if (path.endsWith('/pulls/899')) return Response.json(reads++ ? confirmed : current);
    assert.ok(path.endsWith('/commits/' + head + '/check-runs'));
    return Response.json({ check_runs: checks, total_count: count }, { headers });
  };
  return { fetcher, paths };
}

test('returns public exact-head check results without certifying merge policy', async () => {
  const { fetcher, paths } = fixture();
  const result = await readPublicCheckEvidence(fetcher, repository, 899, head);
  assert.equal(result.status, 200);
  assert.equal(result.body.repository, repository);
  assert.equal(result.body.head_sha, head);
  assert.equal(result.body.merge_policy_verified, false);
  assert.deepEqual(result.body.checks, [{
    id: 123, name: 'verification', status: 'completed', conclusion: 'success', app_id: 15368,
  }]);
  assert.equal(paths.length, 3);
});

test('rejects a peer repository and a stale requested head before reading its checks', async () => {
  const peer = { ...pull, base: { ...pull.base, repo: { id: 102, full_name: 'Kgray44/Aetherwake' } } };
  const wrongApp = fixture({ current: peer });
  assert.equal((await readPublicCheckEvidence(wrongApp.fetcher, repository, 899, head)).status, 404);
  assert.equal(wrongApp.paths.length, 1);
  const stale = fixture();
  assert.equal((await readPublicCheckEvidence(stale.fetcher, repository, 899, oldHead)).status, 409);
  assert.equal(stale.paths.length, 1);
});

test('rejects wrong-head, incomplete, and changed-during-read evidence', async () => {
  const changed = { ...pull, head: { sha: oldHead } };
  for (const data of [
    { checks: [{ ...check, head_sha: oldHead }] },
    { count: 2 },
    { headers: { link: '<https://api.github.com/next>; rel="next"' } },
    { confirmed: changed },
  ]) {
    const { fetcher } = fixture(data);
    assert.equal((await readPublicCheckEvidence(fetcher, repository, 899, head)).status, 409);
  }
});

test('the application Worker authorizes the owner and refuses repository overrides', async () => {
  const { fetcher, paths } = fixture();
  const worker = createWorker({ fetcher, application: { repository } });
  const env = { DB: {}, OBSERVATORY_TASK_ENGINE_OWNER_ID: 'owner' };
  const url = 'https://stage.example/api/integrations/v1?check_evidence=public&pr_number=899&head_sha=' + head;
  const request = (id, suffix = '') => worker.fetch(new Request(url + suffix, {
    headers: id ? { 'oai-authenticated-user-id': id } : {},
  }), env);
  assert.equal((await request(null)).status, 401);
  assert.equal((await request('peer')).status, 403);
  assert.equal((await request('owner', '&repository=Kgray44/Aetherwake')).status, 400);
  assert.equal(paths.length, 0);
  const accepted = await request('owner');
  assert.equal(accepted.status, 200);
  assert.equal(accepted.headers.get('cache-control'), 'private, no-store');
  assert.equal((await accepted.json()).repository, repository);
});
