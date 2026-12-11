import { useEffect, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { intelligenceMessage, intelligenceRequest } from './intelligence-client.mjs';
import { encodeIcon } from './workspace-icon-manifest.mjs';
import { WorkspaceIcon } from './category-icon-picker.jsx';
import { taskHref } from './task-workspace.mjs';
import './intelligence.css';

function useSuggestions(headers) {
  const [status, setStatus] = useState(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const current = useRef(null);
  useEffect(() => {
    const controller = new AbortController();
    intelligenceRequest(null, headers, controller.signal).then(setStatus).catch(() => {
      if (!controller.signal.aborted) setStatus({ unavailable: true });
    });
    return () => { controller.abort(); current.current?.abort(); };
  }, [headers]);
  async function generate(capability, subject, fresh = false) {
    if (current.current) return;
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setMessage('');
    try {
      const data = await intelligenceRequest({ op: 'analyze', capability, subject,
        ...(fresh ? { operationId: crypto.randomUUID() } : {}) }, headers, controller.signal);
      if (data.state === 'READY') {
        setResult(data);
        return data;
      }
      setMessage(intelligenceMessage(data.state));
    } catch (error) {
      if (!controller.signal.aborted) setMessage(error.message);
    } finally {
      if (current.current === controller) {
        current.current = null;
        setBusy(false);
      }
    }
  }
  function cancel() {
    current.current?.abort();
    current.current = null;
    setBusy(false);
    setMessage('Generation canceled.');
  }
  const capabilities = status?.configured && status.settings?.enabled && status.settings?.enabledGroups.task ?
    status.capabilities.filter(item => item.group === 'task' && status.settings.enabledCapabilities[item.id]) : [];
  return { status, message, setMessage, busy, result, setResult, capabilities, generate, cancel };
}

const buildSuggestions = value => [
  ['title', 'Task title', value.title],
  ['objective', 'Tangible objective', value.objective && [
    value.objective, value.description, value.scope?.length ? 'Implementation scope\n' + value.scope.join('\n') : null,
    value.nonGoals?.length ? 'Non-goals\n' + value.nonGoals.join('\n') : null,
    value.risks?.length ? 'Risks to investigate\n' + value.risks.join('\n') : null,
  ].filter(Boolean).join('\n\n')],
  ['primary', 'Primary category', value.primary],
  ['priority', 'Priority', value.priority],
  ['criteria', 'Acceptance criteria', value.criteria?.join('\n')],
].filter(([, , suggestion]) => Boolean(suggestion));

export function TaskIntelligence({ headers, project, formRef, updateDraft, selectProject, canChooseProject, workstreamReceipts, activeWorkstream, onSelectWorkstream }) {
  const ai = useSuggestions(headers);
  const [intent, setIntent] = useState('');
  const [selection, setSelection] = useState('INT-01');
  const [edits, setEdits] = useState({});
  const [applied, setApplied] = useState({});
  const [snapshot, setSnapshot] = useState(null);
  const [resultIntent, setResultIntent] = useState('');
  const [keepSeparate, setKeepSeparate] = useState(false);
  const choices = ai.capabilities;
  const currentCapability = choices.some(item => item.id === selection) ? selection : choices[0]?.id;
  const unavailable = ai.status?.unavailable ? 'Intelligence is unavailable. Continue with the Task form.' :
    ai.status && !ai.status.configured ? intelligenceMessage('NOT_CONFIGURED') :
      ai.status && !choices.length ? intelligenceMessage('DISABLED') : null;
  const value = ai.result?.value;
  const display = ai.result?.presentation;

  function apply(field, suggestion, label) {
    const input = formRef.current?.elements.namedItem(field);
    if (!input) return;
    const before = input.value;
    input.value = suggestion;
    if (input.value !== suggestion) return;
    setApplied(history => ({ ...history, [field]: { before, suggestion } }));
    updateDraft();
    if (field !== 'dependencies' && activeWorkstream && !label.startsWith('Workstream')) onSelectWorkstream(null);
    ai.setMessage(label + ' applied. Review the Task before saving.');
  }
  function undo(field) {
    const input = formRef.current?.elements.namedItem(field);
    if (input && input.value === applied[field]?.suggestion) {
      input.value = applied[field].before;
      updateDraft();
    }
    setApplied(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => key !== field)));
  }
  async function generate(fresh) {
    const form = new FormData(formRef.current);
    const draft = { title: String(form.get('title') ?? '').slice(0, 160),
      objective: String(form.get('objective') ?? '').slice(0, 2400), criteria: String(form.get('criteria') ?? '').slice(0, 1600) };
    const currentIntent = intent.trim() || draft.objective.trim();
    const subject = { intent: currentIntent, ...(project?.id ? { projectId: project.id } : {}),
      ...(draft.title || draft.objective || draft.criteria ? { draft } : {}) };
    if (currentIntent.length < 4) {
      ai.setMessage('Describe the change or enter an objective in the Task form.');
      return;
    }
    // Repeating an unchanged analysis reuses its cache; regeneration is an explicit new operation.
    const result = await ai.generate(currentCapability, subject, fresh);
    if (result) {
      setSnapshot(draft);
      setResultIntent(intent);
      setKeepSeparate(false);
      // Keep any unsaved edits in the review fields until they are explicitly discarded.
    }
  }
  function fieldActions(field, label, suggestion) {
    const input = formRef.current?.elements.namedItem(field);
    if (!input) return null;
    return <div className="intelligence-actions">
      <button type="button" className="quiet-button" onClick={() => apply(field, suggestion, label)}>Apply {label.toLowerCase()}</button>
      {applied[field] && <button type="button" className="text-button" onClick={() => undo(field)}>Undo {label.toLowerCase()}</button>}
    </div>;
  }
  return <details id="intelligence-task-draft" className="intelligence-draft">
    <summary><Sparkles size={15} aria-hidden="true"/> Draft with Intelligence</summary>
    {unavailable ? <p className="low">{unavailable} <a href="#intelligence">Intelligence settings</a></p> :
      ai.status ? <div className="form">
        <label>Describe the intended change<textarea value={intent} maxLength={4500} onChange={event => setIntent(event.target.value)}/></label>
        <label>Assistance<select value={currentCapability ?? ''} onChange={event => setSelection(event.target.value)}>
          {choices.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>
        <div className="intelligence-actions">
          <button type="button" className="quiet-button" disabled={ai.busy} onClick={() => generate(false)}>
            {value ? 'Analyze current draft' : 'Generate suggestions'}</button>
          {value && <button type="button" className="quiet-button" disabled={ai.busy} onClick={() => generate(true)}>Regenerate</button>}
          {ai.busy && <button type="button" className="text-button" onClick={ai.cancel}>Cancel generation</button>}
          {value && <button type="button" className="text-button" onClick={() => { ai.setResult(null); setEdits({}); ai.setMessage('Suggestions cleared.'); }}>Clear suggestions</button>}
        </div>
      </div> : <p role="status">Checking Intelligence availability…</p>}
    <div role="status" aria-live="polite">{ai.busy ? 'Generating suggestions…' : ai.message}</div>
    {value && <section className="form intelligence-suggestions" aria-label="AI-assisted suggestions">
      <p className="low">{ai.result.synthetic ? 'Synthetic AI-assisted draft' : 'AI-assisted suggestions'}{ai.result.cached ? ' · reused analysis' : ''}.
        Review and apply each field to your Task.</p>
      <button className="text-button intelligence-review" type="button" onClick={() => formRef.current?.elements.namedItem('title')?.focus()}>
        Review Task fields</button>
      <details><summary>Compare with original draft</summary>
        {resultIntent && <p>{resultIntent}</p>}
        {snapshot && <dl>{Object.entries(snapshot).map(([field, original]) => original && <div key={field}>
          <dt>{field}</dt><dd>{original}</dd></div>)}</dl>}
      </details>
      {buildSuggestions(value).map(([field, label, suggestion]) => <div className="intelligence-suggestion" key={field}>
        {['primary', 'priority'].includes(field) ? <p><strong>{label}</strong> {suggestion}</p> :
          <label>Suggested {label.toLowerCase()}{field === 'title' ?
            <input maxLength={160} value={edits[field] ?? suggestion}
              onChange={event => setEdits(current => ({ ...current, [field]: event.target.value }))}/> :
            <textarea rows={field === 'objective' ? 5 : 3} value={edits[field] ?? suggestion}
              onChange={event => setEdits(current => ({ ...current, [field]: event.target.value }))}/>}</label>}
        {field === 'priority' && value.priorityReason && <p className="low">{value.priorityReason}</p>}
        {fieldActions(field, label, edits[field] ?? suggestion)}
      </div>)}
      {display?.project && <div className="intelligence-suggestion"><strong>Suggested project</strong>
        <p><a href={'#projects/' + display.project.id} target="_blank" rel="noreferrer">{display.project.name}</a> · {display.project.reason}</p>
        {canChooseProject && <button type="button" className="quiet-button" onClick={() => selectProject(display.project)}>Use this project</button>}</div>}
      {(display?.categories?.length > 0 || display?.icon || value.missing?.length > 0) && <details>
        <summary>Classification, icon and open questions</summary>
      {display?.categories?.length > 0 && <div className="intelligence-suggestion"><strong>Existing project categories</strong>
        <ul>{display.categories.map(item => <li key={item.id}>{item.name} · {item.reason}</li>)}</ul></div>}
      {display?.icon && <div className="intelligence-suggestion"><strong>Workspace icon</strong>
        <p><WorkspaceIcon size={15} id={encodeIcon(display.icon.id, 'project')}/> {display.icon.name} · {display.icon.reason}</p></div>}
      {value.missing?.length > 0 && <div className="intelligence-suggestion"><strong>Still to resolve</strong>
        <ul>{value.missing.map((item, index) => <li key={index}>{item}</li>)}</ul></div>}
      </details>}
      {display?.dependencies?.length > 0 && <div className="intelligence-suggestion"><strong>Suggested prerequisites</strong>
        <ul>{display.dependencies.map(item => <li key={item.id}><a href={taskHref(item.id)} target="_blank" rel="noreferrer">{item.name}</a> · {item.reason}
          <button type="button" className="text-button" onClick={() => {
            const existing = formRef.current.elements.namedItem('dependencies').value.split(',').map(value => value.trim()).filter(Boolean);
            apply('dependencies', [...new Set([...existing, item.id])].join(', '), 'Prerequisite');
          }}>Add prerequisite</button></li>)}</ul></div>}
      {display?.related?.length > 0 && !keepSeparate && <div className="intelligence-suggestion"><strong>Related Tasks</strong>
        <ul>{display.related.map(item => <li key={item.id}><a href={taskHref(item.id)} target="_blank" rel="noreferrer">{item.name}</a>
          {' · '}{item.origin ? item.origin + '. ' : ''}{item.exact ? 'Exact normalized title match. ' : item.terms?.length ? 'Shared terms: ' + item.terms.join(', ') + '. ' : ''}{item.reason}</li>)}</ul>
        <p className="low">Open a related Task in its own tab to review existing links or the owner’s Supersede action.</p>
        <button type="button" className="quiet-button" onClick={() => setKeepSeparate(true)}>Continue separately</button></div>}
      {value.parts && <div className="intelligence-suggestion"><strong>Proposed workstreams</strong>
        {value.parts.length ? <ol>{value.parts.map((part, index) => {
          const key = ai.result.id + ':' + index;
          const registered = workstreamReceipts[key];
          const prior = part.prerequisites.map(position => workstreamReceipts[ai.result.id + ':' + (position - 1)]);
          return <li key={part.title}>
          <strong>{part.title}</strong><p>{part.objective}</p><p>Ownership · {part.ownership}</p>
          <p>{part.prerequisites.length ? 'After workstream ' + part.prerequisites.join(', ') : 'Can run in parallel with other independent workstreams'}</p>
          {part.conflicts.length > 0 && <p>Shared constraints · {part.conflicts.join('; ')}</p>}
          <ul>{part.criteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ul>
          {registered ? <a href={taskHref(registered)} target="_blank" rel="noreferrer">Open registered Task</a> :
            <button type="button" className="quiet-button" aria-pressed={activeWorkstream === key}
              disabled={prior.some(id => !id)} onClick={() => {
                apply('title', part.title, 'Workstream title');
                apply('objective', [part.objective, 'Ownership\n' + part.ownership,
                  part.conflicts.length ? 'Shared constraints\n' + part.conflicts.join('\n') : null].filter(Boolean).join('\n\n'), 'Workstream objective');
                apply('criteria', part.criteria.join('\n'), 'Workstream criteria');
                if (prior.length) {
                  const dependencies = formRef.current.elements.namedItem('dependencies');
                  const existing = dependencies.value.split(',').map(item => item.trim()).filter(Boolean);
                  apply('dependencies', [...new Set([...existing, ...prior])].join(', '), 'Workstream prerequisites');
                }
                onSelectWorkstream(key);
              }}>Use as current draft</button>}
          {prior.some(id => !id) && <small>Register the required workstream first to link it as a prerequisite.</small>}
        </li>;
        })}</ol> : <p>Keep this work together.</p>}</div>}
      <details className="intelligence-evidence"><summary>Evidence and coverage</summary>
        <p>{ai.result.coverage} · <time dateTime={ai.result.createdAt}>{new Date(ai.result.createdAt).toLocaleString()}</time></p>
        <ul>{ai.result.sources.map(source => <li key={source.id}>{source.type} · {source.canonicalId}</li>)}</ul>
      </details>
    </section>}
  </details>;
}

export function IconIntelligence({ headers, type, onApply }) {
  const ai = useSuggestions(headers);
  if (!ai.capabilities.some(item => item.id === 'INT-13')) return null;
  return <div className="intelligence-icon-assist">
    <button type="button" className="quiet-button" disabled={ai.busy} onClick={event => {
      const data = new FormData(event.currentTarget.closest('form'));
      const intent = [data.get('name'), data.get('objective'), data.get('description')].filter(Boolean).join('\n').slice(0, 4500);
      if (intent.trim().length < 4) ai.setMessage('Enter a name or description for an icon suggestion.');
      else void ai.generate('INT-13', { intent, iconType: type });
    }}>Suggest an icon</button>
    <span role="status">{ai.busy ? 'Generating icon suggestion…' : ai.message}</span>
    {ai.result?.presentation?.icon && <button type="button" className="text-button"
      onClick={() => onApply(encodeIcon(ai.result.presentation.icon.id, type))}>Apply AI-assisted icon: {ai.result.presentation.icon.name}</button>}
  </div>;
}
