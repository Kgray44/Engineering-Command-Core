import { githubReader, isRevision, RATE_REASON } from './github.mjs';

export async function readPublicCheckEvidence(fetcher, repository, number, head) {
  const reply = (status, body) => ({ status, body });
  if (!Number.isSafeInteger(number) || number < 1 || !isRevision(head)) {
    return reply(400, { error: 'Invalid pull request or head revision.' });
  }

  const read = (url, init) => fetcher(url, { ...init, cache: 'no-store' });
  const reader = githubReader(read, AbortSignal.timeout(10_000), null, Date.now, null, 0, repository);
  const readPull = async () => {
    const { data } = await reader.get('/pulls/' + number);
    return data?.number === number && data.base?.repo?.full_name === repository &&
      Number.isSafeInteger(data.base.repo.id) && data.base.repo.id > 0 &&
      data.base.ref === 'main' && isRevision(data.head?.sha) ? data : null;
  };
  try {
    const pull = await readPull();
    if (!pull) return reply(404, { error: 'Pull request is outside the application repository or target branch.' });
    if (pull.head.sha !== head) return reply(409, { error: 'Pull request head changed.', observed_head: pull.head.sha });

    const { data, hasNext } = await reader.get('/commits/' + head + '/check-runs?filter=latest&per_page=100');
    if (hasNext || !Array.isArray(data?.check_runs) || data.total_count !== data.check_runs.length ||
        data.check_runs.some(check => check?.head_sha !== head)) {
      return reply(409, { error: 'GitHub did not return a complete exact-head check set.' });
    }
    const confirmed = await readPull();
    if (!confirmed || confirmed.base.repo.id !== pull.base.repo.id || confirmed.head.sha !== head) {
      return reply(409, { error: 'Pull request identity or head changed while reading checks.' });
    }

    return reply(200, {
      repository, pr_number: number, head_sha: head, observed_at: new Date().toISOString(),
      source: 'github_public_check_runs',
      merge_policy_verified: false,
      checks: data.check_runs.map(check => ({
        id: check.id, name: check.name, status: check.status, conclusion: check.conclusion,
        app_id: check.app?.id ?? null,
      })),
    });
  } catch (error) {
    if (error.status === 404) return reply(404, { error: 'Public GitHub evidence is unavailable for this pull request.' });
    if (error.message === RATE_REASON) return reply(429, { error: 'GitHub is throttling public evidence requests.' });
    return reply(502, { error: 'GitHub public evidence is unavailable.' });
  }
}
