import React, {useEffect,useState} from 'react';
import {Image,Images} from 'lucide-react';
import {analysisSubject,changeVisualAttachment,evidenceUrl} from './verifier-intelligence-client.mjs';
import {VerifierAdvisory} from './verifier-advisory.jsx';

const toDataUrl = blob => new Promise((resolve,reject)=>{
  const reader=new FileReader();
  reader.onload=()=>resolve(reader.result);
  reader.onerror=reject;
  reader.readAsDataURL(blob);
});
const labelOf = image => image.metadata.route+' · '+image.metadata.width+' × '+image.metadata.height+' · '+image.metadata.theme;
const mismatches = (image,baseline) => ['route','width','height','scale','profile','theme','state','synthetic']
  .filter(key=>image.metadata[key]!==baseline.metadata[key]);

function Screenshot({runId,image,headers,title}) {
  const [preview,setPreview]=useState(null);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    setFailed(false); setPreview(null);
    fetch(evidenceUrl({runId,imageId:image.id}),{headers,cache:'no-store',signal:controller.signal})
      .then(response=>{
        if (!response.ok) throw Error('Screenshot unavailable');
        return response.blob();
      }).then(toDataUrl).then(value=>{if (!controller.signal.aborted) setPreview(value);})
      .catch(()=>{if (!controller.signal.aborted) setFailed(true);});
    return ()=>controller.abort();
  },[runId,image.id,headers]);
  const m=image.metadata;
  return <figure className="vi-screenshot">
    <figcaption><strong>{title}</strong>{m.synthetic?' · Synthetic fixture':''}
      <small><code>{image.revision}</code></small>
      <small>{labelOf(image)} · {m.profile} · {m.state} · {m.scale}×</small>
      <small>Owner-attached copy · {new Date(m.capturedAt).toLocaleString()} · <code>{image.artifactPath}</code></small>
    </figcaption>
    {preview ? <img src={preview} alt={title+' of '+m.route+' in '+m.state+' state'} onError={()=>{setPreview(null);setFailed(true);}}/> :
      <p role="status">{failed?'Screenshot bytes are unavailable.':'Loading private screenshot…'}</p>}
  </figure>;
}

function AttachmentForm({data,headers,onChange}) {
  const [status,setStatus]=useState('');
  const [working,setWorking]=useState(false);
  const {identity,citedArtifacts}=data;
  const unassigned=citedArtifacts.filter(path=>!data.attachments.some(item=>item.artifactPath===path));
  if (data.attachments.length>=3 || !unassigned.length) return null;

  async function save(event) {
    event.preventDefault();
    const form=event.currentTarget;
    const fields=new FormData(form);
    const file=fields.get('image');
    const size=field=>Number(fields.get(field));
    if (!file?.size || file.size>512*1024) {
      setStatus('Choose a PNG up to 512 KiB.');
      return;
    }
    const millis=Date.parse(fields.get('capturedAt'));
    if (!Number.isFinite(millis)) {
      setStatus('Enter the original capture time.');
      return;
    }
    setWorking(true);setStatus('');
    try {
      const image=await toDataUrl(file);
      await changeVisualAttachment(identity.run,{op:'attach',artifactPath:fields.get('artifactPath'),
        revision:identity.revision,report:identity.report,encoded:image.split(',')[1],
        approvedForStorage:fields.get('approved')==='on',
        metadata:{route:fields.get('route').trim(),profile:fields.get('profile').trim(),theme:fields.get('theme').trim(),
          state:fields.get('state').trim(),width:size('width'),height:size('height'),scale:size('scale'),
          capturedAt:new Date(millis).toISOString(),synthetic:fields.get('synthetic')==='on',
          acceptedBaseline:fields.get('baseline')==='on',designReference:fields.get('reference')==='on'}},headers);
      form.reset();
      form.closest('details').open=false;
      onChange('Screenshot attached to this verification run.');
    } catch (error) { setStatus(error.message); }
    finally {setWorking(false);}
  }
  return <details className="vi-disclosure"><summary>Attach a cited screenshot</summary>
    <form onSubmit={save} className="vi-form">
      <label>Verifier artifact<select name="artifactPath" required>{unassigned.map(path=><option key={path}>{path}</option>)}</select></label>
      <label>PNG file<input name="image" required type="file" accept="image/png,.png"/></label>
      <label>Route or surface<input name="route" maxLength={150} required/></label>
      <label>Device profile<input name="profile" maxLength={70} required/></label>
      <label>Theme<input name="theme" maxLength={60} required/></label>
      <label>Application state<input name="state" maxLength={140} required/></label>
      <label>Viewport width<input name="width" type="number" min="1" max="4096" required/></label>
      <label>Viewport height<input name="height" type="number" min="1" max="4096" required/></label>
      <label>Image scale<select name="scale"><option>1</option><option>2</option><option>3</option></select></label>
      <label>Capture time (local)<input name="capturedAt" type="datetime-local" step="1" required/></label>
      <label className="vi-check"><input name="synthetic" type="checkbox"/>Synthetic fixture</label>
      {identity.outcome==='passed' && <label className="vi-check"><input name="baseline" type="checkbox"/>Approve as a visual baseline</label>}
      <label className="vi-check"><input name="reference" type="checkbox"/>Approve as a design reference</label>
      <label className="vi-check vi-wide"><input name="approved" type="checkbox" required/>
        I checked the PNG against the cited artifact and its capture metadata. Store the copy in this private application.
      </label>
      <div className="vi-actions vi-wide"><button type="submit" className="quiet-button" disabled={working}>
        {working?'Attaching…':'Attach screenshot'}</button><span role="status">{status}</span></div>
    </form>
  </details>;
}

