import React, {useEffect,useRef,useState} from 'react';
import {Copy} from 'lucide-react';
import {readIntelligenceSettings,requestVerificationAnalysis} from './verifier-intelligence-client.mjs';

const messages={
  DISABLED:'Advisory analysis is disabled in Intelligence settings.',
  NOT_CONFIGURED:'No Intelligence provider is configured for this application.',
  NOT_ELIGIBLE:'This selection is unavailable for analysis.',
  DATA_RESTRICTED:'Intelligence privacy settings restrict this analysis.',
  SOURCE_UNAVAILABLE:'The exact evidence for this selection is unavailable.',
  STALE:'The source evidence or settings changed. Generate a new analysis to use current evidence.',
  REFUSED:'The provider declined this analysis.',
  INVALID_OUTPUT:'The output could not be validated against the evidence.',
  BUDGET_EXHAUSTED:'The Intelligence budget has been reached.',
  RATE_LIMITED:'Intelligence is rate limited. Try again in a moment.',
  RUNNING:'An analysis of this evidence is already running. Try again to load the result.',
};

function remember(key,value) {
  try {
    if (value===undefined) return sessionStorage.getItem(key);
    if (value===null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key,value);
  } catch {}
  return null;
}

function CitedItems({title,items,sources}) {
  if (!items?.length) return null;
  return <div><h4>{title}</h4><ul className="vi-items">{items.map((item,index)=><li key={index}>
    {typeof item==='string' ? item : <>{item.text}{item.uncertainty && <small>Uncertainty · {item.uncertainty}</small>}
      {item.refs?.length>0 && <small>Source · {item.refs.map(ref=>sources.get(ref)?.id??ref).join(', ')}</small>}</>}
  </li>)}</ul></div>;
}

function AdvisoryValue({result}) {
  const {value} = result;
  const sources=new Map(result.sources?.map(item=>[item.id,item]));
  const visual=result.capability==='INT-10';
  return <>
    {visual ? <ul className="vi-items">{value.observations.map((item,index)=><li className="vi-finding" key={index}>
      <strong>{item.category.replaceAll('-',' ')} · {item.region}</strong>
      <p>{item.observation}</p>
      <small>{item.screenshotRef.replaceAll('-',' ')} · {item.difference.replaceAll('-',' ')} · {item.impact} potential impact</small>
      <small>Expected · {item.expected}</small><small>Uncertainty · {item.uncertainty}</small>
      <small>Next inspection · {item.nextInspection}</small>
    </li>)}</ul> : <CitedItems title="Interpretation" items={value.observations} sources={sources}/>}
    {visual && !value.observations.length && <p>No potential issue was reported in these images.</p>}
    <CitedItems title="Hypotheses" items={value.hypotheses} sources={sources}/>
    <CitedItems title="Disagreements with the independent review" items={value.disagreements} sources={sources}/>
    <CitedItems title="Recommended next inspections" items={value.recommendations??value.nextChecks} sources={sources}/>
    <CitedItems title="Unavailable evidence and limitations" items={value.unavailable??value.limitations} sources={sources}/>
    {!!result.sources?.length && <details className="vi-disclosure"><summary>Analysis source references</summary>
      <ul className="vi-items">{result.sources.map(source=><li key={source.id}>
        <code>{source.id}</code> <span>{source.canonicalId}</span> <small>{source.revision}</small>
      </li>)}</ul>
    </details>}
  </>;
}

