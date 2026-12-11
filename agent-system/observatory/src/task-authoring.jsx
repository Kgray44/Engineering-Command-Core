import React, { useRef, useState } from 'react';
import { Plus, Search } from 'lucide-react';

export function TaskProjectPicker({projects, project, onChange}) {
  const [query,setQuery]=useState('');
  const byId=new Map(projects.map(item=>[item.id,item]));
  function path(item) {
    const names=[];
    const seen=new Set();
    while(item&&!seen.has(item.id)){
      names.unshift(item.name);
      seen.add(item.id);
      item=byId.get(item.parent_project_id);
    }
    return names.join(' / ');
  }
  const options=projects.filter(item=>item.status!=='archived')
    .map(item=>({id:item.id,name:path(item)})).sort((a,b)=>a.name.localeCompare(b.name));
  const visible=options.filter(item=>item.id===project?.id||item.name.toLowerCase().includes(query.trim().toLowerCase()));
  if(project&&!visible.some(item=>item.id===project.id))visible.push(project);
  if(!options.length&&!project)return null;
  return <div className="task-authoring-picker">
    <div>
      <label>Find a project <input type="search" value={query} onChange={event=>setQuery(event.target.value)} placeholder="Name or parent project"/></label>
      <label>Project <select aria-label="Project" value={project?.id??''} onChange={event=>onChange(byId.get(event.target.value)??null)}>
        <option value="">No project</option>
        {visible.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
    </div>
    {query&&!visible.length&&<p role="status">No projects match this search.</p>}
  </div>;
}

export function TaskPrerequisitePicker({tasks, label, currentTaskId, initialValue='', readOnly=false, onFieldsChange}) {
  const input=useRef(null);
  const [query,setQuery]=useState('');
  const [selected,setSelected]=useState('');
  const search=query.trim().toLowerCase();
  const candidates=tasks.filter(item=>item.id!==currentTaskId&&(!search||
    [item.title,item.id,item.repository].join(' ').toLowerCase().includes(search)));
  const visible=candidates.slice(0,30);
  function add() {
    if(!visible.some(item=>item.id===selected)||!input.current)return;
    const field=input.current;
    const ids=field.value.split(',').map(item=>item.trim()).filter(Boolean);
    if(!ids.includes(selected)){
      field.value=[...ids,selected].join(', ');
      onFieldsChange(field.form);
    }
    setSelected('');
    setQuery('');
  }
  return <>
    {!readOnly&&tasks.length>0&&<div className="task-authoring-picker">
      <label>Find a prerequisite <span className="search"><Search size={15} aria-hidden="true"/>
        <input type="search" value={query} onChange={event=>{setQuery(event.target.value);setSelected('');}} placeholder="Task title or ID"/>
      </span></label>
      <div>
        <label>Prerequisite Task <select aria-label="Prerequisite Task" value={selected} onChange={event=>setSelected(event.target.value)}>
          <option value="">{visible.length?'Choose an existing Task':'No matches'}</option>
          {visible.map(item=><option key={item.id} value={item.id}>{item.title} · {item.repository??item.id}</option>)}
        </select></label>
        <button className="quiet-button" type="button" disabled={!selected} onClick={add}><Plus size={15} aria-hidden="true"/> Add prerequisite</button>
      </div>
      {candidates.length>visible.length&&<small>Showing the first {visible.length} matches. Search to find more Tasks.</small>}
    </div>}
    <label>{label} <input ref={input} name="dependencies" readOnly={readOnly} defaultValue={initialValue} placeholder="Comma-separated Task IDs"/></label>
  </>;
}
