import {initialPublicationInventory} from '../../agent-system/observatory/sites/initial-publication-scope.mjs';
import { repairablePath, repairDiffPaths } from '../../agent-system/observatory/sites/source-repair.mjs';
import { execFile } from 'node:child_process';
import { lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { advanceReviewedPullHead } from './same-pull-advance.mjs';
import { githubExactRefPublisher } from './github-exact-ref.mjs';

import { acquireVerifierCustodyUse, readVerifierDeliveryObjects } from './ecc-verifier-custody.mjs';

const runFile = promisify(execFile);
const sha = /^[a-f0-9]{40}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
import { aetherwakeRepository, repositoryName } from '../../agent-system/observatory/sites/application-config.mjs';
const approvedBranch = task => 'codex/aads-task-' + task.id.slice(5);
export const availableTransferCredential = token =>
  typeof token === 'string' && /^(github_pat_|ghs_)[A-Za-z0-9_]{20,}$/.test(token);

function environment(token) {
  const allowed = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'TMP', 'TEMP', 'TMPDIR', 'LANG']);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.has(key.toUpperCase())));
  const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null';
  return { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: nullDevice, GIT_TERMINAL_PROMPT: '0',
    GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraHeader',
    GIT_CONFIG_VALUE_0: 'Authorization: Basic ' + Buffer.from('x-access-token:' + token).toString('base64') };
}

