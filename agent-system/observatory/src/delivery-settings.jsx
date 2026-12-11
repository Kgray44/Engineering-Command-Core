import {useEffect,useState} from 'react';

const fields=[
  ['auto_ci','ci','Run CI automatically','Observe the repository’s required checks and use its permitted retry rules.'],
  ['auto_pr','pr','Open pull requests automatically','Publish an exact reviewed candidate to its task’s repository.'],
  ['auto_merge','merge','Merge to main automatically','Require independent review, exact-head CI, and all branch protections.'],
];

export function DeliverySettings({request}) {
  const [data,setData]=useState(null);
  const [draft,setDraft]=useState(null);
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  async function load() {
    setBusy(true);
    try {
      const result=await request('?delivery_policy=1');
      if (!result?.settings || !result?.capabilities || !Number.isSafeInteger(result.version)) throw Error('Delivery settings unavailable.');
      setData(result);
      setDraft(result.settings);
      setMessage('');
    } catch(error) { setMessage(error.message); }
    finally { setBusy(false); }
  }
  useEffect(()=>{load();},[request]);
  async function save(event) {
    event.preventDefault();
    setBusy(true);
    try {
      const result=await request('',{op:'save_delivery_policy',expected_version:data.version,settings:draft});
      if (!result?.settings || !result?.capabilities || !Number.isSafeInteger(result.version)) throw Error('Delivery settings unavailable.');
      setData(result);
      setDraft(result.settings);
      setMessage('Delivery settings saved.');
    } catch(error) { setMessage(error.message); }
    finally { setBusy(false); }
  }
  const dirty=fields.some(([key])=>draft?.[key]!==data?.settings?.[key]);
  return <form className="panel delivery-settings ops-settings-panel" onSubmit={save}>
    <h2>Task delivery defaults</h2>
    <p className="low">These repository preferences apply when review and branch protection requirements are satisfied.</p>
    {draft && <fieldset disabled={busy}>
      <legend>Automation policy</legend>
      {fields.map(([key,capability,label,description])=>
        <div className="ops-setting-row" key={key}>
          <label>
            <input type="checkbox" role="switch" checked={draft[key]}
              onChange={event=>setDraft({...draft,[key]:event.target.checked})}/>
            {label}
          </label>
          <p>{description} <span className="ops-setting-meta">{data.capabilities?.[capability] ?
            'Repository authority configured.' : 'Repository authority is not configured.'}</span></p>
        </div>)}
    </fieldset>}
    <p role="status">{message || (busy ? draft ? 'Updating delivery settings…' : 'Loading delivery settings…' :
      dirty ? 'Unsaved changes' : data ? 'Saved policy version ' + data.version : '')}</p>
    <div className="integration-actions">
      {draft && <button className="primary-button" type="submit" disabled={busy||!dirty}>Save delivery settings</button>}
      <button className="quiet-button" type="button" onClick={load} disabled={busy}>Reload settings</button>
    </div>
  </form>;
}
