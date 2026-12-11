export const planningRepository='Kgray44/treasurehuntSoT';
const refPattern=/^[a-f0-9]{40}$/;
const safeSegment=/^[A-Za-z0-9_. ()+,-]{1,150}$/;
const roots=new Set(['Projects','Programs','Governing']);
const excluded=/^(?:archive(?:d)?|logs?|drafts?|receipts?|validation|validation_receipts|completion_receipts)$/i;

export function documentSegment(name) {
  return typeof name==='string'&&safeSegment.test(name)&&name!=='.'&&name!=='..';
}

// Limit PDF parsing to governing documents and named planning artifacts.
export function planningPdfPath(path) {
  const file=typeof path==='string'?path.split('/').at(-1):'';
  return /[.]pdf$/i.test(file)&&/\b(?:governing(?: document)?|roadmap|phase\s+\d+\s+plan|implementation plan)\b/i
    .test(file.replace(/[_-]+/g,' '));
}

export function planningDocumentPath(path) {
  if(typeof path!=='string'||path.length>230||(!/[.]md$/i.test(path)&&!planningPdfPath(path))) return false;
  const parts=path.split('/');
  if(parts[0]!=='Development_Docs'||!parts.every(documentSegment)) return false;
  if(parts.length===2) return /^(README|INDEX)[.]md$/i.test(parts[1]);
  return roots.has(parts[1])&&!parts.slice(2,-1).some(part=>excluded.test(part));
}

export function planningDocumentHref(path,location) {
  const {commit,start,end,page}=location??{};
  if(!refPattern.test(commit??'')||!planningDocumentPath(path)) return null;
  const url='https://github.com/'+planningRepository+'/blob/'+commit+'/'+path.split('/').map(encodeURIComponent).join('/');
  if(planningPdfPath(path)) return Number.isSafeInteger(page)&&page>=1&&page<=96?url+'#page='+page:null;
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<1||end<start) return null;
  return url+'#L'+start+(end>start?'-L'+end:'');
}
