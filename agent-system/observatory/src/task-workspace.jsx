import {codexThreadHref} from './task-engine-client.mjs';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Activity, ArrowDown, ArrowRight, ChevronRight, Columns3, Copy, Filter, GitBranch, ListTree, Plus, Rows3, Search, X } from 'lucide-react';
import {taskActivityHref} from './github-activity.mjs';
import {taskEngineeringActivity} from './task-activity.mjs';
import { useCardMotion } from './card-motion.jsx';
import { attemptMatchesEvidence, criterionEvidenceStatus, evidenceClaimStatus } from './evidence-status.mjs';
import { attemptJournal } from './task-attempts.mjs';
import { dependencyGraph, organizeTasks, taskAttemptHref, taskEvidenceHref, taskHref, taskSectionHref, taskSections, workLabels } from './task-workspace.mjs';
import { taskUsageAccounting } from './task-usage-accounting.mjs';
import { formatReferenceCost } from './openai-pricing.mjs';
import './task-experience.css';

export const defaultTaskFilters = { query: '', source: 'all', state: 'all', repository: '', project: '', priority: '', category: '', sort: 'newest', group: 'none' };
const labels = value => value.replaceAll('_', ' ');
const date = value => value ? new Date(value).toLocaleDateString() : 'Unavailable';

export function TaskRows({ tasks, controls, related, activityFor, Status, overviewResults }) {
  const reduce = useReducedMotion();
  const interaction = useCardMotion(true);
  return <ul className="task-rows">
    <AnimatePresence initial={false}>
      {tasks.map(task => {
        const control = Object.hasOwn(controls, task.id) ? controls[task.id] : null;
        const activity = activityFor(task);
        const result = overviewResults?.get(task.id);
        const attempts = related(task.id, 'attempt').length;
        const reports = related(task.id, 'evidence').length;
        return <motion.li key={task.id} layout={reduce ? false : 'position'}
          initial={reduce ? false : { opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }}
          exit={reduce ? undefined : { opacity: 0 }} transition={{ duration: reduce ? 0 : .18 }}>
          <motion.a className="task-row" href={taskHref(task.id)} {...interaction}>
            <span className="task-row-title">
              <strong>{task.title}</strong>
              <small>{task.classification?.primary ?? 'Class unavailable'} · {date(task.created_at)}</small>
            </span>
            <span className="task-row-state"><small>Task state</small><Status value={result?.queued ? 'queued' : task.state==='verifying'&&activity.recovered?'candidate_recovered':task.state}/></span>
            <span className="task-priority">{control ? control.priority + ' priority' : 'Priority unavailable'}</span>
            <span className="task-counts"><TaskActivityLabel activity={activity}/><small>{attempts} {attempts === 1 ? 'attempt' : 'attempts'} · {reports} imported {reports === 1 ? 'report' : 'reports'}</small></span>
            <span className="task-row-action">{control ? 'Manage' : 'Inspect'}<ChevronRight size={15} aria-hidden="true"/></span>
          </motion.a>
          {result && (result.artifact || result.observedMs != null || result.observedTokens != null) &&
            <div className="task-row-results">
              {result.artifact && <a href={result.artifact.uri} target="_blank" rel="noreferrer"
                aria-label={'Open artifact for ' + task.title}>Open artifact <ArrowRight size={13} aria-hidden="true"/></a>}
              {(result.observedMs != null || result.observedTokens != null) &&
                <a href={taskHref(task.id)} aria-label={'Inspect latest attempt telemetry for ' + task.title}>
                  {result.observedTokens != null ? result.observedTokens.toLocaleString() + ' observed tokens' : null}
                  {result.observedTokens != null && result.observedMs != null ? ' · ' : null}
                  {result.observedMs != null ? (result.observedMs / 1000).toLocaleString(undefined, { maximumFractionDigits:2 }) + ' s observed' : null}
                </a>}
            </div>}
        </motion.li>;
      })}
    </AnimatePresence>
  </ul>;
}

export function TaskSectionNav({taskId, section, visible}) {
  const navigation=useRef(null);
  useEffect(()=>{
    const rail=navigation.current;
    const active=rail?.querySelector('[aria-current="page"]');
    if(!active||rail.scrollWidth<=rail.clientWidth)return;
    const bounds=rail.getBoundingClientRect();
    const item=active.getBoundingClientRect();
    if(item.left<bounds.left)rail.scrollLeft-=bounds.left-item.left+4;
    if(item.right>bounds.right)rail.scrollLeft+=item.right-bounds.right+4;
  },[section]);
  return <nav ref={navigation} className="task-section-nav task-workspace-nav" aria-label="Task sections">
    {Object.entries(taskSections).filter(([key])=>visible.includes(key)).map(([key,label])=>
      <a href={taskSectionHref(taskId,key)} key={key} aria-current={section===key?'page':undefined}>{label}</a>)}
  </nav>;
}

export function TaskSection({id, section, preload=false, children}) {
  const [visited,setVisited]=useState(false);
  const region=useRef(null);
  const current=id===section;
  useEffect(()=>{
    if(!current)return;
    setVisited(true);
    if(id==='overview'||/[?](?:event|attempt|evidence)=/.test(window.location.hash))return;
    const frame=requestAnimationFrame(()=>{
      const heading=region.current?.querySelector('h2,h3');
      if(heading){heading.tabIndex=-1;heading.focus({preventScroll:true});}
    });
    return ()=>cancelAnimationFrame(frame);
  },[id,current]);
  return <div ref={region} className="task-workspace-section" hidden={!current} role="region" aria-label={taskSections[id]}>
    {(current||visited||preload)&&children}
  </div>;
}