async function optionalFile(path, max, filesystem) {
  try {
    const info = await filesystem.lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > max) throw Error('Untrusted Git metadata');
    return await filesystem.readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function transferReviewedCandidate({ job, workspace, scratchRoot, token, gitBin, authorize, authorizeAdvance, signal, repository = aetherwakeRepository,
  verifierCustodyRoot, application, graphqlRead=fetch, run = runFile, filesystem = { lstat, mkdtemp, readFile, realpath, rm, writeFile } }) {
  if (typeof repository !== 'string' || !repositoryName.test(repository) || /\/(?:\.|\.\.)$/.test(repository)) return { status: 'failed' };
  const remote = 'https://github.com/' + repository + '.git';
  const { task, integration_id: id } = job;
  if (!uuid.test(id) || !task?.id?.startsWith('task_') || !uuid.test(task.id.slice(5)) ||
      !sha.test(task.head_sha) || !sha.test(task.parent_sha) || task.branch !== approvedBranch(task) ||
      !uuid.test(job.ref_id ?? id) || job.branch !== 'aads/integration/' + (job.ref_id ?? id) || !availableTransferCredential(token) ||
      typeof gitBin !== 'string' || !isAbsolute(gitBin)) return { status: 'failed' };


  const advance = job.advance, chain=job.proof?.chain;
  if(chain!==undefined&&(!Array.isArray(chain)||chain.length<2||chain.length>3||
    !chain.every(value=>sha.test(value??''))||chain.at(-1)!==task.head_sha||chain.at(-2)!==task.parent_sha||
    !sha.test(job.proof?.head_sha??'')||new Set([job.proof.head_sha,...chain]).size!==chain.length+1))return {status:'failed'};
  if (advance !== undefined && (!advance || typeof authorizeAdvance !== 'function' ||
      advance.branch !== 'aads/repair-pr/' + id ||
      advance.previous_head !== (chain?job.proof.head_sha:task.parent_sha)||
      JSON.stringify(advance.chain??null)!==JSON.stringify(chain??null)||
      typeof advance.tree_sha !== 'string' || !sha.test(advance.tree_sha) ||
      !Number.isSafeInteger(advance.pr_number) || advance.pr_number < 1)) return {status:'failed'};

  const env = environment(token);
  const readEnv = { ...env, GIT_CONFIG_COUNT: '0', GIT_CONFIG_VALUE_0: '' };
  const git = async (cwd, args, options = {}) => (await run(gitBin, [
    '--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.commitGraph=false', '-c', 'protocol.allow=never',
    '-c', 'protocol.https.allow=always', '-c', 'http.followRedirects=false', '-C', cwd, ...args,
  ], { env: readEnv, windowsHide: true, timeout: 20_000, maxBuffer: 16 * 1024, signal, ...options })).stdout.trim();
  let scratch, releaseCustody;
  let sending = false;
  try {
    let objectDir, shallowBase;
    const repairJob=job.kind==='repair_proof'||job.kind==='repair_advance';
    const useSeal=verifierCustodyRoot!==undefined&&application==='voyagewright'&&
      (repairJob||task.authorization==='scoped_independent_verifier');
    if(useSeal) {
      const proof=job.proof;
      if(repairJob&&(!proof||proof.task_id!==task.id||
          proof.candidate_sha!==task.head_sha||(proof.chain?.at(-2)??proof.head_sha)!==task.parent_sha||
          proof.tree_sha!==task.tree_sha||proof.retained_branch!==task.branch)) return {status:'failed'};
      const custody={targetRoot:verifierCustodyRoot,application,repository,
        claim:{repository,task_id:task.id,attempt_id:repairJob?proof.attempt_id:task.attempt_id,
          revision:task.head_sha,base_revision:task.parent_sha,tree:task.tree_sha}};
      releaseCustody=await acquireVerifierCustodyUse({...custody,waitMs:8000,signal});
      ({objectDir,shallowBase}=await readVerifierDeliveryObjects(custody));
      if(objectDir.includes(delimiter)) return {status:'failed'};
    } else {
      const root = await filesystem.realpath(workspace);
      const gitDir = join(root, '.git');
      objectDir = join(gitDir, 'objects');
      if (root !== workspace || await filesystem.realpath(gitDir) !== gitDir ||
          await filesystem.realpath(objectDir) !== objectDir || objectDir.includes(delimiter) ||
          await optionalFile(join(objectDir, 'info', 'alternates'), 4096, filesystem) !== null) return { status: 'failed' };
      const [configured, identity, dirty] = await Promise.all([
        git(root, ['config', '--local', '--get-all', 'remote.origin.url']),
        git(root, ['rev-parse', '--show-toplevel', '--absolute-git-dir', 'HEAD']),
        git(root, ['status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none']),
      ]);
      const [top, actualGit, currentHead] = identity.split(/\r?\n/);
      if (dirty || currentHead !== task.head_sha ||
          ![remote.toLowerCase(), remote.slice(0, -4).toLowerCase()].includes(configured.toLowerCase()) ||
          await filesystem.realpath(top) !== root || await filesystem.realpath(actualGit) !== gitDir ||
          await git(root, ['symbolic-ref', '--short', 'HEAD']) !== task.branch) return { status: 'failed' };

      const shallow = await optionalFile(join(gitDir, 'shallow'), 4096, filesystem);
      shallowBase = shallow?.trim();
      if (shallow !== null && !sha.test(shallowBase)) return { status: 'failed' };
    }
    scratch = await filesystem.mkdtemp(join(scratchRoot, '.aads-transfer-'));
    await git(scratch, ['init', '--bare', '--template=']);
    if (shallowBase) await filesystem.writeFile(join(scratch, 'shallow'), shallowBase + '\n', { flag: 'wx' });
    const objectEnv = { ...readEnv, GIT_ALTERNATE_OBJECT_DIRECTORIES: objectDir };
    const identityLine = await git(scratch, ['show', '--no-patch', '--format=%H %P %T', task.head_sha], { env: objectEnv });
    const [head, parent, tree, extra] = identityLine.split(' ');
    if (head !== task.head_sha || parent !== task.parent_sha || !sha.test(tree) || extra || (useSeal && tree!==task.tree_sha)) return { status: 'failed' };
    if (await git(scratch, ['cat-file', '-t', tree], { env: objectEnv }) !== 'tree') return { status: 'failed' };
    if (shallowBase) await git(scratch, ['merge-base', '--is-ancestor', shallowBase, head], { env: objectEnv });
    if (job.repair_paths!==undefined || advance) {
      if (!Array.isArray(job.repair_paths)||!job.repair_paths.length||job.repair_paths.length>12||
          !job.repair_paths.every(repairablePath)) return {status:'failed'};
      const prior=chain?job.proof.head_sha:parent;
      if(chain) {
        for(const [i,commit] of chain.entries()) {
          const previous=i?chain[i-1]:prior;
          if(await git(scratch,['show','--no-patch','--format=%H %P',commit],{env:objectEnv})!==
             [commit,previous].join(' '))return {status:'failed'};
          const edge=await git(scratch,['diff-tree','-r','--raw','--no-commit-id','--no-renames','-z',previous,commit],{env:objectEnv});
          if(!repairDiffPaths(edge,job.repair_paths))return {status:'failed'};
        }
      }
      const raw=await git(scratch,['diff-tree','-r','--raw','--no-commit-id','--no-renames','-z',prior,head],{env:objectEnv});
      if(!repairDiffPaths(raw,job.repair_paths))return {status:'failed'};
    }
    if (advance) {
      if (tree !== advance.tree_sha || signal?.aborted) return {status:'failed'};
      const networkEnv = { ...env, GIT_ALTERNATE_OBJECT_DIRECTORIES: objectDir };
      const proofRef = 'refs/heads/' + job.branch;
      const proof = await git(scratch, ['ls-remote','--refs','--exit-code','--',remote,proofRef], {env});
      if (proof !== head + '\t' + proofRef) return {status:'failed'};
      const requireExact=Boolean(chain||advance.exact_cas||job.proof?.authority?.kind==='verifier_continuation');
      const publishExact=requireExact?await githubExactRefPublisher({repository,token,signal,read:graphqlRead}):undefined;
      return await advanceReviewedPullHead({
        requireExact,publishExact,
        branch:advance.branch, prior:advance.previous_head, candidate:head, expectedTree:tree, remote,chain,
        read:args=>git(scratch,args,{env:args[0]==='show'?objectEnv:env}),
        authorize:async ()=>!signal?.aborted && await authorizeAdvance(tree,shallowBase,advance) === true && !signal?.aborted,
        publish:args=>git(scratch,['push','--porcelain','--no-verify',...args.slice(1)],{env:networkEnv,timeout:60_000}),
      });
    }
    let initialPaths;
    if(job.initial_scope!==undefined) {
      const raw=await git(scratch,['diff-tree','-r','--raw','--abbrev=40','--no-commit-id','--no-renames','-z',parent,head],{env:objectEnv});
      initialPaths=initialPublicationInventory(raw,job.initial_scope);
      if(!initialPaths)return {status:'failed'};
    }
    if (!await authorize(tree, shallowBase,initialPaths) || signal?.aborted) return { status: 'failed' };

    const ref = 'refs/heads/' + job.branch;
    const pushEnv = { ...env, GIT_ALTERNATE_OBJECT_DIRECTORIES: objectDir };
    sending = true;
    await git(scratch, ['push', '--porcelain', '--no-verify', remote, head + ':' + ref],
      { env: pushEnv, timeout: 60_000 });
    return { status: 'submitted', tree_sha: tree };
  } catch {
    return { status: sending ? 'unknown' : 'failed' };
  } finally {
    if (releaseCustody) await releaseCustody().catch(() => {});
    if (scratch && dirname(scratch) === scratchRoot) {
      await filesystem.rm(scratch, { recursive: true, force: true }).catch(() => {});
    }
  }
}
