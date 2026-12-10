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
