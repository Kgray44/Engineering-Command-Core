import {useEffect,useState} from 'react';

const fields=[
  ['auto_ci','ci','Run CI automatically','Observe the repository’s required checks and use its permitted retry rules.'],
  ['auto_pr','pr','Open pull requests automatically','Publish an authorized exact candidate to the repository linked to the Task.'],
  ['auto_merge','merge','Merge to main automatically','Require independent review, exact-head CI, and all branch protections.'],
  ['pre_pr_completion_check',null,'Check completion before opening a PR',
    'Off by default. When on, new eligible Tasks get a focused completion check before publication. Unfinished work can continue within the existing retry limit. Full review and required CI still gate merging.'],
];
const policyUpdates='ecc-delivery-policy-updated';

function checkedPolicy(data) {
  if (!data?.settings || !data?.capabilities || !Number.isSafeInteger(data.version))
    throw Error('Delivery settings unavailable.');
  return data;
}

const reasonText={
  preferences_off:'All three automatic delivery actions are off.',
  automatic_delivery_unconfigured:'Automatic delivery is not configured for this repository. Saved switches do not grant permission.',
  start_time_hold:'Automatic delivery is on hold until the configured start date. Saved switches do not release the hold.',
  no_task_scope:'No Tasks are authorized for automatic delivery in this repository.',
  task_outside_scope:'This Task is outside the current automatic delivery scope.',
  candidate_before_window:'This candidate predates the automatic delivery window and will not enter it automatically.',
  independent_grant_required:'This unaccepted Task needs a current delivery grant for this exact specification.',
  automatic_pool_candidate_gates:'Eligible tasks can enter automatic delivery. Independent review and required repository checks still apply.',
  automatic_pool_waiting:'This candidate is waiting for the automatic delivery scheduler or an available slot.',
  automatic_pool_manual_hold:'Automatic review is paused for this task because you selected manual review.',
  candidate_not_ready:'Automatic delivery is waiting for an exact implementation candidate.',
  independent_policy_missing:'No current automatic independent Verifier policy is enrolled for this Task.',
  verifier_unconfigured:'The independent Verifier is not configured for this repository.',
  verifier_unavailable:'No recent independent Verifier heartbeat is visible. Work requiring a fresh review must wait.',
  candidate_gates_still_apply:'An exact eligible candidate, required review and protected repository checks still determine what proceeds.',
};

function DeliveryReadiness({readiness}) {
  if(!reasonText[readiness?.reason])return null;
  return <p className="delivery-readiness"><strong>{readiness.scope==='task'?'This Task:':'Repository delivery:'}</strong>
    {' '}{reasonText[readiness.reason]}{readiness.until&&<> <time dateTime={readiness.until}>{new Date(readiness.until).toLocaleString()}</time>.</>}</p>;
}

export function DeliveryPolicyPreview({request}) {
  const [policy,setPolicy]=useState(null);
  const [unavailable,setUnavailable]=useState(false);
  useEffect(()=>{
    let generation=0;
    function refresh() {
      const load=++generation;
      request('?delivery_policy=1').then(checkedPolicy).then(data=>{
        if(generation===load) {
          setPolicy(data);
          setUnavailable(false);
        }
      }).catch(()=>{
        if(generation===load) {
          setPolicy(null);
          setUnavailable(true);
        }
      });
    }
    refresh();
    window.addEventListener('focus',refresh);
    const updates=typeof BroadcastChannel==='function'?new BroadcastChannel(policyUpdates):null;
    updates?.addEventListener('message',refresh);
    return ()=>{
      generation++;
      window.removeEventListener('focus',refresh);
      updates?.close();
    };
  },[request]);
  const settings=policy?.settings;
  const automaticPR=settings?.auto_pr&&policy.capabilities.pr;
  return <section className="notice task-delivery-defaults" aria-label="Delivery defaults">
    <strong>Delivery defaults</strong>
    <a href="#merge?view=settings" target="_blank" rel="noreferrer" aria-label="Delivery settings (opens in a new tab)">Delivery settings ↗</a>
    {!policy ? <p role="status">{unavailable?'Delivery policy unavailable.':'Loading delivery policy…'}</p> : <>
      <p>{policy.version?'Inherits saved repository settings.':'Inherits repository defaults.'}
        {' '}{automaticPR ? (settings.pre_pr_completion_check?'Eligible Tasks with an active publication grant get a focused completion check before their pull request.':
          'Eligible Tasks with an active publication grant open their pull request before independent verification.'):
          'An automated pull request depends on the repository’s publication setting and authority.'}</p>
      <DeliveryReadiness readiness={policy.readiness}/>
      <dl>{fields.map(([key,capability,label])=>{
        const available=key==='pre_pr_completion_check'?automaticPR:policy.capabilities[capability];
        return <div key={key}><dt>{label}</dt><dd>{settings[key]?'On':'Off'}
          {settings[key]&&!available?' · unavailable':''}</dd></div>;
      })}
      {Number.isSafeInteger(settings.automatic_delivery_limit)&&<div><dt>Simultaneous deliveries</dt><dd>{settings.automatic_delivery_limit}</dd></div>}
      </dl>
    </>}
  </section>;
}

