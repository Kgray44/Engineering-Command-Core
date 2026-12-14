import React,{lazy,Suspense,useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {MotionConfig,motion,useReducedMotion} from 'motion/react';
import {Activity,ArrowLeft,ArrowRight,CheckCircle2,Boxes,CircleX,CircleAlert,Plus,Radio,ShieldCheck} from 'lucide-react';
import {demoRecords} from './demo-data.js';
import {observedTaskTraceCoverage} from './trace-timeline.mjs';
import {ExecutionFeed,TraceWaterfall} from './execution-feed.jsx';
import {TaskExecutionTiming} from './task-execution-timing.jsx';
import {useAutomaticTelemetry} from './automatic-telemetry.jsx';
import {ownerReviewByCriterion} from './evidence-status.mjs';
import {GitHubFeed} from './github-feed.jsx';
import {ProposalControls} from './proposal-controls.jsx';
import {TaskPrerequisitePicker,TaskProjectPicker} from './task-authoring.jsx';
import {activityHref,parseActivityHref} from './github-activity.mjs';
import {IntegrationTaskStatus,MergeWorkspace,TaskDeliveryDefaults,TaskProfileDeliverySettings,useIntegrationRuns} from './merge-workspace.jsx';
import {proposalChecks} from '../intake.mjs';
import {PrerequisiteChecks,RawTaskRecord,TaskAcceptanceMatrix,TaskAttemptComparison,TaskAttemptHistory,TaskEvidenceLedger,TaskCapabilitySummary,TaskDependencies,TaskDevelopmentNotes,TaskExplorer,TaskIdentity,TaskLifecycleHistory,TaskRows,TaskSection,TaskSectionNav,TaskTechnicalValue,defaultTaskFilters,useTaskFilters} from './task-workspace.jsx';
import {dependencyGraph,parseTaskHref,overviewTaskResults,taskActivity,taskAttemptHref,taskHref,taskSectionHref,workspaceActivity} from './task-workspace.mjs';
import {useTaskEngineDetail} from './use-task-engine-detail.jsx';
import {codexThreadHref,hasLiveTaskWork,taskEngineRequest,taskNextAction,workerDispatchStatus} from './task-engine-client.mjs';
import { taskExecutionStatus } from './task-timeline.mjs';
import { taskDevelopmentNotes } from '../development-notes.mjs';
import { DevelopmentNotes } from './development-notes.jsx';
import {useCardMotion} from './card-motion.jsx';
import {TaskTimeline} from './task-timeline.jsx';
import {StickySectionAside} from './sticky-section-aside.jsx';
import {useOpenAIPricing} from './use-openai-pricing.jsx';
import {TaskReportExport} from './task-report-export.jsx';
import {mergeTaskAttempts} from './task-attempts.mjs';
import {readTaskScope,TaskScopeFields,TaskScopeSummary} from './task-scope.jsx';
import {parseVerifierHref,verifierRunHref,verifierTaskHref} from './verifier-routes.mjs';
import {intelligenceActions} from './intelligence-navigation.mjs';
import {TaskIntelligence} from './task-intelligence.jsx';
import {WorkspaceSearch, WorkspaceSidebar, WorkspaceToolbar, readSidebarOverride, persistSidebarOverride, workspaceDestination, workspaceNavigation} from './workspace-shell.jsx';
import {workspaceSearchIndex} from './workspace-search.mjs';
import {OperationsDashboard} from './operations-dashboard.jsx';
import './styles.css';
import './workspace-shell.css';
import './voyagewright-engineering.css';
import { defaultPreferences } from './workspace-preferences.mjs';

const EngineeringAttention=lazy(()=>import('./engineering-attention.jsx').then(module=>({default:module.EngineeringAttention})));
const loadEngineeringSettings=()=>import('./engineering-settings.jsx');
const EngineeringSettings=lazy(()=>loadEngineeringSettings().then(module=>({default:module.EngineeringSettings})));
const EngineeringSystemStatus=lazy(()=>loadEngineeringSettings().then(module=>({default:module.EngineeringSystemStatus})));
const IntelligenceSettings=lazy(()=>import('./intelligence-settings.jsx').then(module=>({default:module.IntelligenceSettings})));
const loadTaskControls=()=>import('./task-engine-controls.jsx');
const loadCommandIntelligence=()=>import('./command-intelligence.jsx');
const AskECC=lazy(()=>loadCommandIntelligence().then(module=>({default:module.AskECC})));
const Changelog=lazy(()=>loadCommandIntelligence().then(module=>({default:module.Changelog})));
const CommitIntelligence=lazy(()=>loadCommandIntelligence().then(module=>({default:module.CommitIntelligence})));
const EngineeringBriefing=lazy(()=>loadCommandIntelligence().then(module=>({default:module.EngineeringBriefing})));
const WorkerObservations=lazy(()=>loadCommandIntelligence().then(module=>({default:module.WorkerObservations})));
const EngineeringTerm=lazy(()=>loadCommandIntelligence().then(module=>({default:module.EngineeringTerm})));
const EngineeringMemory=lazy(()=>import('./engineering-memory.jsx').then(module=>({default:module.EngineeringMemory})));

const TaskEngineControls=lazy(()=>loadTaskControls().then(module=>({default:module.TaskEngineControls})));
const TaskCompletionRecap=lazy(()=>import('./verifier-intelligence.jsx').then(module=>({default:module.TaskCompletionRecap})));
const TaskDeliveryEvidence=lazy(()=>import('./task-engine-controls.jsx').then(module=>({default:module.TaskDeliveryEvidence})));
const loadTaskTelemetry=()=>import('./task-telemetry.jsx');
const TaskTelemetry=lazy(()=>loadTaskTelemetry().then(module=>({default:module.TaskTelemetry})));

const VerifierDashboard=lazy(()=>import('./verifier-dashboard.jsx').then(m=>({default:m.VerifierDashboard})));
const VerifierRunProfile=lazy(()=>import('./verifier-run-profile.jsx').then(m=>({default:m.VerifierRunProfile})));
const TaskVerification=lazy(()=>import('./task-verification.jsx').then(m=>({default:m.TaskVerification})));
const ProjectsWorkspace=lazy(()=>import('./projects-workspace.jsx').then(m=>({default:m.ProjectsWorkspace})));
const EngineeringAnalyticsPage=lazy(()=>import('./engineering-analytics-page.jsx').then(m=>({default:m.EngineeringAnalyticsPage})));
const TaskFailureInvestigation=lazy(()=>import('./failure-investigation.jsx').then(m=>({default:m.TaskFailureInvestigation})));
const TaskExecutionIntelligence=lazy(()=>import('./execution-intelligence.jsx').then(m=>({default:m.TaskExecutionIntelligence})));
const GitHubActivityDetails=lazy(()=>import('./github-activity-pages.jsx').then(m=>({default:m.GitHubActivityDetails})));
const GitHubActivityList=lazy(()=>import('./github-activity-pages.jsx').then(m=>({default:m.GitHubActivityList})));

const types=['visual','bug','backend','performance','security','research','documentation','feature','maintenance','integration'];
const fmt=v=>v&&!Number.isNaN(Date.parse(v))?new Date(v).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):'Unavailable';
const date=v=>v&&!Number.isNaN(Date.parse(v))?new Date(v).toLocaleDateString(undefined,{month:'short',day:'numeric'}):'Unavailable';
const short=v=>v?String(v).slice(0,10):'Unavailable';
const split=v=>String(v||'').split(',').map(x=>x.trim()).filter(Boolean);
const ease=[.22,1,.36,1];
const verification = new URLSearchParams(window.location.search).get('verification');
const verificationHeaders = verification ? {'x-observatory-verification': verification} : {};
const fade={initial:{opacity:0,y:15,filter:'blur(5px)'},animate:{opacity:1,y:0,filter:'blur(0px)',transitionEnd:{filter:'none'}},exit:{opacity:0,y:-10,filter:'blur(3px)'}};
function Rise({as,children,delay=0,className='',...rest}){const reduce=useReducedMotion();const Surface=as==='a'?motion.a:motion.div;return <Surface className={className} initial={reduce?false:fade.initial} animate={reduce?undefined:fade.animate} exit={reduce?{opacity:0}:fade.exit} transition={{duration:reduce?.02:.53,delay:reduce?0:delay,ease}} {...rest}>{children}</Surface>}
function Status({value='unavailable'}){return <span className={'status status-'+value}><span className="status-light"/>{String(value).replaceAll('_',' ')}</span>}
function Panel({title,kicker,right,children,className='',id}){return <section id={id} className={'panel '+className}><div className="panel-heading"><div>{kicker&&<div className="kicker">{kicker}</div>}<h2 tabIndex={id?-1:undefined}>{title}</h2></div>{right}</div>{children}</section>}
function Empty({title='No records available',body='Create a task or connect a contract-compliant record source.'}){return <div className="empty"><Boxes size={25}/><strong>{title}</strong><p>{body}</p></div>}
function Metric({name,value,meta,Icon,index,href,onClick}){
  const interaction=useCardMotion(Boolean(href));
  return <Rise as={href?'a':undefined} href={href} className={'metric'+(href?' metric-link':'')} delay={index*.055} onClick={onClick} {...interaction}><div className="metric-top"><span>{name}</span><Icon size={17} aria-hidden="true"/></div><strong>{value}</strong><small>{meta}</small><span className="metric-rule"/></Rise>}
