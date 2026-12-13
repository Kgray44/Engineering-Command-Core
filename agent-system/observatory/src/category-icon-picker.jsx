import { useId, useRef, useState } from 'react';
import { Activity, Boxes, Brain, Code, Flag, FlaskConical, GitBranch, Map as MapIcon, Milestone, Monitor, Package, Rocket, Search, Shield, Sparkles, Target, Workflow, Wrench } from 'lucide-react';
import { decodeIcon, encodeIcon, validWorkspaceColor, workspaceIconGroups } from './workspace-icon-manifest.mjs';
import './category-icon-picker.css';

const components = {
  activity: Activity, boxes: Boxes, code: Code, flag: Flag, flask: FlaskConical, 'git-branch': GitBranch,
  map: MapIcon, milestone: Milestone, rocket: Rocket, search: Search, shield: Shield, target: Target, wrench: Wrench,
  brain: Brain, monitor: Monitor, package: Package, sparkles: Sparkles, workflow: Workflow,
};
function IconMark({icon,size}) {
  if (icon.startsWith('glyph:')) return <span className="workspace-icon-glyph" aria-hidden="true">{icon.slice(6)}</span>;
  const Icon = icon.startsWith('id:') && Object.hasOwn(components,icon.slice(3)) ? components[icon.slice(3)] : Boxes;
  return <Icon size={size} aria-hidden="true"/>;
}
export function WorkspaceIcon({ id, type = 'project', size = 21 }) {
  if(type==='category' && !id) return null;
  return <IconMark icon={decodeIcon(id,type)} size={size}/>;
}
/** A single form field; legacy glyphs pass through unless the owner changes them. */
export function WorkspaceIconPicker({ defaultValue = '', name = 'icon', type = 'category', workspaceIcons = [], preserve = false, accent, assist }) {
  const [value, setValue] = useState(() => typeof defaultValue === 'string' ? defaultValue : '');
  const initial = typeof defaultValue === 'string' ? defaultValue : '';
  const key = decodeIcon(value,type);
  const groups = workspaceIconGroups(workspaceIcons);
  const labels = new Map(groups.flatMap(([, entries])=>entries.map(([id,label])=>[id,label])));
  const [search, setSearch] = useState('');
  const [focused, setFocused] = useState('');
  const searchRef = useRef(null);
  const optionsRef = useRef(null);
  const instructions = useId();
  const words = search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const visible = groups.map(([group, icons]) => [group, icons.filter(([icon, label, keywords]) =>
    words.every(word => [icon, label, keywords, group].join(' ').toLocaleLowerCase().includes(word)),
  )]).filter(([, icons]) => icons.length);
  const flat = visible.flatMap(([, icons]) => icons.map(([icon]) => icon));
  const tabbable = flat.includes(focused) ? focused : flat.includes(key) ? key : flat[0];
  const custom = value && !labels.has(key);
  const currentLabel = labels.get(key) ?? (value ? 'Current custom icon' : 'No icon');

  function moveFocus(event, icon) {
    const index = flat.indexOf(icon);
    const grid = event.currentTarget.parentElement;
    const cols = getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length || 1;
    const targets = { ArrowLeft: index - 1, ArrowRight: index + 1, ArrowUp: index - cols, ArrowDown: index + cols,
      Home: 0, End: flat.length - 1 };
    if (event.key === 'Escape' && search) {
      event.preventDefault();
      event.stopPropagation();
      searchRef.current?.focus();
      return;
    }
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    const next = Math.max(0, Math.min(flat.length - 1, targets[event.key]));
    optionsRef.current?.querySelectorAll('[data-category-icon]')[next]?.focus();
  }

  return <fieldset className="category-icon-picker" aria-describedby={instructions}>
    <legend>{type==='project'?'Project icon':'Category icon'}</legend>
    <input type="hidden" name={name} value={value} disabled={preserve && value===initial}/>
    <div className="category-icon-picker__current">
      {custom ? <span className="category-icon-picker__saved">
        <WorkspaceIcon id={value} type={type} size={17}/> Current custom icon
      </span> : <span className="category-icon-picker__preview" data-accent={accent}>
        {value && <WorkspaceIcon id={value} type={type} size={17}/>} {currentLabel}
      </span>}
      <button type="button" className="category-icon-picker__clear" aria-pressed={!value} onClick={() => setValue('')}>No icon</button>
    </div>
    {assist?.(setValue)}
    <input className="category-icon-picker__search" ref={searchRef} aria-label={type==="project"?"Search project icons":"Search category icons"} type="search"
      placeholder="Search icons…" maxLength={75} value={search} onChange={event => setSearch(event.target.value)}
      onKeyDown={event => {
        if (event.key === 'Enter') event.preventDefault();
        if (event.key === 'ArrowDown' && flat.length) {
          event.preventDefault();
          optionsRef.current?.querySelector('[data-category-icon]')?.focus();
        }
      }}/>
    <div className="category-icon-picker__scroll" ref={optionsRef}>
      {visible.map(([group, icons]) => <div className="category-icon-picker__section" key={group}>
        <span className="category-icon-picker__group-label">{group}</span>
        <div className="category-icon-picker__grid" role="group" aria-label={group}>
          {icons.map(([icon, label]) => <button className="category-icon-picker__tile" type="button" key={icon}
            data-category-icon="" aria-label={label} title={label} aria-pressed={icon === key}
            tabIndex={icon === tabbable ? 0 : -1} onFocus={() => setFocused(icon)}
            onKeyDown={event => moveFocus(event, icon)} onClick={() => setValue(encodeIcon(icon,type))}>
            <IconMark icon={icon} size={21}/>
          </button>)}
        </div>
      </div>)}
      {!flat.length && <p className="category-icon-picker__empty" role="status">No icons match your search.</p>}
    </div>
    <span className="category-icon-picker__sr-only" id={instructions}>Use the arrow keys to move between icons and Enter or Space to select one.</span>
  </fieldset>;
}

export function ProjectColorPicker({ defaultValue = '' }) {
  const initial=validWorkspaceColor(defaultValue) ? defaultValue : '';
  const [value,setValue]=useState(initial);
  return <div className="project-color-picker">
    <label>Project color <input type="color" value={value || '#83d6dc'} onChange={event=>setValue(event.target.value)}/></label>
    <input type="hidden" name="color" value={value} disabled={value===initial}/>
    <button type="button" className="quiet-button" disabled={!value} onClick={()=>setValue('')}>Use default color</button>
  </div>;
}

export function CategoryIconPicker(props) {
  return <WorkspaceIconPicker {...props} type="category"/>;
}
