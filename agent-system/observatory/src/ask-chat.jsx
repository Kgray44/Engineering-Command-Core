import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, AudioLines, Plus, Square, X } from 'lucide-react';
import { motion } from 'motion/react';
import Preloader from './react-bits/preloader';
import StaggeredText from './react-bits/staggered-text';
import { ChatShader, useChatReducedMotion } from './chat-shader.jsx';
import './ask-chat.css';

const CloudAtlas=lazy(()=>import('./react-bits/cloud-atlas'));
const SynapticShift=lazy(()=>import('./react-bits/synaptic-shift'));
const loadPortal=()=>import('./react-bits/portal');
const Portal=lazy(loadPortal);
const cloudColors=['#967cc2','#4c3768'];
const cloudBase='#20192d';
const revealTiming={pauseMs:0,seconds:.32};
const enter={duration:.21,ease:[.2,.75,.25,1]};

const cards=new Intl.NumberFormat(undefined,{maximumFractionDigits:1});
const openMask='inset(0% 0% 0% 0% round 20px)';
const foldedMask='inset(90% 0% 0% 89% round 30px)';

const flightFrames=[
  {opacity:.95,transform:'translate(0,0) scale(.29)',offset:0},
  {opacity:1,transform:'translate(-2.85rem,-4rem) scale(.86)',offset:.32},
  {opacity:.36,offset:.76},
  {opacity:0,transform:'translate(-8rem,-10rem) scale(1.25)',offset:1},
];
const flightTiming={duration:430,easing:'cubic-bezier(.2,.74,.25,1)',fill:'both'};

function PortalFlight({phase}) {
  const element=useRef(null);
  const flight=useRef(null);
  useLayoutEffect(()=>{
    flight.current=element.current.animate(flightFrames,flightTiming);
    if(phase==='closing') flight.current.currentTime=flightTiming.duration;
    return ()=>flight.current?.cancel();
  },[]);
  useLayoutEffect(()=>{
    if(phase!=='closing') return;
    if(!flight.current.currentTime) {
      flight.current.pause();
      return;
    }
    flight.current.playbackRate=-flightTiming.duration/360;
    flight.current.play();
  },[phase]);
  return <div ref={element} className="ecc-chat-portal-flight" data-direction={phase} aria-hidden="true">
    <ChatShader><Suspense fallback={null}>
      <Portal mode="vortex" interactive={false} intro={false} dpr={1} layerCount={5}
        ballBgColor="transparent" primaryColor="#a38bff" secondaryColor="#e48acc" centerColor="#f2d6ff"/>
    </Suspense></ChatShader>
  </div>;
}

function Aperture() {
  const [sealed,setSealed]=useState(true);
  const frame=useRef(0);
  useEffect(()=>{
    frame.current=requestAnimationFrame(()=>{
      frame.current=requestAnimationFrame(()=>setSealed(false));
    });
    return ()=>cancelAnimationFrame(frame.current);
  },[]);
  return <div className="ecc-chat-aperture" aria-hidden="true">
    <Preloader loading={sealed} variant="circle" loadingText="" bgColor="#388a99"
      revealTiming={revealTiming} respectReducedMotion reducedMotionFallback="none" ariaLive="off"/>
  </div>;
}

function RevealText({text,as:Element='p',className='',reduced=false}) {
  if(reduced) return <Element className={className}>{text}</Element>;
  return <Element className={className}>
    <span className="ecc-chat-sr">{text}</span>
    <span aria-hidden="true"><StaggeredText text={text} as="span" delay={13} duration={.26}
      direction="bottom" blur={false} threshold={0} respectReducedMotion/></span>
  </Element>;
}

function Thinking({reduced}) {
  return <div className="ecc-chat-thinking" role="status" aria-label="Thinking">
    <span className="ecc-chat-signal" aria-hidden="true"><i/><i/><i/></span>
    <span aria-hidden="true"><RevealText as="span" text="Thinking" reduced={reduced}/></span>
    <span className="ecc-chat-thinking-detail" aria-hidden="true">Checking engineering records</span>
  </div>;
}

