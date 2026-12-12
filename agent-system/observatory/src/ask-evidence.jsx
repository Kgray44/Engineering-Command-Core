import { ArrowUpRight } from 'lucide-react';

const format = new Intl.NumberFormat();
const stateNames = {'in_progress':'In progress','repair-required':'Repair required','externally-blocked':'Externally blocked'};
const stateLabel = state => stateNames[state] ?? state?.replaceAll('-', ' ');

export function EvidenceView({visual, result, linkFor, onNavigate}) {
  if (!visual) return null;
  if (visual.kind === 'outcomes') {
    const largest = Math.max(...visual.outcomes.map(item => item.count));
    return <figure className="ecc-evidence">
      <figcaption>{visual.label}</figcaption>
      <dl className="ecc-evidence-bars">
        {visual.outcomes.map(({label,tone,count})=><div key={label} data-tone={tone}>
          <dt>{label}</dt>
          <dd><meter min={0} max={largest} value={count} aria-hidden="true" tabIndex={-1}/><span>{format.format(count)}</span></dd>
        </div>)}
      </dl>
    </figure>;
  }
  const activity=visual.kind==='activity';
  return <div className="ecc-evidence" role="group" aria-label={visual.label} data-kind={visual.kind}>
    {activity&&<dl className="ecc-evidence-counts">
      {visual.groups.map(({label,count})=><div key={label} data-active={count>0}>
        <dt>{label}</dt><dd>{count===null?<small>Unknown</small>:format.format(count)}</dd>
      </div>)}
    </dl>}
    {visual.groups.filter(group=>group.items.length).map(group=><section className="ecc-evidence-group" key={group.label}>
      <h4>{activity?(group.label==='Tasks'?'In execution':'Active '+group.label):group.label}</h4>
      <ul className="ecc-evidence-items">
        {group.items.map(({source,title,fullTitle,description,status})=>{
          const href=linkFor(result,source);
          const state=!activity&&stateLabel(status);
          const content=<>
            <span className="ecc-evidence-title">{title}</span>
            {description&&<small>{description}</small>}
            {state&&<span className="ecc-evidence-state" data-state={status}>{state}</span>}
            {href&&<ArrowUpRight size={13} className="ecc-evidence-arrow" aria-hidden="true"/>}
          </>;
          return <li key={source}>{href?<a href={href} onClick={onNavigate} title={fullTitle}>{content}</a>:<div>{content}</div>}</li>;
        })}
      </ul>
      {activity&&group.count>group.items.length&&<p className="ecc-evidence-more">Showing {group.items.length} of {group.count}</p>}
    </section>)}
  </div>;
}

export function visualText(visual) {
  if (!visual) return [];
  if (visual.kind==='outcomes') return visual.outcomes.map(({label,count})=>label+': '+count);
  return visual.groups.flatMap(({label,count,items})=>[
    count===undefined?label:label+': '+(count??'Unknown'),
    ...items.map(({fullTitle,status})=>[fullTitle,stateLabel(status)].filter(Boolean).join(' · ')),
  ]);
}
