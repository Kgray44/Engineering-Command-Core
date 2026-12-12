import { useState } from 'react';
import { Check, Copy, Search } from 'lucide-react';
import './operations-experience.css';

export const operationDate = value => Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleString() : 'Unavailable';

export function ExactValue({ value }) {
  const [state, setState] = useState('');
  if (!value) return 'Unavailable';
  return <span className="ops-exact">
    <code title={value}>{value}</code>
    {typeof navigator.clipboard?.writeText === 'function' && <button type="button" className="quiet-button"
      aria-label={state === 'Copied' ? 'Copied identifier' : 'Copy identifier'} onClick={async () => {
        try { await navigator.clipboard.writeText(value); setState('Copied'); }
        catch { setState('Select the identifier to copy it.'); }
      }}>{state === 'Copied' ? <Check size={14}/> : <Copy size={14}/>}</button>}
    <span className="ops-copy-status" role="status">{state}</span>
  </span>;
}

export function OperationsSearch({ label, placeholder, value, onChange }) {
  return <label>{label}<span className="github-search"><Search size={16} aria-hidden="true"/>
    <input type="search" value={value} placeholder={placeholder} onChange={event => onChange(event.target.value)}/>
  </span></label>;
}

export function OperationalSections({ label, sections, selected, onSelect }) {
  return <nav className="ops-sections" aria-label={label}>{sections.map(([key, name, href]) => href
    ? <a className="quiet-button" key={key} href={href} aria-current={selected === key ? 'page' : undefined}>{name}</a>
    : <button className="quiet-button" type="button" key={key} aria-pressed={selected === key}
      onClick={() => onSelect(key)}>{name}</button>)}</nav>;
}
