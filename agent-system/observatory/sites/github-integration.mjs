import { requiredRepairJobs } from './same-pull-ci.mjs';
import { AUTH_REASON, githubReader, isRevision, RATE_REASON, readBounded, REPO } from './github.mjs';
import { repairablePath, safeDiagnostic } from './source-repair.mjs';
import { githubStepLog } from './github-step-logs.mjs';
import {initialPublicationPaths} from './initial-publication-scope.mjs';

const positive = value => Number.isSafeInteger(value) && value > 0;
const apiVersion = '2026-03-10';
const mergeCommitReadVersion = '2022-11-28';
const passing = new Set(['success', 'neutral', 'skipped']);
const pending = new Set(['queued', 'in_progress', 'waiting', 'requested', 'pending', 'expected']);
const publicCheckPreviewRepositories = new Set(['Kgray44/Aetherwake', 'Kgray44/treasurehuntSoT']);

function blocked(reason, detail, evidence = {}) {
  return { ...evidence, state: 'blocked', reason, detail };
}

function classify(error) {
  if (error.message === RATE_REASON) return blocked('rate_limited', 'GitHub is throttling requests.');
  if (error.message === AUTH_REASON || error.status === 403 || error.status === 401) {
    return blocked('permission', 'GitHub denied access to required integration evidence.');
  }
  if (error.status === 404) return blocked('repository_or_credential', 'GitHub did not expose a required resource.');
  return blocked('transport', 'GitHub integration evidence is unavailable.');
}

const normalizedName = value => typeof value === 'string' && value.length <= 240 && value.trim() ? value : null;
const observedTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;