export function TaskTechnicalValue({value}) {
  const [status,setStatus]=useState('');
  if (!value) return <span>Unavailable</span>;
  async function copy() {
    try { await navigator.clipboard.writeText(value); setStatus('Copied'); }
    catch { setStatus('Select the value to copy'); }
  }
  return <span className="task-technical-value">
    <code title={value}>{value}</code>
    <button className="text-button" type="button" onClick={copy} aria-label={'Copy '+value}><Copy size={13} aria-hidden="true"/></button>
    <span role="status">{status}</span>
  </span>;
}

export function TaskIdentity({task, project, projectId, priority, activity, attempt, attemptLive, state, Status}) {
  const elapsed=Date.parse(attempt?.finished_at)-Date.parse(attempt?.started_at);
  const activeElapsed=attemptLive&&attempt?.state==='running'?Date.now()-Date.parse(attempt.started_at):null;
  const duration=Number.isFinite(elapsed)&&elapsed>=0?(elapsed/1000).toLocaleString(undefined,{maximumFractionDigits:3})+' s'
    :Number.isFinite(activeElapsed)&&activeElapsed>=0?Math.floor(activeElapsed/1000).toLocaleString()+' s since observed start':null;
  return <section className="task-identity" aria-label="Task identity">
    <div className="task-identity-scope">
      {projectId&&<a href={'#projects/'+projectId}>{project?.name??'Associated project'}</a>}
      {task.repository&&<span>{task.repository}</span>}
      <Status value={state}/>
    </div>
    <dl>
      <div><dt>Priority</dt><dd>{priority??'Unavailable'}</dd></div>
      <div><dt>Classification</dt><dd>{[task.classification?.primary,...(task.classification?.secondary??[])].filter(Boolean).join(' · ')||'Unavailable'}</dd></div>
      <div><dt>Activity</dt><dd><TaskActivityLabel activity={activity}/></dd></div>
      {attempt&&<div><dt>Latest attempt</dt><dd><a href={taskAttemptHref(task.id,attempt.id)}>Attempt {attempt.attempt_number}</a>
        <small>{[attempt.executor??attempt.provider,duration].filter(Boolean).join(' · ')}</small>
      </dd></div>}
    </dl>
  </section>;
}

const taskMilestoneLabels={
  register:'Registered',publish:'Published proposal',admit:'Admitted',claim:'Attempt claimed',
  finished:'Candidate submitted',recover_candidate:'Candidate recovered',failed:'Execution failed',
  accept:'Owner accepted',reject:'Candidate rejected',retry:'Retry queued',reopen:'Reopened',
  pause:'Pause requested',resume:'Resumed',cancel:'Cancellation requested',archive:'Archived',
};

export function TaskLifecycleHistory({taskId, audits}) {
  const milestones=[...new Map(audits
    .filter(item=>Object.hasOwn(taskMilestoneLabels,item.kind)&&Number.isFinite(Date.parse(item.at)))
    .map(item=>[item.operation_id,item])).values()]
    .sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)).slice(-5);
  if(!milestones.length)return null;
  return <ol className="task-lifecycle-strip" aria-label="Recorded lifecycle milestones">
    {milestones.map(({at,kind,operation_id})=><li key={operation_id}>
      <a href={taskHref(taskId)+'?event='+encodeURIComponent('audit:'+operation_id)}>{taskMilestoneLabels[kind]}</a>
      <time dateTime={at} title={at}>{displayTime(at)}</time>
    </li>)}
  </ol>;
}

export function TaskDevelopmentNotes({notes,category,format}) {
  const [query,setQuery]=useState('');
  const [selected,setSelected]=useState('');
  const categories=[...new Set(notes.map(note=>note.development_note.category))];
  const search=query.trim().toLowerCase();
  const visible=notes.filter(note=>(!selected||note.development_note.category===selected)&&
    (!search||note.development_note.text.toLowerCase().includes(search)));
  if(!notes.length)return <p className="muted">No notes recorded.</p>;
  return <>
    <div className="task-ledger-filters">
      <label className="search"><Search size={15} aria-hidden="true"/><input type="search" value={query} onChange={event=>setQuery(event.target.value)}
        aria-label="Search development notes" placeholder="Search notes"/></label>
      <label>Category <select value={selected} onChange={event=>setSelected(event.target.value)}>
        <option value="">All categories</option>{categories.map(value=><option key={value} value={value}>{category(value)}</option>)}
      </select></label>
    </div>
    {visible.length?<ol className="task-development-notes task-note-feed">{visible.map(note=><li key={note.event_id}>
      <div><strong>{category(note.development_note.category)}</strong><time dateTime={note.occurred_at}>{format(note.occurred_at)}</time></div>
      <p>{note.development_note.text}</p>
      <details><summary>Source record</summary><dl className="github-facts">
        <div><dt>Event</dt><dd><code>{note.event_id}</code></dd></div>
        <div><dt>Attempt</dt><dd>{note.attempt_id?<code>{note.attempt_id}</code>:'Unavailable'}</dd></div>
        <div><dt>Revision</dt><dd><code>{note.revision}</code></dd></div>
      </dl></details>
    </li>)}</ol>:<p role="status">No notes match these filters.</p>}
  </>;
}

const taskModes = [['table','Table',Rows3],['board','Board',Columns3],['activity','Activity',Activity],['timeline','Timeline',ListTree]];
const taskListPageSize = 40;
const taskFilterLabels = {source:'Source',state:'State',repository:'Repository',project:'Project',priority:'Priority',category:'Classification',sort:'Sort',group:'Group'};
const activityOrder = ['active','reportedRunning','issues','review','waiting','unlinked','succeeded','accepted','archived'];
const taskSort = [['newest','Newest first'],['oldest','Oldest first'],['priority','Highest priority'],['title','Title']];
const taskGroup = [['none','None'],['state','State'],['category','Category']];
const taskOption = value => [value,labels(value)];

