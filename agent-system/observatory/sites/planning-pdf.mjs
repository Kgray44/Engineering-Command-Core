import { getDocument } from 'unpdf/pdfjs';
import { redactText } from './intelligence/security.mjs';

const pageLimit=96;
const textLimit=14_000;
const excerptLimit=3_000;

function pageLines(items) {
  const lines=[];
  let line='';
  let length=0;
  for(const item of items) {
    if(typeof item.str!=='string') continue;
    const text=item.str.trim();
    length+=text.length+1;
    if(length>textLimit) break;
    if(text) line+=(line?' ':'')+text;
    if(item.hasEOL&&line) {
      lines.push(line);
      line='';
    }
  }
  if(line) lines.push(line);
  return lines;
}

function phasePassage(lines,phase,phaseNumber) {
  // Roadmap tables often put a number in the first column and omit the word "phase" in each row.
  const table=lines.findIndex(line=>/^phase[\s|]+(?:name|title|scope|outcome|sequence)\b/i.test(line));
  if(table>=0) {
    const row=/^(\d{1,3})(?:\s|[|:]|$)/;
    const start=lines.findIndex((line,index)=>index>table&&row.exec(line)?.[1]===phase);
    if(start>=0) {
      const end=lines.findIndex((line,index)=>index>start&&
        (row.test(line)||/\bgoverning document\b.*\d+\s*\/\s*\d+/i.test(line)));
      return {
        heading:'Implementation phases',
        excerpt:'Phase '+lines.slice(start,end<0?undefined:end).join(' ')+'\n\n'+lines.slice(0,table).join('\n'),
      };
    }
  }
  const hasContents=lines.slice(0,2).some(line=>/^(?:table of )?contents$/i.test(line));
  if(hasContents) return null;
  const headingPattern=/^(?:\d+(?:\.\d+)*[.)]?\s+)?phase[\s_-]/i;
  const start=lines.findIndex(line=>headingPattern.test(line)&&phaseNumber(line)===phase);
  if(start<0) return null;
  const end=lines.findIndex((line,i)=>i>start&&headingPattern.test(line)&&phaseNumber(line)!==phase);
  return {heading:lines[start],excerpt:lines.slice(start,end<0?undefined:end).join('\n')};
}

export async function readPlanningPdf(bytes,{path,phase,phaseNumber,signal}) {
  if(signal?.aborted||new TextDecoder().decode(bytes.subarray(0,5))!=='%PDF-') return null;
  const task=getDocument({data:bytes,disableFontFace:true,useSystemFonts:false,useWorkerFetch:false,
    isEvalSupported:false,enableXfa:false,useWasm:false,stopAtErrors:true,verbosity:0});
  const title=redactText(path.split('/').at(-1).replace(/[.]pdf$/i,'').replaceAll('_',' ')).slice(0,128);
  let cleanup;
  const destroy=()=>cleanup??=task.destroy();
  const abort=()=>{destroy().catch(()=>{});};
  signal?.addEventListener('abort',abort,{once:true});
  try {
    const pdf=await task.promise;
    if(pdf.numPages>pageLimit) return null;
    for(let page=1;page<=pdf.numPages;page++) {
      if(signal?.aborted) return null;
      const source=await pdf.getPage(page);
      const lines=pageLines((await source.getTextContent()).items);
      if(!lines.length) continue;
      const passage=phase?phasePassage(lines,phase,phaseNumber)
        :lines.slice(0,2).some(line=>/^(?:\d+[.]\s*)?(?:executive summary|project scope|overview)\s*$/i.test(line))
          ?{heading:lines[0],excerpt:lines.join('\n')}:null;
      if(passage?.excerpt.length>=70) return {title,page,heading:redactText(passage.heading).slice(0,100),
        excerpt:redactText(passage.excerpt).slice(0,excerptLimit),...(phase?{phase}:{}),authority:'governing PDF'};
    }
    return null;
  } finally {
    signal?.removeEventListener('abort',abort);
    await destroy();
  }
}
