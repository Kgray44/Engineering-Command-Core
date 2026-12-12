const categories = new Set(['finding','warning','follow_up','decision']);
export const notesCategory = category => ({finding:'Finding',warning:'Warning',follow_up:'Follow-up',decision:'Decision'})[category];
const unsafe = /[\x00-\x1f\x7f]|(?:https?:\/\/|file:\/\/|[a-z]:[\\/]|\\\\|(?:^|\s)\/[\w.-]+\/)|(?:\b(?:password|api[_ -]?key|secret|token)\s*[:=])|\b[A-Za-z0-9_-]{36,}\b/i;

const directive = /<\/?(?:system|developer|assistant|tool)\b|\b(?:ignore|override|disregard|reveal)\b.{0,65}\b(?:instructions?|prompts?|credentials?|secrets?)\b/i;
const validText = (text, limit) => typeof text==='string' && text.trim()===text && text.length>0 &&
  text.length<=limit && !unsafe.test(text) && !directive.test(text);
export const developmentNoteTitle = note => note.title ?? note.text;

export function validDevelopmentNote(note) {
  if (!note || Array.isArray(note) || !categories.has(note.category)) return false;
  const keys = Object.keys(note);
  if (keys.length===2 && Object.hasOwn(note,'text')) return validText(note.text,160);
  return keys.every(key=>['category','title','detail'].includes(key)) &&
    validText(note.title,120) && (note.detail===undefined || validText(note.detail,1200));
}

export function parseDevelopmentNote(text) {
  if (typeof text!=='string'||text.length>1500) return null;
  if (text.startsWith('Development note {')) {
    try {
      const note=JSON.parse(text.slice('Development note '.length));
      return validDevelopmentNote(note)?note:null;
    } catch { return null; }
  }
  const match=/^Development note \[(finding|warning|follow_up|decision)\]: (.+)$/.exec(text.trim());
  if (!match) return null;
  const note={category:match[1],text:match[2]};
  return validDevelopmentNote(note)?note:null;
}

export function taskDevelopmentNotes(taskId,events,attempts) {
  const byId=new Map(attempts.map(attempt=>[attempt.id,attempt]));
  return events.filter(event=>{
    const attempt=byId.get(event.attempt_id);
    return event.task_id===taskId&&event.kind==='development_note'&&attempt&&attempt.revision===event.revision&&
      attempt.session_id===event.session_id&&validDevelopmentNote(event.development_note);
  }).sort((a,b)=>Date.parse(b.occurred_at)-Date.parse(a.occurred_at)||a.event_id.localeCompare(b.event_id));
}

export function developmentNoteBytes(notes) {
  const encoder=new TextEncoder();
  return notes.reduce((total,event)=>total+encoder.encode(developmentNoteTitle(event.development_note)).byteLength+
    encoder.encode(event.development_note.detail ?? '').byteLength,0);
}
