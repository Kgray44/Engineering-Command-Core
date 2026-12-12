const repairBranch = /^aads\/repair-pr\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const commitId = /^[0-9a-f]{40}$/u;

// The caller must obtain the parent list from the retained, exact reviewed Git
// object; this command builder does not confer publication authorization.
export function samePullAdvanceArgs({ branch, prior, candidate, parents, remote }) {
  if (typeof branch !== 'string' || !repairBranch.test(branch) ||
      typeof prior !== 'string' || !commitId.test(prior) ||
      typeof candidate !== 'string' || !commitId.test(candidate) || candidate === prior ||
      !Array.isArray(parents) || parents.length !== 1 || parents[0] !== prior ||
      typeof remote !== 'string' || !remote || remote.startsWith('-') || /[\u0000-\u001f\u007f]/u.test(remote)) {
    throw new Error('The repair must be the exact direct child of the expected dedicated PR head.');
  }
  const ref = 'refs/heads/' + branch;
  // The explicit SHA lease is an atomic old-ref check, not permission to
  // rewrite history: only a verified single-parent child reaches this path.
  return ['push', '--atomic', '--force-with-lease=' + ref + ':' + prior, '--', remote, candidate + ':' + ref];
}

// Local read must use the isolated object store with replacement objects off.
// Remote read and publish must be pinned to the repo by the guarded caller.
export async function advanceReviewedPullHead({ branch, prior, candidate, expectedTree, remote, read, publish, authorize,chain,publishExact,requireExact=false }) {
  let args;
  try {
    if (typeof expectedTree !== 'string' || !commitId.test(expectedTree)) return {status:'failed'};
    args = samePullAdvanceArgs({branch, prior, candidate, parents:[prior], remote});
    if((chain!==undefined||requireExact)&&typeof publishExact!=='function')return {status:'failed'};
    if(chain!==undefined) {
      if(!Array.isArray(chain)||chain.length<2||chain.length>3||chain.at(-1)!==candidate||
         !chain.every(value=>commitId.test(value??''))||new Set([prior,...chain]).size!==chain.length+1)return {status:'failed'};
      for(const [i,commit] of chain.entries()) {
        const identity=await read(['show','--no-patch','--format=%H %P %T',commit]);
        const fields=identity.split(' ');
        if(fields.length!==3||fields[0]!==commit||fields[1]!==(i?chain[i-1]:prior)||
          !commitId.test(fields[2])||(commit===candidate&&fields[2]!==expectedTree))return {status:'failed'};
      }
    }else {
      const identity = await read(['show','--no-patch','--format=%H %P %T',candidate]);
      if (identity !== [candidate, prior, expectedTree].join(' ')) return {status:'failed'};
    }
    if(chain!==undefined||requireExact) {
      const ref='refs/heads/'+branch;
      if(await read(['ls-remote','--refs','--exit-code','--',remote,ref])!==prior+'\t'+ref)return {status:'failed'};
    }
    if (await authorize({branch, prior, candidate, tree:expectedTree}) !== true) return {status:'failed'};
  } catch {
    return {status:'failed'};
  }
  try {
    if(chain!==undefined||requireExact) await publishExact({branch,prior,candidate});
    else await publish(args);
  } catch {
    // A timed out write may have reached the server. Do not repeat it.
  }
  try {
    const ref = 'refs/heads/' + branch;
    const observed = await read(['ls-remote','--refs','--exit-code','--',remote,ref]);
    if (observed === candidate + '\t' + ref) return {status:'submitted',tree_sha:expectedTree};
  } catch {
    // Ambiguous until the server can reconcile the exact PR identity.
  }
  return {status:'unknown'};
}