function Timeline({values}){
  const max=Math.max(1,...values.map(day=>day.count));
  return <div className="ecc-arrivals">
    <div className="ecc-arrivals-chart" aria-hidden="true">
      {values.map(day=><div className="ecc-arrivals-day" key={day.date} title={day.date+': '+day.count+' Tasks created'}>
        <span style={{'--amount':100*day.count/max+'%'}}/>
      </div>)}
    </div>
    <div className="ecc-arrivals-axis" aria-hidden="true"><span>{values[0]?.date}</span><span>{values.at(-1)?.date}</span></div>
    <details><summary>Daily totals (UTC)</summary>
      <table><thead><tr><th>Date</th><th>Tasks created</th></tr></thead>
        <tbody>{values.map(day=><tr key={day.date}><th scope="row">{day.date}</th><td>{day.count}</td></tr>)}</tbody>
      </table>
    </details>
  </div>;
}
function DetailLine({name,value}){return <div className="detail-line"><span>{name}</span><strong>{value??'Unavailable'}</strong></div>}
const initialDraft = { primary: 'visual', profile_id: 'visual-gpu', visibility: 'private' };
const githubProposalFolder = 'https://github.com/Kgray44/Aetherwake/tree/observatory-proposed-tasks/Proposed%20Tasks';

function taskDraft(form) {
  const f = new FormData(form);
  return {
    title: f.get('title'), objective: f.get('objective'), primary: f.get('primary'), profile_id: f.get('profile_id'),
    visibility: f.get('visibility') || 'private', priority: f.get('priority') || 'normal',
    dependencies: split(f.get('dependencies')), capabilities: split(f.get('capabilities')),
    ...(f.has('merged_dependencies')?{merged_dependencies:split(f.get('merged_dependencies'))}:{}),
    ...readTaskScope(f),
    criteria: String(f.get('criteria') || '').split('\n').map(s => s.trim()).filter(Boolean),
  };
}

function TaskAdmission({checks,draft,tasks,summaries,publicIntake,publicationConfigured}) {
  const graph=dependencyGraph({prerequisites:{task_ids:draft.dependencies,capabilities:draft.capabilities,
    merged_task_ids:draft.merged_dependencies}},tasks,{summaries});
  const steps = [
    ['Explicit outcome', checks.outcome, 'Enter a title (4+ characters) and objective (12 to 100,000 characters).'],
    ['Task classification', checks.classification, 'Choose a primary category.'],
    ['Prerequisite contracts', checks.prerequisites, 'Optional. Use up to 100 task IDs and 100 capabilities.'],
    ['Requirements and inputs', checks.inputs, 'Use a supported kind and a URI, with an optional revision.'],
    ['Planned deliverables', checks.deliverables, 'Enter up to 30 planned outcomes of 500 characters each.'],
    ['Verifiable acceptance', checks.acceptance, 'Enter a verification profile and at least one criterion (up to 50).'],
  ];
  return <Panel title="Task admission" kicker="ENFORCEMENT BOUNDARY">
    <div className="step-list" aria-live="polite">{steps.map(([label, valid, help], index) => <div className="step" key={label}>
      <span>{String(index + 1).padStart(2, '0')}</span><strong>{label}{(!valid || index === 2) && <small>{help}</small>}</strong>
      {valid ? <CheckCircle2 size={15} role="img" aria-label="Complete"/> : <CircleX className="admission-missing" size={15} role="img" aria-label="Incomplete"/>}
    </div>)}</div>
    <PrerequisiteChecks graph={graph} Status={Status}/>
    <div className="hint"><ShieldCheck size={18}/><div>{publicIntake
      ? <>Proposal text is for the public <a href={githubProposalFolder}>Proposed Tasks</a> folder. Submit only information suitable for public GitHub.{!publicationConfigured && ' GitHub publishing is currently unconfigured. This proposal will be queued for an explicit retry after setup.'}</>
      : 'Private proposals stay in the current workspace.'} Human approval and execution are separate.</div></div>
  </Panel>;
}

function App(){const reduce=useReducedMotion(),[records,setRecords]=useState([]),[demo,setDemo]=useState(false),[revision,setRevision]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),[formError,setFormError]=useState(''),[saving,setSaving]=useState(false);
const [filters,setFilters]=useTaskFilters();
const heading=useRef(null);
const [execution,setExecution]=useState(null);
const [telemetryScope,setTelemetryScope]=useState(null);
const [hasLiveFeed,setHasLiveFeed]=useState(false);
const [routeHash,setRouteHash]=useState(()=>window.location.hash);
const verifierRoute=parseVerifierHref(routeHash);
const [application,setApplication]=useState(null);
const [settings,setSettings]=useState(null);
const preference=settings?.preferences.values??defaultPreferences;
const [sidebarOverride,setSidebarOverride]=useState(readSidebarOverride);
const sidebarPreference=sidebarOverride??preference.sidebar;
const updateSidebarOverride=value=>{setSidebarOverride(value);persistSidebarOverride(value);};
const acceptSettings=(result,{sidebarChanged=false}={})=>{
  setSettings(result);
  if(sidebarChanged) updateSidebarOverride(null);
};
const [settingsError,setSettingsError]=useState('');
const [settingsRefresh,setSettingsRefresh]=useState(0);
const siteApplication=application?.id??document.documentElement.dataset.engineeringApplication;
useEffect(()=>{
  if(siteApplication) document.documentElement.dataset.engineeringApplication=siteApplication;
},[siteApplication]);
useEffect(()=>{
  setFilters(filters=>({...filters,sort:preference.task_sort,group:preference.task_group}));
},[preference.task_sort,preference.task_group,setFilters]);
const [searchOpen,setSearchOpen]=useState(false);
const [projectCatalog,setProjectCatalog]=useState(null);
const [catalogState,setCatalogState]=useState('idle');
const [refreshedAt,setRefreshedAt]=useState(null);
const catalogRequest=useRef(null);
useEffect(()=>{
  const stop=new AbortController();
  fetch('/api/status',{cache:'no-store',headers:verificationHeaders,signal:stop.signal})
    .then(response=>response.ok?response.json():null)
    .then(data=>{if(!stop.signal.aborted && data?.application) setApplication(data.application)})
    .catch(()=>{});
  return ()=>stop.abort();
},[]);
useEffect(()=>{
  const keyboard=event=>{
    if((event.ctrlKey||event.metaKey)&&!event.altKey&&event.key.toLowerCase()==='k'&&!event.repeat){
      event.preventDefault();
      setSearchOpen(previous=>!previous);
    }
  };
  window.addEventListener('keydown',keyboard);
  return ()=>window.removeEventListener('keydown',keyboard);
},[]);
const githubView=parseActivityHref(routeHash);
const memoryRoute=/^#memory(?:\/(lesson_[0-9a-f]{32}))?$/.exec(routeHash);
const commitRoute=/^#commits\/([a-f0-9]{40})(?:\?pr=([1-9]\d{0,14}))?$/.exec(routeHash);
const taskRoute=parseTaskHref(routeHash);
const projectRoute=/^#projects(?:\/([a-f0-9-]+)(?:\/([a-z-]+))?)?(?:\?([^#]*))?$/.exec(routeHash);
const [newTaskProject,setNewTaskProject]=useState(null);
const taskFormRef=useRef(null);
const [activeWorkstream,setActiveWorkstream]=useState(null);
const [workstreamReceipts,setWorkstreamReceipts]=useState({});
const [completedWorkstream,setCompletedWorkstream]=useState(null);
const mergeRoute=/^#merge(?:\?(.*))?$/.exec(routeHash);
const [githubFilters,setGitHubFilters]=useState({ runs:{query:'',state:'',group:'',oldest:false} });
const defaultPullFilters = { query:'', group:'', state:settings&&preference.merge_state!=='all'?preference.merge_state:'',
  review:preference.merge_review_requests, sort:preference.merge_sort };
const routeName=routeHash.slice(1).split('?')[0];
const settingsRoute=/^#settings(?:\/([a-z]+))?$/.exec(routeHash);
const oldStatusSection=['github','connections','onboarding','security','data'].includes(settingsRoute?.[1])?settingsRoute[1]:null;
const systemRoute=/^#system(?:\/([a-z]+))?$/.exec(routeHash);
useEffect(()=>{
  if(oldStatusSection)window.location.replace('#system/'+oldStatusSection);
},[oldStatusSection]);
const page=systemRoute||oldStatusSection?'system':settingsRoute?'settings':verifierRoute ? (verifierRoute.run?'verifier-run':'verifier') : projectRoute ? 'projects'
  : mergeRoute ? 'merge' : githubView ? (githubView.id ? 'github-detail' : githubView.kind)
    : taskRoute ? (taskRoute.id ? 'detail' : 'tasks')
      : memoryRoute ? 'memory' : commitRoute ? 'commit' : ['operations','activity','analytics','create','intelligence','changelog'].includes(routeName) ? routeName : 'overview';
useEffect(()=>{
  if(demo) return;
  const request=new AbortController();
  const startedAt=window.location.hash;
  setSettingsError('');
  loadEngineeringSettings().then(({settingsRequest})=>settingsRequest(verificationHeaders,undefined,request.signal)).then(result=>{
    if(request.signal.aborted) return;
    acceptSettings(result);
    const landing=result.preferences.values.landing_page;
    if(!startedAt&&window.location.hash===startedAt&&landing!=='overview'&&workspaceDestination[landing]) {
      window.location.replace(workspaceDestination[landing]);
    }
  }).catch(error=>{
    if(!request.signal.aborted) setSettingsError(error.message);
  });
  return ()=>request.abort();
},[demo,settingsRefresh]);
const onTaskDetail=page==='detail';
const activeNavigation=githubView?.kind ?? (onTaskDetail?'tasks':page==='verifier-run'?'verifier'
  :page==='merge'&&new URLSearchParams(mergeRoute?.[1]).get('view')==='settings'?'delivery-settings':page);