function Answer({turn,reduced,renderSources,onRetry,onHelpful}) {
  const {analysis,projection}=turn;
  const [feedback,setFeedback]=useState('');
  if(analysis.state!=='READY') return <div className="ecc-chat-fallback">
    <p>{turn.status}</p>
    {projection?.state==='READY'&&<div><h3>Observed records</h3>{renderSources(analysis,projection)}</div>}
    {onRetry&&<button type="button" className="ecc-chat-action" onClick={()=>onRetry(turn)}>Try again</button>}
  </div>;
  const {title,answer,keyPoints=[],nextStep,limitation}=analysis.value;
  const metrics=analysis.presentation?.metrics??[];
  return <article className="ecc-chat-reply" aria-label={analysis.synthetic?'Synthetic answer':'OpenAI answer'}>
    <RevealText text={title} as="h3" className="ecc-chat-answer-title" reduced={reduced}/>
    <RevealText text={answer} className="ecc-chat-answer-copy" reduced={reduced}/>
    {metrics.length>0&&<dl className="ecc-chat-metrics">
      {metrics.map(({id,label,value,unit})=><div key={id}><dt>{label}</dt>
        <dd>{cards.format(value)}{unit==='minutes'&&<small> min</small>}</dd></div>)}
    </dl>}
    {keyPoints.length>0&&<ul className="ecc-chat-points">{keyPoints.map((line,index)=><li key={index}>{line}</li>)}</ul>}
    {nextStep&&<p className="ecc-chat-next"><strong>Next step</strong> {nextStep}</p>}
    {limitation&&<p className="ecc-chat-limit">{limitation}</p>}
    <footer className="ecc-chat-response-footer">
      {renderSources(analysis)}
      <div className="ecc-chat-answer-actions">
        <button type="button" className="ecc-chat-action" onClick={()=>{
          const values=metrics.map(item=>item.label+': '+cards.format(item.value)+(item.unit==='minutes'?' min':''));
          const report=[title,answer,...values,...keyPoints,nextStep,limitation].filter(Boolean).join('\n\n');
          navigator.clipboard.writeText(report).then(()=>setFeedback('Copied.'),()=>setFeedback('Copy unavailable.'));
        }}>Copy answer</button>
        {analysis.id&&<button type="button" className="ecc-chat-action" onClick={async()=>{
          setFeedback(await onHelpful(analysis.id)?'Feedback recorded.':'Feedback unavailable.');
        }}>Mark helpful</button>}
        {feedback&&<small role="status">{feedback}</small>}
      </div>
    </footer>
  </article>;
}