export function DeliverySettings({request,taskId}) {
  const readQuery='?delivery_policy=1'+(taskId?'&task_id='+encodeURIComponent(taskId):'');
  const [data,setData]=useState(null);
  const [draft,setDraft]=useState(null);
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  async function load() {
    setBusy(true);
    try {
      const result=checkedPolicy(await request(readQuery));
      setData(result);
      setDraft(result.settings);
      setMessage('');
    } catch(error) { setMessage(error.message); }
    finally { setBusy(false); }
  }
  useEffect(()=>{load();},[request,readQuery]);
  async function save(event) {
    event.preventDefault();
    setBusy(true);
    try {
      const result=checkedPolicy(await request('',{op:'save_delivery_policy',expected_version:data.version,settings:draft}));
      // The independent readiness projection is read-only, not part of the settings mutation.
      const observed=await request(readQuery).then(checkedPolicy).catch(()=>null);
      setData(observed??result);
      setDraft(result.settings);
      setMessage('Delivery settings saved.');
      if(typeof BroadcastChannel==='function') {
        const updates=new BroadcastChannel(policyUpdates);
        updates.postMessage(null);
        updates.close();
      }
    } catch(error) { setMessage(error.message); }
    finally { setBusy(false); }
  }
  const capacity=draft?.automatic_delivery_limit;
  const adjustable=Number.isSafeInteger(data?.settings?.automatic_delivery_limit);
  const capacityValid=!adjustable||Number.isSafeInteger(capacity)&&capacity>=1&&capacity<=10;
  const dirty=fields.some(([key])=>draft?.[key]!==data?.settings?.[key])||
    capacity!==data?.settings?.automatic_delivery_limit;
  return <form className="panel delivery-settings ops-settings-panel" onSubmit={save}>
    <fieldset disabled={busy||!draft}>
      <legend>Task delivery defaults</legend>
      <p>These settings apply to the whole repository, not just this Task. Required review and repository protections still apply.</p>
      <p role="status">{data?(data.version?'Showing saved repository settings.':'Showing defaults; no settings have been saved.'):
        (busy?'Loading delivery settings…':'Delivery settings unavailable.')}</p>
      <DeliveryReadiness readiness={data?.readiness}/>
      {draft&&fields.map(([key,capability,label,description])=>
        <div key={key} className="delivery-setting ops-setting-row">
          <label>
            <input type="checkbox" role="switch" checked={draft[key]}
              onChange={event=>setDraft({...draft,[key]:event.target.checked})}/>
            {label}
          </label>
          <p>{description} {capability&&data&&!data.capabilities?.[capability]&&'Repository authority is not configured.'}</p>
        </div>
      )}
      {adjustable&&<div className="delivery-setting delivery-setting--capacity ops-setting-row">
        <label htmlFor="automatic-delivery-limit">Simultaneous deliveries</label>
        <input id="automatic-delivery-limit" type="number" min="1" max="10" step="1" required
          aria-describedby="automatic-delivery-limit-help" value={capacity??''}
          onChange={event=>setDraft({...draft,automatic_delivery_limit:event.target.value===''?null:event.target.valueAsNumber})}/>
        <p id="automatic-delivery-limit-help">How many tasks can move through review, CI, and delivery at once. Extra tasks wait for a slot. There is no limit on total tasks or any change to Codex worker concurrency.</p>
      </div>}
      <button type="submit" className="primary-button" disabled={!dirty||!capacityValid}>Save delivery settings</button>
    </fieldset>
    {message&&<p role="status">{message}</p>}
    <button type="button" className="quiet-button" onClick={load} disabled={busy}>Reload settings</button>
  </form>;
}
