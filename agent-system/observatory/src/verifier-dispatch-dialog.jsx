import React, {useEffect, useRef, useState} from 'react';
import {ArrowRight, Plus, Search, ShieldCheck, X} from 'lucide-react';
import {scopeLabel, shortId, statusLabel, verifierRequest} from './verifier-dashboard-data.mjs';

function CandidateButton({candidate, selected, onSelect}) {
  return <button type="button" className="verifier-candidate" aria-pressed={selected} onClick={onSelect}>
    <span><strong>{candidate.title ?? candidate.task_id}</strong>
      <small>{scopeLabel(candidate) || candidate.task_id}</small></span>
    <span>{candidate.review_state ? statusLabel(candidate.review_state) :
      candidate.eligible ? 'Ready for review' : 'Ineligible'}
      <code title={candidate.revision}>{shortId(candidate.revision)}</code></span>
  </button>;
}

export function ProjectSelects({projects, projectId, subprojectId, onProject, onSubproject}) {
  const roots = projects.filter(project => !project.parent_project_id);
  const byId = new Map(projects.map(project => [project.id, project]));
  function isInProject(project) {
    const visited = new Set();
    for (let current = project; current && !visited.has(current.id); current = byId.get(current.parent_project_id)) {
      if (current.id === projectId) return true;
      visited.add(current.id);
    }
    return false;
  }
  const descendants = projects.filter(project => project.parent_project_id && (!projectId || isInProject(project)));
  const title = project => project.name ?? project.title ?? project.id;
  return <>
    {roots.length > 0 && <label>Project
      <select value={projectId} onChange={event => onProject(event.target.value)}>
        <option value="">All Projects</option>
        {roots.map(project => <option key={project.id} value={project.id}>{title(project)}</option>)}
      </select>
    </label>}
    {descendants.length > 0 && <label>Subproject
      <select value={subprojectId} onChange={event => onSubproject(event.target.value)}>
        <option value="">All Subprojects</option>
        {descendants.map(project => <option key={project.id} value={project.id}>{title(project)}</option>)}
      </select>
    </label>}
  </>;
}

