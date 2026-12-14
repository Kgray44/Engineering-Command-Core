import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, ArrowDown, ArrowRight, ArrowUp, BarChart3, Boxes, ChevronRight, CircleAlert,
  GitPullRequest, Layers3, ListTodo, Menu, PanelLeftClose, PanelLeftOpen, Plus, Radio,
  RefreshCw, Search, Settings2, ShieldCheck, Workflow, X,
} from 'lucide-react';
import { activityHref } from './github-activity.mjs';
import { searchWorkspace } from './workspace-search.mjs';

export const workspaceNavigation = [
  ['Workspace', [
    ['overview', 'Overview', Activity], ['projects', 'Projects', Boxes],
    ['tasks', 'Task Control Center', ListTodo],
  ]],
  ['Operations', [
    ['operations', 'Execution', Radio], ['activity', 'Activity', Activity], ['verifier', 'The Verifier', ShieldCheck],
    ['merge', 'Merge Workspace', GitPullRequest], ['system', 'System status', Radio],
  ]],
  ['Repository', [['pulls', 'Pull requests', GitPullRequest], ['runs', 'CI runs', Workflow], ['changelog', 'Release notes', ListTodo]]],
  ['Intelligence', [['analytics', 'Engineering analytics', BarChart3], ['memory', 'Engineering Memory', Layers3]]],
  ['Configuration', [['settings', 'Settings', Settings2], ['delivery-settings', 'Delivery settings', Settings2], ['intelligence', 'Intelligence settings', Settings2]]],
];

export const workspaceDestination = Object.fromEntries([
  ...workspaceNavigation.flatMap(([, rows]) => rows.map(([id]) => [
    id, id === 'pulls' || id === 'runs' ? activityHref(id) : id === 'delivery-settings' ? '#merge?view=settings' : '#' + id,
  ])),
  ['create', '#create'],
]);

export function readSidebarOverride() {
  try {
    const value = localStorage.getItem('ecc.sidebar');
    return value === 'compact' || value === 'expanded' ? value : null;
  } catch { return null; }
}

export function persistSidebarOverride(value) {
  try {
    if (value === null) localStorage.removeItem('ecc.sidebar');
    else localStorage.setItem('ecc.sidebar', value);
  } catch {}
}

export function WorkspaceSidebar({ active, navigate, attention, preference, onToggle }) {
  const compact = preference === 'compact';
  const [mobile, setMobile] = useState(false);
  const toggle = () => onToggle(compact ? 'expanded' : 'compact');
  const mobileToggle = useRef(null);
  return <aside className="sidebar ecc-sidebar" data-compact={compact} data-mobile={mobile}
    onKeyDown={event => {
      if (event.key === 'Escape' && mobile) {
        setMobile(false);
        mobileToggle.current?.focus();
      }
    }}>
    <div className="brand ecc-brand">
      <button type="button" className="ecc-brand-home" onClick={() => { setMobile(false); navigate('overview'); }}
        aria-label="Engineering Command Core home">
        <span className="brand-logo"><Layers3 size={20} strokeWidth={1.7}/></span>
        <span className="ecc-brand-name">Engineering<br/>Command Core</span>
      </button>
      <button type="button" className="ecc-rail-toggle" aria-label={compact ? 'Expand sidebar' : 'Collapse sidebar'}
        title={compact ? 'Expand sidebar' : 'Collapse sidebar'} onClick={toggle}>
        {compact ? <PanelLeftOpen size={16}/> : <PanelLeftClose size={16}/>}
      </button>
      <button ref={mobileToggle} type="button" className="ecc-mobile-toggle" aria-expanded={mobile}
        aria-controls="ecc-navigation" aria-label={mobile ? 'Close workspace navigation' : 'Open workspace navigation'}
        onClick={() => setMobile(value => !value)}>{mobile ? <X size={21}/> : <Menu size={21}/>}</button>
    </div>
    <nav id="ecc-navigation" aria-label="Workspace navigation">
      {workspaceNavigation.map(([group, rows]) => <div className="ecc-nav-group" key={group}>
        <span className="ecc-nav-label">{group}</span>
        {rows.map(([id, label, Icon]) => <button key={id} type="button"
          className={'nav-link' + (id === active ? ' selected' : '')}
          aria-current={id === active ? 'page' : undefined} aria-label={label} title={label}
          onClick={() => { setMobile(false); navigate(id); }}>
          <Icon size={16} strokeWidth={1.75} aria-hidden="true"/>
          <span className="ecc-nav-text">{label}</span>
          {attention > 0 && id === 'operations' && <span className="ecc-nav-count" aria-hidden="true">{attention}</span>}
        </button>)}
      </div>)}
    </nav>
  </aside>;
}

