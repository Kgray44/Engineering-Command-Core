import {useEffect,useState} from 'react';

const fields=[
  ['auto_ci','ci','Run CI automatically','Observe the repository’s required checks and use its permitted retry rules.'],
  ['auto_pr','pr','Open pull requests automatically','Publish an authorized exact candidate to the repository linked to the Task.'],
  ['auto_merge','merge','Merge to main automatically','Require independent review, exact-head CI, and all branch protections.'],
  ['pre_pr_completion_check',null,'Check completion before opening a PR',
    'Off by default. When on, new eligible Tasks get a focused completion check before publication. Unfinished work can continue within the existing retry limit. Full review and required CI still gate merging.'],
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
  return <form className="notice delivery-settings" onSubmit={save}>
    <fieldset disabled={busy||!draft}>
      <legend>Task delivery defaults</legend>
      <p>Applies to this repository. Turning a switch on does not override review or repository rules.</p>
      {fields.map(([key,capability,label,description])=>
        <div key={key}>
          <label>
            <input type="checkbox" role="switch" checked={draft?.[key]??(key!=='pre_pr_completion_check')}
              onChange={event=>setDraft({...draft,[key]:event.target.checked})}/>
            {' '}{label}
          </label>
          <p>{description} {capability&&data&&!data.capabilities?.[capability]&&'Repository authority is not configured.'}</p>
        </div>
      )}
      <button type="submit" disabled={!dirty}>Save delivery settings</button>
    </fieldset>
    {message&&<p role="status">{message}</p>}
    <button type="button" onClick={load} disabled={busy}>Reload settings</button>
  </form>;
}