export function AskChatPanel({id,dialog,input,phase,onClose,close,demo,question,onChange,onSubmit,
  onPreset,onNew,onStop,onRetry,onHelpful,renderSources,starters,turns,busy}) {
  const reduced=useChatReducedMotion();
  const expanded=phase!=='closed';
  const travelling=!reduced&&(phase==='opening'||phase==='closing');
  const log=useRef(null);
  const scrollLatest=useRef(true);

  const [away,setAway]=useState(false);
  const [scene,setScene]=useState(false);
  useEffect(()=>{
    if(phase==='open') setScene(true);
    if(phase==='closed') setScene(false);
  },[phase]);
  useEffect(()=>{
    if(!reduced) loadPortal().catch(()=>{});
  },[reduced]);

  function scrollLatestTurn() {
    if(!log.current) return;
    log.current.scrollTop=log.current.scrollHeight;
    scrollLatest.current=true;
    setAway(false);
  }
  useEffect(()=>{
    const el=log.current;
    if(!expanded||!scrollLatest.current||!el) return;
    const latest=el.lastElementChild?.querySelector('.ecc-chat-response');
    if(latest&&latest.offsetHeight>el.clientHeight-30) {
      el.scrollTop+=latest.getBoundingClientRect().top-el.getBoundingClientRect().top-12;
    } else el.scrollTop=el.scrollHeight;
  },[expanded,turns]);
  const submit=event=>{
    event.preventDefault();
    scrollLatest.current=true;
    onSubmit();
  };

  const visible={clipPath:openMask,opacity:1,y:0};
  const transform=reduced?visible:phase==='opening'
    ? {clipPath:[foldedMask,openMask],opacity:[.42,1],y:[16,0]}
    : phase==='closing'?{clipPath:foldedMask,opacity:0,y:18}:visible;
  return <dialog className="ecc-ask-dialog" id={id+'-dialog'} ref={dialog} aria-labelledby={id}
    data-phase={phase} onClose={onClose}
    onCancel={event=>{event.preventDefault();close();}}
    onClick={event=>{
      if(event.target!==event.currentTarget)return;
      const {left,right,top,bottom}=event.currentTarget.getBoundingClientRect();
      if(event.clientX<left||event.clientX>right||event.clientY<top||event.clientY>bottom) close();
    }}>
    {travelling&&<PortalFlight phase={phase}/>}
    <motion.div className="ecc-chat-surface" inert={phase==='closing'} initial={false} animate={transform}
      transition={{duration:reduced?0:phase==='closing' ? .29 : .36,ease:[.2,.78,.22,1]}}>
      {expanded&&scene&&<div className="ecc-chat-cloud-layer" aria-hidden="true"><ChatShader><Suspense fallback={null}>
        <CloudAtlas className="ecc-chat-cloud" colors={cloudColors} backgroundColor={cloudBase} paused={phase==='closing'}/>
      </Suspense></ChatShader></div>}
      {expanded&&scene&&<div className="ecc-chat-synaptic" aria-hidden="true"><ChatShader><Suspense fallback={null}>
        <SynapticShift className="ecc-chat-synaptic-canvas"/>
      </Suspense></ChatShader></div>}
      {phase==='opening'&&!reduced&&<Aperture/>}
      <header className="ecc-chat-header">
        <span className="ecc-chat-brand" aria-hidden="true"><AudioLines size={20}/></span>
        <div><h2 id={id}>Ask ECC</h2><p>Engineering workspace</p></div>
        {turns.length>0&&<button type="button" aria-label="New chat" title="New chat" className="ecc-chat-icon" onClick={onNew}><Plus size={20}/></button>}
        <button type="button" className="ecc-chat-icon" aria-label="Close Ask ECC" title="Close Ask ECC" onClick={close}><X size={20}/></button>
      </header>
      {demo?<p className="ecc-chat-demo">Switch to Live mode to ask about engineering records.</p>:<>
        <div ref={log} role="log" aria-label="Conversation" className="ecc-chat-thread"
          onScroll={event=>{
            const el=event.currentTarget;
            scrollLatest.current=el.scrollHeight-el.scrollTop-el.clientHeight<72;
            setAway(!scrollLatest.current);
          }}>
          {!turns.length&&<div className="ecc-chat-welcome">
            <RevealText as="h3" text="What are you working on?" reduced={reduced}/>
            <p>Ask about this workspace’s tasks, projects, CI, and Engineering Memory.</p>
            <div className="ecc-chat-starters">{starters.map(text=><button type="button" key={text} onClick={()=>onPreset(text)}>{text}</button>)}</div>
          </div>}
          {turns.map((turn,index)=><div key={turn.id} className="ecc-chat-turn">
            <motion.p className="ecc-chat-question" aria-label="You" initial={reduced?false:{opacity:0,y:7,scale:.985}}
              animate={{opacity:1,y:0,scale:1}} transition={enter}>{turn.question}</motion.p>
            {turn.analysis?<motion.div className="ecc-chat-response" initial={reduced?false:{opacity:0,y:8}}
              animate={{opacity:1,y:0}} transition={enter}>
              <Answer turn={turn} reduced={reduced} renderSources={renderSources} onRetry={!busy&&index===turns.length-1?onRetry:null} onHelpful={onHelpful}/>
            </motion.div>:<Thinking reduced={reduced}/>}
          </div>)}
        </div>
        {away&&<button className="ecc-chat-latest" type="button" onClick={scrollLatestTurn}><ArrowDown size={15}/> Latest message</button>}
        <form className="ecc-chat-form" onSubmit={submit}>
          <label htmlFor={id+'-query'} className="ecc-chat-sr">Engineering question</label>
          <textarea id={id+'-query'} ref={input} value={question} onChange={event=>onChange(event.target.value)}
            placeholder={turns.length?'Ask a follow-up…':'Ask about your workspace…'} rows={1}
            maxLength={800} autoComplete="off"
            onKeyDown={event=>{
              if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing){
                event.preventDefault();
                event.currentTarget.form.requestSubmit();
              }
            }}/>
          {busy?<button className="ecc-chat-send" aria-label="Stop response" title="Stop response" type="button" onClick={onStop}>
            <Square size={15} fill="currentColor"/></button>:
            <button className="ecc-chat-send" aria-label="Ask" title="Send message" type="submit" disabled={!question.trim()}>
              <ArrowUp size={21}/></button>}
        </form>
      </>}
    </motion.div>
  </dialog>;
}
