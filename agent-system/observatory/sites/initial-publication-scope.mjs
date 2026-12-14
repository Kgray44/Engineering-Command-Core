import {repairablePath} from './source-repair.mjs';
import {sha256} from './task-telemetry.mjs';

const forbidden=/(?:^(?:agent-system|scripts|ci|automation|config|infrastructure|infra|deploy|ops)\/|(?:^|\/)(?:workflows?|runners?|ci|cd|agent|credentials?|secrets?|actions|config)(?:\/|$)|(?:^|\/)(?:package(?:-lock)?\.json|(?:pnpm-lock|yarn\.lock|cargo\.(?:lock|toml)|dockerfile|makefile|justfile|cmakelists|jenkinsfile|azure-pipelines|build\.gradle|requirements|setup\.(?:cfg|py)|pyproject\.toml|pdm\.lock|poetry\.lock|uv\.lock|go\.(?:mod|sum|work)|pom\.xml|gemfile|composer\.(?:json|lock)|nuget\.config|docker-compose|compose\.ya?ml)(?:[.-]|$)))/iu;
const maxFiles=12, zero='0'.repeat(40);
export const initialPublicationPath=path=>repairablePath(path)&&!forbidden.test(path);
export const initialPublicationPaths=paths=>Array.isArray(paths)&&paths.length>0&&paths.length<=maxFiles&&
  paths.every(initialPublicationPath)&&new Set(paths.map(path=>path.toLowerCase())).size===paths.length;

function readRegularInventory(raw) {
  if(typeof raw!=='string'||raw.length>maxFiles*345||!raw.endsWith('\0'))return null;
  const items=raw.slice(0,-1).split('\0'), paths=[];
  if(!items.length||items.length%2!==0||items.length>maxFiles*2)return null;
  for(let i=0;i<items.length;i+=2) {
    const [entry,path]=items.slice(i,i+2);
    // Only ordinary non-executable files, added or modified, never deletes,
    // permission changes, symlinks, gitlinks, copies, or renames.
    const match=/^:(100644|000000) 100644 ([a-f0-9]{40}) ([a-f0-9]{40}) ([MA])$/u.exec(entry);
    if(!match||match[3]===zero||
      (match[4]==='M'&&(match[1]!=='100644'||match[2]===zero))||
      (match[4]==='A'&&(match[1]!=='000000'||match[2]!==zero)))return null;
    paths.push(path);
  }
  return initialPublicationPaths(paths)?paths.sort():null;
}

export function initialPublicationInventory(raw, allowed) {
  if(!initialPublicationPaths(allowed))return null;
  const paths=readRegularInventory(raw);
  return paths?.every(path=>allowed.includes(path))?paths:null;
}

// Narrow an owner-configured source-root policy to the exact file inventory
// observed by a trusted native Git reader. This function creates no receipt,
// grants no publication authority, and must never accept Task-reported paths.
export function nativeInitialRoots(roots) {
  if(!Array.isArray(roots)||!roots.length||roots.length>12||!roots.every(root=>
    typeof root==='string'&&root.endsWith('/')&&initialPublicationPath(root+'__source_probe__.txt')))return null;
  const folded=roots.map(root=>root.toLowerCase());
  if(folded.some((root,i)=>folded.some((other,j)=>i!==j&&root.startsWith(other))))return null;
  return [...roots].sort();
}

export function qualifyNativeInitialInventory(raw, roots) {
  const approved=nativeInitialRoots(roots);
  const paths=approved&&readRegularInventory(raw);
  return paths?.every(path=>approved.some(root=>path.startsWith(root)))?paths:null;
}

export async function initialPublicationReceipt({repository,task,tree,paths,allowed}) {
  if(!initialPublicationPaths(allowed)||!initialPublicationPaths(paths)||!paths.every(path=>allowed.includes(path)))return null;
  const identity={repository,task_id:task.id,attempt_id:task.attempt_id,parent:task.parent_sha,revision:task.head_sha,tree,
    paths:[...paths].sort(),allowed:[...allowed].sort()};
  return {...identity,digest:await sha256(JSON.stringify(identity))};
}