function TaskTable({items, rows, Status, sort, setSort}) {
  const dateSorted = ['oldest','newest'].includes(sort);
  return <><p className="task-table-scroll-help">Scroll the table for priority, activity, and timestamps.</p>
  <div className="task-table-scroll" tabIndex={0} role="region" aria-label="Task registry table">
    <table className="task-registry-table">
      <thead><tr>
        <th scope="col" aria-sort={sort==='title'?'ascending':undefined}><button type="button" onClick={()=>setSort('title')}>Task</button></th>
        <th scope="col">State</th>
        <th scope="col" aria-sort={sort==='priority'?'descending':undefined}><button type="button" onClick={()=>setSort('priority')}>Priority</button></th>
        <th scope="col">Activity and evidence</th>
        <th scope="col" aria-sort={dateSorted?(sort==='newest'?'descending':'ascending'):undefined}><button type="button" onClick={()=>setSort(sort==='newest'?'oldest':'newest')}>Created</button></th>
      </tr></thead>
      <tbody>{items.map(task=>{
        const row=rows.get(task.id);
        const action=row.control?'Manage':'Inspect';
        return <tr key={task.id}>
          <th scope="row"><a href={taskHref(task.id)} aria-label={task.title+' · '+action}>{task.title}<ChevronRight size={14} aria-hidden="true"/></a>
            <small>{[task.projectName,task.repository,task.classification?.primary].filter(Boolean).join(' · ')}</small></th>
          <td><Status value={row.state}/></td><td>{row.control?.priority??'Unavailable'}</td>
          <td><strong>{row.activity.label}</strong><small>{row.attempts} attempts · {row.reports} imported reports{row.executor?' · '+row.executor:''}</small></td>
          <td>{task.created_at?<time dateTime={task.created_at} title={task.created_at}>{date(task.created_at)}</time>:'Unavailable'}</td>
        </tr>;
      })}</tbody>
    </table>
  </div></>;
}

function BoardCard({task, row, Status}) {
  return <li><a href={taskHref(task.id)} aria-label={task.title+' · '+(row.control?'Manage':'Inspect')}>
    <strong>{task.title}</strong>
    <small>{[task.projectName,task.repository,task.classification?.primary].filter(Boolean).join(' · ')}</small>
    <Status value={row.state}/>
    <span>{row.activity.label}</span>
    <small>{[row.control?.priority?row.control.priority+' priority':null,row.executor,row.attempts+' attempts',row.reports+' imported reports'].filter(Boolean).join(' · ')}</small>
  </a></li>;
}

function TaskCollectionTimeline({items,rows}) {
  const points=items.flatMap(task=>{
    const recent=rows.get(task.id).activity;
    return [{task,at:task.created_at,label:'Task registered'},
      ...(recent.at?[{task,at:recent.at,label:recent.label}]:[])];
  }).filter(point=>Number.isFinite(Date.parse(point.at)));
  points.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
  return points.length?<ol className="task-collection-timeline">{points.map((point,index)=>
    <li key={point.task.id+':'+point.label}>
      {(index===0||date(point.at)!==date(points[index-1].at))&&<strong>{date(point.at)}</strong>}
      <time dateTime={point.at} title={point.at}>{new Date(point.at).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})}</time>
      <a href={taskSectionHref(point.task.id,'activity')}>{point.task.title}</a><span>{point.label}</span>
    </li>)}</ol>:<p className="low">No dated Task observations are available.</p>;
}

