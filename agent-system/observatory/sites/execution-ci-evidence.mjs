import { isRevision } from './github.mjs';
import { redactVerifierText } from './verifier-telemetry.mjs';

const directive = /\b(?:ignore|disregard|override|forget|reveal|exfiltrate)\b.{0,65}\b(?:instructions?|prompts?|secrets?|environment|system|developer|credentials?)\b|<\/?(?:system|assistant|developer|tool)\b/i;
const sensitiveLine = /^\s*(?:export\s+|set\s+)?[A-Z][A-Z0-9_]{2,}\s*[:=]|(?:^|\s)(?:printenv|dumping environment|environment variables:|BEGIN [A-Z ]*PRIVATE KEY)\b/;
const credentialField = /\b(?:authorization|proxy-authorization|cookie|set-cookie|password|passwd|secret|api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|credential|[A-Z_]+_TOKEN)\s*[:=]\s*(?:Bearer\s+|Basic\s+)?(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi;
const longValue = /\b(?:eyJ[\w.-]{12,}|[a-zA-Z0-9+/=_-]{48,})\b/g;

export function executionText(value, limit = 500) {
  if (typeof value !== 'string') return '';
  const bounded = value.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gi, '[withheld untrusted content]');
  return bounded.split(/\r?\n/).map(line => {
    if (directive.test(line) || sensitiveLine.test(line)) return '[withheld untrusted content]';
    return redactVerifierText(line).replace(/https?:\/\/[^\s<>"']+/gi, '[url withheld]')
      .replace(credentialField, '[credential withheld]').replace(longValue, '[value withheld]')
      .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ');
  }).join('\n').trim().slice(0, limit);
}

const tokenSet = value => new Set(value.toLowerCase().match(/[a-z0-9_]{3,}/g) ?? []);
const failureLine = /\b(?:error|exception|failed|failure|timed out|timeout|denied|refused|unauthorized|forbidden|not ok|no space|cannot|enoent|econnrefused|ENOMEM|TS\d{4})\b/i;
const testLine = /^(?:not )?ok \d|^\s*(?:PASS|FAIL|RUN)\b|\b(?:tests? executed|tests? passed|tests? failed|tests? suites|running \d+ tests)\b/i;
const contextLine = /\b(?:initializ|setup|install|dependency|database|running|starting|checkout)\w*/i;
const errorPrefix = /\b(?:process completed with exit code|exit status)\b/i;
const sampleLimit = 24;

export function buildLogExcerpts(value, {suffix = false, clipped = false, query = ''} = {}) {
  const tokens = tokenSet(executionText(query, 240));
  // Preserve line coordinates when removing a sealed private key from a sampled log.
  const withoutKeys = value.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gi,
    part => part.replace(/[^\r\n]+/g, '[withheld untrusted content]'));
  const lines = withoutKeys.split(/\r?\n/);
  // A partial last line cannot be assigned reliable evidence text.
  if (clipped || !value.endsWith('\n')) lines.pop();
  const candidates = [];
  let previous = null;
  for (const [index, raw] of lines.entries()) {
    const plain = raw.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s+/, '').replace(/^##\[(?:error|warning|group)\]/, '');
    const text = plain.length <= 1200 ? executionText(plain, 260) : '';
    if (!text || text.startsWith('[withheld')) { previous = null; continue; }
    const kind = testLine.test(text) ? 'test' : failureLine.test(text) && !errorPrefix.test(text) ? 'failure' : 'context';
    const matched = [...tokenSet(text)].filter(word => tokens.has(word)).length;
    const entry = {line: index + 1, coordinate: suffix ? 'sample_line' : 'line', kind, text};
    if (kind === 'failure' && previous && contextLine.test(previous.text)) candidates.push({entry: previous, score: 1});
    if (kind !== 'context' || matched > 0 || errorPrefix.test(text)) {
      candidates.push({entry, score: matched * 10 + (kind === 'failure' ? 4 : kind === 'test' ? 3 : 1)});
    }
    previous = entry;
  }
  const seen = new Set();
  return candidates.sort((a, b) => b.score - a.score || a.entry.line - b.entry.line)
    .filter(({entry}) => {
      if (seen.has(entry.text)) return false;
      seen.add(entry.text);
      return true;
    }).slice(0, sampleLimit).map(({entry}) => entry).sort((a, b) => a.line - b.line);
}

const failed = new Set(['failure', 'timed_out', 'startup_failure', 'action_required', 'cancelled']);
const number = value => Number.isSafeInteger(value) && value > 0;
const signatureOf = value => value.toLowerCase().replace(/\b(?:0x)?[a-f0-9]{8,}\b/g, '#')
  .replace(/\b\d+\b/g, '#').replace(/\s+/g, ' ').slice(0, 150);
const classify = [
  ['timeout', /\btimed out\b|timeout|deadline/i],
  ['resource_contention', /no space|resource busy|out of memory|database is locked/i],
  ['dependency_failure', /dependency|package.*not found|npm err|pip.*(?:error|failed)/i],
  ['environment_configuration', /configuration|environment|permission denied|unauthori[sz]ed|forbidden/i],
  ['infrastructure_failure', /runner unavailable|network|connection refused|connection reset/i],
];

export function analyzeCI({repository, subject, run, logs = [], candidate = null}) {
  if (!run) return {state: 'SOURCE_UNAVAILABLE'};
  if (subject.run_id !== run.id || subject.attempt !== run.attempt || subject.revision !== run.head?.sha ||
      (subject.workflow_id !== undefined && subject.workflow_id !== run.workflow_id)) return {state: 'STALE'};
  const attemptURL = 'https://github.com/' + repository + '/actions/runs/' + run.id + '/attempts/' + run.attempt;
  const exactCandidate = candidate?.head_sha === run.head.sha && candidate.run_id === run.id &&
    candidate.run_attempt === run.attempt && candidate.workflow_id === run.workflow_id ? candidate : null;
  const source = {run_id: run.id, attempt: run.attempt, workflow_id: run.workflow_id,
    run_head: run.head.sha, observed_at: run.updated_at ?? null, href: attemptURL,
    candidate_revision: exactCandidate?.revision ?? null,
    checked_out_revision: isRevision(exactCandidate?.checked_out_revision) ? exactCandidate.checked_out_revision : null};
  const evidence = [{id:'ci-run', href:attemptURL, label:'GitHub run attempt ' + run.attempt}];
  const groups = new Map();
  const excerpts = [];
  let observedLogs = 0;
  let failedSteps = 0;
  let sampledLogs = 0;
  for (const job of (run.jobs ?? []).slice(0, 25)) {
    if (!number(job.id)) continue;
    const steps = (job.steps ?? []).filter(step => number(step.number)).slice(0, 40);
    const broken = steps.filter(step => failed.has(step.conclusion));
    const jobHref = 'https://github.com/' + repository + '/actions/runs/' + run.id + '/job/' + job.id;
    for (const step of steps) {
      const id = 'job-' + job.id + '-step-' + step.number;
      const log = logs.find(item => item.run_id === run.id && item.run_attempt === run.attempt &&
        item.head_sha === run.head.sha && item.workflow_id === run.workflow_id && item.job_id === job.id &&
        item.step_number === step.number);
      if (log) sampledLogs++;
      if (log?.status === 'observed') {
        observedLogs++;
        for (const item of log.excerpts?.slice(0, 24) ?? []) {
          const ref = id + '-' + item.coordinate + '-' + item.line;
          const excerpt = {...item, id: ref, job_id: job.id, step_number: step.number, href: attemptURL, job_href: jobHref};
          excerpts.push(excerpt);
          evidence.push({id: ref, href: jobHref, label: 'Step ' + step.number + ', ' + item.coordinate.replace('_', ' ') + ' ' + item.line});
        }
      }
      if (!failed.has(step.conclusion)) continue;
      failedSteps++;
      const symptom = log?.excerpts?.find(item => item.kind === 'failure' || /^not ok\b/i.test(item.text));
      const signature = symptom ? signatureOf(symptom.text) : id;
      const setup = /(?:setup|set up|install|bootstrap|initializ|checkout|provision)/i.test(step.name ?? '');
      const group = groups.get(signature) ?? { signature, classification: classify.find(([, pattern]) => pattern.test(symptom?.text ?? ''))?.[0] ?? 'unknown',
        failures: [], potential_cascades: [] };
      evidence.push({id, href: jobHref, label: 'Job ' + job.id + ', step ' + step.number});
      group.failures.push({ref: id, job_id: job.id, step: step.number, name: executionText(step.name, 120), conclusion: step.conclusion,
        symptom: symptom?.text ?? null, setup, started_at: step.started_at ?? null, completed_at: step.completed_at ?? null});
      if (setup && broken[0] === step) {
        group.potential_cascades.push(...steps.filter(item => item.number > step.number && item.conclusion === 'skipped')
          .map(item => ({job_id: job.id, step: item.number, name: executionText(item.name, 120), reason: 'Skipped after a failing setup step'})));
      }
      groups.set(signature, group);
    }
    if (failed.has(job.conclusion) && !broken.length) {
      const id = 'job-' + job.id;
      evidence.push({id, href: jobHref, label: 'Job ' + job.id});
      groups.set(id, {signature: id, classification: 'unknown', potential_cascades: [],
        failures: [{ref: id, job_id: job.id, name: executionText(job.name, 120), conclusion: job.conclusion, symptom: null}]});
    }
  }
  const missing_evidence = [];
  if (!run.jobs?.length || run.jobs_truncated || run.jobs_stale || run.jobs.some(job => job.steps_truncated)) missing_evidence.push('Complete current job and step coverage');
  if (!observedLogs || sampledLogs !== observedLogs || observedLogs < failedSteps) missing_evidence.push('Step logs');
  if (!source.checked_out_revision) missing_evidence.push('Actual checked-out revision');
  if (!source.candidate_revision) missing_evidence.push('Exact ECC candidate association');
  return {state: 'READY', advisory: true, source, evidence, groups:[...groups.values()], excerpts,
    coverage: observedLogs ? 'bounded' : 'metadata_only', observed_log_count: observedLogs, missing_evidence,
    next_diagnostic: !observedLogs ? 'Open the exact run attempt and inspect the first failed job or setup step.' :
      'Compare the earliest failure in each group with its job timeline and verify the checkout and setup evidence.'};
}

const synonyms = {
  fail: ['error', 'failed', 'failure', 'not'], executed: ['pass', 'ok', 'running', 'test'],
  authorization: ['authorized', 'unauthorized', 'denied', 'forbidden', 'credential', 'permission'],
  tests: ['test', 'run', 'ok', 'pass'], caused: ['error', 'exception', 'failed'],
};

export function searchLogs(analysis, question) {
  const cleaned = executionText(question, 240);
  const words = [...tokenSet(cleaned)].filter(word => !['what','where','which','the','this','did','was','were','job','run','how'].includes(word));
  const terms = new Set(words.flatMap(word => [word, ...(synonyms[word] ?? [])]));
  const ranked = (analysis.excerpts ?? []).map(item => {
    const tokens = tokenSet(item.text);
    return {item, score: [...terms].filter(word => tokens.has(word)).length};
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id));
  const excerpts = ranked.slice(0, 12).map(item => item.item);
  return {state: analysis.state, coverage: analysis.coverage, source: analysis.source, excerpts,
    evidence: analysis.evidence?.filter(item => item.id === 'ci-run' || excerpts.some(excerpt => excerpt.id === item.id)),
    missing_evidence: analysis.missing_evidence ?? [],
    explanation: !analysis.observed_log_count ? 'Step logs are unavailable for the observed sample.' :
      excerpts.length ? 'These excerpts match terms in the question within the bounded step-log sample.' :
        'No matching excerpt was observed in the bounded step-log sample.'};
}
