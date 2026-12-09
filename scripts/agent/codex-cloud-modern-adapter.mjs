import { validateExecutionSettings } from '../../agent-system/observatory/execution-options.mjs';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { extname, isAbsolute } from 'node:path';

const attemptPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const environmentPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}~asenvcfg_[0-9a-f]{32}$/i;
const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const revisionPattern = /^[0-9a-f]{40}$/i;
const environmentKeys = new Set([
  'PATH','SYSTEMROOT','WINDIR','SYSTEMDRIVE','USERPROFILE','HOME','HOMEDRIVE',
  'HOMEPATH','APPDATA','LOCALAPPDATA','PROGRAMDATA','TEMP','TMP','CODEX_HOME',
  'SSL_CERT_FILE','SSL_CERT_DIR','LANG','LC_ALL',
]);
const hash = value => createHash('sha256').update(value).digest('hex');
const reason = 'exact_provider_base_unattested';
const cloudError = (code, message, taskId) => Object.assign(new Error(message), {
  code, ...(taskId ? { taskId } : {}),
});

// Codex CLI rust-v0.175.0: exec/src/remote.rs and exec/src/exec_events.rs.
async function runNative(executable, args, { cwd, input, signal, timeout, maxBytes, onLine }) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => environmentKeys.has(key.toUpperCase())));
  env.NO_COLOR = '1';
  const child = spawn(executable, args, {
    cwd, shell:false, windowsHide:true, env, signal, timeout, stdio:['pipe','pipe','pipe'],
  });
  const closed = new Promise(resolve => {
    child.on('error', () => { /* close reports terminal state, without exposing provider stderr. */ });
    child.once('close', (code, exitSignal) => resolve({ code, exitSignal }));
  });
  child.stdin.on('error', () => { /* Remote connection failure surfaces on close. */ });
  let stderrBytes = 0;
  child.stderr.on('data', (chunk) => {
    stderrBytes += chunk.length;
    if (stderrBytes > maxBytes) child.kill();
  });
  child.stdin.end(input);
  let remainder = Buffer.alloc(0);
  let stdoutBytes = 0;
  try {
    for await (const chunk of child.stdout) {
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxBytes) throw Error('Cloud event stream limit exceeded');
      remainder = remainder.length ? Buffer.concat([remainder, chunk]) : chunk;
      for (let newline; (newline = remainder.indexOf(0x0a)) !== -1;) {
        const line = remainder.subarray(0, newline).toString('utf8').replace(/\r$/, '');
        remainder = remainder.subarray(newline + 1);
        if (line.trim()) await onLine(line);
      }
    }
    if (remainder.length && remainder.toString('utf8').trim()) await onLine(remainder.toString('utf8').replace(/\r$/, ''));
    const result = await closed;
    if (result.exitSignal || stderrBytes > maxBytes) throw Error('Cloud stream ended without process status');
    return result;
  } catch (error) {
    child.kill();
    await closed;
    throw error;
  }
}

function validReceipt(receipt) {
  return typeof receipt?.threadId === 'string' && uuidPattern.test(receipt.threadId) && receipt.taskId === receipt.threadId;
}
function sameRequest(a, b) {
  return !!a && a.model===b.model && Object.keys(b).every(key => a[key] === b[key]);
}

/**
 * Owner supplies a native CLI executable (worker verifies 0.175.0), saved repository
 * binding, and durable journal. reserve(id, request) must be atomic and exclusive.
 * record(id, receipt) must allow one submitted receipt and then a terminal update
 * for that same thread ID; no model output is used to attach a candidate.
 */