export function VerifierVisualReview({data,related,compareTo,onCompare,headers,refresh}) {
  const [candidateId,setCandidateId]=useState('');
  const [baselineId,setBaselineId]=useState('');
  const [referenceId,setReferenceId]=useState('');
  const [consent,setConsent]=useState(false);
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const {identity,attachments,priorAttachments,comparisonIdentity}=data;
  const candidates=attachments.filter(item=>!item.metadata.designReference);
  const references=attachments.filter(item=>item.metadata.designReference);
  const candidate=candidates.find(item=>item.id===candidateId)??candidates[0];
  const reference=references.find(item=>item.id===referenceId);
  const baselines=comparisonIdentity?.run===compareTo ? priorAttachments.filter(item=>item.metadata.acceptedBaseline) : [];
  const baseline=baselines.find(item=>item.id===baselineId)??baselines[0];
  const differences=candidate&&baseline ? mismatches(candidate,baseline) : [];
  const referenceDifferences=candidate&&reference ? mismatches(candidate,reference) : [];
  const eligible=Boolean(candidate && (!compareTo || baseline && !differences.length) && !referenceDifferences.length);
  const subject=eligible&&analysisSubject(identity,{imageId:candidate.id,approveTransmission:true,
    ...(baseline?{baselineId:baseline.id,baselineRun:comparisonIdentity.run}:{}),...(reference?{referenceId:reference.id}:{})});

  async function remove() {
    setBusy(true);setConsent(false);setMessage('');
    try {
      await changeVisualAttachment(identity.run,{op:'remove',imageId:candidate.id},headers);
      setMessage('Screenshot removed. Consult linked source evidence for the original artifact.');
      refresh();
    } catch (error) {setMessage(error.message);}
    finally {setBusy(false);}
  }
  return <section className="panel vi-panel" aria-label="Visual evidence">
    <header className="vi-heading"><Image size={18} aria-hidden="true"/><h3>Visual evidence</h3></header>
    {candidate ? <>
      <div className="vi-selection">
        <label>Candidate screenshot<select value={candidate.id} onChange={event=>{setCandidateId(event.target.value);setConsent(false);}}>
          {candidates.map(item=><option key={item.id} value={item.id}>{labelOf(item)}</option>)}
        </select></label>
        <label>Baseline run<select value={compareTo} onChange={event=>{onCompare(event.target.value);setBaselineId('');setConsent(false);}}>
          <option value="">Candidate only</option>
          {related.map(run=><option key={run.id} value={run.id}>{run.revision.slice(0,12)} · {run.outcome??run.state}</option>)}
        </select></label>
        {baseline && baselines.length>1 && <label>Accepted baseline screenshot<select value={baseline.id}
          onChange={event=>{setBaselineId(event.target.value);setConsent(false);}}>
          {baselines.map(image=><option key={image.id} value={image.id}>{labelOf(image)}</option>)}
        </select></label>}
        {references.length>0 && <label>Design reference<select value={referenceId}
          onChange={event=>{setReferenceId(event.target.value);setConsent(false);}}>
          <option value="">No design reference</option>
          {references.map(image=><option key={image.id} value={image.id}>{labelOf(image)}</option>)}
        </select></label>}
      </div>
      {compareTo && !baseline && <p className="vi-muted" role="status">The selected run has no approved baseline screenshot.</p>}
      {differences.length>0 && <p className="notice">These captures are incomparable for model review. Different {differences.join(', ')}.</p>}
      {referenceDifferences.length>0 && <p className="notice">The design reference uses different {referenceDifferences.join(', ')}.</p>}
      <div className={(baseline||reference)?'vi-images vi-pair':'vi-images'}>
        <Screenshot key={candidate.id} runId={identity.run} image={candidate} headers={headers} title="Candidate"/>
        {baseline && <Screenshot key={baseline.id} runId={comparisonIdentity.run} image={baseline} headers={headers} title="Accepted baseline"/>}
        {reference && <Screenshot key={reference.id} runId={identity.run} image={reference} headers={headers} title="Approved design reference"/>}
      </div>
      {candidate.metadata.synthetic && <p className="vi-muted">The synthetic image is available for inspection.</p>}
      <details className="vi-disclosure"><summary>Manage attachment</summary>
        <p className="vi-muted">Remove the private copy for this run. The original artifact citation stays in the independent report.</p>
        <button type="button" className="quiet-button" onClick={remove} disabled={busy}>Remove screenshot</button>
      </details>
    </> : <p className="vi-muted">{data.citedArtifacts.length?'The report cites screenshot artifacts. Attach a private copy with capture metadata to review it here.':
      'No screenshot artifact was cited by the independent Verifier for this run.'}</p>}
    {message && <p role="status">{message}</p>}
    <AttachmentForm data={data} headers={headers} onChange={status=>{setMessage(status);refresh();}}/>
    {eligible && <VerifierAdvisory key={JSON.stringify(subject)} capability="INT-10" subject={subject}
      action="Review visual evidence" headers={headers} enabled={consent} requiresMock={candidate.metadata.synthetic}
      beforeAction={<label className="vi-check vi-transmit"><input type="checkbox" checked={consent}
        onChange={event=>setConsent(event.target.checked)}/>
        {candidate.metadata.synthetic ? 'Run mock analysis on the selected synthetic images.' :
          'I reviewed the selected '+(baseline||reference?'images':'image')+' and approve sending them to OpenAI.'}
      </label>}/>}
    <details className="vi-disclosure"><summary><Images size={15} aria-hidden="true"/> What a screenshot can show</summary>
      <p>A static image can support visual observations. Animation, focus, keyboard navigation, interaction, performance,
        semantic accessibility, authorization, backend behavior and full responsive coverage require other evidence.</p>
    </details>
  </section>;
}
