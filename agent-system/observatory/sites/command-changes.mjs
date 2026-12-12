import { githubReader, isRevision } from './github.mjs';
import { fetchGitHubDetail } from './github-detail.mjs';
import { readPlanningDocuments } from './command-planning.mjs';

const pageLimit=30;
const readLimit=768*1024;
const packetText=(value,max=200)=>typeof value==='string'?value.slice(0,max):null;
const sourceDate=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;
const positive=count=>Number.isSafeInteger(count)&&count>=0?count:null;
export const pullNumber=value=>typeof value==='string'&&/^[1-9]\d{0,14}$/.test(value);
const commitFile=file=>({path:packetText(file.filename),status:packetText(file.status,20),added:positive(file.additions),removed:positive(file.deletions)});
const commitTitle=value=>packetText(value?.split(/\r?\n/,1)[0]);
const compare=(a,b)=>'/compare/'+a+'...'+b;

export function validateMergedRange(range,landed,start,end) {
  if (range?.status!=='ahead'||range.base_commit?.sha!==start||range.merge_base_commit?.sha!==start||
      !['ahead','identical'].includes(landed?.status)||landed.base_commit?.sha!==end||landed.merge_base_commit?.sha!==end||
      !Array.isArray(range.commits)||range.commits.length!==range.total_commits||range.commits.length>pageLimit||
      range.commits.at(-1)?.sha!==end) return null;
  const revisions=range.commits.map(item=>item.sha);
  return revisions.every(isRevision)&&new Set(revisions).size===revisions.length?revisions:null;
}