function RepositoryScope({ repository, application, demo, headers }) {
  const [applications, setApplications] = useState(null);
  const [unavailable, setUnavailable] = useState(false);
  const request = useRef(null);
  useEffect(() => () => request.current?.abort(), []);
  const load = async () => {
    if (applications || request.current) return;
    const stop = new AbortController();
    request.current = stop;
    setUnavailable(false);
    try {
      const response = await fetch('/api/applications', { cache:'no-store', headers, signal:stop.signal });
      if (!response.ok) throw Error('Application scope unavailable');
      const data = await response.json();
      if (!stop.signal.aborted) setApplications(Array.isArray(data.applications) ? data.applications : []);
    } catch {
      if (!stop.signal.aborted) setUnavailable(true);
    } finally {
      if (request.current === stop) request.current = null;
    }
  };
  const identity = demo ? 'Demo workspace' : repository || 'Local workspace';
  if (demo || !application) return <span className="ecc-repository">
    <Layers3 size={14} aria-hidden="true"/><span>{identity}</span>
  </span>;
  return <details className="ecc-scope" onToggle={event=>{if(event.currentTarget.open)void load()}}>
    <summary className="ecc-repository" aria-label={'Repository scope: '+identity}>
      <Layers3 size={14} aria-hidden="true"/><span>{identity}</span><ChevronRight size={12} aria-hidden="true"/>
    </summary>
    <div className="ecc-scope-menu">
      <strong>Repository scope</strong>
      {unavailable && <span>Other repository scopes are unavailable.</span>}
      {!unavailable && applications===null && <span aria-live="polite">Loading repositories…</span>}
      {applications?.map(item=>item.id===application.id
        ? <span className="ecc-scope-current" key={item.id}>{item.repository} <small>Current</small></span>
        : <a key={item.id} href={item.origin+'/'}>{item.repository} <ArrowRight size={13} aria-hidden="true"/></a>)}
    </div>
  </details>;
}

export function WorkspaceToolbar({ breadcrumbs, repository, application, headers, feedStatus, refreshedAt, revision,
  demo, onMode, onRefresh, onSearch, onCreate, showCreate, keepLive, actionSlot, assistant }) {
  return <div className="ecc-toolbar">
    <div className="ecc-toolbar-context">
      <RepositoryScope repository={repository} application={application} demo={demo} headers={headers}/>
      <nav className="ecc-crumbs" aria-label="Breadcrumb">
        {breadcrumbs.map(({ label, href }, index) => <React.Fragment key={index}>
          <ChevronRight size={12} aria-hidden="true"/>
          {href ? <a href={href}>{label}</a> : <span aria-current="page">{label}</span>}
        </React.Fragment>)}
      </nav>
    </div>
    <div className="header-actions ecc-toolbar-actions">
      <button type="button" className="ecc-search-trigger" onClick={onSearch} aria-label="Search workspace">
        <Search size={16} aria-hidden="true"/><span>Search</span><kbd>Ctrl K</kbd>
      </button>
      {assistant}
      <div className="ecc-freshness" data-kind={demo ? 'demo' : feedStatus}
        title={[refreshedAt && 'Last feed received ' + new Date(refreshedAt).toLocaleString(),
          revision && 'Revision ' + revision].filter(Boolean).join('\n') || undefined}>
        <span className="ecc-feed-dot" aria-hidden="true"/>
        {demo ? 'Simulated data' : ({ current:'Live', loading:'Syncing', stale:'Stale', offline:'Unavailable' })[feedStatus]}
      </div>
      {!keepLive && <div className="mode-toggle" role="group" aria-label="Data mode">
        {['Live', 'Demo'].map(label => <button key={label} type="button" className={demo === (label === 'Demo') ? 'on' : ''}
          aria-pressed={demo === (label === 'Demo')} onClick={() => onMode(label === 'Demo')}>{label}</button>)}
      </div>}
      <button type="button" className="icon-button ecc-refresh" aria-label="Refresh records" title="Refresh records"
        onClick={onRefresh}><RefreshCw size={16} aria-hidden="true"/></button>
      {showCreate && <button type="button" className="primary-button ecc-new-task" onClick={onCreate} aria-label="New task">
        <Plus size={16} aria-hidden="true"/><span>New task</span>
      </button>}
      <div className="ecc-workspace-action" ref={actionSlot}/>
    </div>
  </div>;
}

