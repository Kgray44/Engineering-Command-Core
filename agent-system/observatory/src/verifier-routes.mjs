const taskId = /^task_[a-f0-9-]{36}$/;
const runId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export function verifierTaskHref(id, start = false) {
  return taskId.test(id ?? '') ? '#verifier/'+id+(start?'?new=1':'') : '#verifier';
}

export function verifierRunHref(id, task) {
  return runId.test(id ?? '') ? '#verifier/run/'+id+(taskId.test(task ?? '')?'?task='+task:'') : '#verifier';
}

export function parseVerifierHref(hash) {
  const [path,search] = hash.split('?');
  if (path === '#verifier') return {task:null,run:null,start:false};
  const params = new URLSearchParams(search);
  const matches = /^#verifier\/(run\/)?([a-z0-9_-]+)$/i.exec(path);
  if (!matches) return null;
  if (matches[1] && runId.test(matches[2])) return {
    run:matches[2],task:taskId.test(params.get('task')??'')?params.get('task'):null,start:false,
  };
  if (!matches[1] && taskId.test(matches[2])) return {task:matches[2],run:null,start:params.get('new')==='1'};
  return null;
}