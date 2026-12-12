import { documentSegment, planningDocumentPath, planningPdfPath, planningRepository } from '../src/planning-source.mjs';
import { isRevision } from './github.mjs';
import { phaseNumber } from './command-facts.mjs';
import { redactText } from './intelligence/security.mjs';

const root='Development_Docs';
const collections=['Projects','Programs'];
const maxMarkdownBytes=192*1024;
const maxPdfBytes=768*1024;
const ignoreWords=new Set(['project','projects','program','phase','planning','plan','roadmap','documents','document','give','all','details',
  'about','what','next','whats','should','current','the','this','with','for','from','that','show','tell','task','work','voyagewright','repo']);
const words=value=>(String(value??'').toLowerCase().match(/[a-z0-9]+/g)??[]).filter(word=>word.length>=3&&!ignoreWords.has(word));
const byScore=(a,b)=>b.score-a.score||a.path.localeCompare(b.path);
const safeBytes=(size,max)=>Number.isSafeInteger(size)&&size>0&&size<=max;
const route=path=>path.split('/').map(encodeURIComponent).join('/');

function matchingFolders(entries,query) {
  const requested=new Set(words(query));
  const rawWords=new Set(String(query).toLowerCase().match(/[a-z0-9]+/g)??[]);
  return entries.flatMap(entry=>{
    const tokens=words(entry.name);
    if(!tokens.length||!tokens.every(token=>requested.has(token))) return [];
    const prefix=entry.path.startsWith(root+'/Projects/')?'project':'program';
    return [{...entry,score:tokens.length*10+Number(rawWords.has(prefix))*3}];
  }).sort(byScore).slice(0,2);
}

function candidates(entries,query,phase) {
  const queryWords=new Set(words(query));
  return entries.flatMap(entry=>{
    if(!planningDocumentPath(entry.path)||!isRevision(entry.sha)) return [];
    const pdf=planningPdfPath(entry.path);
    if(!safeBytes(entry.size,pdf?maxPdfBytes:maxMarkdownBytes)) return [];
    const file=entry.path.split('/').at(-1);
    if (/\b(?:credentials?|secrets?|private[_ -]keys?|api[_ -]keys?|local[_ -]openai[_ -]configuration|openai[_ -]request[_ -]response[_ -]examples)\b/i.test(file.replaceAll('_',' '))) return [];
    const filePhase=phaseNumber(entry.path);
    if(phase&&filePhase&&phase!==filePhase) return [];
    const planning=/\b(?:scope|plan(?:ning)?|roadmap|governing|design|requirements|sequence|acceptance|phase|readme|index|current[\s_]state|status)\b/i
      .test(file.replaceAll('_',' '));
    const explicit=query.toLowerCase().includes(file.toLowerCase());
    const phaseReference=/\b(?:govern(?:ing|ance)|roadmap|readme|index|(?:program|project) (?:plan|scope)|implementation phases)\b/i
      .test(file.replace(/[_-]+/g,' '));
    if((!planning&&!explicit)||(phase&&!filePhase&&!phaseReference&&!explicit)) return [];
    const filenameWords=new Set(words(file));
    const overlap=[...filenameWords].filter(word=>queryWords.has(word)).length;
    const authority=/(?:phase[_ -]+\d+[_ -]+plan|roadmap|governing|current[_ -]state)/i.test(file)||/\b(?:plan|roadmap|governing)\b/i.test(file.replaceAll('_',' '));
    const fileTitle=file.replace(/[_-]+/g,' ');
    const outcomePriority=phase&&phase===filePhase&&!pdf&&!/\b(?:preparation|draft)\b/i.test(fileTitle)
      ?/\bmainline (?:completion receipt|acceptance record)\b/i.test(fileTitle)?2:
        /\b(?:completion receipt|validation and integration record|mainline integration record)\b/i.test(fileTitle)?1:0
      :0;
    const score=(explicit?100:0)+(phase&&phase===filePhase?45:0)+(authority?14:0)+(phase&&pdf?18:0)+overlap*3;
    return [{...entry,pdf,score,outcomePriority}];
  }).sort(byScore);
}

