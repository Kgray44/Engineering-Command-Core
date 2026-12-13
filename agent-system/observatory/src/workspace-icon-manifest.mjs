// Persisted legacy Project IDs and Category glyphs are deliberately not normalized into one another.
export const legacyProjectIds = Object.freeze(['activity','boxes','code','flag','flask','git-branch','map','milestone','rocket','search','shield','target','wrench']);
export const legacyProjectIconGroups = Object.freeze([
  ['Project icons: Engineering', ['boxes','code','git-branch','rocket','wrench']],
  ['Project icons: Planning', ['flag','map','milestone','target']],
  ['Project icons: Investigation', ['activity','flask','search','shield']],
]);
// Shared thematic line IDs used consistently by Projects and Categories.
export const thematicWorkspaceIconIds = Object.freeze(['monitor','sparkles','brain','workflow','package']);
const thematic = new Set(thematicWorkspaceIconIds);
const ids = new Set([...legacyProjectIds,...thematic]);
export const validWorkspaceColor = raw => typeof raw==='string' && (raw==='' || /^#[a-f0-9]{6}$/i.test(raw));
export const projectColorStyle = raw => raw && validWorkspaceColor(raw) ? { '--project-color':raw } : undefined;
const projectPrefix = 'legacy-project-icon:';
const glyphPrefix = 'category-glyph:';
const knownGlyph = raw => typeof raw==='string' && raw.length>0 && raw.length<=16 && raw.trim()===raw && !/\p{Cc}/u.test(raw);
export const storedCategoryProjectId = raw => typeof raw==='string' && raw.startsWith(projectPrefix) && ids.has(raw.slice(projectPrefix.length))
  ? raw.slice(projectPrefix.length) : null;
export const storedProjectGlyph = raw => typeof raw==='string' && raw.startsWith(glyphPrefix) && knownGlyph(raw.slice(glyphPrefix.length))
  ? raw.slice(glyphPrefix.length) : null;
export const validProjectIcon = raw => raw==='' || ids.has(raw) || storedProjectGlyph(raw)!==null;
const glyphKey = raw => 'glyph:'+raw;
const legacyKey = id => 'id:'+id;

export function decodeIcon(raw, type) {
  if (raw===null || raw===undefined || raw==='') return '';
  if (type==='category') {
    const id=storedCategoryProjectId(raw) ?? (thematic.has(raw) ? raw : null);
    return id ? legacyKey(id) : glyphKey(raw);
  }
  const glyph=storedProjectGlyph(raw);
  return glyph ? glyphKey(glyph) : ids.has(raw) ? legacyKey(raw) : 'saved:'+raw;
}

export function encodeIcon(key,type) {
  if(key.startsWith('glyph:')) {
    const glyph=key.slice(6);
    return knownGlyph(glyph) ? (type==='project' ? glyphPrefix+glyph : glyph) : '';
  }
  if(key.startsWith('id:') && ids.has(key.slice(3))) return (type==='category' && !thematic.has(key.slice(3)) ? projectPrefix : '')+key.slice(3);
  return key.startsWith('saved:') ? key.slice(6) : '';
}

export const categoryIconGroups = [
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

const listed = categoryIconGroups.map(([name,icons])=>[name,icons.map(([glyph,label,keywords])=>[glyphKey(glyph),label,keywords])]);
const projectGroups = legacyProjectIconGroups.map(([name,icons])=>[name,icons.map(id=>[legacyKey(id),
  'Project '+id.replaceAll('-',' '),'original legacy line icon '+id])]);
const thematicGroup = ['Shared line icons', thematicWorkspaceIconIds.map(id=>[legacyKey(id),
  id[0].toUpperCase()+id.slice(1)+' line icon','theme line icon '+id])];
const baseline = [...listed,...projectGroups,thematicGroup];
const builtInKeys = new Set(baseline.flatMap(([,entries])=>entries.map(([key])=>key)));
export function workspaceIconGroups(workspaceIcons=[]) {
  // These are already loaded in the current application. Do not make another workspace query for icons.
  const custom = new Map();
  for(const item of workspaceIcons) {
    const key=decodeIcon(item?.icon,item?.type);
    if(!key.startsWith('glyph:') || !knownGlyph(key.slice(6)) || builtInKeys.has(key) || custom.has(key)) continue;
    const label=typeof item.name==='string' && item.name.trim() ? 'Icon used by '+item.name.trim().slice(0,100) : 'Saved workspace icon';
    custom.set(key,[key,label,'custom workspace saved '+key.slice(6)]);
    if(custom.size===40) break;
  }
  return custom.size ? [...baseline,['In this workspace',[...custom.values()]]] : baseline;
}
export const loadedWorkspaceIcons = (projects=[],categories=[]) => [
  ...projects.map(({icon,name})=>({type:'project',icon,name})), ...categories.map(({icon,name})=>({type:'category',icon,name})),
];