export function TaskExplorer({tasks,controls,related,activityFor,Status,Panel,onCreate,loading,filters,setFilters,work,workActivity,projects=[],summaries}) {
  const [mode,setMode]=useState(()=>{
    const fallback=matchMedia('(max-width: 520px)').matches?'activity':'table';
    try { const saved=localStorage.getItem('ecc.task.presentation'); return taskModes.some(([value])=>value===saved)?saved:fallback; }
    catch { return fallback; }
  });
  const [limit,setLimit]=useState(taskListPageSize);
  const [openFilters,setOpenFilters]=useState(false);
  const source=useMemo(()=>{
    const projectsById=new Map(projects.map(project=>[project.id,project]));
    return tasks.map(task=>{
      const id=summaries?.get(task.id)?.project_id;
      return id?{...task,projectId:id,projectName:projectsById.get(id)?.name}:task;
    });
  },[tasks,projects,summaries]);
  const groups=useMemo(()=>{
    const groups=organizeTasks(source,{...filters,work},controls,workActivity.byTask);
    if(mode!=='activity'||filters.sort!=='newest')return groups;
    const rank=task=>{
      const index=activityOrder.indexOf(workActivity.byTask.get(task.id));
      return index===-1?activityOrder.length:index;
    };
    return groups.map(([label,items])=>[label,items.sort((a,b)=>rank(a)-rank(b))]);
  },[source,filters,controls,work,workActivity,mode]);
  const items=groups.flatMap(([,group])=>group);
  const shown=items.slice(0,limit);
  const shownIds=new Set(shown.map(task=>task.id));
  const rows=new Map(shown.map(task=>{
    const activity=activityFor(task);
    const attempts=related(task.id,'attempt');
    const attempt=attempts.reduce((latest,item)=>!latest||item.attempt_number>latest.attempt_number?item:latest,null);
    return [task.id,{
      activity, control:controls[task.id],
      state:task.state==='verifying'&&activity.recovered?'candidate_recovered':task.state,
      attempts:attempts.length,reports:related(task.id,'evidence').length,
      executor:attempt?.executor??attempt?.provider,
    }];
  }));
  const byState=Object.groupBy(shown,task=>task.state??'unavailable');
  const queueViews=['all','active','waiting','review','issues','accepted','archived'];
  if(work!=='all'&&!queueViews.includes(work))queueViews.splice(-1,0,work);
  const options = {
    source:[['all','All Tasks'],['private','Manageable private proposals']],
    state:[['all',work==='all'?'Current Tasks':'Any state in view'],...new Set([...tasks.map(task=>task.state).filter(Boolean),...(filters.state==='all'?[]:[filters.state])])].map(option=>Array.isArray(option)?option:taskOption(option)),
    repository:[['','Any repository'],...Array.from(new Set(tasks.map(task=>task.repository).filter(Boolean))).sort().map(value=>[value,value])],
    project:[['','Any project'],...projects.map(project=>[project.id,project.name])],
    priority:[['','Any priority'],...['urgent','high','normal','low'].map(taskOption)],
    category:[['','Any classification'],...Array.from(new Set(tasks.map(task=>task.classification?.primary).filter(Boolean))).sort().map(taskOption)],
    sort:taskSort, group:taskGroup,
  };
  function update(name,value) {
    setLimit(taskListPageSize);
    setFilters(previous=>({...previous,[name]:value}));
  }
  function selectMode(value) {
    setMode(value);
    try { localStorage.setItem('ecc.task.presentation',value); } catch { /* The mode still works for this visit. */ }
  }
  const activeFilters=Object.keys(taskFilterLabels).filter(key=>filters[key]&&filters[key]!==defaultTaskFilters[key]);
  return <Panel title="Task explorer" className="task-explorer" right={<button className="primary-button" type="button" onClick={onCreate}>
    <Plus size={16} aria-hidden="true"/> Create proposal
  </button>}>
    <nav className="task-work-filters" aria-label="Task activity views">
      {queueViews.map(view=><a key={view} className="quiet-button task-work-filter" href={taskHref(undefined,view)}
        aria-current={work===view?'page':undefined}
        onClick={event=>{if(!event.ctrlKey&&!event.metaKey&&!event.altKey&&!event.shiftKey)update('state','all');}}>
        {view==='all'?'Current Tasks':workLabels[view]}
        <span>{view==='all'?tasks.length-workActivity.counts.archived:workActivity.counts[view]}</span>
      </a>)}
    </nav>
    <div className="task-explorer-tools">
      <label className="search"><Search size={16} aria-hidden="true"/>
        <input name="query" type="search" aria-label="Search" value={filters.query} onChange={event=>update('query',event.target.value)} placeholder="Title, objective, repository, or ID"/>
      </label>
      <button className="quiet-button" type="button" aria-expanded={openFilters} aria-controls="task-filter-fields" onClick={()=>setOpenFilters(open=>!open)}>
        <Filter size={15} aria-hidden="true"/> Filters{activeFilters.length>0&&' ('+activeFilters.length+')'}
      </button>
      <div className="task-view-picker" role="group" aria-label="Task presentation">
        {taskModes.map(([value,label,Icon])=><button className="quiet-button" type="button" aria-pressed={mode===value} key={value} onClick={()=>selectMode(value)}>
          <Icon size={15} aria-hidden="true"/> {label}
        </button>)}
      </div>
    </div>
    <div className="task-filters task-explorer-filter-fields" id="task-filter-fields" hidden={!openFilters}>
      {Object.entries(taskFilterLabels).map(([name,label])=><label key={name}>{label}
        <select name={name} aria-label={label} value={filters[name]} onChange={event=>update(name,event.target.value)}>
          {options[name].map(([value,title])=><option value={value} key={value}>{title}</option>)}
        </select>
      </label>)}
    </div>
    <div className="task-result-bar">
      <span role="status">{items.length} of {tasks.length} Tasks</span>
      {activeFilters.map(key=><button type="button" className="task-filter-chip" key={key} onClick={()=>update(key,defaultTaskFilters[key])}
        aria-label={'Clear '+taskFilterLabels[key].toLowerCase()+' filter'}>
        {options[key].find(([value])=>value===filters[key])?.[1]??filters[key]} <X size={12} aria-hidden="true"/>
      </button>)}
      {(activeFilters.length>0||filters.query||work!=='all')&&<a className="text-button" href={taskHref()}
        onClick={()=>{setLimit(taskListPageSize);setFilters(defaultTaskFilters);}}>Reset filters</a>}
    </div>
    {!loading&&!items.length&&<div className="task-explorer-empty"><Search size={20} aria-hidden="true"/><p>{tasks.length?'No Tasks match these filters.':'No Tasks in the current feed.'}</p></div>}
    {shown.length>0&&mode==='board'&&<div className="task-board" aria-label="Board by current Task state">
      {Object.entries(byState).map(([state,group])=><section key={state} aria-label={labels(state)}>
        <h3><Status value={state}/> <span>{group.length}</span></h3>
        <ul>{group.map(task=><BoardCard key={task.id} task={task} row={rows.get(task.id)} Status={Status}/>)}</ul>
      </section>)}
    </div>}
    {shown.length>0&&mode==='timeline'&&<TaskCollectionTimeline items={shown} rows={rows}/>}
    {['activity','table'].includes(mode)&&groups.map(([label,group])=>{
      const visible=group.filter(task=>shownIds.has(task.id));
      if(!visible.length)return null;
      return <section key={label} className="task-group" aria-label={labels(label)}>
        {filters.group!=='none'&&<h3>{labels(label)} <span>{visible.length} of {group.length}</span></h3>}
        {mode==='table'?<TaskTable items={visible} rows={rows} Status={Status} sort={filters.sort} setSort={value=>update('sort',value)}/>:
          <TaskRows tasks={visible} controls={controls} related={related} activityFor={activityFor} Status={Status}/>}
      </section>;
    })}
    {items.length>limit&&<button className="quiet-button" type="button" onClick={()=>setLimit(count=>count+taskListPageSize)}>Show more Tasks ({items.length-limit} remaining)</button>}
  </Panel>;
}