function excerpt(markdown,path,query,phase) {
  const lines=markdown.split(/\r?\n/);
  const heading=/^#{1,6}\s+(.+?)\s*#*$/;
  const title=lines.find(line=>/^#\s/.test(line))?.match(heading)?.[1]??path.split('/').at(-1).replace(/[.]md$/i,'').replaceAll('_',' ');
  const queryWords=new Set(words(query));
  const sections=[];
  let first=0;
  let sectionPhase=phaseNumber(title)??phaseNumber(path);
  const otherPhaseStarts=[];
  for (let index=1;index<=lines.length;index++) {
    if(index!==lines.length&&!heading.test(lines[index])) continue;
    const name=lines[first].match(heading)?.[1]??title;
    const headingPhase=phaseNumber(name);
    if(headingPhase) {
      sectionPhase=headingPhase;
      if(phase&&headingPhase!==phase) otherPhaseStarts.push(first);
    }
    const section=lines.slice(first,index).join('\n').trim();
    if(section.length>=55&&(!phase||!sectionPhase||phase===sectionPhase)) {
      const textWords=new Set(words(section.slice(0,3500)));
      const overlap=[...queryWords].filter(word=>textWords.has(word)).length;
      const goal=/scope|next|order|requirements|acceptance|dependency|milestone|gate|intended/i.test(name);
      sections.push({name,first,score:overlap+Number(goal)*5+Number(Boolean(phase&&sectionPhase===phase))*8});
    }
    first=index;
  }
  const best=sections.sort((a,b)=>b.score-a.score||a.first-b.first)[0];
  if(!best) return null;
  const take=[];
  let length=0;
  const previousBoundary=otherPhaseStarts.findLast(index=>index<best.first)??-1;
  const previous=sections.reduce((nearest,section)=>{
    return section.first>nearest&&section.first<best.first?section.first:nearest;
  },previousBoundary);
  const start=previous>previousBoundary&&lines.slice(previous,best.first).join('\n').length<700?previous:best.first;
  const end=otherPhaseStarts.find(index=>index>best.first)??lines.length;
  for(const line of lines.slice(start,end)) {
    if(length+line.length+1>3000) break;
    take.push(line);
    length+=line.length+1;
  }
  if(!take.length) return null;
  return {title:redactText(title).slice(0,130),heading:redactText(best.name).slice(0,100),
    excerpt:redactText(take.join('\n').trim()),start:start+1,end:start+take.length};
}

async function readDocument(reader,entry,query,phase,commit,signal) {
  const responseLimit=entry.pdf?1100*1024:288*1024;
  const {data}=await reader.get('/git/blobs/'+entry.sha,responseLimit);
  if(data?.sha!==entry.sha||data.encoding!=='base64'||data.size!==entry.size||typeof data.content!=='string') return null;
  const bytes=atob(data.content.replace(/\s/g,''));
  if(bytes.length!==entry.size) return null;
  const buffer=Uint8Array.from(bytes,char=>char.charCodeAt(0));
  const projection=entry.pdf
    ?await (await import('./planning-pdf.mjs')).readPlanningPdf(buffer,{path:entry.path,phase,phaseNumber,signal})
    :excerpt(new TextDecoder('utf-8',{fatal:true}).decode(buffer),entry.path,query,phase);
  return projection&&{...projection,commit,path:entry.path,revision:entry.sha};
}

async function selectDocuments(reader,question,priorPlanningQuestion,labels,commit,signal,phaseTarget,planned) {
  const roots=await Promise.all(collections.map(async name=>{
    const base=root+'/'+name;
    const {data}=await reader.get('/contents/'+route(base)+'?ref='+commit,160*1024).catch(()=>({data:null}));
    return Array.isArray(data)?data.filter(entry=>entry.type==='dir'&&documentSegment(entry.name)&&
      entry.path===base+'/'+entry.name&&isRevision(entry.sha)):[];
  }));
  const entriesByFolder=roots.flat();
  let folders=[],context='';
  const candidatesForFolder=planned?[...labels,question]:[question,priorPlanningQuestion,...labels];
  for(const candidate of candidatesForFolder.filter(Boolean)) {
    folders=matchingFolders(entriesByFolder,candidate);
    if(folders.length) {
      if(candidate!==question) context=candidate;
      break;
    }
  }
  const requestedPhase=phaseNumber(question);
  const inheritedPhase=!requestedPhase&&context&&priorPlanningQuestion?phaseNumber(priorPlanningQuestion):null;
  const phase=phaseTarget?String(phaseTarget):requestedPhase??inheritedPhase??phaseNumber(context);
  const query=[question,phaseTarget?'Phase '+phaseTarget:null,context!==priorPlanningQuestion&&inheritedPhase?priorPlanningQuestion:null,context]
    .filter(Boolean).join(' ').slice(0,2400);
  const entries=(await Promise.all(folders.map(async folder=>{
    const {data}=await reader.get('/git/trees/'+folder.sha+'?recursive=1',384*1024).catch(()=>({data:null}));
    return data?.sha===folder.sha&&!data.truncated&&Array.isArray(data.tree)?data.tree
      .filter(file=>file.type==='blob'&&/^100(?:644|755)$/.test(file.mode)).map(file=>({...file,path:folder.path+'/'+file.path})):[];
  }))).flat();
  if(folders.length&&/\b(?:scope|plan|planning|roadmap|governing|phase|next)\b/i.test(query)) {
    const {data}=await reader.get('/contents/'+root+'/Governing?ref='+commit,192*1024).catch(()=>({data:null}));
    if(Array.isArray(data)) entries.push(...data.filter(entry=>{
      if(entry.type!=='file') return false;
      const fileWords=new Set(words(entry.name));
      return folders.some(folder=>words(folder.name).every(word=>fileWords.has(word)));
    }));
  }
  // For explicit requests for the repository's docs index, use the navigation entry point.
  if(!folders.length&&/\b(?:where|index|directory|find|navigate|overview)\b/i.test(query)&&/\b(?:docs?|documents?|documentation)\b/i.test(query)) {
    const {data}=await reader.get('/contents/'+root+'?ref='+commit,160*1024);
    const readme=Array.isArray(data)&&data.find(entry=>entry.type==='file'&&entry.path===root+'/README.md');
    if(readme) entries.push(readme);
  }
  const matches=candidates(entries,query,phase);
  // Read one governing PDF at most. If it misses, the three Markdown candidates remain available.
  const governing=matches.find(entry=>entry.pdf);
  const markdown=matches.filter(entry=>!entry.pdf);
  const outcome=markdown.find(entry=>entry.outcomePriority===2)??markdown.find(entry=>entry.outcomePriority===1);
  // Keep the best plan and one exact-phase record of what was actually accepted.
  const selected=[...new Set([governing,markdown[0],outcome,...markdown])].filter(Boolean).slice(0,governing?4:3);
  const outcomes=await Promise.allSettled(selected.map(entry=>readDocument(reader,entry,query,phase,commit,signal)));
  const documents=outcomes.flatMap(outcome=>outcome.status==='fulfilled'&&outcome.value?[outcome.value]:[]).slice(0,3);
  return {documents,folders,phase,query};
}

function remember(memo,key,read) {
  if(!memo) return read();
  if(!memo.has(key)) memo.set(key,read());
  return memo.get(key);
}

async function readPullPlan(reader,repository,link,found,signal,memo) {
  const {number,revision}=link;
  const {data:pull}=await reader.get('/pulls/'+number,192*1024);
  if(pull?.number!==number||pull.state!=='open'||pull.merged===true||pull.head?.sha!==revision||
      pull.head?.repo?.full_name?.toLowerCase()!==repository||pull.base?.repo?.full_name?.toLowerCase()!==repository) return [];
  const pullRequest={number,draft:pull.draft===true};
  const {folders,phase,query}=found;
  const key=JSON.stringify([number,revision,pullRequest.draft,folders.map(folder=>folder.path),phase,query]);
  return remember(memo,key,async()=>{
    const directories=await Promise.all(folders.map(async folder=>{
      const {data}=await reader.get('/contents/'+route(folder.path)+'?ref='+revision,160*1024).catch(()=>({data:null}));
      return Array.isArray(data)?data.filter(entry=>entry.type==='file'&&documentSegment(entry.name)&&
        entry.path===folder.path+'/'+entry.name&&phaseNumber(entry.path)===phase):[];
    }));
    const matches=candidates(directories.flat(),query,phase).slice(0,2);
    const excerpts=await Promise.allSettled(matches.map(entry=>readDocument(reader,entry,query,phase,revision,signal)));
    return excerpts.flatMap(result=>result.status==='fulfilled'&&result.value?[{...result.value,pullRequest}]:[]);
  });
}

export async function readPlanningDocuments({reader,scope,token,question,priorPlanningQuestion,labels=[],memo,signal,phase,planned,linkedPulls=[]}) {
  if(scope.namespace!=='live'||scope.repository.toLowerCase()!==planningRepository.toLowerCase()||!token) return null;
  const {data:main}=await reader.get('/git/ref/heads/main',64*1024);
  const commit=main?.object?.sha;
  if(main?.ref!=='refs/heads/main'||main.object?.type!=='commit'||!isRevision(commit)) return null;
  const key=JSON.stringify([commit,question,priorPlanningQuestion,labels,phase,planned]);
  const found=await remember(memo,key,()=>selectDocuments(reader,question,priorPlanningQuestion,labels,commit,signal,phase,planned));
  const landedDesign=found.documents.some(doc=>phaseNumber(doc.path)===found.phase&&
    /\b(?:design|implementation plan|governing|requirements)\b/i.test(doc.path.split('/').at(-1).replaceAll('_',' ')));
  if(!found.phase||!found.folders.length||landedDesign) return found.documents;
  // Recheck the pull identity on every preparation, before reusing its pinned excerpts.
  for(const link of linkedPulls) {
    const proposed=(await readPullPlan(reader,scope.repository.toLowerCase(),link,found,signal,memo).catch(()=>[]))
      .filter(doc=>!found.documents.some(landed=>landed.path===doc.path));
    if(proposed.length) return [...proposed,...found.documents].slice(0,3);
  }
  return found.documents;
}
