import {repairablePath} from './source-repair.mjs';
import {sha256} from './task-telemetry.mjs';

const forbidden=/(?:^(?:agent-system|scripts|ci|automation|config|infrastructure|infra|deploy|ops)\/|(?:^|\/)(?:workflows?|runners?|ci|cd|agent|credentials?|secrets?|actions|config)(?:\/|$)|(?:^|\/)(?:package(?:-lock)?\.json|(?:pnpm-lock|yarn\.lock|cargo\.(?:lock|toml)|dockerfile|makefile|justfile|cmakelists|jenkinsfile|azure-pipelines|build\.gradle|requirements|setup\.(?:cfg|py)|pyproject\.toml|pdm\.lock|poetry\.lock|uv\.lock|go\.(?:mod|sum|work)|pom\.xml|gemfile|composer\.(?:json|lock)|nuget\.config|docker-compose|compose\.ya?ml)(?:[.-]|$)))/iu;
export const initialPublicationPath=path=>repairablePath(path)&&!forbidden.test(path);
export const initialPublicationPaths=paths=>Array.isArray(paths)&&paths.length>0&&paths.length<=12&&
  paths.every(initialPublicationPath)&&new Set(paths.map(path=>path.toLowerCase())).size===paths.length;

export function initialPublicationInventory(raw, allowed) {
  if(!initialPublicationPaths(allowed)||typeof raw!=='string'||!raw.endsWith('\0'))return null;
  const items=raw.slice(0,-1).split('\0'), paths=[];
  if(!items.length||items.length%2!==0||items.length>24)return null;
  for(let i=0;i<items.length;i+=2) {
    const [entry,path]=items.slice(i,i+2);
    // Only ordinary non-executable files, added or modified, never deletes,
    // permission changes, symlinks, gitlinks, copies, or renames.
    if(!/^:100644 100644 [a-f0-9]{40} [a-f0-9]{40} M$/u.test(entry)&&
        !/^:000000 100644 0{40} [a-f0-9]{40} A$/u.test(entry))return null;
    paths.push(path);
  }
  return initialPublicationPaths(paths)&&paths.every(path=>allowed.includes(path))?paths.sort():null;
}

export async function initialPublicationReceipt({repository,task,tree,paths,allowed}) {
  if(!initialPublicationPaths(allowed)||!initialPublicationPaths(paths)||!paths.every(path=>allowed.includes(path)))return null;
  const identity={repository,task_id:task.id,attempt_id:task.attempt_id,parent:task.parent_sha,revision:task.head_sha,tree,
    paths:[...paths].sort(),allowed:[...allowed].sort()};
  return {...identity,digest:await sha256(JSON.stringify(identity))};
}