export function VerifierDispatchDialog({headers, taskId, projects, runHref, onClose, onQueued}) {
  const dialog = useRef(null);
  const pending = useRef(false);
  const dryRunIds = useRef(new Map());
  const [q, setQuery] = useState('');
  const [projectId, setProjectId] = useState('');
  const [subprojectId, setSubprojectId] = useState('');
  const [page, setPage] = useState(1);
  const [found, setFound] = useState({candidates: [], total: 0, state: 'loading'});
  const [selected, setSelected] = useState(null);
  const [result, setResult] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    const request = new AbortController();
    setFound(previous => ({...previous, state: 'loading'}));
    const timer = window.setTimeout(async () => {
      try {
        const data = await verifierRequest({headers, signal:request.signal, params: {
          view:'candidates', task_id:taskId, project_id:projectId, subproject_id:subprojectId, q:q.trim(), page,
        }});
        if (request.signal.aborted) return;
        const candidates = Array.isArray(data.candidates) ? data.candidates : [];
        setFound({...data, candidates, state:'ready'});
        if (taskId && candidates.length === 1) setSelected(candidates[0]);
      } catch {
        if (!request.signal.aborted) setFound(previous => ({...previous, state:'error'}));
      }
    }, q ? 240 : 0);
    return () => {
      window.clearTimeout(timer);
      request.abort();
    };
  }, [headers, page, projectId, q, subprojectId, taskId]);

  function updateFilter(setFilter, value) {
    setSelected(null);
    setError('');
    setPage(1);
    setFilter(value);
  }

  function close() {
    dialog.current?.close();
    onClose();
  }

  const mayReverify = Boolean(selected?.review_id && selected.can_reverify);
  async function submit(event) {
    event.preventDefault();
    if (pending.current || (!mayReverify && (!selected?.eligible || selected.review_id))) return;
    pending.current = true;
    setSubmitting(true);
    setError('');
    try {
      const existing = selected.review_id;
      if (mayReverify && !dryRunIds.current.has(existing)) dryRunIds.current.set(existing, crypto.randomUUID());
      const body = mayReverify ? {op:'reverify', id:existing, operation_id:dryRunIds.current.get(existing)} : {
        op:'enroll', task_id:selected.task_id, attempt_id:selected.attempt_id, revision:selected.revision,
      };
      const data = await verifierRequest({headers, body});
      const review = data.review;
      if (!review?.id || review.task_id !== selected.task_id || review.attempt_id !== selected.attempt_id ||
          review.revision !== selected.revision) {
        throw Error('The server did not confirm enrollment.');
      }
      setResult(review);
      onQueued(review);
    } catch (failure) {
      setError(failure.status === 409 ? 'Eligibility changed. Close this dialog and reopen it to reload Tasks.' :
        'The request could not be confirmed. You can retry the same request.');
    } finally {
      pending.current = false;
      setSubmitting(false);
    }
  }

  const pages = found.page_size ? Math.ceil(found.total / found.page_size) : 1;
  return <dialog ref={dialog} className="verifier-launch" aria-labelledby="verifier-launch-title"
    onCancel={event => {event.preventDefault(); if (!pending.current) close();}}
    onKeyDown={event => {
      if (event.key !== 'Escape' || event.target.type !== 'search') return;
      event.preventDefault();
      if (!pending.current) close();
    }}>
    <form onSubmit={submit}>
      <div className="verifier-dialog-heading">
        <div>
          <h2 id="verifier-launch-title">New verification</h2>
          <p>Choose a Task candidate and preview the verification scope.</p>
        </div>
        <button type="button" className="icon-button" aria-label="Close new verification" disabled={submitting}
          onClick={close}><X size={18} aria-hidden="true"/></button>
      </div>
      {result ? <div className="verifier-launch-result" role="status">
        <ShieldCheck size={26} aria-hidden="true"/>
        <div><strong>Verification request recorded</strong><p>{statusLabel(result.state)} · {result.id}</p></div>
        <a className="primary-button" href={runHref(result.id)} onClick={close}>
          Open verification <ArrowRight size={15} aria-hidden="true"/>
        </a>
      </div> : <>
        {!taskId && <div className="verifier-dialog-filters">
          <label className="verifier-input-with-icon">Search Tasks
            <span><Search size={15} aria-hidden="true"/><input autoFocus type="search" value={q} maxLength={120}
              placeholder="Task title or ID" onChange={event => updateFilter(setQuery, event.target.value)}/></span>
          </label>
          <ProjectSelects projects={projects} projectId={projectId} subprojectId={subprojectId}
            onProject={value => {setSubprojectId(''); updateFilter(setProjectId, value);}}
            onSubproject={value => updateFilter(setSubprojectId, value)}/>
        </div>}
        <div className="verifier-candidate-results" aria-busy={found.state === 'loading'}>
          {found.state === 'loading' && <p role="status">Loading Task candidates…</p>}
          {found.state === 'error' && <p role="status">Could not load Task candidates.</p>}
          {found.state === 'ready' && !found.candidates.length && <p role="status">
            {taskId ? 'This Task was not found in the current repository.' : 'No Tasks match these filters.'}
          </p>}
          {found.state === 'ready' && found.candidates.map(candidate => <CandidateButton
            key={candidate.task_id} candidate={candidate}
            selected={candidate.task_id === selected?.task_id}
            onSelect={() => {setError(''); setSelected(candidate);}}/>)}
        </div>
        {pages > 1 && <div className="verifier-pagination" aria-label="Candidate pages">
          <button type="button" className="quiet-button" disabled={page <= 1}
            onClick={() => {setSelected(null); setPage(page - 1);}}>Previous</button>
          <span>Page {page} of {pages}</span>
          <button type="button" className="quiet-button" disabled={page >= pages}
            onClick={() => {setSelected(null); setPage(page + 1);}}>Next</button>
        </div>}
        {selected && <section className="verifier-candidate-preview" aria-label="Verification request preview">
          <h3>Request preview</h3>
          <dl>
            <div><dt>Task</dt><dd>{selected.title ?? selected.task_id}</dd></div>
            <div><dt>Task state</dt><dd>{statusLabel(selected.state)}</dd></div>
            <div><dt>Project</dt><dd>{scopeLabel(selected) || 'Unassigned'}</dd></div>
            <div><dt>Repository</dt><dd>{selected.repository ?? 'Unreported'}</dd></div>
            <div><dt>Candidate</dt><dd>{selected.revision ? <code>{selected.revision}</code> : 'Unreported'}</dd></div>
            <div><dt>Scope</dt><dd>{mayReverify ? 'Diagnostic reverification' : 'Standard independent verification'}</dd></div>
            <div><dt>Worker</dt><dd>Independent verifier with repository access</dd></div>
            <div><dt>Authority</dt><dd>{mayReverify ? 'Diagnostic assessment only' : 'Independent assessment only'}</dd></div>
          </dl>
          {selected.blocker && <p>{selected.blocker}</p>}
          {selected.review_id && <a className="text-button" href={runHref(selected.review_id)} onClick={close}>
            Open existing verification <ArrowRight size={14} aria-hidden="true"/>
          </a>}
        </section>}
        {error && <p className="notice error" role="alert">{error}</p>}
        <div className="verifier-dialog-actions">
          <button type="button" className="quiet-button" onClick={close} disabled={submitting}>Close</button>
          <button type="submit" className="primary-button"
            disabled={submitting || (!mayReverify && (!selected?.eligible || Boolean(selected?.review_id)))}>
            <Plus size={16} aria-hidden="true"/>{submitting ? 'Queuing verification…' :
              mayReverify ? 'Queue diagnostic reverification' : 'Queue independent review'}
          </button>
        </div>
      </>}
    </form>
  </dialog>;
}
