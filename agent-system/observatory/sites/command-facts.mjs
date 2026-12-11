const taskPattern = 'task_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const zoneTime = /^[0-2]\d:[0-5]\d$/;
const eventKinds = ['completed','verified','merged','repairing','recovered','failed','interrupted','blocked','owner','security','authorization','policy'];
const priority = { security:0, authorization:1, policy:2, owner:3, blocked:4, failed:5, interrupted:6, repairing:7, recovered:8, verified:9, merged:10, completed:11 };

export function briefingWindow({date,start,end,timezone}) {
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0,10)!==date || ![start,end].every(v=>zoneTime.test(v) && v.slice(0,2)<'24') ||
      typeof timezone!=='string' || timezone.length>80) throw new RangeError('Enter a valid date, time and timezone.');
  const clock = new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const midnight = Date.parse(date);
  function wallTime(ms) {
    const parts = Object.fromEntries(clock.formatToParts(ms).map(({type,value})=>[type,value]));
    return Date.parse(parts.year+'-'+parts.month+'-'+parts.day+'T'+parts.hour+':'+parts.minute+':00Z');
  }
  function resolve(day, time, isEnd) {
    const target = Date.parse(new Date(day).toISOString().slice(0,10)+'T'+time+':00Z');
    const offsets = new Set([-36,-12,0,12,36].map(hour=>{
      const stamp=target+hour*3_600_000;
      return wallTime(stamp)-stamp;
    }));
    const matches = [...offsets].map(offset=>target-offset).filter(ms=>wallTime(ms)===target).sort((a,b)=>a-b);
    if (!matches.length) throw new RangeError('The selected local time does not occur on this date.');
    return new Date(isEnd?matches.at(-1):matches[0]).toISOString();
  }
  return {start:resolve(midnight,start,false),end:resolve(midnight+(end<=start?86_400_000:0),end,true),timezone:clock.resolvedOptions().timeZone};
}

export function summarizeEvents(events, interval) {
  const unique = new Map();
  for (const item of events) {
    if (!eventKinds.includes(item.kind) || item.at<interval.start || item.at>=interval.end) continue;
    const key = item.kind+'|'+item.subject;
    if (!unique.has(key) || unique.get(key).at<item.at) unique.set(key,item);
  }
  const sorted = [...unique.values()].sort((a,b)=>b.at.localeCompare(a.at)||a.id.localeCompare(b.id));
  return {
    counts:Object.fromEntries(eventKinds.map(kind=>[kind,sorted.filter(item=>item.kind===kind).length])),
    events:sorted.slice(0,36),
    truncated:sorted.length>36,
  };
}

export function groupAttention(events) {
  const groups = new Map();
  for (const item of new Map(events.filter(event=>Object.hasOwn(priority,event.kind)).map(event=>[event.id,event])).values()) {
    const mandatory = priority[item.kind]<=3;
    const key = mandatory ? item.id : item.kind+'|'+item.subject;
    const prior = groups.get(key);
    const latest = !prior || prior.at<item.at ? item : prior;
    groups.set(key,{...latest,groupId:key,mandatory,count:(prior?.count??0)+1});
  }
  return [...groups.values()].sort((a,b)=>priority[a.kind]-priority[b.kind]||b.at.localeCompare(a.at)||a.id.localeCompare(b.id));
}

export function projectRecommendations({project,tasks=[],milestones=[]}) {
  const planned = new Set(['planned','admitted','queued','scheduled','pending','proposed','paused']);
  const result = [];
  for (const task of tasks) {
    if (task.blockers?.length || task.state==='blocked') result.push({ kind:'prerequisite', text:(task.title??task.id)+' has prerequisites to clear.', taskId:task.id, blockers:task.blockers??[] });
  }
  for (const task of tasks) {
    if (task.blockers?.length) continue;
    if (project.status==='active' && task.state==='ready') result.push({ kind:'ready', text:(task.title??task.id)+' is ready in the current plan.', taskId:task.id });
    else if (planned.has(task.state)) result.push({ kind:'planned',text:(task.title??task.id)+' is already tracked in the plan.',taskId:task.id });
  }
  for (const item of milestones.filter(item=>item.status==='verified'||item.status==='integrated')) {
    result.push({kind:'owner',text:item.name+' has reached '+item.status+'; inspect its acceptance requirements.',milestoneId:item.id});
  }
  return result.slice(0,12);
}

