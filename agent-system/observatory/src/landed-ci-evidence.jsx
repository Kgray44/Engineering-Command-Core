const labels = {
  passed:'Passed', failed:'Failed', pending:'Pending', blocked:'Could not verify',
};

export function LandedCIEvidence({ receipt }) {
  if (!receipt || !Object.hasOwn(labels, receipt.state)) return <p>No native post-merge CI receipt recorded.</p>;
  const origin = 'https://github.com/' + receipt.repository;
  return <>
    <p><strong>Native post-merge CI: {labels[receipt.state]}</strong> · <a href={origin + '/pull/' + receipt.pr_number}>PR #{receipt.pr_number}</a></p>
    <p>Merge commit <a href={origin + '/commit/' + receipt.head}><code>{receipt.head.slice(0,12)}</code></a>
      {receipt.observed_at && <> · Observed <time dateTime={receipt.observed_at}>{new Date(receipt.observed_at).toLocaleString()}</time></>}
    </p>
    {receipt.runs.length > 0 && <ul className="task-links">{receipt.runs.map(id =>
      <li key={id}><a href={origin + '/actions/runs/' + id}>GitHub Actions run #{id}</a></li>)}</ul>}
    <small>Repository checks only; not owner acceptance or deployment.</small>
  </>;
}