export function useTaskFilters() {
  return useState(defaultTaskFilters);
}

export function PrerequisiteChecks({graph,Status}) {
  const nodes=[...graph.upstream.map(node=>({...node,type:'Task'})),...graph.capabilities.map(node=>({...node,type:'Capability'}))];
  return nodes.length>0&&<ul className="dependency-nodes" aria-label="Prerequisite checks">{nodes.map(node=>
    <li key={node.type+':'+node.id}><span><small>{node.type}{node.milestone==='merged'?' · Requires merge into main':''}</small> {node.task?.title??node.id}</span><Status value={node.status}/></li>
  )}</ul>;
}

export function TaskDependencies({task,tasks,lifecycle,summaries,Status}) {
  const graph=dependencyGraph(task,tasks,{lifecycle,summaries});
  const renderNodes = (nodes, empty, showStatus) => nodes.length ? <ul className="dependency-nodes">
    {nodes.map(node => <li key={node.id}>
      <span>{node.task ? <a href={taskHref(node.id)}>{node.task.title}</a> : <span className="mono">{node.id}</span>}
        {showStatus&&node.milestone==='merged'&&<small> · Requires merge into main</small>}</span>
      <Status value={showStatus ? node.status : node.task?.state}/>
    </li>)}
  </ul> : <p className="low">{empty}</p>;
  return <>
    <div className="dependency-graph">
      <div><h3>Prerequisite Tasks</h3>{renderNodes(graph.upstream, 'None declared', true)}</div>
      <ArrowDown className="dependency-arrow" size={19} aria-hidden="true"/>
      <div className="dependency-focus"><GitBranch size={16} aria-hidden="true"/><strong>{task.title}</strong></div>
      <ArrowDown className="dependency-arrow" size={19} aria-hidden="true"/>
      <div><h3>Dependent Tasks</h3>{renderNodes(graph.downstream, 'None in the current feed', false)}</div>
    </div>
    <h3 className="subheading">Required capabilities</h3>
    {graph.capabilities.length>0 ? <ul className="dependency-nodes" aria-label="Required capabilities">
      {graph.capabilities.map(node=><li key={node.id}><span>{node.id}{node.reason==='attested'&&<small> · Owner attested</small>}</span>
        <Status value={node.status}/></li>)}
    </ul> : <p className="low">None declared</p>}
  </>;
}

export function TaskCapabilitySummary({ manageable }) {
  return <div className="task-capabilities">
    <h3>Execution controls</h3>
    <p>{manageable ? 'Proposal state and editing are available below.' : 'This source publishes Task records for inspection.'}</p>
    <dl>
      <div><dt>Schedule and dispatch</dt><dd>Unavailable from this Task source</dd></div>
      <div><dt>Pause, resume, stop and retry</dt><dd>Unavailable from this Task source</dd></div>
    </dl>
    <a className="text-button" href="#tasks">Browse Tasks <ArrowRight size={14} aria-hidden="true"/></a>
  </div>;
}

export function TaskActivityLabel({ activity }) {
  return <span className="task-activity-label"><strong>{activity.label}</strong>{activity.at&&<time dateTime={activity.at}>{new Date(activity.at).toLocaleString()}</time>}</span>;
}

const displayTime = value => value==null||!Number.isFinite(new Date(value).getTime())
  ? 'Unavailable' : new Date(value).toLocaleString();

