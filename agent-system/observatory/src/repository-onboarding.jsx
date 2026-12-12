import { useEffect, useRef, useState } from 'react';
import { checkRepositoryOnboarding } from './repository-onboarding.mjs';

const next = {
  connected:['Repository connected','Configuration is present, but this check does not run a task, test GitHub permissions, or authorize merging.'],
  open_application:['Open the registered application','Open this project’s ECC Site and run the check there. Nothing was switched or connected automatically.'],
  not_registered:['Repository not registered','Adding a new repository requires managed setup. This check does not create a Site or change GitHub access.'],
  sign_in_required:['Sign in to ECC','Use the account that has access to this ECC application, then check again.'],
  setup_pending:['Setup not yet verified','ECC could not confirm the application’s data partition. Try again or ask the setup operator to check it.'],
  ambiguous_registration:['More than one registration','ECC cannot select an application safely. Ask the setup operator to resolve the duplicate registration.'],
  registration_unverified:['Repository binding unverified','ECC could not match the current application to the configured repository. No connection was changed.'],
  registry_unavailable:['Repository registry unavailable','Try again when ECC responds. Nothing was changed.'],
};
const flags = {configured:'Configured',unconfigured:'Not configured',unverified:'Not verified'};
const labels = {
  independent_review:'Independent verification',
  pull_request_publication:'Pull request publication',
  ci_controls:'CI controls',
  protected_integration:'Protected integration',
};

export function RepositoryOnboarding() {
  const [value,setValue] = useState('');
  const [result,setResult] = useState(null);
  const [error,setError] = useState('');
  const [pending,setPending] = useState(false);
  const request = useRef();
  useEffect(()=>()=>{request.current?.abort();request.current=undefined},[]);

  async function submit(event) {
    event.preventDefault();
    if(request.current) return;
    const current = new AbortController();
    request.current = current;
    setPending(true);
    setResult(null);
    setError('');
    try {
      const observed = await checkRepositoryOnboarding({repository:value,origin:window.location.origin,signal:current.signal});
      if(!current.signal.aborted) setResult(observed);
    } catch(cause) {
      if(!current.signal.aborted) setError(cause.code==='invalid_repository'?'Enter a GitHub repository as owner/name or its GitHub URL.':
        'Could not check this repository. Nothing was changed.');
    } finally {
      if(request.current===current) {request.current=undefined;setPending(false);}
    }
  }

  const outcome = result && next[result.state];
  return <div className="settings-checks">
    <p>Check whether ECC is ready for a GitHub repository. No service credentials are needed for this check.</p>
    <form className="form settings-preferences" onSubmit={submit}>
      <label htmlFor="ecc-repository-onboarding">GitHub repository
        <input id="ecc-repository-onboarding" value={value} onChange={event=>{
          setValue(event.currentTarget.value);setResult(null);setError('');
        }} required maxLength={260} autoCapitalize="none" autoCorrect="off" spellCheck={false}
          placeholder="owner/repository" disabled={pending}/>
      </label>
      <div className="integration-actions">
        <button type="submit" className="primary-button" disabled={pending || !value.trim()}>{pending?'Checking…':'Check repository'}</button>
      </div>
    </form>
    {pending && <p role="status">Checking repository setup…</p>}
    {error && <p role="alert" className="notice error">{error}</p>}
    {outcome && <div className="notice" role="status">
      <div><strong>{outcome[0]}</strong><p>{outcome[1]}</p><p>{result.repository}
        {result.application_id && ' · '+result.application_id}</p></div>
    </div>}
    {result?.capabilities && <dl className="settings-facts">{Object.entries(labels).map(([id,label])=>
      <div key={id}><dt>{label}</dt><dd>{flags[result.capabilities[id]]??flags.unverified}</dd></div>)}</dl>}
  </div>;
}