export function VerifierAdvisory({capability, subject, headers, action, onReady, onInspect, enabled=true, requiresMock=false, beforeAction}) {
  const [state,setState]=useState({status:'checking'});
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [feedback,setFeedback]=useState('');
  const actionRequest=useRef(null);
  const selection=JSON.stringify(subject);
  const cacheKey='ecc.verifier-result:'+(headers?.['x-observatory-verification']??'live')+':'+capability+':'+selection;
  useEffect(()=>{
    const controller=new AbortController();
    setState({status:'checking'});
    setMessage('');
    setFeedback('');
    setBusy(false);
    onReady?.(null);
    readIntelligenceSettings(headers,controller.signal).then(async value=>{
      if (controller.signal.aborted) return;
      if (!value?.capabilities?.some(item=>item.id===capability) || !value.configured) {
        setState({status:'off',message:messages.NOT_CONFIGURED});
        return;
      }
      if (requiresMock && !value.synthetic) {
        setState({status:'off',message:'Synthetic screenshots are available for local inspection and mock analysis.'});
        return;
      }
      if (!value.settings?.enabled || !value.settings.consent ||
          !value.settings.enabledGroups?.verification || !value.settings.enabledCapabilities?.[capability]) {
        setState({status:'off',message:messages.DISABLED});
        return;
      }
      if (capability==='INT-10' && !value.settings.visual) {
        setState({status:'off',message:messages.DATA_RESTRICTED});
        return;
      }
      const resultId=remember(cacheKey);
      if (resultId && subject) {
        const result=await requestVerificationAnalysis({op:'get_result',capability,resultId,subject},headers,controller.signal);
        if (controller.signal.aborted) return;
        if (result.state==='READY') {
          setState({status:'available',result});
          onReady?.(result);
          return;
        }
        remember(cacheKey,null);
        setMessage(messages[result.state]??messages.STALE);
      }
      setState({status:'available'});
    }).catch(()=>{
      if (!controller.signal.aborted) setState({status:'off',message:'Intelligence is temporarily unavailable.'});
    });
    return ()=>{controller.abort();actionRequest.current?.abort();};
  },[capability,cacheKey,headers,requiresMock]); // The cache key changes with the exact evidence selection.

  async function analyze(regenerate) {
    const controller=new AbortController();
    actionRequest.current=controller;
    setBusy(true); setMessage(''); setFeedback('');
    try {
      const result=await requestVerificationAnalysis({op:'analyze',capability,subject,
        ...(regenerate?{operationId:crypto.randomUUID()}:{})},headers,controller.signal);
      if (controller.signal.aborted) return;
      if (result.state==='READY') {
        remember(cacheKey,result.id);
        setState({status:'available',result});
        onReady?.(result);
      } else {
        setMessage(messages[result.state]??'Analysis is temporarily unavailable. The original evidence is still available.');
        if (['STALE','DISABLED','DATA_RESTRICTED','SOURCE_UNAVAILABLE'].includes(result.state)) {
          remember(cacheKey,null);
          setState({status:'available'});
          onReady?.(null);
        }
      }
    } catch { if (!controller.signal.aborted) setMessage('Could not load the analysis. Try again.'); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }

  async function copy() {
    try {
      const {value,sources} = state.result;
      await navigator.clipboard.writeText('AI-assisted advisory · '+subject.revision+'\n'+JSON.stringify({value,sources},null,2));
      setFeedback('Analysis copied.');
    } catch { setFeedback('Clipboard access is unavailable.'); }
  }

  async function rate(value) {
    try {
      await requestVerificationAnalysis({op:'feedback',resultId:state.result.id,value},headers);
      setFeedback('Feedback saved.');
    } catch { setFeedback('Feedback could not be saved.'); }
  }

  const result=state.result;
  return <div className="vi-advisory">
    {state.status==='available' && beforeAction}
    <div className="vi-actions">
      {state.status==='available' && <button type="button" className="quiet-button"
        disabled={busy||!subject||!enabled} onClick={()=>analyze(Boolean(result))}>
        {busy?'Analyzing…':result?'Regenerate analysis':action}
      </button>}
      {result && <button type="button" className="text-button" onClick={copy}><Copy size={14} aria-hidden="true"/>Copy analysis</button>}
      {onInspect && <button type="button" className="text-button" onClick={onInspect}>Inspect source evidence</button>}
    </div>
    {state.status==='checking' && <p className="vi-muted" role="status">Checking analysis availability…</p>}
    {(state.message||message||busy) && <p role="status" className="vi-muted">{message||state.message||(busy?'Analyzing the selected evidence…':'')}</p>}
    {result && <div className="vi-result">
      <p className="vi-muted"><strong>AI-assisted advisory</strong> · {result.synthetic?'Mock inference · ':''}
        {result.cached?'Cached · ':''}{new Date(result.createdAt).toLocaleString()} · <code>{subject.revision}</code></p>
      <AdvisoryValue result={result}/>
      <div className="vi-actions" aria-label="Analysis feedback">
        <button type="button" className="text-button" onClick={()=>rate('helpful')}>Helpful</button>
        <button type="button" className="text-button" onClick={()=>rate('unhelpful')}>Needs improvement</button>
        <small role="status">{feedback}</small>
      </div>
    </div>}
  </div>;
}
