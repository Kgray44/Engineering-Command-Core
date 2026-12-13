import { IconIntelligence } from './task-intelligence.jsx';
import { projectTemplates } from './project-templates.mjs';
import { defaultPreferences } from './workspace-preferences.mjs';
import { ProjectInsight } from './command-intelligence.jsx';
import { CategoryIconPicker, ProjectColorPicker, WorkspaceIcon, WorkspaceIconPicker } from './category-icon-picker.jsx';
import { loadedWorkspaceIcons, projectColorStyle } from './workspace-icon-manifest.mjs';
import { LandedCIEvidence } from './landed-ci-evidence.jsx';
import { ScopedProjectOrder, projectOrderWithHidden } from './scoped-project-order.jsx';
import { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { Activity, ArrowLeft, Boxes, ChevronDown, ChevronRight, Filter, GitBranch, Pencil, Plus, Search, ShieldCheck } from 'lucide-react';
import { useCardMotion } from './card-motion.jsx';
import { taskHref } from './task-workspace.mjs';
import { AssociateProjectTask, ProjectArtifacts, ProjectCard, ProjectCoverage, ProjectDependencyList, ProjectHistory,
  ProjectRoadmap, ProjectTaskList, projectHref, projectSections, progressTitle, useProjectPreference } from './project-presentation.jsx';
import './projects-experience.css';

const stages = ['planned', 'active', 'paused', 'archived'];
const priorities = ['low', 'normal', 'high', 'urgent'];
const milestoneStages = ['planned', 'verified', 'integrated', 'accepted'];
const number = value => value === null || value === undefined ? 'Unavailable' : value.toLocaleString();
const object = form => Object.fromEntries(new FormData(form));

export async function projectRequest(body, headers = {}, { id, signal } = {}) {
  const response = await fetch('/api/projects' + (id ? '/' + id : ''), {
    method: body ? 'POST' : 'GET', cache: 'no-store',
    headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}), signal,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(data.error || 'Projects service unavailable');
  return data;
}

function Options({ values }) {
  return values.map(value => <option key={value} value={value}>{value}</option>);
}

function ProjectForm({ project = {}, projects = [], categories = [], onSave, busy, fixedParent, hierarchyReady = true, headers, preferences = defaultPreferences }) {
  const [parent, setParent] = useState(project.parent_project_id ?? '');
  const [category, setCategory] = useState(project.category_id ?? '');
  const excluded = new Set(project.id ? [project.id] : []);
  const children = new Map();
  for (const item of projects) {
    const siblings = children.get(item.parent_project_id) ?? [];
    siblings.push(item.id);
    children.set(item.parent_project_id, siblings);
  }
  for (const id of excluded) for (const child of children.get(id) ?? []) excluded.add(child);
  const parents = projects.filter(item => !excluded.has(item.id) && (item.status !== 'archived' || item.id === parent));
  const parentId = fixedParent?.id ?? parent;
  const templates = [...projectTemplates, ...preferences.project_templates];
  const [planning, setPlanning] = useState(() => ({
    scope: project.scope ?? '',
    acceptance: project.acceptance ?? '',
    milestone_suggestions: (project.milestone_suggestions ?? []).join('\n'),
  }));
  const edited = useRef(new Set());
  const editPlanning = ({ currentTarget: { name, value } }) => {
    edited.current.add(name);
    setPlanning(previous => ({ ...previous, [name]: value }));
  };
  const applyTemplate = id => {
    const template = templates.find(item => item.id === id);
    const values = { scope: template?.scope ?? '', acceptance: template?.acceptance ?? '',
      milestone_suggestions: template?.milestones.join('\n') ?? '' };
    setPlanning(previous => ({ ...previous, ...Object.fromEntries(
      Object.entries(values).filter(([field]) => !edited.current.has(field))) }));
  };
  return <form className="form" onSubmit={event => {
    event.preventDefault();
    const { participants, milestone_suggestions, ...fields } = object(event.currentTarget);
    onSave({ ...fields, participants: participants.split(',').map(value => value.trim()).filter(Boolean),
      milestone_suggestions: milestone_suggestions.split('\n').map(value => value.trim()).filter(Boolean),
      parent_project_id: parentId || null, category_id: parentId ? null : category || null });
  }}>
    <WorkspaceIconPicker type="project" defaultValue={project.icon ?? (project.id ? '' : 'boxes')} preserve={Boolean(project.id)} workspaceIcons={loadedWorkspaceIcons(projects,categories)} assist={onApply => <IconIntelligence type="project" headers={headers} onApply={onApply}/>}/>
    <ProjectColorPicker defaultValue={project.color}/>
    <label>Name <input name="name" defaultValue={project.name} required maxLength={150}/></label>
    {fixedParent ? <p className="project-category-description">Under {fixedParent.name}</p> : <div className="form-grid">
      <label>Parent project <select aria-label="Parent project" value={parent} onChange={event => setParent(event.target.value)}>
        <option value="">None (top-level)</option>
        {parents.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        {parent && !parents.some(item => item.id === parent) && <option value={parent}>Current parent</option>}
      </select></label>
      {!parent && <label>Project category <select aria-label="Project category" value={category} onChange={event => setCategory(event.target.value)}>
        <option value="">Uncategorized</option>
        {categories.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        {category && !categories.some(item => item.id === category) && <option value={category}>Current category</option>}
      </select></label>}
    </div>}
    <label>Objective <textarea name="objective" defaultValue={project.objective} required maxLength={16000}/></label>
    <label>Description <textarea name="description" defaultValue={project.description} maxLength={4000}/></label>
    {!project.id && <label>Project template <select defaultValue="" onChange={event => applyTemplate(event.target.value)}>
      <option value="">Blank project</option>
      {templates.map(template => <option key={template.id} value={template.id}>{template.label}</option>)}
    </select></label>}
    <label>Scope <textarea name="scope" value={planning.scope} onChange={editPlanning} maxLength={16000}/></label>
    <label>Acceptance requirements <textarea name="acceptance" value={planning.acceptance} onChange={editPlanning} maxLength={16000}/></label>
    <label>Suggested milestones <textarea name="milestone_suggestions" value={planning.milestone_suggestions}
      onChange={editPlanning} rows={3} maxLength={1812}/></label>
    <div className="form-grid">
      <label>Start date <input type="date" name="start_date" defaultValue={project.start_date}/></label>
      <label>Target date <input type="date" name="target_date" defaultValue={project.target_date}/></label>
      <label>Priority <select name="priority" defaultValue={project.priority ?? preferences.project_priority}><Options values={priorities}/></select></label>
      <label>Participants <input name="participants" defaultValue={project.participants?.join(', ')} placeholder="Comma-separated names"/></label>
      <label>Technical completion <select name="technical_state" defaultValue={project.technical_state ?? ''}><Options values={['', 'in_progress', 'verified', 'integrated', 'delivered']}/></select></label>
      <label>Owner review <select name="owner_review" defaultValue={project.owner_review ?? ''}><Options values={['', 'pending', 'accepted', 'declined']}/></select></label>
    </div>
    <button className="primary-button" disabled={busy || !hierarchyReady}>{project.id ? 'Save project' : fixedParent ? 'Create subproject' : 'Create project'}</button>
  </form>;
}

function MilestoneForm({ milestone, onSave, busy }) {
  const operation = useRef(crypto.randomUUID());
  return <form className="form" onSubmit={event => {
    event.preventDefault();
    onSave({ ...object(event.currentTarget), milestone_id: milestone?.id ?? operation.current,
      ...(milestone ? { expected_version: milestone.version } : {}) });
  }}>
    <label>Milestone name <input name="name" defaultValue={milestone?.name} required maxLength={150}/></label>
    <label>Acceptance evidence required <textarea name="acceptance" defaultValue={milestone?.acceptance} required maxLength={16000}/></label>
    <label>Milestone state <select name="status" defaultValue={milestone?.status ?? 'planned'}><Options values={milestoneStages}/></select></label>
    <button className="quiet-button" disabled={busy}>{milestone ? 'Save milestone' : 'Add milestone'}</button>
  </form>;
}

const defaultFilters = { view: 'all', query: '', state: '', category: '', sort: 'manual' };
const projectViews = [
  ['all', 'Current Projects', project => project.status !== 'archived'],
  ['active', 'Active', project => project.status === 'active'],
  ['waiting', 'Planned or paused', project => ['planned', 'paused'].includes(project.status)],
  ['review', 'Awaiting review', project => project.status !== 'archived' && project.owner_review === 'pending'],
  ['accepted', 'Accepted', project => project.status !== 'archived' && project.owner_review === 'accepted'],
  ['archived', 'Archived', project => project.status === 'archived'],
];
const shortDate = value => value ? new Date(value).toLocaleDateString() : 'Unavailable';

const uncategorized = 'uncategorized';
const rootCategory = item => item.category_id ?? uncategorized;
const byPosition = (a, b) => (a.position ?? 0) - (b.position ?? 0) || a.id.localeCompare(b.id);
function projectOrder(manualOrder) {
  const ranks = new Map((manualOrder?.project_ids ?? []).map((id, index) => [id, index]));
  return (a, b) => (a.position ?? 0) - (b.position ?? 0) ||
    (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity) || byPosition(a, b);
}

function CategoryForm({ category, onSave, busy, workspaceIcons, headers }) {
  const createId = useRef(crypto.randomUUID());
  return <form className="form project-category-form" onSubmit={event => {
    event.preventDefault();
    const fields = object(event.currentTarget);
    onSave(category ? { op: 'category_update', id: category.id, expected_version: category.version, fields }
      : { op: 'category_create', id: createId.current, fields });
  }}>
    <div className="form-grid">
      <label>Category name <input name="name" required maxLength={100} defaultValue={category?.name}/></label>
      <CategoryIconPicker key={category?.id ?? 'new-category'} defaultValue={category?.icon} preserve={Boolean(category)} workspaceIcons={workspaceIcons} assist={onApply => <IconIntelligence type="category" headers={headers} onApply={onApply}/>}/>
      <label>Category color <input type="color" name="color" defaultValue={category?.color || '#83d6dc'}/></label>
    </div>
    <label>Category description <textarea name="description" maxLength={2000} defaultValue={category?.description}/></label>
    <button className="primary-button" disabled={busy}>{category ? 'Save category' : 'Create category'}</button>
  </form>;
}

function ProjectExplorer({ application, projects, categories, unassigned, filters, setFilters, Panel, Status, Metric, editing, onEdit, children, busy, submit, headers, preferences, manualOrder }) {
  const interaction = useCardMotion(true);
  const [categoryEdit, setCategoryEdit] = useState(null);
  const [collapsed, setCollapsed] = useProjectPreference('ecc.project.categories', []);
  const [openBranches, setOpenBranches] = useProjectPreference('ecc.project.branches', {});
  const [preferredMode, setMode] = useProjectPreference('ecc.project.presentation', null, 'localStorage');
  const modes = [['grid', 'Grid'], ['list', 'List'], ['tree', 'Tree'], ['roadmap', 'Roadmap']];
  const mode = modes.some(([id]) => id === preferredMode) ? preferredMode : preferences.project_layout;
  const [dragging, setDragging] = useState(null);
  const [dropTarget, setDropTarget] = useState(null);
  const [showFilters, setShowFilters] = useState(false);
  const orderedCategories = [...categories].sort(byPosition);
  const siblingOrder = projectOrder(manualOrder);
  const categoryLookup = new Map(categories.map(item => [item.id, item]));
  const projectLookup = new Map(projects.map(item => [item.id, item]));
  const branches = new Map();
  for (const item of projects) {
    const parent = item.parent_project_id ?? null;
    if (!branches.has(parent)) branches.set(parent, []);
    branches.get(parent).push(item);
  }
  const rootOf = item => {
    const visited = new Set();
    while (item.parent_project_id && projectLookup.has(item.parent_project_id) && !visited.has(item.id)) {
      visited.add(item.id);
      item = projectLookup.get(item.parent_project_id);
    }
    return item;
  };
  const views = projectViews.map(([id, label, matches]) => [id, label, projects.filter(matches)]);
  const viewItems = (views.find(([id]) => id === filters.view) ?? views[0])[2];
  const query = filters.query.trim().toLowerCase();
  const items = (filters.state && filters.view === 'all' ? projects : viewItems).filter(project => {
    const category = rootCategory(rootOf(project));
    return (!filters.state || project.status === filters.state) && (!filters.category || category === filters.category) &&
      [project.name, project.description, project.objective, project.id, categoryLookup.get(category)?.name]
        .some(value => value?.toLowerCase().includes(query));
  });
  const matched = new Set(items.map(item => item.id));
  const visible = new Set(matched);
  for (const item of items) {
    let parent = item.parent_project_id;
    while (parent && projectLookup.has(parent) && !visible.has(parent)) {
      visible.add(parent);
      parent = projectLookup.get(parent).parent_project_id;
    }
  }
  const sorters = {
    manual: siblingOrder,
    recent: (a, b) => b.updated_at.localeCompare(a.updated_at),
    newest: (a, b) => b.created_at.localeCompare(a.created_at),
    oldest: (a, b) => a.created_at.localeCompare(b.created_at),
    priority: (a, b) => priorities.indexOf(b.priority) - priorities.indexOf(a.priority),
    title: (a, b) => a.name.localeCompare(b.name),
  };
  const field = ({ currentTarget: { name, value } }) => setFilters(previous => ({ ...previous, [name]: value }));
  const toggle = id => setCollapsed(previous => {
    return previous.includes(id) ? previous.filter(item => item !== id) : [...previous, id];
  });
  const dragProject = projectLookup.get(dragging);
  const canDrop = id => !busy && dragProject && !dragProject.parent_project_id && rootCategory(dragProject) !== id;
  const clearDrag = () => { setDragging(null); setDropTarget(null); };
  const drop = (event, id) => {
    if (!canDrop(id)) return;
    event.preventDefault();
    clearDrag();
    void submit({ op: 'update', id: dragProject.id, expected_version: dragProject.version,
      fields: { category_id: id === uncategorized ? null : id } });
  };
  const renderRows = (siblings, parent = null, category = null, depth = 0) => {
    const ordered = [...siblings].sort(siblingOrder);
    const sort = sorters[filters.sort] ?? byPosition;
    const shown = ordered.filter(item => visible.has(item.id)).sort((a, b) =>
      (preferences.project_group === 'state' && filters.sort !== 'manual' ? a.status.localeCompare(b.status) : 0) || sort(a, b));
    if (!shown.length) return null;
    const groupKey = JSON.stringify([parent, category]);
    const childrenOf = id => (branches.get(id) ?? []).filter(item => visible.has(item.id));
    const selected = shown.find(item => item.id === openBranches[groupKey]) ??
      (query && !Object.hasOwn(openBranches, groupKey) ? shown.find(item => childrenOf(item.id).length) : null);
    const branchKey = id => JSON.stringify(['tree', id]);
    const isExpanded = item => mode === 'tree' ? (openBranches[branchKey(item.id)] ?? Boolean(query)) : selected?.id === item.id;
    const expanded = shown.filter(item => isExpanded(item) && childrenOf(item.id).length > 0);
    const toggleBranch = item => setOpenBranches(previous => mode === 'tree'
      ? { ...previous, [branchKey(item.id)]: !isExpanded(item) }
      : { ...previous, [groupKey]: isExpanded(item) ? null : item.id });
    const layout = mode === 'grid' && !parent ? 'grid' : 'list';
    const canReorder = filters.sort === 'manual' && filters.view === 'all' && !query && !filters.state;
    return <>
      <ScopedProjectOrder rows={shown} locked={busy} layout={layout} vertical={layout === 'list'}
        className={layout === 'list' ? 'project-branch-list' : 'project-card-grid'}
        onOrder={canReorder ? ids => submit({ op: 'project_reorder', parent_project_id: parent, category_id: parent ? null : category, project_ids: projectOrderWithHidden(ordered, ids) }) : undefined}
        render={(item, controls) => {
          const descendants = childrenOf(item.id);
          const branch = descendants.length > 0 && <button type="button" className="quiet-button project-branch-toggle"
            aria-label={'Subprojects of ' + item.name} aria-expanded={isExpanded(item)}
            onClick={() => toggleBranch(item)}>
            <GitBranch size={15} aria-hidden="true"/>{descendants.length} {descendants.length === 1 ? 'subproject' : 'subprojects'}
          </button>;
          return <ProjectCard item={item} mode={layout} Status={Status} depth={mode === 'tree' ? depth : 0}
            interaction={layout === 'grid' ? interaction : undefined} branch={branch} grip={controls.grip}
            drag={parent ? controls.draggable() : controls.draggable(() => setDragging(item.id), clearDrag)}/>;
        }}/>
      {expanded.map(item => <section key={item.id} className={'project-branch-drawer' + (mode === 'tree' ? ' project-tree-branch' : '')}
        aria-label={'Subprojects of ' + item.name}>
        <div className="project-branch-heading"><strong>{item.name} subprojects</strong>
          <small>{progressTitle(item.aggregate_progress)} including subprojects</small></div>
        {renderRows(branches.get(item.id) ?? [], item.id, category, depth + 1)}
      </section>)}
    </>;
  };
  return <>
    <div className="metrics project-portfolio" aria-label={application.name + ' portfolio'}>
      <Metric name="Registered projects" value={projects.length} meta={application.name} Icon={Boxes} index={0}/>
      <Metric name="Active" value={views[1][2].length} meta="Active Projects" Icon={Activity} index={1}/>
      <Metric name="Awaiting review" value={views[3][2].length} meta="Pending owner decision" Icon={ShieldCheck} index={2}/>
      <Metric name="Unassigned Tasks" value={unassigned} meta="Tasks without a Project" Icon={GitBranch} index={3}/>
    </div>
    <Panel className="project-explorer" title="Project explorer" right={<div className="project-library-actions">
      <button type="button" className="quiet-button" aria-expanded={categoryEdit === 'new'}
        onClick={() => setCategoryEdit(categoryEdit === 'new' ? null : 'new')}>
        <Plus size={15} aria-hidden="true"/>{categoryEdit === 'new' ? 'Close category form' : 'New category'}
      </button>
      <button type="button" className="primary-button" aria-expanded={editing} onClick={onEdit}>
        <Plus size={16} aria-hidden="true"/>{editing ? 'Close form' : 'New project'}
      </button>
    </div>}>
      {categoryEdit === 'new' && <CategoryForm headers={headers} workspaceIcons={loadedWorkspaceIcons(projects,categories)} busy={busy} onSave={request => submit(request, () => setCategoryEdit(null))}/>}
      {children}
      <nav className="task-work-filters" aria-label="Project activity views">
        {views.map(([id, label, rows]) => <motion.button type="button" key={id} className="quiet-button task-work-filter"
          aria-current={filters.view === id ? 'page' : undefined} {...interaction}
          onClick={() => setFilters(previous => ({ ...previous, view: id, state: '' }))}>{label}<span>{rows.length}</span></motion.button>)}
      </nav>
      <div className="task-filters project-filters">
        <label>Search <span className="search"><Search size={16} aria-hidden="true"/>
          <input aria-label="Search projects" name="query" type="search" value={filters.query} onChange={field} placeholder="Name, category, objective, or ID"/>
        </span></label>
        <button type="button" className="quiet-button project-filter-toggle" aria-controls="project-select-filters"
          aria-expanded={showFilters} onClick={() => setShowFilters(!showFilters)}>
          <Filter size={14} aria-hidden="true"/> Filters &amp; sort
          {Boolean(filters.state || filters.category || filters.sort !== 'manual') && <span className="project-filter-active">Active</span>}
        </button>
        <div className="project-select-filters" id="project-select-filters" data-show={showFilters || undefined}>
        <label>State <select name="state" value={filters.state} onChange={field}>
          <option value="">{filters.view === 'all' ? 'Current Projects' : 'Any state in view'}</option><Options values={stages}/>
        </select></label>
        <label>Category <select aria-label="Category" name="category" value={filters.category} onChange={field}>
          <option value="">All categories</option>
          {orderedCategories.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          <option value={uncategorized}>Uncategorized</option>
        </select></label>
        <label>Sort <select name="sort" value={filters.sort} onChange={field}>
          <option value="manual">Manual order</option><option value="recent">Recently active</option><option value="newest">Newest first</option><option value="oldest">Oldest first</option>
          <option value="priority">Highest priority</option><option value="title">Title</option>
        </select></label>
        </div>
      </div>
      <div className="task-result-bar project-view-toolbar">
        <div className="project-mode-picker" role="group" aria-label="Project presentation">
          {modes.map(([id, label]) => <button type="button" className="quiet-button" key={id} aria-pressed={mode === id}
            onClick={() => setMode(id)}>{label}</button>)}
        </div>
        <span role="status"><Filter size={14} aria-hidden="true"/> {items.length} of {projects.length} Projects</span>
        {Object.keys(defaultFilters).some(key => filters[key] !== defaultFilters[key]) && <button type="button" className="text-button" onClick={() => setFilters(defaultFilters)}>Reset filters</button>}
      </div>
      {!items.length && <p>{projects.length ? 'No Projects match these filters.' : 'No Projects in the current feed.'}</p>}
      {mode === 'roadmap' ? <ProjectRoadmap items={items} Status={Status}/> : <ScopedProjectOrder rows={[...orderedCategories, { id: uncategorized, name: 'Uncategorized', reorderable: false }].filter(item =>
        (!filters.category || filters.category === item.id) &&
        (!(filters.view !== 'all' || filters.state || query) || dragging || (branches.get(null) ?? []).some(project =>
          rootCategory(project) === item.id && visible.has(project.id))))}
        className="project-category-order" layout="list" vertical locked={busy}
        onOrder={!filters.category && !filters.state && !query && filters.view === 'all' && orderedCategories.length > 1
          ? category_ids => submit({ op: 'category_reorder', category_ids: category_ids.filter(id => id !== uncategorized) }) : undefined}
        render={(category, controls) => {
        const { id, name } = category;
        const synthetic = id === uncategorized;
        const siblings = (branches.get(null) ?? []).filter(project => rootCategory(project) === id);
        const closed = collapsed.includes(id);
        return <section key={id} className={'task-group project-category' + (dropTarget === id ? ' project-drop-target' : '')}
          aria-label={name} style={category.color ? { '--category-color': category.color } : undefined}
          onDragOver={event => { if (canDrop(id)) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDropTarget(id); } }}
          onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropTarget(null); }}
          onDrop={event => drop(event, id)}>
          <div className="project-category-heading">
            <button type="button" className="quiet-button project-category-toggle" {...(!synthetic ? controls.draggable() : {})} aria-expanded={!closed} onClick={() => toggle(id)}>
              {closed ? <ChevronRight size={15} aria-hidden="true"/> : <ChevronDown size={15} aria-hidden="true"/>}
              {category.icon && <WorkspaceIcon id={category.icon} type="category" size={16}/>}<strong>{name}</strong>
            </button>
            {category.progress && <small className="project-category-progress">{category.progress.projects?.total ?? siblings.length} Projects · {progressTitle(category.progress)}</small>}
            {!synthetic && <div className="project-category-actions">
              <button type="button" className="icon-button" aria-label={'Edit category ' + name} title={'Edit category ' + name}
                aria-expanded={categoryEdit === id} onClick={() => setCategoryEdit(categoryEdit === id ? null : id)}>
                <Pencil size={14} aria-hidden="true"/>
              </button>
            </div>}
            {!synthetic && controls.grip}
          </div>
          {categoryEdit === id && <CategoryForm headers={headers} workspaceIcons={loadedWorkspaceIcons(projects,categories)} key={id + ':' + category.version} category={category} busy={busy} onSave={request => submit(request, () => setCategoryEdit(null))}/>}
          {!closed && <>
            {category.description && <p className="project-category-description">{category.description}</p>}
            {renderRows(siblings, null, synthetic ? null : id) ?? <p className="project-category-description">No Projects here yet.</p>}
          </>}
        </section>;
      }}/>}
    </Panel>
  </>;
}

export function ProjectsWorkspace({ projectId, projectSection, initialCategory, onCatalog, headers, Panel, Status, Metric, DetailLine, onNewTask, refreshVersion, demo, preferences = defaultPreferences }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [savedFilters, setFilters] = useProjectPreference('ecc.project.filters', null);
  const filters = savedFilters ?? { ...defaultFilters, view: preferences.project_view,
    state: preferences.project_state, sort: preferences.project_sort };
  const preferredSection = preferences.project_section === 'acceptance' ? 'overview' : preferences.project_section;
  const activeSection = projectSections.some(([id]) => id === projectSection) ? projectSection : preferredSection;
  const explorerFilters = initialCategory ? { ...filters, category: initialCategory } : filters;
  function changeExplorerFilters(change) {
    const next = typeof change === 'function' ? change(explorerFilters) : change;
    if (initialCategory && next.category !== initialCategory) window.location.hash = '#projects';
    setFilters(next);
  }
  const [edit, setEdit] = useState(false);
  const [editSnapshot, setEditSnapshot] = useState(null);
  const [addingSubproject, setAddingSubproject] = useState(false);
  const [busy, setBusy] = useState(false);
  const [addingMilestone, setAddingMilestone] = useState(false);
  const [selectedProject, setSelectedProject] = useState('');
  const [other, setOther] = useState(null);
  const [taskList, setTaskList] = useState(null);
  const createId = useRef(crypto.randomUUID());
  const pending = useRef(false);
  const readVersion = useRef(0);
  const workspace = useRef(null);
  const previousSection = useRef(activeSection);
  useEffect(() => {
    const sectionNav = workspace.current?.querySelector('.project-section-nav');
    const currentLink = sectionNav?.querySelector('[aria-current="page"]');
    if (currentLink && currentLink.offsetLeft + currentLink.offsetWidth - sectionNav.scrollLeft > sectionNav.clientWidth) {
      sectionNav.scrollLeft = currentLink.offsetLeft;
    }
    if (previousSection.current === activeSection) return;
    previousSection.current = activeSection;
    workspace.current?.querySelector('#project-' + activeSection + ' h2')?.focus({ preventScroll: true });
  }, [activeSection, Boolean(data?.project)]);
  const load = async signal => {
    const version = ++readVersion.current;
    const next = await projectRequest(null, headers, { id: projectId, signal });
    if (!signal?.aborted && version === readVersion.current) {
      setData(next);
      if (!projectId) onCatalog?.(next);
      setError('');
    }
  };
  useEffect(() => {
    if (demo) return;
    const controller = new AbortController();
    const loading = load(controller.signal);
    const version = readVersion.current;
    void loading.catch(error => {
      if (!controller.signal.aborted && version === readVersion.current) setError(error.message);
    });
    if (projectId) {
      void projectRequest(null, headers, { signal: controller.signal }).then(next => {
        if (!controller.signal.aborted) {
          setTaskList(next);
          onCatalog?.(next);
        }
      }).catch(() => {});
    }
    return () => controller.abort();
  }, [projectId, demo, headers, refreshVersion]);
  useEffect(() => {
    if (!selectedProject) return;
    const controller = new AbortController();
    void projectRequest(null, headers, { id: selectedProject, signal: controller.signal }).then(setOther).catch(error => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => controller.abort();
  }, [headers, selectedProject]);
  const submit = async (request, onSuccess) => {
    if (pending.current) return;
    pending.current = true;
    ++readVersion.current;
    setBusy(true);
    setError('');
    try {
      const result = await projectRequest({ id: projectId, ...request }, headers);
      onSuccess?.(result);
      if (request.op !== 'create') {
        await load();
        if (projectId && request.op === 'update') {
          const next = await projectRequest(null, headers);
          setTaskList(next);
          onCatalog?.(next);
        }
      }
      return result;
    } catch (error) {
      setError(error.message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  if (demo) return <p className="notice">Use Live mode to open your Projects.</p>;
  const { application, projects = [], categories = [], project, tasks = [], milestones = [], telemetry, history = [], dependencies = [], task_milestones = [], artifacts = [], github = [], progress, aggregate_progress, breadcrumbs = [], integrations = [], landed_ci_receipts = [] } = data ?? {};
  const children = project ? (taskList?.projects ?? []).filter(item => item.parent_project_id === project.id)
    .sort(projectOrder(taskList?.manual_order)) : [];
  const milestoneOrder = new Map((project?.milestone_order ?? []).map((id, index) => [id, index]));
  const orderedMilestones = [...milestones].sort((a, b) =>
    (milestoneOrder.get(a.id) ?? Infinity) - (milestoneOrder.get(b.id) ?? Infinity) || 0);
  const destinations = taskList?.projects?.filter(item => item.id !== projectId && item.status !== 'archived') ?? [];
  const moveTask = event => {
    event.preventDefault();
    const { task_id, destination } = object(event.currentTarget);
    const task = tasks.find(item => item.id === task_id);
    if (task) void submit({ op: 'move_task', id: destination, source_project_id: project.id,
      task_id, expected_version: task.version });
  };
  const moveMilestone = (position, offset) => {
    const ids = orderedMilestones.map(item => item.id);
    const [id] = ids.splice(position, 1);
    ids.splice(position + offset, 0, id);
    void submit({ op: 'reorder_milestones', milestone_ids: ids, expected_version: project.version });
  };
  const root = (taskList?.projects ?? []).find(item => item.id === breadcrumbs[0]?.id);
  const category = (taskList?.categories ?? []).find(item => item.id === (project?.category_id ?? root?.category_id));
  const createProject = fields => submit({ op: 'create', id: createId.current, fields }, result => {
    createId.current = crypto.randomUUID();
    setEdit(false);
    setAddingSubproject(false);
    window.location.hash = projectHref(result.project.id);
  });
  return <div className="projects-workspace" ref={workspace}>
    {error && <p className="notice error" role="alert">{error}</p>}
    {!data && !error && <p role="status">Loading Projects…</p>}
    {application && !projectId && <ProjectExplorer headers={headers} application={application} projects={projects} categories={categories} unassigned={data.unassigned_tasks}
      filters={explorerFilters} setFilters={changeExplorerFilters} Panel={Panel} Status={Status} Metric={Metric} editing={edit} onEdit={() => setEdit(!edit)} busy={busy} submit={submit} preferences={preferences} manualOrder={data?.manual_order}>
      {edit && <div className="project-create"><ProjectForm headers={headers} busy={busy} projects={projects} categories={categories} preferences={preferences} onSave={createProject}/></div>}
    </ProjectExplorer>}
    {project && <>
      <div className="task-detail-toolbar">
        <a href="#projects" className="back" aria-label="All projects"><ArrowLeft size={15} aria-hidden="true"/> All projects</a>
        {project.status !== 'archived' && <button type="button" className="primary-button" onClick={() => onNewTask(project)}>
          <Plus size={16} aria-hidden="true"/> New project task
        </button>}
      </div>
      {(category || breadcrumbs.length > 0) && <nav className="project-breadcrumbs" aria-label="Project hierarchy">
        {category && <span>{category.icon && <WorkspaceIcon id={category.icon} type="category" size={16}/>}{category.name}</span>}
        {breadcrumbs.map(item => <a href={projectHref(item.id)} key={item.id}>{item.name}</a>)}
        <span aria-current="page">{project.name}</span>
      </nav>}
      <section className="project-identity" aria-labelledby="project-name" style={projectColorStyle(project.color)}>
        <WorkspaceIcon id={project.icon} size={30}/>
        <div className="project-identity-text">
          <h2 id="project-name">{project.name}</h2>
          <p>{project.repositories?.join(', ') || 'Repository unavailable'}</p>
        </div>
        <div className="project-identity-state"><Status value={project.status}/><small>{project.priority} priority</small></div>
        <details className="project-management">
          <summary>Manage project</summary>
          <div className="project-actions">
            <button className="quiet-button" aria-expanded={edit} onClick={event => {
              event.currentTarget.closest('details').open = false;
              setEditSnapshot(project);
              setEdit(!edit);
            }}>{edit ? 'Close form' : 'Edit project'}</button>
            {stages.filter(stage => stage !== 'planned' && stage !== project.status).map(stage =>
              <button className="quiet-button" key={stage} disabled={busy} onClick={() => submit({ op: 'update', expected_version: project.version, status: stage })}>
                {{active:'Activate', paused:'Pause', archived:'Archive'}[stage]}
              </button>)}
          </div>
        </details>
        <ul className="project-identity-stats">
          <li><a href={projectHref(project.id, 'tasks')}><b>{progress.tasks.completed}/{progress.tasks.total}</b> Tasks complete</a></li>
          <li><a href={projectHref(project.id, 'tasks')}><b>{progress.tasks.active}</b> running</a></li>
          <li><a href={projectHref(project.id, 'tasks')}><b>{progress.tasks.blocked}</b> blocked</a></li>
          <li><a href={projectHref(project.id, 'milestones')}><b>{progress.milestones.accepted}/{progress.milestones.total}</b> milestones accepted</a></li>
          {children.length > 0 && <li><a href={projectHref(project.id, 'subprojects')}><b>{children.length}</b> {children.length === 1 ? 'subproject' : 'subprojects'}</a></li>}
        </ul>
      </section>
      {edit && editSnapshot && <Panel title="Edit project" className="project-edit-panel"
        right={<button type="button" className="quiet-button" onClick={() => setEdit(false)}>Close editor</button>}>
        {project.version !== editSnapshot.version && <div className="notice" role="status">
          Project changed while you were editing. Your draft is still available.
          <button type="button" className="text-button" onClick={() => setEditSnapshot(project)}>Load latest version</button>
        </div>}
        <ProjectForm headers={headers} key={editSnapshot.version} project={editSnapshot} busy={busy}
          hierarchyReady={Boolean(taskList) && project.version === editSnapshot.version}
          projects={taskList?.projects} categories={taskList?.categories}
          onSave={fields => submit({ op: 'update', expected_version: editSnapshot.version, fields }, () => setEdit(false))}/>
      </Panel>}
      <nav className="project-section-nav" aria-label="Project sections">
        {projectSections.map(([id, label]) => <a key={id} href={projectHref(project.id, id)}
          aria-current={activeSection === id ? 'page' : undefined}>{label}</a>)}
      </nav>
      <div className="project-section-content" hidden={activeSection !== 'overview'}>
        {project.owner_review === 'accepted' && <div className="task-completion" role="status">
          <ShieldCheck size={24} aria-hidden="true"/><div><strong>Project accepted</strong><small>Owner accepted the Project.</small></div>
        </div>}
        <div className="project-overview-layout">
          <div>
            <Panel id="project-overview" title="Objective">
              <div className="objective">{project.objective}</div>
              {project.description && <p className="objective">{project.description}</p>}
              {project.scope && <DetailLine name="Scope" value={project.scope}/>}
            </Panel>
            <Panel title="Acceptance requirements">
              <div className="objective">{project.acceptance || 'Unspecified'}</div>
            </Panel>
            <Panel title="Project work" right={<a className="text-button" href={projectHref(project.id, 'tasks')}>View all Tasks <ChevronRight size={15} aria-hidden="true"/></a>}>
              <p>{progress.tasks.completed} of {progress.tasks.total} Tasks complete · {progress.tasks.active} running · {progress.tasks.blocked} blocked · {progress.tasks.verifying} verifying</p>
              <ul className="project-record-list">
                {[...tasks].sort((a, b) => Number(['running', 'blocked', 'verifying'].includes(b.state)) -
                  Number(['running', 'blocked', 'verifying'].includes(a.state))).slice(0, 5).map(task =>
                  <li key={task.id}><a href={taskHref(task.id)}>{task.title}</a><Status value={task.state}/></li>)}
              </ul>
              {!tasks.length && <p>No linked Tasks.</p>}
            </Panel>
          </div>
          <div>
            <Panel title="Project record">
              <DetailLine name="Repository" value={project.repositories?.join(', ') || 'Unavailable'}/>
              <DetailLine name="Created" value={shortDate(project.created_at)}/>
              <DetailLine name="Start date" value={project.start_date || 'Unspecified'}/>
              <DetailLine name="Target date" value={project.target_date || 'Unspecified'}/>
              <DetailLine name="Participants" value={project.participants?.join(', ') || 'Unspecified'}/>
              <DetailLine name="Technical completion" value={project.technical_state?.replaceAll('_', ' ') || 'Unspecified'}/>
              <DetailLine name="Owner review" value={project.owner_review || 'Unspecified'}/>
              <DetailLine name="Linked Tasks" value={tasks.length}/>
              <DetailLine name="Milestones" value={milestones.length}/>
              <details className="project-record-id"><summary>Technical identity</summary>
                <DetailLine name="Project ID" value={<code>{project.id}</code>}/>
                <DetailLine name="Revision" value={project.version}/>
                <DetailLine name="Last updated" value={project.updated_at ? new Date(project.updated_at).toLocaleString() : 'Unavailable'}/>
              </details>
            </Panel>
          </div>
        </div>
      </div>
      {activeSection==='overview'&&<ProjectInsight detail={project} headers={headers} Panel={Panel} refreshVersion={refreshVersion}/>}
      <div className="project-section-content" hidden={activeSection !== "subprojects"}>
      <Panel id="project-subprojects" title="Subprojects" right={project.status !== 'archived' &&
        <button className="quiet-button" type="button" aria-expanded={addingSubproject} onClick={() => setAddingSubproject(!addingSubproject)}>
          {addingSubproject ? 'Close subproject form' : 'New subproject'}
        </button>}>
        {children.length > 0 && <ScopedProjectOrder rows={children} locked={busy} layout="grid" className="project-card-grid"
          onOrder={project.status !== 'archived' ? ids => submit({ op: 'project_reorder', parent_project_id: project.id, category_id: null, project_ids: ids }) : undefined}
          render={(item, controls) => <ProjectCard item={item} Status={Status} drag={controls.draggable()} grip={controls.grip}/>}/>}
        {children.length > 0 && aggregate_progress && <p>Including this project and its descendants: {progressTitle(aggregate_progress)}.</p>}
        {!children.length && taskList && <p>No subprojects yet.</p>}
        {addingSubproject && <ProjectForm headers={headers} busy={busy} fixedParent={project} projects={taskList?.projects} categories={taskList?.categories} preferences={preferences} onSave={createProject}/>}
      </Panel>
      </div>
      <div className="project-section-content" hidden={activeSection !== "tasks"}>
      <Panel id="project-tasks" title="Tasks">
        <ProjectTaskList tasks={tasks} dependencies={dependencies} project={project} taskMilestones={task_milestones}
          milestones={milestones} Status={Status}/>
        {project.status !== 'archived' && tasks.length > 0 && destinations.length > 0 && <details>
          <summary>Move a Task to another Project</summary>
          <form className="form" onSubmit={moveTask}>
            <label>Task to move <select name="task_id" required>{tasks.map(task =>
              <option key={task.id} value={task.id}>{task.title}</option>)}</select></label>
            <label>Destination Project <select name="destination" required><option value="">Select a Project</option>
              {destinations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            <button className="quiet-button" disabled={busy}>Move Task</button>
          </form>
        </details>}
        {project.status !== 'archived' && <AssociateProjectTask headers={headers} busy={busy} submit={submit} repository={project.repositories?.join(', ')}/>}
      </Panel>
      </div>
      <div className="project-section-content" hidden={activeSection !== "milestones"}>
      <Panel id="project-milestones" title="Milestones" right={project.status !== 'archived' && <button className="quiet-button" aria-expanded={addingMilestone} onClick={() => setAddingMilestone(!addingMilestone)}>
        {addingMilestone ? 'Close form' : 'New milestone'}</button>}>
        {orderedMilestones.map((milestone, index) => <details key={milestone.id}>
          <summary>{milestone.name} <Status value={milestone.status}/></summary>
          <p>{milestone.acceptance}</p>
          <small>Updated <time dateTime={milestone.updated_at}>{shortDate(milestone.updated_at)}</time></small>
          <ul className="project-record-list">{task_milestones.filter(link => link.milestone_id === milestone.id).map(link =>
            <li key={link.task_id}><a href={taskHref(link.task_id)}>{tasks.find(task => task.id === link.task_id)?.title ?? link.task_id}</a></li>)}</ul>
          {project.status !== 'archived' && orderedMilestones.length > 1 && <div className="integration-actions">
            <button type="button" className="quiet-button" disabled={busy || index === 0}
              onClick={() => moveMilestone(index, -1)}>Move earlier</button>
            <button type="button" className="quiet-button" disabled={busy || index === orderedMilestones.length - 1}
              onClick={() => moveMilestone(index, 1)}>Move later</button>
          </div>}
          {project.status !== 'archived' && <MilestoneForm key={milestone.version} milestone={milestone} busy={busy} onSave={fields => submit({ op: 'milestone', ...fields })}/>}
        </details>)}
        {!milestones.length && <p>No milestones recorded.</p>}
        {addingMilestone && <MilestoneForm busy={busy} onSave={fields => submit({ op: 'milestone', ...fields }, () => setAddingMilestone(false))}/>}
      </Panel>
      </div>
      <div className="project-section-content" hidden={activeSection !== "dependencies"}>
      <Panel id="project-dependencies" title="Dependencies">
        <ProjectDependencyList dependencies={dependencies} tasks={tasks} Status={Status}
          onRemoveGate={project.status === 'archived' ? undefined : gate => submit({ op: 'remove_milestone_gate', ...gate })}
          busy={busy}/>
        {!dependencies.length && <p>No milestone gates recorded.</p>}
        {project.status !== 'archived' && tasks.length > 0 && <details><summary>Link a milestone</summary>
          <form className="form" onSubmit={event => {
            event.preventDefault();
            submit({ op: selectedProject ? 'milestone_gate' : 'milestone_link', ...object(event.currentTarget) });
          }}>
            <label>Task <select name="task_id" required>{tasks.map(task => <option key={task.id} value={task.id}>{task.title}</option>)}</select></label>
            <label>Project <select value={selectedProject} onChange={event => { setOther(null); setSelectedProject(event.target.value); }}>
              <option value="">Current project</option>{(taskList?.projects ?? []).filter(item => item.id !== project.id).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select></label>
            <label>Milestone <select name="milestone_id" required><option value="">Select milestone</option>
              {(selectedProject ? other?.milestones ?? [] : milestones).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select></label>
            <button className="quiet-button" disabled={busy}>{selectedProject ? 'Require acceptance before dispatch' : 'Link milestone'}</button>
          </form>
        </details>}
      </Panel>
      </div>
      <div className="project-section-content" hidden={activeSection !== "verification"}>
      <Panel id="project-verification" title="GitHub and verification">
        <p>{progress.integrations.merged} of {progress.integrations.tracked} tracked integrations merged · {progress.integrations.deployed} deployed</p>
        <ul className="project-list">{integrations.map(item => <li key={item.id}>
          {item.pr_number ? <a className="text-button" href={'https://github.com/' + item.repository + '/pull/' + item.pr_number} target="_blank" rel="noreferrer">PR #{item.pr_number}</a> : <small>{item.head_sha.slice(0, 12)}</small>}
          <Status value={item.state}/>
          {item.task_id && <a className="text-button" href={taskHref(item.task_id)}>{tasks.find(task => task.id === item.task_id)?.title ?? 'Associated Task'}</a>}
          {item.task_id && <a className="text-button" href={'#merge?task=' + encodeURIComponent(item.task_id)}>Integration</a>}
        </li>)}</ul>
        <ul className="project-list">{github.map((item, index) => <li key={item.task_id + item.uri + index}>
          <a className="text-button" href={item.uri} target="_blank" rel="noreferrer">{item.kind || 'GitHub evidence'}</a>
          <a className="text-button" href={taskHref(item.task_id)}>{tasks.find(task => task.id === item.task_id)?.title}</a>
        </li>)}</ul>
        {!github.length && <p>No linked repository evidence.</p>}
        <h3>Post-merge evidence</h3>
        {landed_ci_receipts.length ? <ul className="task-links">{landed_ci_receipts.map(receipt =>
          <li key={receipt.integration_id}><a href={taskHref(receipt.task_id)}>
            {tasks.find(task => task.id === receipt.task_id)?.title ?? 'Associated Task'}</a>
            <LandedCIEvidence receipt={receipt}/></li>)}</ul> : <LandedCIEvidence/>}
      </Panel>
      </div>
      <div className="project-section-content" hidden={activeSection !== "evidence"}>
      <Panel id="project-evidence" title="Artifacts and reports">
        <ProjectArtifacts artifacts={artifacts} tasks={tasks}/>
      </Panel>
      </div>
      <div className="project-section-content" hidden={activeSection !== "telemetry"}>
      <Panel id="project-telemetry" title="Execution and telemetry">
        <p>{progress.tasks.completed} of {progress.tasks.total} Tasks complete · {progress.tasks.active} running · {progress.tasks.blocked} blocked · {progress.tasks.verifying} verifying</p>
        <ProjectCoverage progress={progress} telemetry={telemetry}/>
        <dl className="project-metrics">
          <dt>Tasks</dt><dd>{tasks.length}</dd>
          <dt>Accepted Tasks</dt><dd>{tasks.filter(task => task.owner_acceptance === 'accepted').length}</dd>
          <dt>Accepted milestones</dt><dd>{milestones.filter(item => item.status === 'accepted').length}</dd>
          <dt>Attempts</dt><dd>{telemetry.attempts}</dd>
          <dt>Retries</dt><dd>{telemetry.retries}</dd>
          <dt>Failed or orphaned</dt><dd>{telemetry.failures}</dd>
          <dt>Attempts with recorded token usage</dt><dd>{telemetry.measured_attempts}</dd>
          <dt>Recorded attempt duration</dt><dd>{telemetry.execution_ms === null ? 'Unavailable' : number(telemetry.execution_ms) + ' ms'}</dd>
          <dt>Execution cost</dt><dd>{number(telemetry.costs)}</dd>
          <dt>CI usage</dt><dd>{number(telemetry.ci_usage)}</dd>
          <dt>Input tokens</dt><dd>{number(telemetry.input_tokens)}</dd>
          <dt>Cached input tokens</dt><dd>{number(telemetry.cached_input_tokens)}</dd>
          <dt>Output tokens</dt><dd>{number(telemetry.output_tokens)}</dd>
        </dl>
      </Panel>
      </div>
      <div className="project-section-content" hidden={activeSection !== "history"}>
      <Panel id="project-history" title="History">
        <ProjectHistory history={history} tasks={tasks} Status={Status}/>
      </Panel>
      </div>
    </>}
  </div>;
}