useEffect(()=>{
  const sync=()=>setRouteHash(window.location.hash);
  window.addEventListener('hashchange',sync);
  window.addEventListener('popstate',sync);
  return ()=>{
    window.removeEventListener('hashchange',sync);
    window.removeEventListener('popstate',sync);
  };
},[]);
const scrollByRoute=useRef(new Map());
const taskExplorerHash=useRef('#tasks');
useEffect(()=>{if(page==='tasks')taskExplorerHash.current=routeHash;},[page,routeHash]);
useEffect(()=>{
  const remember=()=>{
    const positions=scrollByRoute.current;
    if(positions.size>=80&&!positions.has(routeHash))positions.delete(positions.keys().next().value);
    positions.set(routeHash,window.scrollY);
  };
  window.addEventListener('scroll',remember,{passive:true});
  return ()=>window.removeEventListener('scroll',remember);
},[routeHash]);
useEffect(()=>{
  if(taskRoute?.eventId||taskRoute?.attemptId||taskRoute?.evidenceId||taskRoute?.section||projectRoute?.[2]||githubView?.job)return;
  const offset=scrollByRoute.current.get(routeHash)??0;
  const frame=requestAnimationFrame(()=>{
    if(routeHash==='#engineering-briefing'){
      document.getElementById('engineering-briefing')?.scrollIntoView();
      return;
    }
    window.scrollTo(0,offset);
    heading.current?.focus({preventScroll:true});
  });
  return ()=>cancelAnimationFrame(frame);
},[routeHash]);
const wantsCatalog=!demo&&(searchOpen||['tasks','detail','analytics','create'].includes(page));
const recordCatalog=useCallback(data=>{
  if(!Array.isArray(data?.projects)||!Array.isArray(data?.categories))return;
  setProjectCatalog(data);
  setCatalogState('ready');
},[]);
useEffect(()=>{
  if(!wantsCatalog||projectCatalog||catalogRequest.current)return;
  const stop=new AbortController();
  catalogRequest.current=stop;
  setCatalogState('loading');
  void import('./projects-workspace.jsx')
    .then(({projectRequest})=>projectRequest(null,verificationHeaders,{signal:stop.signal}))
    .then(data=>{if(!stop.signal.aborted)recordCatalog(data)})
    .catch(()=>{if(!stop.signal.aborted)setCatalogState('error')})
    .finally(()=>{if(catalogRequest.current===stop)catalogRequest.current=null});
  return ()=>{
    stop.abort();
    if(catalogRequest.current===stop)catalogRequest.current=null;
  };
},[wantsCatalog,Boolean(projectCatalog),recordCatalog]);
const [engine,setEngine]=useState({status:'checking',tasks:[]});
const [github,setGitHub]=useState(null),[proposals,setProposals]=useState(null);
const [draft,setDraft]=useState(initialDraft),[publishError,setPublishError]=useState('');
const refreshId=useRef(0), engineRequest=useRef(null), foregroundRequest=useRef(false), submitting=useRef(false), proposalRequest=useRef(null);
const canPublish = Boolean(!newTaskProject && proposals && !proposals.verification && !demo);
const publicIntake = canPublish && draft.visibility === 'public';
const checks = proposalChecks(draft);
const refreshEngine=useCallback(signal=>{
  const previous=engineRequest.current;
  if(previous&&!previous.signal?.aborted)return previous.request;
  const read={signal};
  read.request=taskEngineRequest({op:'list',include_archived:true},verificationHeaders,{signal}).then(data=>{
    if(signal?.aborted||engineRequest.current!==read)return;
    if(Array.isArray(data?.tasks))setEngine({status:'available',tasks:data.tasks,workerAccess:data.executor_access?.codex,workerDispatch:data.worker_dispatch});
    else if(data===null)setEngine({status:'absent',tasks:[]});
    else setEngine(previous=>({...previous,status:'error',error:'Unexpected Task registry response.'}));
  }).catch(error=>{
    if(!signal?.aborted&&engineRequest.current===read)setEngine(previous=>({...previous,status:'error',error:error.message}));
  }).finally(()=>{
    if(engineRequest.current===read)engineRequest.current=null;
  });
  engineRequest.current=read;
  return read.request;
},[]);
const refresh=async(mode=demo,{quiet=false,signal}={})=>{
  if(quiet&&foregroundRequest.current)return;
  const cacheOnly=quiet&&onTaskDetail;
  const id=++refreshId.current;
  foregroundRequest.current=!quiet&&!mode;
  if(mode){setHasLiveFeed(false);setRecords(demoRecords());setError('');setLoading(false);return}
  if(!quiet)setLoading(true);
  try{
    void refreshEngine(signal);
    const loadFeed=async path=>{
      const response=await fetch(path,{cache:'no-store',headers:verificationHeaders,signal});
      if(!response.ok)throw Error('HTTP '+response.status);
      return response.json();
    };
    const showFeed=j=>{
      if(signal?.aborted||id!==refreshId.current)return false;
      setHasLiveFeed(true);
      setRefreshedAt(Date.now());
      setRecords(Array.isArray(j.records)?j.records:[]);
      setRevision(j.revision);
      setDeployedRevision(j.deployed_revision??null);
      setGitHub(j.github??null);setExecution(j.execution??null);setTelemetryScope(j.telemetry_scope??null);
      setProposals(j.proposals??null);
      setError('');
      return true;
    };
    const feed=await loadFeed(quiet&&!cacheOnly?'/api/overview':'/api/overview?prefer=cached');
    if(showFeed(feed)&&feed.github_refresh_pending&&!cacheOnly){
      foregroundRequest.current=false;
      setLoading(false);
      try { showFeed(await loadFeed('/api/overview')); }
      catch { /* Keep the loaded Task workspace and the cached GitHub status. */ }
    }
  }catch(e){
    if(!signal?.aborted&&id===refreshId.current){
      if(!quiet){setHasLiveFeed(false);setRecords([]);setGitHub(null);setProposals(null);setRevision(null);}
      setError((quiet?'Refresh failed. Showing last loaded records: ':'Live record feed unavailable: ')+e.message);
    }
  }finally{
    if(!quiet&&id===refreshId.current){foregroundRequest.current=false;setLoading(false);}
  }
};
useEffect(()=>{refresh(false)},[]);
useEffect(()=>{
  if(page==='detail') void Promise.all([loadTaskControls(),loadTaskTelemetry()]).catch(()=>{});
},[page]);
const [legacyHistory,setLegacyHistory]=useState(null);
const [deployedRevision,setDeployedRevision]=useState(null);
const watchingTasks=(Boolean(taskRoute)||['overview','merge','operations','activity','settings','system'].includes(page))&&!demo;
const watchingExecution=watchingTasks&&engine.status==='available'&&(Boolean(engine.workerDispatch)||hasLiveTaskWork(engine.tasks));
useEffect(()=>{
  if(!watchingExecution)return;
  const controller=new AbortController();
  const tick=()=>{
    if(!document.hidden&&!foregroundRequest.current)void refreshEngine(controller.signal);
  };
  const timer=window.setInterval(tick,5_000);
  return ()=>{
    controller.abort();
    window.clearInterval(timer);
  };
},[watchingExecution,refreshEngine]);
useEffect(()=>{
  if(!watchingTasks)return;
  const controller=new AbortController();
  let pending=false;
  const update=async()=>{
    if(document.hidden||pending)return;
    pending=true;
    try{await refresh(false,{quiet:true,signal:controller.signal});}
    finally{pending=false;}
  };
  const interval=Number(preference.background_refresh_seconds)*1000;
  const timer=interval>0?window.setInterval(update,interval):undefined;
  document.addEventListener('visibilitychange',update);
  return ()=>{
    controller.abort();
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange',update);
  };
},[watchingTasks,onTaskDetail,preference.background_refresh_seconds]);
const automaticTelemetry=useAutomaticTelemetry({scope:!demo&&hasLiveFeed?telemetryScope:null,headers:verificationHeaders,refresh:()=>refresh(false)});
const by=type=>records.filter(r=>r.record_type===type);
const usingEngineRegistry=!demo&&!hasLiveFeed&&engine.status==='available';
const tasks=useMemo(()=>{
  const source=usingEngineRegistry?engine.tasks.map(item=>item.task):records.filter(record=>record.record_type==='task');
  return source.sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)));
},[usingEngineRegistry,engine.tasks,records]);
const summaries=useMemo(()=>new Map(engine.tasks.map(item=>[item.task.id,item])),[engine.tasks]);
const displayTasks=useMemo(()=>demo?tasks:tasks.map(task=>{
  const lifecycle=summaries.get(task.id)?.lifecycle;
  return lifecycle?{...task,state:lifecycle.state,contractState:task.state}:task;
}),[demo,tasks,summaries]);
const attempts=useMemo(()=>records.filter(record=>record.record_type==='attempt'),[records]),evidence=by('evidence'),profiles=by('verification_profile');
const related=(id,type)=>records.filter(r=>r.record_type===type&&r.task_id===id);
const activity=useMemo(()=>workspaceActivity(tasks,attempts,demo?new Map():summaries),[tasks,records,summaries,demo]);
const work=activity.counts;
const resetMetricFilters=event=>{
  if(!event.ctrlKey&&!event.metaKey&&!event.altKey&&!event.shiftKey)setFilters(defaultTaskFilters);
};
const chart=useMemo(()=>{
  const counts=new Map();
  for(const task of tasks){
    const day=String(task.created_at??'').slice(0,10);
    counts.set(day,(counts.get(day)??0)+1);
  }
  const now=new Date();
  return Array.from({length:14},(_,i)=>{
    const day=new Date(now);
    day.setUTCDate(day.getUTCDate()-13+i);
    const date=day.toISOString().slice(0,10);
    return {date,count:counts.get(date)??0};
  });
},[tasks]);
const traceCoverage=useMemo(()=>page==='overview'&&!demo
  ? observedTaskTraceCoverage(tasks,records.filter(record=>record.record_type==='attempt'),execution?.events??[]):null,
  [page,demo,tasks,records,execution?.events]);