export function createChangeReader({ db,scope,fetcher,token,planningMemo,signal=AbortSignal.timeout(8000) }) {
  const repository=scope.repository;
  const github='https://github.com/'+repository;
  const reader=githubReader(fetcher,signal,token,Date.now,null,0,repository);
  async function commit({sha,pr}) {
    if (!isRevision(sha)) return null;
    if (pr) {
      if (!pullNumber(pr)) return null;
      const {result}=await fetchGitHubDetail(fetcher,token,'pulls',Number(pr),{now:Date.now,repository,validators:{}});
      if (!result.detail?.commit_items?.some(candidate=>candidate.revision===sha)) return null;
    } else {
      const {data:main}=await reader.get('/git/ref/heads/main',64*1024);
      if(main?.ref!=='refs/heads/main'||!isRevision(main.object?.sha))return null;
      if(main.object.sha!==sha) {
        const {data:landed}=await reader.get(compare(sha,main.object.sha)+'?per_page=1',readLimit);
        if(landed?.status!=='ahead'||landed.base_commit?.sha!==sha||landed.merge_base_commit?.sha!==sha)return null;
      }
    }
    const {data,hasNext}=await reader.get('/commits/'+sha+'?per_page='+pageLimit,readLimit);
    if (data?.sha!==sha||!Array.isArray(data.files)) return null;
    return {
      sha,title:commitTitle(data.commit?.message),at:sourceDate(data.commit?.committer?.date),
      parents:(data.parents??[]).slice(0,5).map(p=>p.sha).filter(isRevision),
      files:data.files.slice(0,16).map(commitFile),coveredFiles:data.files.length,stats:{
        added:positive(data.stats?.additions),removed:positive(data.stats?.deletions),
      }, partial:hasNext||data.files.length>16, href:github+'/commit/'+sha,
    };
  }
  async function pull(number,head,base) {
    if (!pullNumber(number)||head&&!isRevision(head)||base&&!isRevision(base)) return null;
    const n=Number(number);
    const {result}=await fetchGitHubDetail(fetcher,token,'pulls',n,{now:Date.now,repository,validators:{}});
    const detail=result.detail;
    if (!detail||head&&detail.head.sha!==head||base&&detail.base.sha!==base) return null;
    // Recheck the PR's current identity after reading GitHub's live file collection.
    const {data:current}=await reader.get('/pulls/'+number,256*1024);
    if (current?.number!==n||current.base?.repo?.full_name!==repository||
        current.head?.sha!==detail.head.sha||current.base?.sha!==detail.base.sha) return null;
    const {results:linked}=await db.prepare('SELECT id,task_id,state,version FROM integration_runs WHERE owner_id = ? AND namespace = ? AND pr_number = ? AND head_sha = ? ORDER BY updated_at DESC LIMIT 12')
      .bind(scope.owner,scope.namespace,n,detail.head.sha).all();
    const {results:verification}=await db.prepare("SELECT id,task_id,state,revision FROM verifier_reviews WHERE owner_id = ? AND namespace = ? AND repository = ? AND revision = ? AND COALESCE(json_extract(snapshot,'$.purpose'),'full')='full' ORDER BY updated_at DESC LIMIT 12")
      .bind(scope.owner,scope.namespace,repository,detail.head.sha).all();
    const {data:runs,hasNext}=await reader.get('/actions/runs?head_sha='+detail.head.sha+'&per_page=10',readLimit).catch(()=>({data:null}));
    const ci=Array.isArray(runs?.workflow_runs)?runs.workflow_runs.filter(run=>run?.head_sha===detail.head.sha&&run.repository?.full_name===repository&&
      Number.isSafeInteger(run.id)&&run.id>0).slice(0,10).map(run=>({id:run.id,name:packetText(run.name),state:packetText(run.conclusion||run.status,30), attempt:positive(run.run_attempt)})):null;
    return {number:n,head:detail.head.sha,base:detail.base.sha,title:detail.title,files:detail.files,state:detail.state,
      merged:detail.merged, draft:detail.draft,changesObservedAt:detail.files_observed_at,filesCoverage:detail.files_status,
      observedAt:result.observed_at, ci, ciPartial:hasNext===true, linked, verification, href:'#pull-requests/'+number};
  }
  async function run(id) {
    if(!pullNumber(id)) return null;
    const {result}=await fetchGitHubDetail(fetcher,token,'runs',Number(id),{now:Date.now,repository,validators:{}});
    const detail=result.detail;
    if (!detail || detail.id!==Number(id)) return null;
    const jobs=detail.jobs.slice(0,10).map(job=>({id:job.id,name:job.name,state:job.conclusion??job.status,
      elapsedMs:job.started_at&&job.completed_at?Math.max(0,Date.parse(job.completed_at)-Date.parse(job.started_at)):null,
      failedSteps:job.steps.filter(step=>step.conclusion==='failure').slice(0,6).map(step=>step.name)}));
    const {results:matches}=await db.prepare("SELECT task_id,record FROM integration_runs WHERE owner_id=? AND namespace=? AND head_sha=? AND json_extract(record,'$.log_diagnostics.run_id')=? LIMIT 5")
      .bind(scope.owner,scope.namespace,detail.head.sha,detail.id).all();
    const diagnostics=matches.map(item=>JSON.parse(item.record).log_diagnostics).filter(item=>item.run_attempt===detail.attempt);
    return {id:detail.id,name:detail.name,state:detail.conclusion??detail.status,attempt:detail.attempt,revision:detail.head.sha,
      observedAt:result.observed_at,jobs,diagnostics:diagnostics.map(item=>({state:item.state,reason:packetText(item.reason,80)})),
      coverage:result.status==='available'&&detail.jobs.length<=10?'Exact run and jobs; raw log text is outside this projection.':
        'Limited job coverage. Open the CI run for original logs.',
      href:'#ci-runs/'+detail.id};
  }
  async function range(start,end) {
    if (!isRevision(start)||!isRevision(end)||start===end) return null;
    const {data:main}=await reader.get('/commits/main?per_page=1',readLimit);
    if (!isRevision(main?.sha)) return null;
    const [delta,landed]=await Promise.all([
      reader.get(compare(start,end)+'?per_page='+pageLimit,readLimit),
      reader.get(compare(end,main.sha)+'?per_page=1',readLimit),
    ]);
    if (delta.hasNext || !validateMergedRange(delta.data,landed.data,start,end)) return null;
    return {start,end,main:main.sha,
      files:(delta.data.files??[]).slice(0,24).map(commitFile),
      changes:delta.data.commits.map(item=>({sha:item.sha,title:commitTitle(item.commit?.message),href:github+'/commit/'+item.sha})),
      href:github+compare(start,end)};
  }
  return {
    async read(kind,subject) {
      if (scope.namespace!=='live') return null;
      try {
        if (kind==='planning-docs') {
          const documentSignal=AbortSignal.any([signal,AbortSignal.timeout(5500)]);
          const documents=githubReader(fetcher,documentSignal,token,Date.now,null,0,repository);
          return await readPlanningDocuments({reader:documents,scope,token,memo:planningMemo,signal:documentSignal,...subject});
        }
        if (kind==='commit') return await commit(subject);
        if (kind==='pull') return await pull(subject.number,subject.head,subject.base);
        if (kind==='run') return await run(subject.id);
        if (kind==='range') return await range(subject.start,subject.end);
        return null;
      } catch {
        return null;
      }
    },
  };
}