export function TaskAttemptHistory({ attempts, events, audits, evidence, Status }) {
  const [expanded,setExpanded]=useState({});
  const reduce=useReducedMotion();
  if (!attempts.length) return <p>No execution attempt has been linked to this Task yet.</p>;
  return <ol className="task-attempt-records">{[...attempts].reverse().map(attempt=>{
    const history=attemptJournal(attempt,events,audits,evidence);
    const {supervision}=history;
    const elapsed=Date.parse(attempt.finished_at)-Date.parse(attempt.started_at);
    const conversation=codexThreadHref(attempt);
    const count=expanded[attempt.id]??8;
    return <li className="record task-attempt-card" key={attempt.id} id={'task-attempt-'+attempt.id}>
      <div className="record-title"><h3 tabIndex={-1}>Attempt {attempt.attempt_number}</h3><Status value={attempt.state}/></div>
      <dl className="github-facts">
        <div><dt>Executor</dt><dd>{[attempt.executor??attempt.provider,attempt.model].filter(Boolean).join(' / ')||'Unavailable from source'}</dd></div>
        <div><dt>Started</dt><dd>{displayTime(attempt.started_at)}</dd></div>
        <div><dt>Finished</dt><dd>{displayTime(attempt.finished_at)}</dd></div>
        {Number.isFinite(elapsed)&&elapsed>=0&&<div><dt>Elapsed</dt><dd>{(elapsed/1000).toLocaleString(undefined,{maximumFractionDigits:3})} s</dd></div>}
        {Number.isFinite(attempt.deadline)&&<div><dt>Attempt deadline</dt><dd>{displayTime(attempt.deadline)}</dd></div>}
        {supervision.leaseUntil!==null&&<div><dt>{attempt.state==='running'?'Lease deadline':'Last lease deadline'}</dt>
          <dd>{displayTime(supervision.leaseUntil)}</dd></div>}
        {supervision.lastRenewal&&<div><dt>Last successful lease renewal</dt>
          <dd><time dateTime={supervision.lastRenewal}>{displayTime(supervision.lastRenewal)}</time></dd></div>}
        {supervision.provider&&<div><dt>Last observed Codex turn state</dt>
          <dd>{labels(supervision.provider.state)} · <time dateTime={supervision.provider.at}>{displayTime(supervision.provider.at)}</time></dd></div>}
        {supervision.progress&&<div><dt>Last recorded execution progress</dt>
          <dd>{supervision.progress.label} · <time dateTime={supervision.progress.at}>{displayTime(supervision.progress.at)}</time></dd></div>}
        {supervision.recovery&&<div><dt>Recovery</dt><dd>{supervision.recovery}</dd></div>}
        {supervision.recoveryUntil!==null&&<div><dt>Saved candidate recovery deadline</dt>
          <dd>{displayTime(supervision.recoveryUntil)}</dd></div>}
        <div><dt>Base revision</dt><dd><code>{attempt.revision}</code></dd></div>
        {attempt.candidate_revision&&<div><dt>Candidate revision</dt><dd><code>{attempt.candidate_revision}</code></dd></div>}
        {attempt.checkpoint_revision&&<div><dt>Checkpoint revision</dt><dd><code>{attempt.checkpoint_revision}</code></dd></div>}
        {attempt.branch&&<div><dt>Branch</dt><dd><code>{attempt.branch}</code></dd></div>}
        {conversation&&<div><dt>Codex conversation</dt><dd><a href={conversation}><code>{attempt.session_id}</code></a></dd></div>}
      </dl>
      {conversation&&<details className="task-attempt-log">
        <summary>Continue from the worker host</summary>
        <p>Use the same Codex account and session store after the worker has stopped.</p>
        <code>codex resume --include-non-interactive {attempt.session_id}</code>
      </details>}
      {attempt.failure_diagnosis&&<div className="notice error">
        <strong>{attempt.state==='orphaned'?'Execution interrupted':'Failure'}
          {attempt.failure_kind?' · '+labels(attempt.failure_kind):''}</strong>
        <span>{attempt.failure_diagnosis}</span></div>}
      {attempt.checkout_diagnostic&&<dl className="github-facts">
        <div><dt>Checkout ID</dt><dd><code>{attempt.task_id}</code></dd></div>
        <div><dt>Stage</dt><dd>{labels(attempt.checkout_diagnostic.stage)}</dd></div>
        <div><dt>Provisioning duration</dt><dd>{attempt.checkout_diagnostic.duration_ms.toLocaleString()} ms</dd></div>
        <div><dt>Retryable failure</dt><dd>{attempt.checkout_diagnostic.retryable?'Yes':'No'}</dd></div>
        <div><dt>Recovery required</dt><dd>{attempt.checkout_diagnostic.recovery_required?'Yes':'No'}</dd></div>
      </dl>}
      <details className="task-attempt-log" open={attempt===attempts.at(-1)}>
        <summary>Execution log · {history.events.length} recorded events</summary>
        {history.events.length>0?<ol>{history.events.slice(0,count).map(event=>
          <motion.li key={event.id} initial={reduce?false:{opacity:0,y:3}} animate={{opacity:1,y:0}}>
            <div><strong>{labels(event.title??'Execution event')}</strong> <small>{event.source}{event.status?' · '+labels(event.status):''}</small></div>
            <time dateTime={event.at}>{displayTime(event.at)}</time>
            {event.reason&&<p>{event.reason}</p>}
            {event.metrics.length>0&&<ul>{event.metrics.map((metric,index)=><li key={index}>
              {labels(metric.name)} · {metric.availability==='unavailable'?'Unavailable':metric.value??'Unavailable'} {metric.unit} · {metric.availability}
            </li>)}</ul>}
          </motion.li>)}</ol>:<p>No lifecycle receipts or trace events are linked to this attempt.</p>}
        {history.events.length>count&&<button type="button" className="quiet-button" onClick={()=>setExpanded(previous=>({...previous,[attempt.id]:count+16}))}>Show earlier events</button>}
      </details>
      <details className="task-attempt-log">
        <summary>Reported evidence · {history.evidence.length} records</summary>
        {history.evidence.length>0?<ul className="task-links">{history.evidence.map(item=><li key={item.id}>
          <strong>{item.criterion_id} · {labels(item.kind)}</strong><Status value={evidenceClaimStatus(item,attempts)}/>
          <small>Revision <code>{item.revision}</code></small><EvidenceArtifact artifact={item.artifact}/>
        </li>)}</ul>:<p>No evidence records are linked to this attempt and revision.</p>}
      </details>
    </li>;
  })}</ol>;
}