const overviewResults=useMemo(()=>page==='overview'&&!demo
  ? overviewTaskResults(tasks,records.filter(record=>record.record_type==='attempt'),execution?.events??[],summaries):null,
  [page,demo,tasks,records,execution?.events,summaries]);
const observedTime=traceCoverage?.coveredMs==null?'Unavailable'
  :(traceCoverage.coveredMs/1000).toLocaleString(undefined,{maximumFractionDigits:2})+' s';
const privateControls=!demo&&hasLiveFeed ? {...proposals?.controls,...Object.fromEntries(engine.tasks.filter(item=>proposals?.publication?.[item.task.id]!=='pending')
  .map(item=>[item.task.id,{priority:item.priority,version:item.version,source:proposals?.publication?.[item.task.id]==='published'?'published':'private'}]))} : {};
const workerAccess=!demo&&engine.status==='available'&&['configured','not_configured'].includes(engine.workerAccess)?engine.workerAccess:undefined;
const activityFor=task=>taskActivity(task,related(task.id,'attempt'),execution?.events??[],demo?null:summaries.get(task.id)?.lifecycle,workerAccess);
const current=tasks.find(t=>t.id===taskRoute?.id);
const integrationRuns=useIntegrationRuns(verificationHeaders,!demo&&
  (page==='activity'||Boolean(current&&hasLiveFeed)),page==='activity'?undefined:current?.id);
const publication=current?proposals?.publication?.[current.id]:null;
const engineSummary=!demo&&current&&publication!=='pending'?summaries.get(current.id):null;
const dependencyRevision=JSON.stringify((engineSummary?.task.prerequisites.task_ids??[]).map(id=>{
  const summary=summaries.get(id);
  return [id,summary?.lifecycle.stored_state,summary?.task.owner_acceptance];
}));
const engineTask=useTaskEngineDetail({summary:engineSummary,dependencyRevision,workerDispatch:engine.workerDispatch,
  headers:verificationHeaders,onRefresh:()=>refresh(false,{quiet:true}),refreshVersion:refreshId.current});
const canonical=engineTask.detail;
const reviewedCriteria=current?ownerReviewByCriterion(canonical?.task??current,canonical):new Map();
const detailState=canonical?.lifecycle.state??summaries.get(current?.id)?.lifecycle.state??current?.state;
const taskEvents=demo||!current?[]:(execution?.events??[]).filter(event=>event.task_id===current.id);
const taskAudits=canonical?.events??(legacyHistory?.taskId===current?.id?legacyHistory?.receipts:[])??[];
const taskTelemetrySource=demo||!current?null:execution?.sources?.find(source=>source.task_id===current.id);
const conversation = canonical?.attempts.findLast(attempt=>codexThreadHref(attempt));
const taskAttempts=current?mergeTaskAttempts(current.id,related(current.id,'attempt'),canonical?.attempts??[]):[];
const {pricing,loadingPrice}=useOpenAIPricing([...taskAttempts,...integrationRuns.runs.flatMap(run=>run.source_repairs ?? [])],
  page==='detail'&&!demo,verificationHeaders);
const requestedAttempt=taskAttempts.some(attempt=>attempt.id===taskRoute?.attemptId)?taskRoute.attemptId:null;
useEffect(()=>{
  if(!requestedAttempt)return;
  const frame=requestAnimationFrame(()=>{
    const attempt=document.getElementById('task-attempt-'+requestedAttempt);
    attempt?.querySelector('h3')?.focus({preventScroll:true});
    attempt?.scrollIntoView({block:'start',behavior:reduce?'instant':'smooth'});
  });
  return ()=>cancelAnimationFrame(frame);
},[requestedAttempt,reduce]);
const developmentNotes=current?taskDevelopmentNotes(current.id,taskEvents,taskAttempts):[];
const dispatchStatus=workerDispatchStatus(engine.workerDispatch,workerAccess);
const nextAction=taskNextAction(canonical,workerAccess,engine.workerDispatch);
const executionStatus=canonical?taskExecutionStatus({taskId:canonical.task.id,state:detailState,
  attempt:canonical.attempts.at(-1),events:taskEvents,audits:taskAudits}):null;
