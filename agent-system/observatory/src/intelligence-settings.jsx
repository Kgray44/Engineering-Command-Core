import { useEffect, useState } from 'react';
import { intelligenceMessage, intelligenceRequest } from './intelligence-client.mjs';
import './intelligence.css';

const tiers = ['routine', 'analytical', 'complex', 'exceptional'];
const formatMoney = micros => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD',
  maximumFractionDigits: 6 }).format(micros / 1000000);
const count = value => value == null ? 'Unavailable' : value.toLocaleString();

export function IntelligenceSettings({ headers, Panel }) {
  const [status, setStatus] = useState(null);
  const [revision, setRevision] = useState(0);
  const [draft, setDraft] = useState(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [connection, setConnection] = useState(null);
  const [budget, setBudget] = useState('');
  const [appBudget, setAppBudget] = useState('');
  const adopt = ({ settings: { revision: version, ...fields }, ...data }) => {
    setStatus(data);
    setRevision(version);
    setDraft(fields);
    setBudget(String(fields.monthlyLimit / 1000000));
    setAppBudget(fields.applicationLimit == null ? '' : String(fields.applicationLimit / 1000000));
  };

  useEffect(() => {
    const controller = new AbortController();
    intelligenceRequest(null, headers, controller.signal).then(adopt).catch(error => {
      if (!controller.signal.aborted) setMessage(error.message);
    });
    return () => controller.abort();
  }, [headers]);

  async function load() {
    setBusy(true);
    try { adopt(await intelligenceRequest(null, headers)); setMessage('Settings reloaded.'); }
    catch (error) { setMessage(error.message); }
    finally { setBusy(false); }
  }
  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      const applicationLimit = appBudget === '' ? null : Math.round(Number(appBudget) * 1000000);
      const updated = await intelligenceRequest({ op: 'update_settings', revision, settings: {
        ...draft, monthlyLimit: Math.round(Number(budget) * 1000000), applicationLimit,
      } }, headers);
      adopt({ ...status, settings: updated.settings });
      setMessage('Intelligence settings saved.');
    } catch (error) { setMessage(error.message); }
    finally { setBusy(false); }
  }
  async function testConnection() {
    setBusy(true);
    setConnection('Testing OpenAI connection…');
    try {
      const result = await intelligenceRequest({ op: 'test_connection', model: draft.models.routine }, headers);
      setConnection(result.state === 'READY'
        ? (result.synthetic ? 'Synthetic provider connection passed.' : 'OpenAI confirmed access to ' + result.model + '.')
        : intelligenceMessage(result.state));
    } catch (error) { setConnection(error.message); }
    finally { setBusy(false); }
  }
  function change(key, value) { setDraft(current => ({ ...current, [key]: value })); }
  function toggle(key, label) {
    return <label className="intelligence-check"><input type="checkbox" checked={draft[key]}
      onChange={event => change(key, event.target.checked)}/>{label}</label>;
  }
  function setRecommended() {
    const recommended = status.capabilities.filter(item => !item.visual && item.tier !== 'exceptional');
    setDraft(current => ({ ...current, enabled: current.consent, enabledGroups: {
      ...current.enabledGroups, ...Object.fromEntries(recommended.map(item => [item.group, true])),
    }, enabledCapabilities: {
      ...current.enabledCapabilities, ...Object.fromEntries(recommended.map(item => [item.id, true])),
    } }));
  }
  if (!draft) return <Panel title="Intelligence settings"><p role="status">{message || 'Loading settings…'}</p>
    {message && <button type="button" className="quiet-button" onClick={load} disabled={busy}>Try again</button>}</Panel>;

  const groups = [...new Set(status.capabilities.map(item => item.group))];
  const total = key => status.usage.breakdown.reduce((sum, row) => sum + (row[key] ?? 0), 0);
  const remaining = Math.max(0, Math.min(Number(budget) * 1000000 - status.usage.used,
    appBudget === '' ? Infinity : Number(appBudget) * 1000000 - total('estimatedCharge') - total('uncertainCharge') - total('reserved')));
  return <div className="intelligence-settings">
    <Panel title="OpenAI connection">
      <div className="intelligence-connection"><strong>{status.synthetic ? 'Synthetic provider' : status.configured ? 'API key configured' : 'API key required'}</strong>
        <button className="quiet-button" type="button" onClick={testConnection} disabled={!status.configured || busy}>Test connection</button></div>
      <p className="low">Add or rotate <code>ECC_INTELLIGENCE_OPENAI_API_KEY</code> in the private host’s runtime secrets, then publish the runtime settings.</p>
      <p role="status">{connection}</p>
    </Panel>
    <form className="form intelligence-settings-form" onSubmit={save}>
      <Panel title="Capabilities">
        <div className="intelligence-fields">
          {toggle('consent', 'Allow selected engineering context to be sent to OpenAI')}
          {toggle('enabled', 'Enable ECC Intelligence')}
          <button type="button" className="quiet-button" onClick={setRecommended} disabled={!draft.consent}>Enable recommended capabilities</button>
          {groups.map(group => <details key={group}>
            <summary>{group.charAt(0).toUpperCase() + group.slice(1)} Intelligence · {status.capabilities.filter(item => item.group === group && draft.enabledCapabilities[item.id]).length} enabled</summary>
            <div className="intelligence-fields">
              <label className="intelligence-check"><input type="checkbox" checked={draft.enabledGroups[group] === true}
                onChange={event => change('enabledGroups', { ...draft.enabledGroups, [group]: event.target.checked })}/>Enable this group</label>
              {status.capabilities.filter(item => item.group === group).map(item => <label className="intelligence-check" key={item.id}>
                <input type="checkbox" checked={draft.enabledCapabilities[item.id] === true}
                  onChange={event => change('enabledCapabilities', { ...draft.enabledCapabilities, [item.id]: event.target.checked })}/>
                {item.label}</label>)}
            </div>
          </details>)}
        </div>
      </Panel>
      <Panel title="Budget and model routing">
        <div className="intelligence-fields">
          <div className="form-grid">
            <label>Monthly database limit (USD)<input type="number" min="0" max="1000" step="0.01" required value={budget} onChange={event => setBudget(event.target.value)}/></label>
            <label>Application limit (USD)<input type="number" min="0" max="1000" step="0.01" value={appBudget} onChange={event => setAppBudget(event.target.value)} placeholder="Use database limit"/></label>
          </div>
          <small>{status.budgetScope}. Separate databases account for spend independently.</small>
          <label>Routing mode<select value={draft.routing} onChange={event => change('routing', event.target.value)}>
            <option value="automatic">Automatic by capability</option><option value="explicit">Choose model per tier</option>
          </select></label>
          {draft.routing === 'explicit' && <div className="form-grid">{tiers.map(tier =>
            <label key={tier}>{tier.charAt(0).toUpperCase() + tier.slice(1)} model<select value={draft.models[tier]}
              onChange={event => change('models', { ...draft.models, [tier]: event.target.value })}>
              {status.models.map(model => <option key={model}>{model}</option>)}</select></label>)}</div>}
          {toggle('escalation', 'Allow explicitly eligible requests to use a more expensive tier')}
        </div>
      </Panel>
      <Panel title="Privacy and retention">
        <div className="intelligence-fields">
          {toggle('restricted', 'Allow approved private source excerpts and logs for eligible capabilities')}
          {toggle('visual', 'Allow approved visual evidence for eligible capabilities')}
          <p className="low">ECC redacts credentials and limits context before inference. Requests use provider storage disabled. OpenAI’s applicable retention policy still applies.</p>
          <div className="form-grid">
            <label>Derived result retention (days)<input type="number" min="1" max="365" required value={draft.resultDays}
              onChange={event => change('resultDays', event.target.valueAsNumber)}/></label>
            <label>Usage retention (days)<input type="number" min="31" max="730" required value={draft.usageDays}
              onChange={event => change('usageDays', event.target.valueAsNumber)}/></label>
          </div>
        </div>
      </Panel>
      <div className="form-actions intelligence-save"><button className="primary-button" disabled={busy || (draft.enabled && !draft.consent)}>Save Intelligence settings</button>
        <button type="button" className="quiet-button" onClick={load} disabled={busy}>Reload</button><p role="status">{message}</p></div>
    </form>
    <Panel id="intelligence-usage" title="Usage and expenditure" right={<span className="panel-meta">{status.usage.month} UTC</span>}>
      <dl className="intelligence-metrics">
        <div><dt>Analyses started</dt><dd>{count(total('requests'))}</dd></div>
        <div><dt>Cache hits</dt><dd>{count(total('cacheHits'))}</dd></div>
        <div><dt>Provider attempts</dt><dd>{count(total('attempts'))}</dd></div>
        <div><dt>Estimated cost</dt><dd>{formatMoney(total('estimatedCharge'))}</dd></div>
        <div><dt>Remaining at entered limits</dt><dd>{formatMoney(remaining)}</dd></div>
        <div><dt>Reserved</dt><dd>{formatMoney(total('reserved'))}</dd></div>
        <div><dt>Uncertain cost held</dt><dd>{formatMoney(total('uncertainCharge'))}</dd></div>
      </dl>
      <p className="low">Pricing version {status.usage.pricing}. Usage figures are estimates in USD. Reload for the latest accounting.</p>
      {status.usage.breakdown.length ? <div className="intelligence-usage">{status.usage.breakdown.map(row =>
        <details key={row.capability + row.model}>
          <summary>{status.capabilities.find(item => item.id === row.capability)?.label ?? row.capability} · {row.model} · {formatMoney(row.estimatedCharge)}</summary>
          <dl className="intelligence-metrics">
            {[
              ['Requests', row.requests], ['Provider attempts', row.attempts], ['Cache hits', row.cacheHits], ['Cache misses', row.requests],
              ['Failures', row.failures], ['Escalations', row.escalations], ['Input tokens', row.inputTokens],
              ['Output tokens', row.outputTokens], ['Cached input tokens', row.cachedTokens], ['Reasoning tokens', row.reasoningTokens],
              ['Mean latency (ms)', row.averageLatencyMs], ['Requests missing usage', row.missingUsage],
            ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{count(value)}</dd></div>)}
          </dl>
        </details>)}</div> : <p>No Intelligence requests recorded this month.</p>}
    </Panel>
  </div>;
}