export function githubIntegration(fetcher, token, mergeToken, publishToken, repository = REPO) {
  const runLink = id => 'https://github.com/' + repository + '/actions/runs/' + id;
  const read = (url, init, version = apiVersion) => fetcher(url, { ...init,
    headers: { ...init.headers, 'X-GitHub-Api-Version': version } });
  async function inspect({ pr_number: number, head_sha: head, task: accepted, reviewed_source, expected_base: base,
    published_branch: publishedBranch }, preview = false) {
    const task = reviewed_source ?? accepted;
    if (!token) return blocked('repository_or_credential', 'Authenticated GitHub reads are required.');
    const signal = AbortSignal.timeout(10_000);
    const uncachedRead = (url, init) => read(url, { ...init, cache: 'no-store' });
    const reader = githubReader(preview ? uncachedRead : read, signal, token, Date.now, null, 0, repository);
    async function get(path, requireComplete = true) {
      const result = await reader.get(path);
      if (requireComplete && result.hasNext) throw new RangeError('Incomplete GitHub response');
      return result.data;
    }

    try {
      const [pr, main] = await Promise.all([get('/pulls/' + number), get('/git/ref/heads/main')]);
      if (pr?.number !== number || pr.base?.repo?.full_name !== repository || pr.base.ref !== 'main' ||
          !positive(pr.base.repo.id) || !isRevision(pr.head?.sha) ||
          main?.ref !== 'refs/heads/main' || main.object?.type !== 'commit' || !isRevision(main.object.sha)) {
        return blocked('identity', 'GitHub did not confirm the repository, pull request, and target branch.');
      }
      const evidence = {
        pr_number: number, url: 'https://github.com/' + repository + '/pull/' + number,
        observed_head: pr.head.sha, base_sha: main.object.sha, pr_created_at: observedTime(pr.created_at),
      };
      if (head !== pr.head.sha) return blocked('head_drift', 'The pull request head changed. Confirm the new revision separately.', evidence);
      if (task && (pr.head.repo?.id !== pr.base.repo.id || pr.head.repo.full_name !== repository || pr.head.ref !== (publishedBranch ?? task.branch))) {
        return blocked('identity', 'The pull request is outside the reviewed Task branch.', evidence);
      }
      if (task) {
        const commit = await get('/commits/' + head);
        if (commit?.sha !== head || commit.parents?.length !== 1 || commit.parents[0]?.sha !== task.parent_sha ||
            !isRevision(commit.commit?.tree?.sha) || (task.tree_sha && commit.commit.tree.sha !== task.tree_sha)) {
          return blocked('identity', 'GitHub did not confirm the reviewed Task commit and its original parent.', evidence);
        }
        evidence.tree_sha = commit.commit.tree.sha;
      }
      if (pr.merged === true) {
        if (pr.state !== 'closed' || !observedTime(pr.merged_at)) {
          return blocked('merge_readback', 'GitHub did not provide a complete merge record.', evidence);
        }
        let mergedSha = pr.merge_commit_sha;
        if (!isRevision(mergedSha)) {
          // The async merge API version can omit the resulting SHA on the PR.
          // Read the older representation for the same closed, exact-head PR.
          const legacy = githubReader((url, init) => read(url, init, mergeCommitReadVersion),
            signal, token, Date.now, null, 0, repository);
          const { data, hasNext } = await legacy.get('/pulls/' + number);
          if (hasNext || data?.number !== number || data.state !== 'closed' || data.merged !== true ||
              data.merged_at !== pr.merged_at || data.head?.sha !== head || data.base?.ref !== 'main' ||
              data.base.repo?.id !== pr.base.repo.id || data.base.repo.full_name !== repository ||
              !isRevision(data.merge_commit_sha)) {
            return blocked('merge_readback', 'GitHub did not provide a complete merge record for the same pull request.', evidence);
          }
          mergedSha = data.merge_commit_sha;
        }
        if (main.object.sha !== mergedSha) {
          const relation = await get('/compare/' + mergedSha + '...' + main.object.sha + '?per_page=1', false);
          if (relation?.status !== 'ahead' || relation.merge_base_commit?.sha !== mergedSha) {
            return blocked('merge_readback', 'The reported merge commit could not be verified on main.', evidence);
          }
        }
        return { ...evidence, state: 'merged', merged_sha: mergedSha, merged_at: pr.merged_at };
      }
      if (pr.state !== 'open' || (pr.draft && !preview)) {
        return blocked('pr_state', 'The pull request must be open and ready for review.', evidence);
      }
      if (pr.stack) return blocked('policy', 'Stacked pull requests require separate authorization for every affected pull request.', evidence);
      if (!isRevision(pr.base.sha) || pr.base.sha !== main.object.sha || (base && base !== main.object.sha)) {
        return blocked('base_drift', 'The observed main revision changed. Inspect the new base before proceeding.', evidence);
      }
      if (pr.mergeable === false || pr.mergeable_state === 'dirty') {
        return blocked('merge_conflict', 'GitHub reports a merge conflict.', evidence);
      }

      const checkPath = '/commits/' + head + '/check-runs?filter=latest&per_page=100';
      const readChecks = async () => {
        if (!preview) return { checks: await get(checkPath), source: 'github_authenticated_check_runs' };
        // The Checks endpoint can reject PATs even when they can read the repository policy.
        // Isolate that read so its rejection does not halt the authenticated policy reader.
        const dedicated = githubReader(uncachedRead, signal, token, Date.now, null, 0, repository);
        let result;
        try {
          result = await dedicated.get(checkPath);
        } catch (error) {
          if (!error.personalAccessTokenDenied || !publicCheckPreviewRepositories.has(repository) ||
              pr.base.repo.private !== false) throw error;
          const publicReader = githubReader(uncachedRead, signal, null, Date.now, null, 0, repository);
          const identity = await publicReader.get('');
          if (identity.hasNext || identity.data?.full_name !== repository || identity.data?.id !== pr.base.repo.id ||
              identity.data?.private !== false) throw error;
          result = await publicReader.get(checkPath);
          if (result.hasNext) throw new RangeError('Incomplete GitHub response');
          return { checks: result.data, source: 'github_public_check_runs' };
        }
        if (result.hasNext) throw new RangeError('Incomplete GitHub response');
        return { checks: result.data, source: 'github_authenticated_check_runs' };
      };
      const policy = Promise.all([
        get('/rules/branches/main?per_page=100'),
        get('/branches/main/protection').catch(error => {
          if (error.status === 404) return null;
          throw error;
        }),
        get('/commits/' + head + '/status?per_page=100'),
        get('/actions/runs?head_sha=' + head + '&per_page=100'),
      ]);
      const [[rules, protection, statuses, runs], { checks, source: checkSource }] = await Promise.all([
        policy, preview ? policy.then(readChecks) : readChecks(),
      ]);
      if (!Array.isArray(rules) || !Array.isArray(checks?.check_runs) || checks.total_count !== checks.check_runs.length ||
          statuses?.sha !== head || !Array.isArray(statuses.statuses) || statuses.total_count !== statuses.statuses.length ||
          !Array.isArray(runs?.workflow_runs) || runs.total_count !== runs.workflow_runs.length ||
          checks.check_runs.some(check => check.head_sha !== head) ||
          runs.workflow_runs.some(run => run.head_sha !== head)) {
        return blocked('stale_checks', 'GitHub did not return a complete exact-head check set.', evidence);
      }
      if (checkSource === 'github_public_check_runs') {
        const [currentPull, currentMain] = await Promise.all([get('/pulls/' + number), get('/git/ref/heads/main')]);
        if (currentPull?.number !== number || currentPull.state !== 'open' || currentPull.head?.sha !== head ||
            currentPull.base?.repo?.full_name !== repository || currentPull.base.repo.id !== pr.base.repo.id ||
            currentPull.base.repo.private !== false || currentPull.base.ref !== 'main' ||
            currentPull.base.sha !== main.object.sha || currentMain?.ref !== 'refs/heads/main' ||
            currentMain.object?.type !== 'commit' || currentMain.object.sha !== main.object.sha) {
          return blocked('source_drift', 'GitHub changed the repository, pull request head, or main during this preview.', evidence);
        }
      }
      if (preview) {
        evidence.check_source = checkSource;
        evidence.policy_source = 'github_authenticated_policy';
      }
      const legacyChecks = protection?.required_status_checks?.checks ?? [];
      const required = [
        ...(protection?.required_status_checks?.contexts ?? []).filter(context =>
          !legacyChecks.some(check => check.context === context)).map(context => ({ context, source: 'legacy' })),
        ...legacyChecks.map(check => ({
          context: check.context, app: check.app_id > 0 ? check.app_id : null, source: 'legacy',
        })),
        ...rules.filter(rule => rule.type === 'required_status_checks').flatMap(rule =>
          (rule.parameters?.required_status_checks ?? []).map(check => ({
            context: check.context, app: check.integration_id > 0 ? check.integration_id : null, source: 'ruleset',
          }))),
      ];
      evidence.queue_required = rules.some(rule => rule.type === 'merge_queue');
      evidence.strict_base = protection?.required_status_checks?.strict === true ||
        rules.some(rule => rule.type === 'required_status_checks' && rule.parameters?.strict_required_status_checks_policy === true);
      evidence.review_required = Boolean(protection?.required_pull_request_reviews || rules.some(rule => rule.type === 'pull_request'));
      evidence.required_approvals = Math.max(0, protection?.required_pull_request_reviews?.required_approving_review_count ?? 0,
        ...rules.filter(rule => rule.type === 'pull_request').map(rule => rule.parameters?.required_approving_review_count ?? 0));
      evidence.policy_observed = Boolean(protection || rules.length);
      const failedRequiredCheckURLs = new Set();
      evidence.checks = required.filter((check, index) => normalizedName(check.context) &&
        required.findIndex(other => other.context === check.context && other.app === check.app && other.source === check.source) === index)
        .map(({ context, app, source }) => {
          const checkRuns = checks.check_runs.filter(check => check.name === context && (!app || check.app?.id === app));
          const commitStatus = !app && statuses.statuses.find(status => status.context === context);
          const results = checkRuns.map(check => check.conclusion ?? check.status);
          if (commitStatus) results.push(commitStatus.state);
          const state = !results.length ? 'missing' : results.some(result => !passing.has(result) && !pending.has(result))
            ? 'failed' : results.some(result => pending.has(result)) ? 'pending' : 'passed';
          for (const check of checkRuns) {
            if (positive(check.id) && !passing.has(check.conclusion ?? check.status) &&
                !pending.has(check.conclusion ?? check.status)) {
              failedRequiredCheckURLs.add('https://api.github.com/repos/' + repository + '/check-runs/' + check.id);
            }
          }
          return { context, app: app ?? null, source, state };
        });
      evidence.workflows = runs.workflow_runs.filter(run => positive(run.id) && positive(run.workflow_id) &&
        positive(run.run_attempt) && run.repository?.id === pr.base.repo.id).slice(0, 40).map(run => ({
        run_id: run.id, workflow_id: run.workflow_id, attempt: run.run_attempt,
        head_sha: head, name: normalizedName(run.name), url: runLink(run.id),
        same_repository: run.repository?.full_name === repository && run.head_repository?.full_name === repository,
        status: normalizedName(run.status), conclusion: normalizedName(run.conclusion),
        created_at: observedTime(run.created_at), run_started_at: observedTime(run.run_started_at), updated_at: observedTime(run.updated_at),
      }));
      if (!evidence.policy_observed) return blocked('policy', 'No active merge protections were visible.', evidence);
      if (!evidence.checks.length || evidence.checks.some(check => check.state === 'missing')) {
        return blocked('missing_checks', 'Required check evidence is missing for this revision.', evidence);
      }
      if (evidence.checks.some(check => check.state === 'failed')) {
        const failed = evidence.workflows.filter(run => run.status === 'completed' && run.conclusion &&
          !passing.has(run.conclusion)).slice(0, 3);
        evidence.jobs = (await Promise.all(failed.map(async run => {
          try {
            const result = await get('/actions/runs/' + run.run_id + '/attempts/' + run.attempt + '/jobs?per_page=100');
            if (!Array.isArray(result?.jobs) || result.total_count !== result.jobs.length) return [];
            return result.jobs.filter(job => positive(job.id) && job.run_id === run.run_id &&
              (job.run_attempt === undefined || job.run_attempt === run.attempt) &&
              job.head_sha === head && job.status === 'completed' &&
              ['failure', 'timed_out', 'startup_failure'].includes(job.conclusion) && Array.isArray(job.steps)).slice(0, 8).map(job => ({
              job_id: job.id, run_id: run.run_id, attempt: run.attempt, workflow_id: run.workflow_id,
              name: normalizedName(job.name), conclusion: job.conclusion, head_sha: head,
              url: run.url + '/job/' + job.id,
              required_check: run.same_repository && failedRequiredCheckURLs.has(job.check_run_url),
              infrastructure: ['startup_failure', 'stale'].includes(run.conclusion) &&
                !(job.steps ?? []).some(step => step.conclusion === 'failure'),
              failed_steps: (job.steps ?? []).filter(step => step.conclusion === 'failure' && positive(step.number))
                .slice(0, 8).map(step => ({ number: step.number, name: normalizedName(step.name) })),
            }));
          } catch { return []; }
        }))).flat();
        const transient = evidence.jobs.some(job => job.infrastructure) && !evidence.jobs.some(job => job.failed_steps.length);
        return blocked(transient ? 'ci_infrastructure' : 'ci_failure', 'GitHub reports a failed required check.', evidence);
      }
      if (checkSource === 'github_public_check_runs') {
        return blocked('authenticated_checks_required',
          'This preview uses authenticated GitHub branch policy and public check runs. Merge authorization requires authenticated check runs.',
          evidence);
      }
      if (pr.draft) return blocked('pr_state', 'The pull request must be open and ready for review.', evidence);
      if (pr.mergeable !== true || evidence.checks.some(check => check.state === 'pending')) {
        return { ...evidence, state: 'checking' };
      }
      // GitHub evaluates required reviews, status sources, conversation resolution and other rules together.
      if (pr.mergeable_state !== 'clean') return blocked('policy', 'GitHub has not cleared all merge requirements.', evidence);
      return { ...evidence, state: 'merge_ready' };
    } catch (error) {
      const failure = classify(error);
      const retryAt = reader.status().retryAt;
      return failure.reason === 'rate_limited' && Number.isSafeInteger(retryAt) && retryAt > Date.now()
        ? {...failure,retry_at:retryAt} : failure;
    }
  }

  async function requestMerge(number, head, method, queue, base, authorize) {
    if (!mergeToken || !token || !isRevision(head) || !isRevision(base)) return { status: 'unavailable' };
    const reader = githubReader(read, AbortSignal.timeout(5000), token, Date.now, null, 0, repository);
    try {
      const [{ data: pr }, { data: main }] = await Promise.all([
        reader.get('/pulls/' + number), reader.get('/git/ref/heads/main'),
      ]);
      if (pr?.number !== number || pr.base?.repo?.full_name !== repository || pr.base.ref !== 'main' ||
          pr.base.sha !== base || pr.head?.sha !== head || pr.state !== 'open' || pr.draft || pr.stack ||
          main?.ref !== 'refs/heads/main' || main.object?.type !== 'commit' || main.object.sha !== base) {
        return { status: 'rejected', reason: 'head_or_base_drift' };
      }
    } catch {
      return { status: 'rejected', reason: 'target_read_unavailable' };
    }
    try {
      if (authorize && !await authorize()) return {status:'rejected',reason:'authorization_expired'};
      const response = await fetcher('https://api.github.com/repos/' + repository + '/pulls/' + number + '/merge-async', {
        method: 'PUT', redirect: 'manual', signal: AbortSignal.timeout(10_000),
        headers: {
          Accept: 'application/vnd.github+json', 'Content-Type': 'application/json',
          'User-Agent': 'Aetherwake-Engineering-Observatory',
          'X-GitHub-Api-Version': apiVersion, Authorization: 'Bearer ' + mergeToken,
        },
        body: JSON.stringify({ sha: head, merge_method: method, merge_action: queue ? 'merge_queue' : 'direct_merge', bypass_rules: false }),
      });
      if ([400, 401, 403, 404, 405, 422].includes(response.status)) {
        await response.body?.cancel().catch(()=>{});
        return { status: 'rejected', http_status: response.status };
      }
      const result = JSON.parse(await readBounded(response.body, 8192));
      if ([200, 202].includes(response.status) && ['merged', 'enqueued', 'pending'].includes(result?.status)) {
        const requestId = result.details?.uuid;
        return { status: result.status, ...(typeof requestId === 'string' && /^[a-f0-9-]{36}$/.test(requestId)
          ? { github_request_id: requestId } : {}) };
      }
    } catch { /* A connection loss is ambiguous. Reconcile from GitHub before any further action. */ }
    return { status: 'unknown' };
  }

  async function rerunTarget(run) {
    if (!token || !positive(run.pr_number) || !isRevision(run.head_sha) || !isRevision(run.evidence?.base_sha)) return false;
    const reader = githubReader(read,AbortSignal.timeout(5000),token,Date.now,null,0,repository);
    try {
      const [{data:pr},{data:main}] = await Promise.all([
        reader.get('/pulls/'+run.pr_number),reader.get('/git/ref/heads/main'),
      ]);
      return pr?.number === run.pr_number && pr.state === 'open' && !pr.draft &&
        pr.base?.repo?.full_name === repository && pr.base.ref === 'main' && pr.base.sha === run.evidence.base_sha &&
        pr.head?.sha === run.head_sha && main?.ref === 'refs/heads/main' && main.object?.type === 'commit' &&
        main.object.sha === run.evidence.base_sha;
    } catch { return false; }
  }

  async function mergeStatus(number, requestId) {
    if (!mergeToken || typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(requestId)) return null;
    try {
      const response = await fetcher('https://api.github.com/repos/' + repository + '/pulls/' + number + '/merge-async/' + requestId, {
        redirect: 'manual', signal: AbortSignal.timeout(5000),
        headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': apiVersion,
          'User-Agent': 'Aetherwake-Engineering-Observatory', Authorization: 'Bearer ' + mergeToken },
      });
      const result = JSON.parse(await readBounded(response.body, 8192));
      return response.ok && ['pending', 'failed', 'enqueued', 'merged'].includes(result?.status) ? result.status : null;
    } catch { return null; }
  }

  async function publicationSource(task, branch, repairRulesetId) {
    if (!token) return { reason: 'Authenticated GitHub reads are required.' };
    const reader = githubReader((url,init)=>read(url,{...init,cache:'no-store'}), AbortSignal.timeout(8000), token, Date.now, null, 0, repository);
    try {
      const branchRules = await reader.get('/rules/branches/' + encodeURIComponent(branch) + '?per_page=100');
      const rules = Array.isArray(branchRules.data) && !branchRules.hasNext ? branchRules.data : [];
      const frozen = rules.find(rule => rule.type === (repairRulesetId ? 'non_fast_forward' : 'update') &&
        (!repairRulesetId || rule.ruleset_id === repairRulesetId) && rule.ruleset_source_type === 'Repository' &&
        rule.ruleset_source === repository && positive(rule.ruleset_id) &&
        rules.some(item => item.ruleset_id === rule.ruleset_id && item.type === 'deletion'));
      if (!frozen || (repairRulesetId && rules.some(rule=>rule.type==='update')))
        return {reason:repairRulesetId ? 'The repair pull request needs its configured fast-forward-only ruleset without deletion.' :
          'The integration branch needs an active ruleset restricting updates and deletion.'};
      const rulesetPath = '/rulesets/' + frozen.ruleset_id;
      let ruleset = (await reader.get(rulesetPath)).data;
      // GitHub omits bypass_actors for callers without write access to rulesets.
      // Only this GET may consult the already-authorized repository publisher.
      if (ruleset?.enforcement === 'active' && !Object.hasOwn(ruleset, 'bypass_actors') && publishToken) {
        const policyReader = githubReader(read, AbortSignal.timeout(5000), publishToken, Date.now, null, 0, repository);
        ruleset = (await policyReader.get(rulesetPath)).data;
        if (ruleset?.id !== frozen.ruleset_id) return { reason: 'GitHub did not confirm the immutable ruleset identity.' };
      }
      if ((repairRulesetId && ruleset?.id!==repairRulesetId) || ruleset?.enforcement !== 'active' || !Array.isArray(ruleset.bypass_actors) || ruleset.bypass_actors.length) {
        return { reason: 'GitHub did not confirm that the integration branch ruleset disallows bypass.' };
      }
      const ref = await reader.get('/git/ref/heads/' + branch.split('/').map(encodeURIComponent).join('/')).catch(error => {
        if (error.status === 404) return null;
        throw error;
      });
      if (ref && (ref.data?.ref !== 'refs/heads/' + branch || ref.data.object?.type !== 'commit' ||
          ref.data.object.sha !== task.head_sha)) return { reason: 'The integration branch points at a different commit.' };
      // The Git Database endpoint returns 404 for a missing object; the history endpoint returns 422.
      const commit = await reader.get('/git/commits/' + task.head_sha).catch(error => {
        if (error.status === 404) return null;
        throw error;
      });
      if (!commit && !ref) {
        return { transfer_required: true, reason: 'The reviewed commit needs transfer to the protected GitHub branch.' };
      }
      if (commit?.data?.sha !== task.head_sha ||
          commit.data.parents?.length !== 1 || commit.data.parents[0]?.sha !== task.parent_sha ||
          !isRevision(commit.data.tree?.sha)) return { reason: 'GitHub did not confirm the reviewed candidate and its parent.' };
      const [account] = repository.split('/');
      const filtered = await reader.get('/pulls?state=open&base=main&head=' + encodeURIComponent(account + ':' + branch) + '&per_page=5');
      if (filtered.hasNext || !Array.isArray(filtered.data)) return { reason: 'GitHub did not return an unambiguous pull request set.' };
      const matching = filtered.data.filter(pr => positive(pr.number) && pr.state === 'open' && pr.head?.sha === task.head_sha &&
        pr.head.ref === branch && pr.head.repo?.full_name === repository && pr.base?.ref === 'main' && pr.base.repo?.full_name === repository);
      if (matching.length > 1 || (filtered.data.length && matching.length !== filtered.data.length)) {
        return { reason: 'GitHub returned a pull request outside the confirmed source identity.' };
      }
      return { available: true, branch_exists: Boolean(ref), pr_number: matching[0]?.number, tree_sha: commit.data.tree.sha };
    } catch (error) {
      return { reason: error.status === 404 ? 'The exact candidate branch is not available on GitHub.' : classify(error).detail };
    }
  }

  // A named existing PR must already be on the exact frozen branch. This is
  // read-only; it cannot update an existing ref or open a replacement PR.
  async function existingPullSource(task, scope) {
    if(!token||!positive(scope?.number)||!isRevision(scope?.head_sha)||!isRevision(scope?.base_sha)||
        scope.head_sha!==task?.head_sha||!isRevision(task?.tree_sha)||
        !/^codex\/aads-task-[0-9a-f-]{36}$/u.test(task?.branch??'')||!initialPublicationPaths(scope.paths))return null;
    const frozen=await publicationSource(task,task.branch);
    if(!frozen.available||!frozen.branch_exists||frozen.pr_number!==scope.number||frozen.tree_sha!==task.tree_sha)return null;
    try {
      const reader=githubReader((url,init)=>read(url,{...init,cache:'no-store'}),
        AbortSignal.timeout(8000),token,Date.now,null,0,repository);
      const result=await reader.get('/compare/'+scope.base_sha+'...'+scope.head_sha+'?per_page=12');
      const diff=result.data, files=diff?.files, commits=diff?.commits;
      const validFiles=list=>Array.isArray(list)&&list.length>0&&list.length<=scope.paths.length&&
        new Set(list.map(file=>file.filename)).size===list.length&&
        list.every(file=>['added','modified'].includes(file.status)&&scope.paths.includes(file.filename));
      if(result.hasNext||diff?.status!=='ahead'||diff.behind_by!==0||diff.base_commit?.sha!==scope.base_sha||
          diff.merge_base_commit?.sha!==scope.base_sha||!Array.isArray(commits)||!commits.length||commits.length>12||
          diff.total_commits!==commits.length||diff.ahead_by!==commits.length||commits.at(-1)?.sha!==scope.head_sha||
          !commits.every((commit,i)=>isRevision(commit.sha)&&commit.parents?.length===1&&
            commit.parents[0].sha===(i?commits[i-1].sha:scope.base_sha))||!validFiles(files))return null;
      // An aggregate compare can hide a file introduced and reverted in the chain.
      if(commits.length>1) {
        const edges=await Promise.all(commits.map(commit=>reader.get('/commits/'+commit.sha+'?per_page=100')));
        if(edges.some((edge,i)=>edge.hasNext||edge.data?.sha!==commits[i].sha||edge.data.parents?.length!==1||
            edge.data.parents[0].sha!==commits[i].parents[0].sha||!validFiles(edge.data.files)))return null;
      }
      return frozen;
    } catch {return null;}
  }

  // Read-only validation for the separate fast-forward PR lane; the
  // immutable publication path below keeps its original rules.
  async function samePullSource(input) {
    const {integration_id,pr_number,branch,prior,candidate,tree,base,proof_branch,repair_id,lane_ruleset_id,chain}=input??{};
    const idPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
    if (!token || !idPattern.test(integration_id) || !idPattern.test(repair_id) || !positive(pr_number) ||
        branch!=='aads/repair-pr/'+integration_id || proof_branch!=='aads/integration/'+repair_id ||
        !positive(lane_ruleset_id) || ![prior,candidate,tree,base].every(isRevision) || prior===candidate ||
        !validContinuationChain(prior,candidate,chain)) return null;
    const uncachedRead=(url,init)=>read(url,{...init,cache:'no-store'});
    const reader=githubReader(uncachedRead,AbortSignal.timeout(8000),token,Date.now,null,0,repository);
    async function get(path) {
      const result=await reader.get(path);
      if(result.hasNext)throw Error('Incomplete same-PR observation');
      return result.data;
    }
    try {
      const path='/rulesets/'+lane_ruleset_id;
      const [branchRules,exactProof]=await Promise.all([
        get('/rules/branches/'+encodeURIComponent(branch)+'?per_page=100'),
        publicationSource({head_sha:candidate,parent_sha:chain?.at(-2)??prior},proof_branch),
      ]);
      if(!exactProof.available||!exactProof.branch_exists||exactProof.tree_sha!==tree||exactProof.pr_number||
          !Array.isArray(branchRules)||!['non_fast_forward','deletion'].every(type=>branchRules.some(rule=>
            rule.type===type&&rule.ruleset_id===lane_ruleset_id&&rule.ruleset_source_type==='Repository'&&rule.ruleset_source===repository)))return null;
      let rules=await get(path);
      if(rules?.enforcement==='active'&&!Object.hasOwn(rules,'bypass_actors')&&publishToken) {
        const policy=githubReader(uncachedRead,AbortSignal.timeout(4000),publishToken,Date.now,null,0,repository);
        const response=await policy.get(path);if(response.hasNext)return null;
        rules=response.data;
      }
      if(rules?.id!==lane_ruleset_id||rules.enforcement!=='active'||!Array.isArray(rules.bypass_actors)||rules.bypass_actors.length)return null;
      const [pr,ref,main]=await Promise.all([get('/pulls/'+pr_number),
        get('/git/ref/heads/'+branch.split('/').map(encodeURIComponent).join('/')),get('/git/ref/heads/main')]);
      const actual=pr?.head?.sha;
      if(pr?.number!==pr_number||pr.state!=='open'||pr.draft||pr.stack||
          pr.head?.repo?.full_name!==repository||pr.base?.repo?.full_name!==repository||
          !positive(pr.base.repo.id)||pr.head.repo.id!==pr.base.repo.id||pr.base.ref!=='main'||pr.base.sha!==base||
          pr.head.ref!==branch||![prior,candidate].includes(actual)||
          ref?.ref!=='refs/heads/'+branch||ref.object?.type!=='commit'||ref.object.sha!==actual||
          main?.ref!=='refs/heads/main'||main.object?.type!=='commit'||main.object.sha!==base)return null;
      if(chain) {
        const parents=await Promise.all(chain.map(id=>get('/git/commits/'+id)));
        if(parents.some((commit,i)=>commit?.sha!==chain[i]||commit.parents?.length!==1||
          commit.parents[0]?.sha!==(i===0?prior:chain[i-1])||(i===chain.length-1&&commit.tree?.sha!==tree)))return null;
      }
      const commit=await get('/git/commits/'+actual);
      if(commit?.sha!==actual||!isRevision(commit.tree?.sha)||
          (actual===candidate&&(commit.tree.sha!==tree||commit.parents?.length!==1||commit.parents[0]?.sha!==(chain?.at(-2)??prior))))return null;
      return {repository,pr_number,branch,head_sha:actual,base_sha:base,tree_sha:commit.tree.sha,
        proof_branch,proof_head:candidate,proof_tree:tree};
    } catch { return null; }
  }

  function validContinuationChain(prior,candidate,chain) {
    return chain===undefined || Array.isArray(chain)&&chain.length>=2&&chain.length<=3&&
      chain.every(isRevision)&&chain.at(-1)===candidate&&new Set([prior,...chain]).size===chain.length+1;
  }

  async function repairDiffAllowed(parent,head,paths,chain) {
    if(!token||!isRevision(parent)||!isRevision(head)||parent===head||!Array.isArray(paths)||!paths.length||
        paths.length>12||!paths.every(repairablePath)||!validContinuationChain(parent,head,chain))return false;
    try {
      const reader=githubReader((url,init)=>read(url,{...init,cache:'no-store'}),
        AbortSignal.timeout(6000),token,Date.now,null,0,repository);
      const result=await reader.get('/compare/'+parent+'...'+head+'?per_page=100');
      const diff=result.data;
      const expected=chain??[head];
      const allowed=!result.hasNext&&diff?.status==='ahead'&&diff.ahead_by===expected.length&&diff.behind_by===0&&
        diff.base_commit?.sha===parent&&diff.merge_base_commit?.sha===parent&&diff.total_commits===expected.length&&
        diff.commits?.length===expected.length&&diff.commits.every((commit,i)=>commit.sha===expected[i]&&
          (!chain||commit.parents?.length===1&&commit.parents[0].sha===(i?expected[i-1]:parent)))&&Array.isArray(diff.files)&&
        diff.files.length>=1&&diff.files.length<=paths.length&&new Set(diff.files.map(f=>f.filename)).size===diff.files.length&&
        diff.files.every(file=>file.status==='modified'&&paths.includes(file.filename));
      return allowed&&(!chain||(await Promise.all(chain.map((commit,i)=>repairDiffAllowed(i?chain[i-1]:parent,commit,paths)))).every(Boolean));
    } catch {return false;}
  }

  async function initialRepairPullSource(task, scope) {
    const {integration_id,lane_ruleset_id}=scope??{};
    if(!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(integration_id) ||
        !positive(lane_ruleset_id) || !isRevision(task?.tree_sha)) return {reason:'Invalid protected repair-lane scope.'};
    const proof=await publicationSource(task,'aads/integration/'+integration_id);
    if(!proof.available || !proof.branch_exists || proof.pr_number || proof.tree_sha!==task.tree_sha)
      return {reason:'The original candidate must be frozen before opening the repair pull request.'};
    return publicationSource(task,'aads/repair-pr/'+integration_id,lane_ruleset_id);
  }
  async function openInitialRepairPull(task,scope,authorize) {
    if(typeof authorize!=='function')return {status:'rejected'};
    const source=await initialRepairPullSource(task,scope);
    if(!source.available || source.tree_sha!==task.tree_sha || !await authorize())return {status:'rejected'};
    return writeCandidatePull(task,'aads/repair-pr/'+scope.integration_id,source,authorize,()=>initialRepairPullSource(task,scope));
  }
  function openCandidatePull(task,branch,source,authorize) {
    return writeCandidatePull(task,branch,source,authorize,()=>publicationSource(task,branch));
  }
  async function writeCandidatePull(task, branch, source, authorize, observe) {
    if (!publishToken) return { status: 'rejected' };
    try {
      const post = (path, body) => fetcher('https://api.github.com/repos/' + repository + path, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8000),
        headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': apiVersion,
          'Content-Type': 'application/json', 'User-Agent': 'Aetherwake-Engineering-Observatory', Authorization: 'Bearer ' + publishToken },
        body: JSON.stringify(body),
      });
      if (!source.branch_exists) {
        if (authorize && !await authorize()) return {status:'rejected',reason:'authorization_expired'};
        const created = await post('/git/refs', { ref: 'refs/heads/' + branch, sha: task.head_sha });
        await created.body?.cancel();
        if (created.status !== 201) return { status: [400, 401, 403, 404].includes(created.status) ? 'rejected' : 'unknown' };
      }
      const verified = await observe();
      if (!verified.available || !verified.branch_exists || verified.tree_sha !== source.tree_sha) return { status: 'unknown' };
      if (verified.pr_number) return { status: 'opened', pr_number: verified.pr_number };
      if (authorize && !await authorize()) return {status:'rejected',reason:'authorization_expired'};
      // Task titles, owner feedback, and private Task identities stay in Observatory.
      const response = await post('/pulls', { title: 'Integrate candidate ' + task.head_sha.slice(0, 12),
        base: 'main', head: branch, maintainer_can_modify: false });
      const result = JSON.parse(await readBounded(response.body, 512 * 1024));
      if (response.status === 201 && positive(result?.number)) return { status: 'opened', pr_number: result.number };
      if ([400, 401, 403, 404].includes(response.status)) return { status: 'rejected' };
    } catch { /* An independent lookup can reconcile a lost or ambiguous response. */ }
    return { status: 'unknown' };
  }

  async function repairSource(run, { includeLogs = false, evidence: observed, allowedPaths, requireExactNativeFailure = false } = {}) {
    const evidence = (!requireExactNativeFailure && observed) || await inspect({ ...run, expected_base: run.evidence?.base_sha });
    if (evidence.reason !== 'ci_failure') return null;
    const jobs = requireExactNativeFailure
      ? requiredRepairJobs({pr_number:run.pr_number, head_sha:run.head_sha, base_sha:run.evidence?.base_sha},
          // The non-preview inspect above always uses the authenticated GitHub reader.
          {...evidence,check_source:'github_authenticated_check_runs'})
      : (evidence.jobs ?? []).filter(job => !job.infrastructure && job.failed_steps?.length && job.head_sha === run.head_sha);
    if (!jobs.length || !token) return null;
    const reader = githubReader(read, AbortSignal.timeout(8000), token, Date.now, null, 0, repository);
    try {
      const files = await reader.get('/pulls/' + run.pr_number + '/files?per_page=100');
      const latest = (await reader.get('/pulls/' + run.pr_number)).data;
      if (files.hasNext || !Array.isArray(files.data) || latest.number !== run.pr_number || latest.state !== 'open' ||
          latest.head?.sha !== run.head_sha || latest.base?.sha !== evidence.base_sha ||
          latest.base?.ref !== 'main' || latest.base?.repo?.full_name !== repository) return null;
      const paths = [...new Set(files.data.filter(file => ['modified', 'added', 'renamed'].includes(file.status) &&
        repairablePath(file.filename)).map(file => file.filename))];
      if (allowedPaths && !allowedPaths.every(path=>paths.includes(path))) return null;
      const result = { head_sha:run.head_sha, base_sha:evidence.base_sha, pr_number:run.pr_number, paths,
        jobs:jobs.slice(0,5).map(job => ({ job_id:job.job_id, run_id:job.run_id, run_attempt:job.attempt,
          workflow_id:job.workflow_id, steps:job.failed_steps.slice(0,5).map(step => ({
            number:step.number, name:safeDiagnostic(step.name),
          })) })) };
      if (!includeLogs) return result;
      // The strict filter already confines siblings to an authenticated
      // required failure's exact workflow attempt. Collect their actionable
      // diagnostics first; an aggregate failure alone often has no test detail.
      const targets = result.jobs.flatMap((job,index) => requireExactNativeFailure || jobs[index].required_check
        ? job.steps.map(step=>({job:jobs[index],step})) : [])
        .sort((a,b)=>requireExactNativeFailure ? Number(a.job.required_check)-Number(b.job.required_check) : 0).slice(0,3);
      const logSignal = AbortSignal.timeout(6500);
      await Promise.all(targets.map(async ({job,step}) => {
        step.log = await githubStepLog({ fetcher, token, signal:logSignal, apiVersion, job, step, repository, paths:allowedPaths ?? paths });
      }));
      if (targets.some(({step})=>step.log.status === 'observed')) {
        const rebound = githubReader(read, AbortSignal.timeout(4000), token, Date.now, null, 0, repository);
        const [fresh, main, ...runs] = await Promise.all([
          rebound.get('/pulls/' + run.pr_number),
          rebound.get('/git/ref/heads/main'),
          ...[...new Map(targets.map(({job})=>[job.run_id,job])).values()].map(async job => {
            const {data} = await rebound.get('/actions/runs/' + job.run_id);
            return data?.id === job.run_id && data.workflow_id === job.workflow_id && data.run_attempt === job.attempt &&
              data.status === 'completed' && data.head_sha === run.head_sha && data.repository?.full_name === repository;
          }),
        ]);
        if (fresh.data?.number !== run.pr_number || fresh.data.state !== 'open' || fresh.data.head?.sha !== run.head_sha ||
            fresh.data.base?.sha !== evidence.base_sha || fresh.data.base?.ref !== 'main' ||
            fresh.data.base?.repo?.full_name !== repository || main.data?.ref !== 'refs/heads/main' ||
            main.data.object?.type !== 'commit' || main.data.object.sha !== evidence.base_sha ||
            runs.some(match=>!match)) return null;
      }
      return result;
    } catch { return null; }
  }

  async function transferAnchor(revision) {
    if (!token || !isRevision(revision)) return false;
    const reader = githubReader(read, AbortSignal.timeout(5000), token, Date.now, null, 0, repository);
    try { return (await reader.get('/commits/' + revision)).data?.sha === revision; }
    catch { return false; }
  }

  async function inspectLanded(head, tree, required) {
    if (!token||!isRevision(head)||!isRevision(tree)||!Array.isArray(required)||!required.length) return {state:'blocked',reason:'identity'};
    const reader=githubReader(read,AbortSignal.timeout(8000),token,Date.now,null,0,repository);
    try {
      const [{data:commit},checks,runs]=await Promise.all([
        reader.get('/commits/'+head),reader.get('/commits/'+head+'/check-runs?per_page=100'),
        reader.get('/actions/runs?head_sha='+head+'&event=push&branch=main&per_page=100'),
      ]);
      if (commit?.sha!==head||commit.commit?.tree?.sha!==tree) return {state:'blocked',reason:'landed_tree_differs',head};
      const checkRows=checks.data?.check_runs, runRows=runs.data?.workflow_runs;
      if (checks.hasNext||runs.hasNext||!Array.isArray(checkRows)||!Array.isArray(runRows)||
          checks.data.total_count!==checkRows.length||runs.data.total_count!==runRows.length) return {state:'pending',reason:'incomplete_evidence',head};
      const eligible=runRows.filter(run=>run.head_sha===head&&run.event==='push'&&run.head_branch==='main'&&
        run.repository?.full_name===repository&&run.head_repository?.full_name===repository&&positive(run.id));
      const outputs=required.map(({context,app})=>{
        const observed=checkRows.filter(check=>check.head_sha===head&&check.name===context&&(!app||check.app?.id===app)&&
          typeof check.details_url==='string'&&eligible.some(run=>check.details_url.startsWith(runLink(run.id)+'/job/')));
        return observed.some(check=>check.status==='completed'&&!passing.has(check.conclusion))?'failed':
          observed.length&&observed.every(check=>check.status==='completed'&&passing.has(check.conclusion))?'passed':'pending';
      });
      return {state:outputs.includes('failed')?'failed':outputs.every(value=>value==='passed')?'passed':'pending',
        head,tree,runs:eligible.map(run=>run.id)};
    } catch(error) {
      return {state:'pending',reason:classify(error).reason,head};
    }
  }
  return { inspect, inspectLanded, preview: candidate => inspect(candidate, true), requestMerge, rerunTarget,
    mergeStatus, publicationSource, existingPullSource, samePullSource, repairDiffAllowed, initialRepairPullSource, openInitialRepairPull, openCandidatePull, repairSource, transferAnchor };
}