const statusBanner=executionStatus??nextAction;
const statusSection=nextAction?.section??'task-attempts';
const canonicalTasks=tasks.filter(task=>summaries.has(task.id)&&proposals?.publication?.[task.id]!=='pending');
const publishedIntake=publication==='published'&&!canonical?.lifecycle.executor;
const select=id=>{
  window.location.hash=taskHref(id);
  setRouteHash(window.location.hash);
};
const proposalControls=current&&!demo&&Object.hasOwn(proposals?.controls??{},current.id)?proposals.controls[current.id]:null;
const navigate=(id,project=null)=>{
  if(id==='detail')return;
  setFormError('');
  setPublishError('');
  if(id==='analytics'&&demo){setDemo(false);refresh(false)}
  if(id==='create'){
    setDraft(initialDraft);
    proposalRequest.current=null;
    setActiveWorkstream(null);
    setCompletedWorkstream(null);
    setNewTaskProject(project);
  }
  const href=id==='task-return'?taskExplorerHash.current:workspaceDestination[id]??'#overview';
  if(window.location.hash!==href)window.location.hash=href;
};
const create=async e=>{
  e.preventDefault();
  if(submitting.current)return;
  if(demo){setFormError('Switch to Live mode to create a task. Demo records are never written.');return}
  const { visibility, ...payload }=taskDraft(e.currentTarget);
  const publish=canPublish && visibility==='public';
  if(newTaskProject && engine.status!=='available'){setFormError('Project Task intake requires the live Task Engine.');return}
  if(!Object.values(proposalChecks(payload)).every(Boolean)){setFormError('Complete the admission checks before submitting.');return}
  const useEngine=!publish&&engine.status==='available';
  if(!publish&&!['available','absent'].includes(engine.status)){setFormError('Task intake is unavailable while the source is being checked.');return}
  const body=JSON.stringify(payload);
  if(proposalRequest.current?.projectId!==newTaskProject?.id||proposalRequest.current?.body!==body||proposalRequest.current?.publish!==publish||proposalRequest.current?.useEngine!==useEngine) {
    proposalRequest.current={body,publish,useEngine,projectId:newTaskProject?.id,id:crypto.randomUUID()};
  }
  submitting.current=true;setSaving(true);setFormError('');
  const headers={'content-type':'application/json',...verificationHeaders,'x-observatory-request-id':proposalRequest.current.id};
  if(publish)headers['x-observatory-publish']='github';
  try{
    let j;
    if(newTaskProject){
      const {projectRequest}=await import('./projects-workspace.jsx');
      j=await projectRequest({op:'register_task',id:newTaskProject.id,operation_id:proposalRequest.current.id,
        fields:payload},verificationHeaders);
    }else if(useEngine){
      j=await taskEngineRequest({op:'register',operation_id:proposalRequest.current.id,fields:payload},verificationHeaders);
    }else{
      const r=await fetch('/api/tasks',{method:'POST',headers,body});
      j=await r.json();
      if(!r.ok)throw Error(j.error||'Task creation failed');
    }
    if(!j.task?.id)throw Error('Task creation receipt could not be verified. Refresh and check the Task feed.');
    proposalRequest.current=null;
    setPublishError(j.github?.reason||'');
    await refresh(false);
    setRecords(previous=>previous.some(task=>task.id===j.task.id)?previous:[...previous,j.task]);
    if(activeWorkstream){
      setWorkstreamReceipts(receipts=>({...receipts,[activeWorkstream]:j.task.id}));
      setCompletedWorkstream(j.task);
      setActiveWorkstream(null);
      return;
    }
    setNewTaskProject(null);
    select(j.task.id);
  }catch(err){setFormError(err.message)}finally{submitting.current=false;setSaving(false)}
};
const retryPublication=async()=>{
  if(!current||saving)return;
  setSaving(true);setPublishError('');
  try{
    const response=await fetch('/api/tasks/'+current.id+'/publish',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
    const data=await response.json();
    if(!response.ok)throw Error(data.error||'Could not publish proposal');
    setPublishError(data.github.reason||'');
    await refresh(false);
  }catch(err){setPublishError(err.message)}finally{setSaving(false)}
};
const [projectRefresh,setProjectRefresh]=useState(0);
const [verifierRefresh,setVerifierRefresh]=useState(0);
const [verifierActionSlot,setVerifierActionSlot]=useState(null);
const title=({overview:'Engineering overview',operations:'Execution',activity:'Activity and attention',memory:'Engineering Memory',commit:'Repository change',changelog:'Release notes',projects:'Project Control Center',tasks:'Task Control Center',verifier:'The Verifier','verifier-run':'Verification run',detail:current?.title??'Task inspection',merge:'Merge Workspace',analytics:'Engineering analytics',create:'Create task',intelligence:'Intelligence settings',settings:'Settings',system:'System status',pulls:'Pull requests',runs:'CI runs','github-detail':githubView?.kind==='pulls'?'Pull request':'CI run'})[page],desc=({overview:'',operations:'Worker availability and recorded execution',projects:'Manage milestones and engineering work by project',tasks:'Create and manage private proposals. Inspect Tasks and their execution records.',verifier:'Independent verification and engineering assurance','verifier-run':'',detail:'Complete execution trace and acceptance evidence',merge:'Inspect pull requests, required checks, and verified merges into main',analytics:'Delivery, verification, and execution observations',create:'Structured engineering task intake',intelligence:'Connection, privacy and spending controls',pulls:'Find changes and inspect their GitHub details',runs:'Inspect workflow outcomes, jobs, and steps','github-detail':''})[page];
useEffect(()=>{document.title=title+' · '+(application?.name??'Engineering Command Core')},[title,application?.name]);
const repository=application?.repository??github?.repository??null;
const githubUi={Metric,Panel,Rise,Status,repository};
const crumbs = useMemo(()=>{
  if(page==='detail') {
    const project=projectCatalog?.projects.find(item=>item.id===summaries.get(current?.id)?.project_id);
    return [{label:'Tasks',href:'#tasks'},...(project?[{label:project.name,href:'#projects/'+project.id}]:[]),
      {label:current?.title??'Task'}];
  }
  if(projectRoute?.[1]) {
    const project=projectCatalog?.projects.find(item=>item.id===projectRoute[1]);
    return [{label:'Projects',href:'#projects'},{label:project?.name??'Project'}];
  }
  if(page==='github-detail')return [{label:githubView.kind==='pulls'?'Pull requests':'CI runs',
    href:activityHref(githubView.kind)},{label:'#'+githubView.id}];
  if(page==='verifier-run')return [{label:'The Verifier',href:verifierTaskHref(verifierRoute.task)},{label:'Run profile'}];
  return [{label:title}];
},[page,projectCatalog,summaries,current,routeHash,title]);
const searchEntries=useMemo(()=>searchOpen?workspaceSearchIndex({
  destinations:[...workspaceNavigation.flatMap(([,rows])=>rows.map(([id,label])=>[id,label,workspaceDestination[id]])),
    ['create','New task',workspaceDestination.create]],
  tasks:displayTasks,summaries:demo?new Map():summaries,catalog:demo?null:projectCatalog,
  github:demo?null:github,evidence,repository,
}):[],[searchOpen,displayTasks,summaries,demo,projectCatalog,github,records,repository]);
const setMode=mode=>{
  if(mode===demo)return;
  setDemo(mode);
  refresh(mode);
};
const refreshWorkspace=()=>{
  if(page==='settings'||page==='system')setSettingsRefresh(version=>version+1);
  else if(page==='projects')setProjectRefresh(version=>version+1);
  else if(verifierRoute)setVerifierRefresh(version=>version+1);
  else refresh();
};
const feedStatus=error?(hasLiveFeed?'stale':'offline'):loading?'loading':hasLiveFeed?'current':'offline';
const jumpToSection=id=>{
  const panel=document.getElementById(id);
  panel?.querySelector('h2,h3')?.focus({preventScroll:true});
  panel?.scrollIntoView({block:'start',behavior:reduce?'instant':'smooth'});
};
const activityGroup=kind=>demo?null:kind==='pulls'?github?.pulls:github?.ci;
const dispatchObservation=!demo&&watchingTasks&&engine.status==='available'&&
  <div className="notice"><Radio size={16}/><span>{dispatchStatus.label}{Number.isInteger(engine.workerDispatch?.total_slots)&&
    <> · {engine.workerDispatch.active_slots} of {engine.workerDispatch.total_slots} execution slots in use</>}{dispatchStatus.at&&
    <> · Last verified worker heartbeat <time dateTime={dispatchStatus.at}>{new Date(dispatchStatus.at).toLocaleString()}</time></>}</span></div>;
return <div className="app-shell ecc-shell" data-workspace={activeNavigation} data-application={siteApplication} data-density={preference.density}>
<a className="ecc-skip" href="#main-workspace" onClick={event=>{
  event.preventDefault();
  document.getElementById('main-workspace')?.focus();
}}>Skip to workspace</a>
<WorkspaceSidebar active={activeNavigation} navigate={navigate} attention={work.issues} preference={sidebarPreference} onToggle={updateSidebarOverride}/>
<main className="main ecc-main" id="main-workspace" tabIndex={-1}>
<WorkspaceToolbar breadcrumbs={crumbs} repository={repository} application={application} headers={verificationHeaders} demo={demo} feedStatus={feedStatus}
  refreshedAt={refreshedAt} revision={revision} onMode={setMode} onRefresh={refreshWorkspace}
  onSearch={()=>setSearchOpen(true)} onCreate={()=>navigate('create')} showCreate={!verifierRoute&&page!=='create'&&!projectRoute?.[1]}
  keepLive={page==='analytics'} actionSlot={setVerifierActionSlot}/>
<Suspense fallback={null}><AskECC headers={verificationHeaders} demo={demo}
  projectId={projectRoute?.[1]} currentTaskId={taskRoute?.id??verifierRoute?.task}
  actions={intelligenceActions({page,demo,projectId:projectRoute?.[1],githubKind:githubView?.kind,githubId:githubView?.id,
    taskId:taskRoute?.id,lessonId:memoryRoute?.[1],settingsSection:settingsRoute?.[1],settingsHref:'#settings/intelligence'})}/></Suspense>
<header className="topbar ecc-workspace-header"><div>
  {page!=='verifier-run'&&<h1 ref={heading} tabIndex={-1}>{title}</h1>}{desc&&<p>{desc}</p>}
</div></header>
{!demo&&proposals?.verification&&<div className="notice"><ShieldCheck size={16}/>Isolated verification proposals</div>}
{error&&<div className="notice error" role="status"><CircleAlert size={17}/>{error}</div>}
{loading&&!hasLiveFeed&&<div className="notice" role="status"><Radio size={16}/>Synchronizing engineering record feed…</div>}
{watchingTasks&&engine.status==='error'&&engine.tasks.length>0&&<div className="notice" role="status"><Radio size={16}/>Task registry refresh failed. Showing the last known execution state.</div>}
<motion.div key={page+(taskRoute?.id?'-'+taskRoute.id:'')+(projectRoute?.[1]?'-'+projectRoute[1]:'')+(githubView?.id?'-'+githubView.kind+'-'+githubView.id:'')+(demo?'-demo':'-live')}
  initial={reduce?false:{opacity:.6,y:5}} animate={{opacity:1,y:0}} transition={{duration:reduce?0:.25,ease}} className="view ecc-view">
{(page==='overview'||page==='operations')&&
  <OperationsDashboard tasks={displayTasks} attempts={attempts} events={demo?[]:execution?.events??[]}
    summaries={demo?new Map():summaries} activity={activity} catalog={demo?null:projectCatalog}
    engineState={demo?'absent':engine.status} dispatch={engine.workerDispatch} dispatchStatus={dispatchStatus}
    refreshedAt={refreshedAt} demo={demo} Status={Status} onMetric={resetMetricFilters} attentionOnly={page!=='overview'}/>}
{page==='overview'&&<>
  {!demo&&proposals&&<Suspense fallback={null}><EngineeringBriefing headers={verificationHeaders}
    Panel={Panel} refresh={revision}/></Suspense>}
  <Rise><Panel title="Recent engineering work" right={<a className="text-button" href="#tasks">Open Task Control Center <ArrowRight size={15}/></a>}>
    <TaskRows tasks={displayTasks.filter(task=>task.state!=='archived').slice(0,9)} controls={privateControls} related={related}
      activityFor={activityFor} Status={Status} overviewResults={overviewResults}/>
  </Panel></Rise>
  <div className="wide-grid ecc-overview-history">
    <Panel title="Engineering throughput" right={<span className="panel-meta">14 DAYS</span>}>
      <p className="ecc-section-description">Task arrivals by day from records in this workspace.</p>
      <Timeline values={chart}/>
      <DetailLine name="Registered Tasks" value={tasks.length}/>
      <DetailLine name="Tasks with reported successful attempts" value={<a className="text-button"
        href={taskHref(undefined,'succeeded')} onClick={resetMetricFilters}>{work.succeeded}</a>}/>
    </Panel>
    <Panel title="Delivery integrity" right={<ShieldCheck size={18} className="muted-icon"/>}>
      <div className="accept-head"><strong>{tasks.length?Math.round(100*work.accepted/tasks.length)+'%':'—'}</strong>
        <small>ACCEPTED TASKS</small></div>
      <div className="track"><span style={{width:(tasks.length?100*work.accepted/tasks.length:0)+'%'}}/></div>
      <DetailLine name="Execution attempts" value={attempts.length}/>
      <DetailLine name="Awaiting owner review" value={<a className="text-button" aria-label={work.review+' Tasks awaiting owner review'}
        href={taskHref(undefined,'review')} onClick={resetMetricFilters}>{work.review}</a>}/>
      <DetailLine name="Queued, scheduled, or paused" value={<a className="text-button" aria-label={work.waiting+' queued, scheduled, or paused Tasks'}
        href={taskHref(undefined,'waiting')} onClick={resetMetricFilters}>{work.waiting}</a>}/>
      <DetailLine name="Tasks with no linked execution" value={work.unlinked}/>
      <DetailLine name="Observed trace time" value={observedTime}/>
      {traceCoverage?.spans>0&&<DetailLine name="Trace timing coverage" value={traceCoverage.tasks+' Tasks · '+traceCoverage.spans+' spans'}/>}
      <DetailLine name="Failed attempts" value={attempts.filter(attempt=>attempt.state==='failed').length}/>
      <DetailLine name="Imported evidence records" value={evidence.length}/>
      <DetailLine name="Reported passes (unverified)" value={evidence.filter(item=>item.result==='passed').length}/>
      <DetailLine name="Tasks without acceptance" value={tasks.length-work.accepted}/>
    </Panel>
  </div>
</>}
{page==='operations'&&!demo&&proposals&&<Suspense fallback={<p role="status">Loading worker observations…</p>}>
  <WorkerObservations headers={verificationHeaders} Panel={Panel} refresh={Math.floor((refreshedAt??0)/60000)}/>
</Suspense>}
{(page==='overview'||page==='operations')&&!demo&&proposals&&<ExecutionFeed execution={execution} records={records}
  tasks={tasks} repository={repository} headers={verificationHeaders} onRefresh={()=>refresh(false)}
  automatic={telemetryScope?automaticTelemetry:null}/>}
{page==='operations'&&!demo&&!proposals&&<Panel title="Measured execution">
  <p className="low">The private execution projection is unavailable in this workspace.</p>
</Panel>}
{page==='overview'&&!demo&&github&&<Panel title="GitHub repository activity"><GitHubFeed data={github}/></Panel>}
{page==='projects'&&<Suspense fallback={<p role="status">Loading Projects…</p>}>
  <ProjectsWorkspace projectId={projectRoute?.[1]} projectSection={projectRoute?.[2]??new URLSearchParams(projectRoute?.[3]).get('section')}
    initialCategory={new URLSearchParams(projectRoute?.[3]).get('category')??''} onCatalog={recordCatalog} headers={verificationHeaders} Panel={Panel} Status={Status} Metric={Metric} DetailLine={DetailLine}
    refreshVersion={projectRefresh} onJump={jumpToSection} demo={demo} preferences={preference} onNewTask={project=>navigate('create',project)}/>
</Suspense>}
{page==='tasks'&&<Rise><TaskExplorer tasks={displayTasks} projects={demo?[]:projectCatalog?.projects??[]} summaries={demo?new Map():summaries} work={taskRoute?.work??'all'} workActivity={activity} controls={privateControls} related={related} activityFor={activityFor}
  Status={Status} Panel={Panel} loading={loading} filters={filters} setFilters={setFilters} onCreate={()=>navigate('create')}/></Rise>}
{verifierRoute&&<Suspense fallback={<p role="status">Loading verification records…</p>}>
  {verifierRoute.run
    ? <VerifierRunProfile primaryHeading key={verifierRoute.run} runId={verifierRoute.run} headers={verificationHeaders}
        demo={demo} refreshVersion={verifierRefresh} backHref={verifierTaskHref(verifierRoute.task)}
        runHref={id=>verifierRunHref(id,verifierRoute.task)}/>
    : <VerifierDashboard key={(verifierRoute.task??'all')+String(verifierRoute.start)} taskId={verifierRoute.task} tasks={tasks}
        headers={verificationHeaders} demo={demo} refreshVersion={verifierRefresh} initialDispatch={verifierRoute.start} actionSlot={verifierActionSlot}
        runHref={id=>verifierRunHref(id,verifierRoute.task)} baseHref="#verifier"/>}
</Suspense>}
{(page==='pulls'||page==='runs')&&<Suspense fallback={<p role="status">Loading repository activity…</p>}><GitHubActivityList kind={page} group={activityGroup(page)} ui={githubUi} tasks={demo?[]:tasks} summaries={demo?new Map():summaries} records={records}
  ci={{ headers:verificationHeaders, live:!demo&&Boolean(proposals), mainRevision:github?.main?.status==='available'?revision:null }}
  filters={githubFilters[page]??defaultPullFilters} setFilters={next=>setGitHubFilters(previous=>({...previous,[page]:next}))}/></Suspense>}
{page==='github-detail'&&<Suspense fallback={<p role="status">Loading GitHub details…</p>}><GitHubActivityDetails kind={githubView.kind} id={githubView.id} group={activityGroup(githubView.kind)} job={githubView.job}
  section={githubView.section} tasks={demo?[]:tasks} summaries={demo?new Map():summaries} runs={activityGroup('runs')}
  headers={verificationHeaders} live={!demo&&Boolean(proposals)} ui={githubUi}
  investigation={{ records, events: execution?.events ?? [], github,
    openTask: taskId => { navigate('detail'); select(taskId); } }}/></Suspense>}
{page==='merge'&&<MergeWorkspace headers={verificationHeaders} demo={demo} tasks={tasks}
  initialView={new URLSearchParams(mergeRoute?.[1]).get('view')} defaultRepairLimit={preference.merge_repair_limit} defaultReadiness={preference.merge_readiness}
  initialTask={new URLSearchParams(mergeRoute?.[1]).get('task')} initialRun={new URLSearchParams(mergeRoute?.[1]).get('run')}
  pulls={github?.pulls?.items?.filter(pr=>pr.state==='open')??[]}
  acceptedTasks={tasks.filter(task=>task.owner_acceptance==='accepted')}/>}
{page==='analytics'&&<Suspense fallback={<p role="status">Loading engineering analytics…</p>}><EngineeringAnalyticsPage
  records={records} events={execution?.events} github={demo?null:github} execution={demo?null:execution}
  ready={!demo&&hasLiveFeed} projects={projectCatalog?.projects??[]} summaries={summaries} ui={githubUi} headers={verificationHeaders}/></Suspense>}
{page==='detail'&&(current?(()=>{
  const task=canonical?.task??current;
  const projectId=canonical?.project_id??summaries.get(task.id)?.project_id;
  const project=projectCatalog?.projects.find(item=>item.id===projectId);
  const available=['overview','activity','attempts','evidence','telemetry','dependencies','specification',
    ...(engineSummary&&hasLiveFeed?['execution']:[]),...((canonical||engineSummary)?['delivery']:[])];
  const requested=taskRoute?.section??(taskRoute?.attemptId?'attempts':taskRoute?.eventId?'activity':taskRoute?.evidenceId?'evidence':'overview');
  const section=available.includes(requested)?requested:'overview';
  const openAttempt=id=>{ window.location.hash=taskAttemptHref(task.id,id); };
  const nextSection=({'task-controls':'execution','task-attempts':'attempts','task-evidence':'evidence'})[statusSection];
  return <div className="task-workspace">
    <TaskIdentity task={task} project={project} projectId={projectId}
      state={canonical?.lifecycle.recovered_candidate&&detailState==='verifying'?'candidate_recovered':detailState}
      priority={canonical?.priority??engineSummary?.priority??proposalControls?.priority}
      activity={activityFor(current)} attempt={taskAttempts.at(-1)} attemptLive={Boolean(canonical&&detailState==='running')} Status={Status}/>
    <div className="task-detail-toolbar">
      <button className="back" onClick={()=>navigate('task-return')}><ArrowLeft size={15}/> Back to Task Control Center</button>
      <div className="task-detail-actions">
        {!demo&&canonical&&<Suspense fallback={null}><TaskVerification taskId={current.id} headers={verificationHeaders} version={canonical.version} criteria={canonical.task.acceptance?.criteria??[]}/></Suspense>}
        {conversation&&<a className="primary-button" href={codexThreadHref(conversation)}>Open in Codex</a>}
        <TaskReportExport key={current.id} disabled={!demo&&(loadingPrice||!hasLiveFeed||Boolean(engineSummary&&!canonical)||Boolean(proposalControls&&legacyHistory?.taskId!==current.id))}
          snapshot={{task,canonical,attempts:taskAttempts,pricing,workerAccess,records,events:taskEvents,audits:taskAudits,github:demo?null:github,telemetrySource:taskTelemetrySource,integrationRuns:integrationRuns.runs,
            coverage:demo?'Simulated demonstration data. Times use UTC.':legacyHistory?.taskId===current.id&&legacyHistory?.unavailable?'Legacy proposal audit history could not be read. The report includes the remaining linked records. Times use UTC.':undefined}}/>
      </div>
    </div>
    <TaskSectionNav taskId={current.id} section={section} visible={available}/>
    <Suspense fallback={null}><EngineeringTerm value={detailState}/></Suspense>
    {detailState==='completed'&&<div className="task-completion" role="status"><CheckCircle2 size={24} aria-hidden="true"/><div><strong>Implementation complete</strong><small>Owner accepted the verified result.</small></div></div>}
    {statusBanner&&<div className={'task-completion task-execution-banner '+(statusBanner.tone??'neutral')} role="status">
      {statusBanner.tone==='error'?<CircleAlert size={24} aria-hidden="true"/>:<Activity size={24} aria-hidden="true"/>}
      <div><strong>{statusBanner.title}</strong>{statusBanner.description&&<small>{statusBanner.description}</small>}
        {statusBanner.at&&<small><time dateTime={statusBanner.at}>{fmt(statusBanner.at)}</time></small>}
        {executionStatus&&nextAction&&<small>{nextAction.description}</small>}</div>
      {nextSection&&available.includes(nextSection)&&section!==nextSection&&<a className="quiet-button" href={taskSectionHref(task.id,nextSection)}>{
        ({evidence:'View evidence',attempts:'View attempts',execution:'View controls'})[nextSection]}</a>}
    </div>}
    {detailState==='archived'&&<p className="notice" role="status">Task archived{task.owner_acceptance==='accepted'?' · Owner accepted the final result.':''}</p>}
    <TaskSection id="overview" section={section}>
      <div className="task-overview-layout">
        <Panel title="Objective">
          <p className="objective">{task.objective}</p>
          <TaskScopeSummary task={task}/>
          {!demo&&proposals?.stale_revision_tasks?.includes(task.id)&&<div className="notice">This proposal uses the last observed GitHub main revision. Confirm its source revision before starting work.</div>}
          {!demo&&publication==='published'&&<p><a className="proposal-link" href={githubProposalFolder.replace('/tree/','/blob/')+'/'+task.id+'.json'}>View proposal on GitHub</a></p>}
          {!demo&&publication==='pending'&&<div className="notice"><span>{publishError||'Saved privately. GitHub publication is pending.'}</span>{proposals.publication_configured&&<button className="quiet-button" disabled={saving} onClick={retryPublication}>Retry publication</button>}</div>}
          {(proposalControls||canonical&&hasLiveFeed&&!publishedIntake)&&<a className="text-button" href={taskSectionHref(task.id,'specification')}>Open Task editor <ArrowRight size={15} aria-hidden="true"/></a>}
        </Panel>
        <Panel title="Acceptance">
          <DetailLine name="Required outcomes" value={task.acceptance?.criteria?.length??0}/>
          <DetailLine name="Owner decision" value={task.owner_acceptance||'Unavailable'}/>
          <DetailLine name="Owner-reviewed criteria" value={reviewedCriteria.size}/>
          <DetailLine name="Verification profile" value={task.acceptance?.profile_id}/>
          <p><a className="text-button" href={taskSectionHref(task.id,'evidence')}>Inspect acceptance and evidence <ArrowRight size={15} aria-hidden="true"/></a></p>
        </Panel>
      </div>
      {canonical&&taskAudits.length>0&&<Panel title="Lifecycle"><TaskLifecycleHistory taskId={task.id} audits={taskAudits}/></Panel>}
      {!demo&&task.owner_acceptance==='accepted'&&<IntegrationTaskStatus {...integrationRuns} taskId={task.id} attemptId={canonical?.attempts.at(-1)?.id}/>}
    </TaskSection>
    <TaskSection id="execution" section={section}>
      {dispatchObservation}
{engineSummary&&hasLiveFeed&&<Rise><Panel id="task-controls" title="Execution controls">
  {engineTask.error&&<p role="alert">{engineTask.error}</p>}
  {canonical?<Suspense fallback={<p role="status">Loading execution controls…</p>}><TaskEngineControls detail={canonical} workerAccess={workerAccess} workerDispatch={canonical.worker_dispatch??engine.workerDispatch} publishedIntake={publishedIntake} onCommand={engineTask.command} tasks={canonicalTasks} Status={Status}/></Suspense>:!engineTask.error&&<p role="status">Loading canonical Task state…</p>}
</Panel></Rise>}
    </TaskSection>
    <TaskSection id="activity" section={section}>
<Rise><Panel id="task-timeline" title="Task Timeline"><TaskTimeline key={current.id} task={canonical?.task??current} canonical={canonical} github={demo?null:github} telemetrySource={taskTelemetrySource} attempts={taskAttempts} events={taskEvents} audits={taskAudits}
  executorAttempt={canonical?.attempts.at(-1)} executorState={canonical?.lifecycle.state}
  evidence={related(current.id,'evidence')} records={records} requestedEvent={taskRoute?.eventId} onOpenAttempt={openAttempt}/></Panel></Rise>
<Rise><Panel id="task-development-notes" title="Development Notes">
  <DevelopmentNotes key={current.id} taskId={current.id} headers={verificationHeaders}
    events={developmentNotes} landedCI={canonical?.landed_ci} hosted={!demo&&(Boolean(proposals)||engine.status==='available')}/>
</Panel></Rise>
    </TaskSection>
    <TaskSection id="attempts" section={section}>
{!demo&&hasLiveFeed&&<Suspense fallback={<p role="status">Loading failure investigation…</p>}><TaskFailureInvestigation key={current.id} task={current} records={records}
    events={execution?.events ?? []} github={github} ui={githubUi}/></Suspense>}
<Rise><Panel id="task-attempts" title="Execution attempts"><TaskAttemptComparison task={task} canonical={canonical} attempts={taskAttempts} events={taskEvents} pricing={pricing} evidence={related(task.id,'evidence')} Status={Status}/><TaskAttemptHistory key={current.id} attempts={taskAttempts} events={taskEvents} audits={taskAudits} evidence={related(current.id,'evidence')} Status={Status}/></Panel></Rise>
    </TaskSection>
    <TaskSection id="evidence" section={section}>
<Rise delay={.08}><Panel title="Acceptance matrix" kicker="REQUIRED OUTCOMES" right={<span className="panel-meta">{current.acceptance?.criteria?.length||0} CRITERIA</span>}><TaskAcceptanceMatrix task={canonical?.task??current} canonical={canonical} evidence={related(current.id,'evidence')}
  attempts={taskAttempts} reviewed={reviewedCriteria} Status={Status}/></Panel></Rise>
<Rise><Panel id="task-evidence" title="Evidence ledger"><TaskEvidenceLedger task={canonical?.task??current} evidence={related(current.id,'evidence')} attempts={taskAttempts} reviewed={[...reviewedCriteria.values()]} reviewNotes={canonical?.lifecycle.review_notes} events={taskEvents} telemetrySource={taskTelemetrySource} requestedEvidence={taskRoute?.evidenceId} Status={Status}/></Panel></Rise>
    </TaskSection>
    <TaskSection id="telemetry" section={section}>
<Rise><Panel id="task-telemetry" title="Telemetry">{!demo&&<DetailLine name="Telemetry last imported" value={execution?.events?.some(event=>event.task_id===task.id)?fmt(execution.generated_at):"No trace in current snapshot"}/>}<Suspense fallback={<p role="status">Loading Task telemetry…</p>}>
  <TaskTelemetry key={current.id} task={canonical?.task??current} canonical={canonical} attempts={taskAttempts} telemetry={related(current.id,'telemetry')}
    events={taskEvents} records={demo?null:records} telemetrySource={taskTelemetrySource} pricing={pricing}/>
</Suspense></Panel></Rise>
{!demo&&hasLiveFeed&&<Rise><Panel title="Execution timing">
  <TaskExecutionTiming key={current.id} task={canonical?.task??current} canonical={canonical} attempts={taskAttempts}
    events={taskEvents} audits={taskAudits} evidence={related(current.id,'evidence')} github={github} telemetrySource={taskTelemetrySource}
    onOpenAttempt={openAttempt}/>
  <details><summary>Raw execution trace</summary><TraceWaterfall events={taskEvents} fixedTask={current.id}/></details>
</Panel></Rise>}
{canonical&&!demo&&hasLiveFeed&&<Rise><Panel title="Execution intelligence" id="task-execution-intelligence">
  <Suspense fallback={<p role="status">Loading execution intelligence…</p>}><TaskExecutionIntelligence key={current.id}
    taskId={current.id} headers={verificationHeaders}/></Suspense>
</Panel></Rise>}
    </TaskSection>
    <TaskSection id="delivery" section={section}>
{canonical&&<Rise><Panel id="task-delivery" title="Execution and delivery"><Suspense fallback={<p role="status">Loading delivery records…</p>}>
  <TaskDeliveryEvidence task={canonical.task} lifecycle={canonical.lifecycle} landedCI={canonical.landed_ci}/>
  {!demo&&!verification&&<TaskProfileDeliverySettings key={canonical.task.id} taskId={canonical.task.id}/>}
  {!demo && <TaskCompletionRecap key={canonical.task.id} taskId={canonical.task.id} headers={verificationHeaders} runHref={verifierRunHref}
    binding={JSON.stringify([canonical.version,canonical.landed_ci,integrationRuns.runs.map(run=>run.version),refreshId.current])}/>}
</Suspense></Panel></Rise>}
{!canonical&&<p role="status">Loading delivery records…</p>}
    </TaskSection>
    <TaskSection id="dependencies" section={section}>
<Panel title="Dependency graph"><TaskDependencies task={task} tasks={tasks} lifecycle={canonical?.lifecycle} summaries={engineSummary?summaries:undefined} Status={Status}/></Panel>
    </TaskSection>
    <TaskSection id="specification" section={section} preload={Boolean(proposalControls&&!engineSummary)}>
{canonical&&hasLiveFeed&&!publishedIntake&&<Rise><Panel id="task-editor" title="Task editor">
  <ProposalControls key={current.id} task={canonical.task} control={canonical} tasks={canonicalTasks} summaries={summaries} Status={Status} classes={types}
    headers={verificationHeaders} readFields={taskDraft} refresh={()=>refresh(false,{quiet:true})}
    manageable={task=>Object.hasOwn(privateControls,task.id)} engineCommand={engineTask.command}
    engineEditable={canonical.lifecycle.can_edit_spec ?? (!canonical.lifecycle.executor&&['proposed','blocked'].includes(canonical.lifecycle.stored_state))}/>
</Panel></Rise>}
{proposalControls&&!engineSummary&&<Rise><Panel id="task-editor" title="Task editor">
  <ProposalControls key={current.id}
    task={current} control={proposalControls} tasks={tasks} Status={Status} classes={types}
    headers={verificationHeaders} readFields={taskDraft} refresh={()=>refresh(false,{quiet:true})}
    onHistory={setLegacyHistory} manageable={task=>Object.hasOwn(privateControls,task.id)}/>
</Panel></Rise>}
<Panel title="Task record">
        {!engineSummary&&<TaskCapabilitySummary manageable={Boolean(proposalControls)}/>}
        <DetailLine name="Task ID" value={<TaskTechnicalValue value={task.id}/>}/>
        <DetailLine name="Revision" value={<TaskTechnicalValue value={task.revision}/>}/>
        <DetailLine name="Created" value={fmt(task.created_at)}/>
        <DetailLine name="Owner decision" value={task.owner_acceptance||'Unavailable'}/>
        <DetailLine name="Verification" value={task.acceptance?.profile_id}/>
        <DetailLine name="Context snapshots" value={related(task.id,'context_snapshot').length}/>
        <DetailLine name="Artifacts" value={task.artifacts?.length||0}/>
      </Panel>
<Rise delay={.17}><Panel title="Full engineering record"><RawTaskRecord key={current.id} records={{task:current,attempts:related(current.id,'attempt'),evidence:related(current.id,'evidence'),telemetry:related(current.id,'telemetry'),context_snapshots:related(current.id,'context_snapshot'),verification_profiles:profiles.filter(p=>p.profile_id===current.acceptance?.profile_id)}}/></Panel></Rise>
    </TaskSection>
</div>;})():loading?<p role="status">Loading Task…</p>:<Empty title="Task not found" body="This Task is unavailable in the current feed."/>)}
{page==='activity'&&<Suspense fallback={<p role="status">Loading Activity…</p>}>
  <EngineeringAttention tasks={displayTasks} attempts={attempts} github={github} dispatch={dispatchStatus}
    runs={integrationRuns.runs} runError={integrationRuns.error} worker={engine.workerDispatch}
    summaries={summaries} headers={verificationHeaders} settings={settings} demo={demo} Panel={Panel} Status={Status}/>
</Suspense>}
 {page==='settings'&&<Suspense fallback={<p role="status">Loading Settings.</p>}>
  {settingsError&&<p className="notice" role="status">{settingsError}</p>}
  <EngineeringSettings category={settingsRoute?.[1]} headers={verificationHeaders} settings={settings}
    onSettings={acceptSettings} sidebarPreference={sidebarPreference} demo={demo} Panel={Panel}/>
</Suspense>}
{page==='system'&&<Suspense fallback={<p role="status">Loading system status.</p>}>
  {settingsError&&<p className="notice" role="status">{settingsError}</p>}
  <EngineeringSystemStatus category={systemRoute?.[1]??oldStatusSection} headers={verificationHeaders} settings={settings}
    github={github} dispatch={dispatchStatus} worker={engine.workerDispatch} execution={execution} engine={engine} demo={demo}
    telemetryRecovery={!demo&&proposals&&<ExecutionFeed headers={verificationHeaders} onRefresh={()=>refresh(false)}
      automatic={telemetryScope?automaticTelemetry:null}/>}/>
</Suspense>}
{page==='intelligence'&&<Suspense fallback={<p>Loading Intelligence settings…</p>}><IntelligenceSettings headers={verificationHeaders} Panel={Panel}/></Suspense>}
{page==='memory'&&<Suspense fallback={<p role="status">Loading Engineering Memory…</p>}>
  <EngineeringMemory key={memoryRoute?.[1]??'list'} headers={verificationHeaders} lessonId={memoryRoute?.[1]} Panel={Panel} demo={demo}/>
</Suspense>}
{page==='commit'&&!demo&&<Suspense fallback={<p role="status">Loading repository change…</p>}>
  <CommitIntelligence key={commitRoute[1]} sha={commitRoute[1]} pr={commitRoute[2]} headers={verificationHeaders} Panel={Panel}/>
</Suspense>}
{page==='changelog'&&!demo&&<Suspense fallback={<p role="status">Loading release notes…</p>}>
  <Changelog headers={verificationHeaders} Panel={Panel} mainRevision={github?.main?.revision}/>
</Suspense>}
{['commit','changelog'].includes(page)&&demo&&<p className="notice">Switch to Live mode to read repository changes.</p>}

{page==='create'&&<div className="task-authoring-layout">
  <div>
    <Panel title="Task specification">
      {repository&&<p className="low">Repository <strong>{repository}</strong></p>}
      {newTaskProject&&<p>Project <a href={'#projects/'+newTaskProject.id}>{newTaskProject.name}</a> <button type="button" className="text-button" onClick={()=>setNewTaskProject(null)}>Remove project</button></p>}
      {!demo&&<TaskIntelligence headers={verificationHeaders} formRef={taskFormRef} updateDraft={()=>setDraft(taskDraft(taskFormRef.current))}
        project={newTaskProject} selectProject={setNewTaskProject} canChooseProject={engine.status==='available'}
        workstreamReceipts={workstreamReceipts} activeWorkstream={activeWorkstream}
        onSelectWorkstream={id=>{setActiveWorkstream(id);setCompletedWorkstream(null)}}/>}
      {completedWorkstream&&<p className="notice" role="status">
        Registered <a href={taskHref(completedWorkstream.id)} target="_blank" rel="noreferrer">{completedWorkstream.title}</a>.
        Select another proposed workstream or edit this draft to continue.</p>}
      {!demo&&!verification&&<TaskDeliveryDefaults/>}
      <form ref={taskFormRef} className="form" onSubmit={create}
        onChange={event=>{setDraft(taskDraft(event.currentTarget));setCompletedWorkstream(null)}}>
        <fieldset className="task-authoring-group"><legend>Intake</legend>
          <label>Task title <input name="title" placeholder="Describe the change in a few words" required minLength={4} maxLength={160}/></label>
          <label>Tangible objective <textarea name="objective" placeholder="Describe the behavior and scope of the Task" required/></label>
          <div className="form-grid">
            <label>Primary category <select name="primary">{types.map(category=><option key={category}>{category}</option>)}</select></label>
            {engine.status==='available'&&<label>Priority <select name="priority" defaultValue={preference.task_priority}>{['low','normal','high','urgent'].map(priority=><option key={priority}>{priority}</option>)}</select></label>}
          </div>
          {!demo&&engine.status==='available'&&<TaskProjectPicker projects={projectCatalog?.projects??[]} project={newTaskProject} onChange={setNewTaskProject}/>}
        </fieldset>
        <fieldset className="task-authoring-group"><legend>Acceptance</legend>
          <label>Acceptance criteria <textarea name="criteria" required placeholder={'Transitions match approved reference\nPerformance target is met\nOwner visual approval recorded'}/></label>
          <label>Verification profile <input name="profile_id" defaultValue="visual-gpu" required/></label>
        </fieldset>
        <fieldset className="task-authoring-group"><legend>Dependencies</legend>
          <TaskPrerequisitePicker tasks={tasks} label="Prerequisite task IDs" onFieldsChange={form=>{setDraft(taskDraft(form));setCompletedWorkstream(null);}}/>
          <label>Prerequisites that must merge into main <input name="merged_dependencies"/><small>Use Task IDs from the prerequisite list above.</small></label>
          <label>Required capabilities <input name="capabilities" placeholder="GPU renderer, visual test harness"/></label>
        </fieldset>
        <TaskScopeFields checks={checks}/>
        {canPublish&&<label>Visibility <select name="visibility" defaultValue="private"><option value="private">Private Observatory</option><option value="public">Public GitHub proposal</option></select></label>}
        {engine.status==='error'&&!publicIntake&&<p className="notice error" role="alert">Task engine unavailable: {engine.error}</p>}
        {formError&&<div className="notice error" role="alert"><CircleAlert size={16}/>{formError}</div>}
        <div className="form-actions">
          <motion.button type="submit" className="primary-button"
            disabled={saving||Boolean(completedWorkstream)||(!publicIntake&&!['available','absent'].includes(engine.status))||!Object.values(checks).every(Boolean)}
            whileTap={{scale:.97}}>
            <Plus size={16}/>{saving?'Saving…':publicIntake?(proposals.publication_configured?'Create and publish proposal':'Queue public proposal'):(engine.status==='available'?'Create Task':'Create proposed task')}
          </motion.button>
          <button type="button" className="quiet-button" onClick={()=>navigate('tasks')}>Cancel</button>
        </div>
      </form>
    </Panel>
  </div>
  <StickySectionAside><TaskAdmission checks={checks} tasks={tasks} summaries={engine.status==='available'?summaries:undefined}
    draft={draft} publicIntake={publicIntake} publicationConfigured={proposals?.publication_configured}/></StickySectionAside>
</div>}
</motion.div><footer><span>ENGINEERING RECORDS ARE NOT AGENT INTENT · EVIDENCE IS NOT APPROVAL</span><span>{deployedRevision?'BUILD '+short(deployedRevision)+' · ':''}CONTROL SURFACE / V1</span></footer></main>
{searchOpen&&<WorkspaceSearch requestClose={()=>setSearchOpen(false)} entries={searchEntries}
  projectState={demo?'ready':catalogState} navigate={navigate}/>}
</div>}
createRoot(document.getElementById('root')).render(<MotionConfig reducedMotion="user"><App/></MotionConfig>);