export function createCodexCloudModernAdapter({
  executable, cwd, binding, journal, run = runNative,
  timeout = 30 * 60_000, maxOutputBytes = 8_000_000, maxPromptBytes = 32_000,
}) {
  if (typeof executable !== 'string' || !isAbsolute(executable)
      || (process.platform === 'win32' && extname(executable).toLowerCase() !== '.exe')
      || typeof cwd !== 'string' || !isAbsolute(cwd)) throw new TypeError('Cloud CLI and repository directory must be absolute native paths');
  const { environmentId, branch } = binding ?? {};
  if (typeof binding?.repository !== 'string' || !repositoryPattern.test(binding.repository) || !environmentPattern.test(environmentId ?? '')
      || branch !== 'main') throw new TypeError('Cloud requires a pinned saved environment and repository main binding');
  const repository = binding.repository.toLowerCase();
  if (!['reserve','record','read'].every(method => typeof journal?.[method] === 'function')) throw new TypeError('Durable Cloud dispatch journal required');
  if (![timeout,maxOutputBytes,maxPromptBytes].every(value => Number.isSafeInteger(value)&&value > 0)) throw new TypeError('Invalid Cloud output or time bounds');
  const uncertain = taskId => cloudError('CLOUD_SUBMISSION_UNCERTAIN',
    'Cloud submission or completion could not be confirmed. Reconcile the reserved attempt in Codex Cloud; do not resubmit it.', taskId);

  return { async submit({ attemptId, repository:requestedRepo, revision, prompt, signal, onReceipt, onSubmitted, model }) {
    if (typeof attemptId !== 'string' || !attemptPattern.test(attemptId)) throw new TypeError('Invalid Cloud attempt ID');
    if (typeof requestedRepo !== 'string' || requestedRepo.toLowerCase() !== repository) throw new TypeError('Cloud repository binding mismatch');
    if (typeof revision !== 'string' || !revisionPattern.test(revision)) throw new TypeError('A full expected Cloud revision is required');
    if (typeof prompt !== 'string' || !prompt.trim() || Buffer.byteLength(prompt) > maxPromptBytes) throw new TypeError('Cloud prompt is empty or exceeds its byte limit');
    validateExecutionSettings('codex_cloud',model,undefined);
    const request = { ...(model ? {model} : {}), attemptId, environmentId, repository, branch, revision:revision.toLowerCase(), promptHash:hash(prompt) };
    const notifySubmission = onSubmitted ?? onReceipt;
    signal?.throwIfAborted();
    if (!await journal.reserve(attemptId,request)) {
      const saved = await journal.read(attemptId);
      if (!sameRequest(saved?.request,request)) throw cloudError('CLOUD_BINDING_MISMATCH','Cloud attempt binding mismatch');
      if (!validReceipt(saved.receipt)) throw uncertain();
      await notifySubmission?.({ threadId:saved.receipt.threadId, taskId:saved.receipt.taskId, state:'submitted' });
      if (saved.receipt.state !== 'ready' && saved.receipt.state !== 'error') throw uncertain(saved.receipt.threadId);
      return saved.receipt;
    }
    let threadId, turnStarted = false, terminal, summary = '', bytes = 0;
    try {
      const result = await run(executable,['exec','--cloud','--env',environmentId,...(model?['--model',model]:[]),'--json','-'],{
        cwd,input:prompt,signal,timeout,maxBytes:maxOutputBytes,
        async onLine(line) {
          if (typeof line !== 'string') throw Error('Invalid Cloud event line');
          bytes += Buffer.byteLength(line)+1;
          if (bytes > maxOutputBytes) throw Error('Cloud event stream limit exceeded');
          const event = JSON.parse(line);
          if (typeof event?.type !== 'string') throw Error('Cloud event does not match expected JSONL protocol');
          if (event.type === 'thread.started') {
            if (threadId || typeof event.thread_id !== 'string' || !uuidPattern.test(event.thread_id)) throw Error('Invalid or duplicate Cloud thread receipt');
            threadId = event.thread_id;
            const receipt = { taskId:threadId,threadId,state:'submitted' };
            await journal.record(attemptId,receipt);
            await notifySubmission?.(receipt);
          } else if (event.type === 'turn.started') {
            if (!threadId || turnStarted || terminal) throw Error('Cloud turn sequence invalid');
            turnStarted = true;
          } else if (event.type === 'turn.completed' || event.type === 'turn.failed') {
            if (!threadId || !turnStarted || terminal) throw Error('Cloud turn terminal sequence invalid');
            terminal = event.type === 'turn.completed' ? 'ready' : 'error';
          } else if (threadId && turnStarted && !terminal && event.type === 'item.completed'
              && event.item?.type === 'agent_message' && typeof event.item.text === 'string') {
            // Exclude tool output, reasoning, and provider errors. This is untrusted review text.
            summary = Buffer.from(event.item.text.replace(/[\x00-\x08\x0b-\x1f\x7f]/g,'')).subarray(0,2048).toString('utf8');
          }
        },
      });
      if (!threadId || !terminal || result.code !== (terminal === 'ready'?0:1)) throw uncertain(threadId);
      const receipt={threadId,taskId:threadId,state:terminal,candidateEligible:false,reason,summary};
      await journal.record(attemptId,receipt);
      return receipt;
    } catch {
      // A killed local process or torn response does not prove remote execution stopped.
      throw uncertain(threadId);
    }
  }};
}