export function WorkspaceSearch({ requestClose, entries, projectState, navigate }) {
  const dialog = useRef(null);
  const search = useRef(null);
  const optionList = useRef(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const results = useMemo(() => searchWorkspace(entries, query), [entries, query]);
  const activeIndex = Math.min(selected, Math.max(results.length - 1, 0));
  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement;
    element.showModal();
    search.current.focus();
    return () => {
      element.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    optionList.current?.children[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);
  const open = entry => {
    if (!entry) return;
    requestClose();
    if (entry.kind === 'Go to') navigate(entry.id);
    else window.location.hash = entry.href;
  };
  return <dialog ref={dialog} className="ecc-command" aria-labelledby="ecc-command-title"
    onCancel={event => { event.preventDefault(); requestClose(); }}
    onClick={event => { if (event.target === event.currentTarget) requestClose(); }}>
    <div className="ecc-command-inner">
      <h2 id="ecc-command-title" className="ecc-sr-only">Search Engineering Command Core</h2>
      <div className="ecc-command-field">
        <Search size={20} aria-hidden="true"/>
        <input ref={search} role="combobox" aria-label="Find Tasks, Projects and repository activity"
          aria-autocomplete="list" aria-expanded="true" aria-controls="ecc-search-results"
          aria-activedescendant={results.length ? 'ecc-result-' + activeIndex : undefined}
          value={query} placeholder="Find Tasks, Projects, evidence, and more"
          onChange={event => { setQuery(event.target.value); setSelected(0); }}
          onKeyDown={event => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              if (results.length) {
                const step = event.key === 'ArrowDown' ? 1 : -1;
                setSelected((activeIndex + step + results.length) % results.length);
              }
            }
            if (event.key === 'Enter' && results.length) {
              event.preventDefault();
              open(results[activeIndex]);
            }
          }}/>
        <button type="button" className="ecc-key-button" aria-label="Close search" onClick={requestClose}>Esc</button>
      </div>
      <div className="ecc-command-results" role="listbox" id="ecc-search-results" ref={optionList}
        aria-label={query.trim() ? 'Matching records' : 'Workspace destinations'}>
        {results.map((entry, index) => <div role="option" aria-selected={index === activeIndex}
          key={entry.key} id={'ecc-result-' + index} className="ecc-command-result"
          onPointerMove={() => setSelected(index)} onClick={() => open(entry)}>
          <span className="ecc-result-kind">{entry.kind}</span>
          <span className="ecc-result-name"><strong>{entry.title}</strong>{entry.context && <small>{entry.context}</small>}</span>
          <ArrowRight size={15} aria-hidden="true"/>
        </div>)}
      </div>
      {!results.length && <p className="ecc-command-empty" role="status">
        <CircleAlert size={16} aria-hidden="true"/> No matching records in this workspace.
      </p>}
      <div className="ecc-command-footer">
        <span>{projectState === 'loading' ? 'Indexing Projects…' : projectState === 'error' ? 'Project source unavailable' : 'Current workspace records'}</span>
        <span aria-hidden="true"><ArrowUp size={13}/><ArrowDown size={13}/> Move <kbd>Enter</kbd> Open</span>
      </div>
    </div>
  </dialog>;
}