export function isWorkspaceOverview(question) {
  return /^(?:(?:please|(?:can|could|would) you|(?:give|show) me|provide)\s+)*(?:(?:a|an|the)\s+)?(?:(?:quick|brief|short|workspace)\s+)?(?:overview|summary)(?:\s+of\s+(?:(?:this|the|my|our)\s+)?(?:current\s+)?workspace)?[?.!]?$/i.test(question.trim());
}

const phaseNames=[
  ['zero'],['one','first','i'],['two','second','ii'],['three','third','iii'],['four','fourth','iv'],
  ['five','fifth','v'],['six','sixth','vi'],['seven','seventh','vii'],['eight','eighth','viii'],
  ['nine','ninth','ix'],['ten','tenth','x'],
];
const phaseAliases=new Map(phaseNames.flatMap((names,index)=>names.map(name=>[name,String(index)])));
const phaseLabel=new RegExp('(?:^|[^a-z0-9])phase[\\s_-]+([0-9]{1,3}|'+[...phaseAliases.keys()].join('|')+')(?=$|[^a-z0-9])','i');
const phaseOrdinal=/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+phase\b/i;
const normalizedPhase=phase=>phaseAliases.get(phase.toLowerCase())??String(Number(phase));
export function phaseNumber(value) {
  const phase=phaseLabel.exec(value)?.[1]??phaseOrdinal.exec(value)?.[1];
  return phase?normalizedPhase(phase):null;
}

export function singlePhaseMention(question='') {
  const expressions=[phaseLabel,phaseOrdinal,/\bp\s*([1-9][0-9]?)\b/i];
  const values=new Set(expressions.flatMap(expression=>[...question.matchAll(new RegExp(expression.source,'gi'))]
    .map(([,phase])=>normalizedPhase(phase))));
  return values.size===1?[...values][0]:null;
}

export function asksAboutReadiness(question) {
  return /\b(?:prerequisites?|what (?:are|would be) the (?:requirements|dependencies|acceptance gates))\b/i.test(question)||
    /\b(?:what|which)\b[^?.!]{0,85}\b(?:should|must|need(?:s|ed)?|has to|required)\b[^?.!]{0,85}\bbefore\b/i.test(question);
}

export function wantsBriefAnswer(question) {
  return /\b(?:brief(?:ly)?|in (?:one|a single) sentence|just the (?:count|number|answer)|tl;?dr|short answer|keep it (?:short|brief))\b/i.test(question);
}