export function TaskAttemptComparison({task,canonical,attempts,events,evidence,pricing,Status}) {
  const [left,setLeft]=useState(null);
  const [right,setRight]=useState(null);
  const [open,setOpen]=useState(false);
  if(attempts.length<2)return null;
  const selected=[attempts.find(item=>item.id===left)??attempts.at(-2),attempts.find(item=>item.id===right)??attempts.at(-1)];
  const usage=open?taskUsageAccounting({task,canonical,attempts,events,pricing}):null;
  const keys=[['Input tokens','inputTokens'],['Cached input tokens','cachedInputTokens'],['Output tokens','outputTokens']];
  return <details className="task-attempt-comparison" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>Compare attempts</summary>
    {usage&&<>
    <div className="task-ledger-filters">
      {selected.map((attempt,index)=><label key={index}>{index?'Second attempt':'First attempt'}
        <select value={attempt.id} onChange={event=>(index?setRight:setLeft)(event.target.value)}>
          {[...attempts].reverse().map(item=><option key={item.id} value={item.id}>Attempt {item.attempt_number} · {labels(item.state)}</option>)}
        </select>
      </label>)}
    </div>
    <p className="low">Compare scope and candidate identity before interpreting timing or token differences.</p>
    <div className="task-table-scroll" role="region" aria-label="Scrollable attempt comparison" tabIndex={0}>
      <table className="task-registry-table task-comparison-table" aria-label="Attempt comparison">
        <thead><tr><th scope="col">Measure</th>{selected.map((item,index)=><th scope="col" key={index}><a href={taskAttemptHref(task.id,item.id)}>Attempt {item.attempt_number}</a></th>)}</tr></thead>
        <tbody>
          <tr><th scope="row">Outcome</th>{selected.map((item,index)=><td key={index}><Status value={item.state}/></td>)}</tr>
          <tr><th scope="row">Elapsed time</th>{selected.map((item,index)=>{
            const ms=Date.parse(item.finished_at)-Date.parse(item.started_at);
            return <td key={index}>{Number.isFinite(ms)&&ms>=0?(ms/1000).toLocaleString(undefined,{maximumFractionDigits:3})+' s':'Unavailable'}</td>;
          })}</tr>
          {keys.map(([label,key])=><tr key={key}><th scope="row">{label}</th>{selected.map((item,index)=>{
            const row=usage.rows.find(entry=>entry.attemptId===item.id&&entry.revision===item.revision);
            return <td key={index}>{row?.observed?.[key]?.toLocaleString()??'Unavailable'}</td>;
          })}</tr>)}
          <tr><th scope="row">OpenAI API reference estimate</th>{selected.map((item,index)=>{
            const quote=usage.referencePrice.attempts.find(entry=>entry.attemptId===item.id);
            return <td key={index}>{quote?<a href={quote.source} target="_blank" rel="noreferrer">{formatReferenceCost(quote.usd)}</a>:'Unavailable'}</td>;
          })}</tr>
          <tr><th scope="row">Revision-bound evidence</th>{selected.map((item,index)=><td key={index}>{evidence.filter(record=>attemptMatchesEvidence(item,record)).length}</td>)}</tr>
          <tr><th scope="row">Execution configuration</th>{selected.map((item,index)=><td key={index}>{[item.execution_identity?.provider??item.executor??item.provider,item.execution_identity?.model??item.model].filter(Boolean).join(' · ')||'Unavailable'}</td>)}</tr>
          <tr><th scope="row">Base revision</th>{selected.map((item,index)=><td key={index}><code>{item.revision}</code></td>)}</tr>
          <tr><th scope="row">Candidate revision</th>{selected.map((item,index)=><td key={index}>{item.candidate_revision?<code>{item.candidate_revision}</code>:'Unavailable'}</td>)}</tr>
        </tbody>
      </table>
    </div>
    </>}
  </details>;
}

export function TaskAcceptanceMatrix({task,canonical,evidence,attempts,reviewed,Status}) {
  const revision=canonical?.attempts?.at(-1)?.candidate_revision??task.revision;
  return <section aria-label="Task acceptance criteria">{(task.acceptance?.criteria??[]).map(criterion=>{
    const reports=evidence.filter(item=>item.criterion_id===criterion.id);
    const review=reviewed.get(criterion.id);
    return <article className="record" key={criterion.id}>
      <div className="record-title"><strong>{criterion.id}</strong>
        <Status value={review?'owner_accepted':criterionEvidenceStatus(reports,revision,attempts)}/></div>
      <p>{criterion.description}</p>
      {review?<div className="task-review-summary">
        <small>Accepted revision <code>{review.revision}</code></small>
        {review.at&&<small>Owner review <time dateTime={review.at}>{displayTime(review.at)}</time></small>}
        {review.uri&&<EvidenceArtifact artifact={{uri:review.uri}}/>}
      </div>:<small>{reports.length} reported {reports.length===1?'record':'records'}{canonical?.lifecycle.state==='verifying'?' · Awaiting owner review':''}</small>}
      {reports.length>0&&<details className="task-criterion-records"><summary>Supporting evidence ({reports.length})</summary>
        <ul>{reports.map(item=><li key={item.id}>
          <Status value={evidenceClaimStatus(item,attempts)}/>
          <a href={taskEvidenceHref(task.id,item.id)}>{labels(item.kind)} · <code>{item.id}</code></a>
          {attempts.some(attempt=>attemptMatchesEvidence(attempt,item))&&<a href={taskAttemptHref(task.id,item.attempt_id)}>Open attempt</a>}
          <EvidenceArtifact artifact={item.artifact}/>
        </li>)}</ul>
      </details>}
    </article>;
  })}</section>;
}

function EvidenceArtifact({ artifact }) {
  const uri = artifact?.uri;
  if (!uri) return <span>No artifact reference was recorded.</span>;
  const internal = taskActivityHref(uri);
  if (internal) return <a href={internal}>Open linked activity</a>;
  try {
    const url = new URL(uri);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search) {
      return <a href={url.href} target="_blank" rel="noreferrer">Open evidence artifact</a>;
    }
  } catch { /* Local references are displayed as private identifiers only. */ }
  return <details><summary>Private artifact · link unavailable</summary>{uri.startsWith('private-artifact:') && <code>{uri}</code>}</details>;
}

