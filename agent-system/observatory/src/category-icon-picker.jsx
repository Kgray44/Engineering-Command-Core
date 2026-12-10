import { useId, useRef, useState } from 'react';
import './category-icon-picker.css';

const groups = [
  ['Work and planning', [
    ['🧭', 'Compass', 'direction roadmap navigation voyage'],
    ['📁', 'Folder', 'files archive workspace'],
    ['📋', 'Clipboard', 'checklist tasks operations'],
    ['📌', 'Pushpin', 'pin priority milestone'],
    ['📅', 'Calendar', 'time date schedule'],
    ['🎯', 'Target', 'objective aim goals'],
    ['🏁', 'Finish flag', 'milestone launch finish'],
    ['🗺️', 'Map', 'route exploration spatial'],
    ['🗂️', 'Dividers', 'organize archive filing'],
    ['🏷️', 'Label', 'tag category'],
  ]],
  ['Build and research', [
    ['⚙️', 'Gear', 'engineering backend systems settings'],
    ['🛠️', 'Tools', 'repair development engineering'],
    ['🧪', 'Test tube', 'test experiment chemistry'],
    ['🧠', 'Brain', 'intelligence AI research'],
    ['🔬', 'Microscope', 'science research inspect'],
    ['🧩', 'Puzzle piece', 'game integration component'],
    ['💻', 'Laptop', 'code software desktop computer'],
    ['📱', 'Phone', 'mobile device app android ios'],
    ['🔌', 'Plug', 'connector hardware integration'],
    ['📡', 'Satellite dish', 'radio radar network'],
    ['🛰️', 'Satellite', 'space communication'],
    ['🛡️', 'Shield', 'security privacy protection'],
    ['🗝️', 'Key', 'access authentication credential'],
    ['⚡', 'Lightning', 'power speed performance'],
  ]],
  ['Design and media', [
    ['🎨', 'Palette', 'design art colors'],
    ['✏️', 'Pencil', 'writing draft notes'],
    ['📚', 'Books', 'reading study documentation'],
    ['📖', 'Open book', 'journal story notes'],
    ['🎬', 'Clapperboard', 'video movie recording'],
    ['📷', 'Camera', 'photo vision hardware'],
    ['🎮', 'Game controller', 'game play interaction'],
    ['✨', 'Sparkles', 'motion polish new'],
    ['💡', 'Light bulb', 'idea inspiration lighting'],
    ['💎', 'Gem', 'glass crystal premium'],
    ['🪟', 'Window', 'glass screen dashboard'],
    ['🎵', 'Music note', 'audio sound performance'],
  ]],
  ['Places and symbols', [
    ['🚀', 'Rocket', 'ship launch deployment'],
    ['⚓', 'Anchor', 'ship port secure hold'],
    ['🌊', 'Wave', 'sea ocean water'],
    ['🛟', 'Life ring', 'help support rescue'],
    ['🏠', 'House', 'home building bedroom'],
    ['🏔️', 'Mountain', 'land terrain adventure'],
    ['🌍', 'Globe', 'earth world geography'],
    ['☁️', 'Cloud', 'internet remote weather'],
    ['🌙', 'Moon', 'night dark space'],
    ['⭐', 'Star', 'favorite magic space'],
    ['🦉', 'Owl', 'night bird'],
    ['🪴', 'Plant', 'garden growth'],
  ]],
];
const labelsByGlyph = new Map(groups.flatMap(([, icons]) => icons.map(([icon, label]) => [icon, label])));

/** A single form field; legacy glyphs pass through unless the owner changes them. */
export function CategoryIconPicker({ defaultValue = '', name = 'icon' }) {
  const [value, setValue] = useState(() => typeof defaultValue === 'string' ? defaultValue : '');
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
  const tabbable = flat.includes(focused) ? focused : flat.includes(value) ? value : flat[0];
  const custom = value && !labelsByGlyph.has(value);
  const currentLabel = labelsByGlyph.get(value) ?? (value ? 'Current custom icon' : 'No icon');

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
    <legend>Category icon</legend>
    <input type="hidden" name={name} value={value}/>
    <div className="category-icon-picker__current">
      {custom ? <span className="category-icon-picker__saved">
        <span aria-hidden="true">{value}</span> Current custom icon
      </span> : <span className="category-icon-picker__preview">
        {value && <span aria-hidden="true">{value}</span>} {currentLabel}
      </span>}
      <button type="button" className="category-icon-picker__clear" aria-pressed={!value} onClick={() => setValue('')}>No icon</button>
    </div>
    <input className="category-icon-picker__search" ref={searchRef} aria-label="Search category icons" type="search"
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
            data-category-icon="" aria-label={label} title={label} aria-pressed={icon === value}
            tabIndex={icon === tabbable ? 0 : -1} onFocus={() => setFocused(icon)}
            onKeyDown={event => moveFocus(event, icon)} onClick={() => setValue(icon)}>
            <span aria-hidden="true">{icon}</span>
          </button>)}
        </div>
      </div>)}
      {!flat.length && <p className="category-icon-picker__empty" role="status">No icons match your search.</p>}
    </div>
    <span className="category-icon-picker__sr-only" id={instructions}>Use the arrow keys to move between icons and Enter or Space to select one.</span>
  </fieldset>;
}