export function answerDepth(question) {
  question=question.replaceAll('’',"'");
  if (wantsBriefAnswer(question)) return 'brief';
  if (asksAboutReadiness(question)||/\b(?:what(?:'s| is| comes) next|next steps?|what should (?:i|we) (?:do|tackle|work on) next|what (?:do|should) (?:i|we) (?:do|tackle) next|what next)\b/i.test(question)) return 'planning';
  if (/\b(?:all (?:the )?details|(?:full|complete) (?:details|breakdown|plan|context)|deep dive|in[- ]depth|walk me through|detailed|in (?:more )?detail|more details|tell me more|elaborate|expand on|everything (?:about|on))\b/i.test(question)||/\bwhat does\b[^?!]{0,90}\b(?:phase|project|program)\b[^?!]{0,90}\b(?:involve|cover|include)\b/i.test(question)) return 'detailed';
  return 'brief';
}

export function wantsPlanningDocuments(question,depth,context={}) {
  if(phaseNumber(question)) return true;
  if (/\b(?:docs?|documents?|documentation|roadmaps?|phase plans?|project plans?)\b/i.test(question)) return true;
  if(/\b(?:failure|failed|error|problem|blocker)\b/i.test(question)&&
    !/\b(?:phase|roadmap|planning|plan)\b/i.test(question)) return false;
  if(/\bphases?\b/i.test(question)&&(asksAboutReadiness(question)||/\b(?:gates?|ready|requirements?|scope)\b/i.test(question))) return true;
  return depth!=='brief'&&(/\b(?:projects?|phases?|programs?|milestones?|planning|deliverables?)\b/i.test(question)||
    Boolean(context.projectId)||depth==='planning'&&/\bnext\s+(?:for|in|on)\s+\S/i.test(question)||depth==='detailed'&&!context.taskId);
}

const generalProblems=/^(?:what(?:'s| is) the problem|what are (?:the )?problems|(?:are there )?any (?:problems|issues))(?:\s+(?:here|right now))?[?.!]?$/i;
const projectBlockers=/^(?:what(?:'s| is) blocking|what blockers affect)\s+(?:this|the|my|our)\s+project[?.!]?$/i;

export function selectAskOperations(question, context={}, depth=answerDepth(question)) {
  if (isWorkspaceOverview(question)) return [{kind:'overview'}];
  if (projectBlockers.test(question.trim())) return [{kind:'blockers'}];
  if (!context.taskId&&generalProblems.test(question.trim())) {
    return context.projectId?[{kind:'project',id:context.projectId}]:[{kind:'attention',problemsOnly:true}];
  }
  const result=[];
  const add=(kind,id)=>{ if(!result.some(item=>item.kind===kind&&item.id===id)) result.push(id?{kind,id}:{kind}); };
  const tasks = [...new Set(question.toLowerCase().match(new RegExp('\\b'+taskPattern+'\\b','g'))??[])].slice(0,2);
  if (!tasks.length && new RegExp('^'+taskPattern+'$').test(context.taskId??'')) tasks.push(context.taskId);
  for (const task of tasks) for (const kind of ['task','verification','delivery']) add(kind,task);
  if (wantsPlanningDocuments(question,depth,context)) add('planning-docs');
  if (context.projectId) add('project',context.projectId);
  if (depth==='planning'&&!context.projectId&&!tasks.length) {
    const targeted=/\b(?:next\s+(?:for|in|on)|phase|project)\b/i.test(question);
    if(targeted) add('task-search');
    add('overview');
    add('attention');
    add('projects');
  }
  if (depth==='detailed'&&!context.projectId&&!tasks.length) {
    add('projects');
    add('task-search');
  }
  const exactRun = /\b(?:ci\s+run|run)\s+#?([1-9]\d{0,14})\b/i.exec(question)?.[1];
  if (exactRun) add('run',exactRun);
  const exactPull = /\b(?:pr|pull request)\s+#?([1-9]\d{0,14})\b/i.exec(question)?.[1];
  const pullList = /\b(?:pull requests|prs)\b/i.test(question);
  const asksForCI = /\b(?:ci|checks|workflows?|runs?|performance)\b/i.test(question);
  const recentPulls = pullList && !exactPull;
  if (exactPull) add('pull',exactPull);
  if (recentPulls) result.push({kind:'recent-pulls',withChecks:asksForCI});
  if (/\b(memory|before|recurr\w*|repeat\w*|lessons?|encounter\w*)\b/i.test(question)) add('memory');
  if (/\b(recurr\w*|repeat\w*|keeping|keep)\b/i.test(question)&&/\b(verif\w*|failure\w*)\b/i.test(question)) add('verification-patterns');
  if (/\b(projects?|subproject|portfolio|milestone|dependencies|blocking)\b/i.test(question)) add('projects');
  if ((!recentPulls||/\b(overnight|workers?|approval|blocked tasks)\b/i.test(question)) &&
      /\b(overnight|completed|recent|merged|worker\w*|active|approval|investigate|recover\w*|since)\b/i.test(question)) add('overview');
  if (!recentPulls&&(!exactPull||asksForCI) &&
      /\b(ci|commit\w*|pull request\w*|changed|runs?|performance)\b/i.test(question)) add('repository');
  if (/\brelated\b/i.test(question)||(!tasks.length&&/\b(task\w*|failure\w*|block\w*)\b/i.test(question))) add('task-search');
  if (!result.length) { add('task-search'); add('overview'); }
  return result.slice(0,8);
}