export function TaskEvidenceLedger({ task, evidence, attempts, reviewed, reviewNotes, events, telemetrySource, requestedEvidence, Status }) {
  const [query,setQuery]=useState('');
  const [kind,setKind]=useState('');
  const [attemptId,setAttemptId]=useState('');
  const [oldest,setOldest]=useState(false);
  const hasRequestedRecord=evidence.some(item=>item.id===requestedEvidence);
  useEffect(()=>{
    if(!hasRequestedRecord)return;
    setQuery('');
    setKind('');
    setAttemptId('');
    const frame=requestAnimationFrame(()=>{
      const record=document.getElementById('task-evidence-'+requestedEvidence);
      record?.focus({preventScroll:true});
      record?.scrollIntoView({block:'start'});
    });
    return ()=>cancelAnimationFrame(frame);
  },[requestedEvidence,hasRequestedRecord]);
  const criteria = new Map((task.acceptance?.criteria ?? []).map(item => [item.id,item.description]));
  const {verificationReports} = taskEngineeringActivity({task,attempts,events,telemetrySource});
  const missing=requestedEvidence&&!hasRequestedRecord&&<p role="status">This evidence record is unavailable in the current Task feed.</p>;
  if (!evidence.length && !reviewed.length && !verificationReports.length) return missing||<p>No verification results have been linked to this Task yet.</p>;
  const search=query.trim().toLowerCase();
  const ordered = evidence.filter(item=>(!kind||item.kind===kind)&&(!attemptId||item.attempt_id===attemptId)&&
    [criteria.get(item.criterion_id),item.criterion_id,item.id,item.revision,item.result].join(' ').toLowerCase().includes(search))
    .sort((a,b)=>(oldest?-1:1)*String(b.observed_at??b.created_at).localeCompare(String(a.observed_at??a.created_at)));
  return <>
    {missing}
    {reviewed.length>0&&<section aria-label="Owner review receipts"><h3>Owner review</h3>
      {reviewNotes&&<p className="objective">{reviewNotes.split(/(\s+)/).map((part,index)=>{
        if(!part.startsWith('https://'))return part;
        try{
          const url=new URL(part);
          if(url.username||url.password||url.search)return part;
          const internal=taskActivityHref(url.href);
          return <a key={index} href={internal??url.href} target={internal?undefined:'_blank'} rel={internal?undefined:'noreferrer'}>{part}</a>;
        }catch{return part;}
      })}</p>}
      <ul className="task-links">{reviewed.map(item=> <li key={item.criterion_id}>
      <strong>{criteria.get(item.criterion_id) ?? item.criterion_id}</strong><small>Reviewed revision <code>{item.revision}</code></small>
      {item.at&&<small>Owner review <time dateTime={item.at}>{displayTime(item.at)}</time></small>}
      {item.uri&&<EvidenceArtifact artifact={{uri:item.uri}}/>}
    </li>)}</ul></section>}
    {evidence.length>0&&<div className="task-ledger-filters">
      <label className="search"><Search size={15} aria-hidden="true"/><input type="search" aria-label="Search evidence" placeholder="Criterion, ID, or revision" value={query} onChange={event=>setQuery(event.target.value)}/></label>
      <label>Type <select value={kind} onChange={event=>setKind(event.target.value)}>
        <option value="">All types</option>{[...new Set(evidence.map(item=>item.kind))].sort().map(value=><option key={value} value={value}>{labels(value)}</option>)}
      </select></label>
      <label>Attempt <select value={attemptId} onChange={event=>setAttemptId(event.target.value)}>
        <option value="">All attempts</option>{attempts.map(attempt=><option key={attempt.id} value={attempt.id}>Attempt {attempt.attempt_number}</option>)}
      </select></label>
      <label>Sort evidence <select value={oldest?'oldest':'newest'} onChange={event=>setOldest(event.target.value==='oldest')}>
        <option value="newest">Newest first</option><option value="oldest">Oldest first</option>
      </select></label>
    </div>}
    {evidence.length>0&&ordered.length===0&&<p role="status">No reported evidence matches these filters.</p>}
    {ordered.map(item=>{
      const attempt = attempts.find(run=>attemptMatchesEvidence(run,item));
      const stamp = item.observed_at ?? item.created_at;
      return <article className="record task-links" key={item.id} id={'task-evidence-'+item.id} tabIndex={-1} data-linked={item.id===requestedEvidence||undefined}>
        <div className="record-title"><strong>{criteria.get(item.criterion_id) ?? item.criterion_id}</strong><Status value={evidenceClaimStatus(item,attempts)}/></div>
        <dl className="github-facts">
          <div><dt>Evidence type</dt><dd>{labels(item.kind)}{item.synthetic ? ' · Synthetic' : ''}</dd></div>
          <div><dt>Attempt</dt><dd>{attempt ? <a href={taskAttemptHref(task.id,attempt.id)}>Attempt {attempt.attempt_number}</a> : 'No matching attempt in the feed'}</dd></div>
          <div><dt>{item.observed_at?'Observed':'Recorded'}</dt><dd>{stamp?new Date(stamp).toLocaleString():'Unavailable'}</dd></div>
          <div><dt>Evidence revision</dt><dd><code>{item.revision}</code></dd></div>
        </dl>
        <EvidenceArtifact artifact={item.artifact}/>
      </article>;
    })}
    {verificationReports.length>0&&<section aria-label="Reported verification activity">
      <h3>Reported verification activity</h3>
      {verificationReports.map(item=><details className="record" key={item.id}>
        <summary>{item.title} · <time dateTime={item.at}>{displayTime(item.at)}</time></summary>
        <dl className="github-facts">
          {item.details.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
      </details>)}
    </section>}
  </>;
}

export function RawTaskRecord({ records }) {
  const [open, setOpen] = useState(false);
  const [copied,setCopied]=useState(false);
  const raw=open?JSON.stringify(records,null,2):'';
  return <details onToggle={event => setOpen(event.currentTarget.open)}><summary>Inspect raw records</summary>{open&&<>
    <button className="text-button" type="button" onClick={()=>navigator.clipboard.writeText(raw).then(()=>setCopied(true),()=>setCopied(false))}><Copy size={14} aria-hidden="true"/> Copy raw records</button>
    {copied&&<span role="status"> Copied</span>}
    <pre className="json" tabIndex={0} aria-label="Raw Task JSON">{raw}</pre>
  </>}</details>;
}
