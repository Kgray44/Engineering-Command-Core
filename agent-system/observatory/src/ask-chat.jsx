import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, AudioLines, Plus, Square, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { ChatShader, useChatReducedMotion } from './chat-shader.jsx';
import { EvidenceView, visualText } from './ask-evidence.jsx';
import './ask-chat.css';

const loadClouds=()=>import('./react-bits/cloud-atlas');
const loadSynaptic=()=>import('./react-bits/synaptic-shift');
const CloudAtlas=lazy(loadClouds);
const SynapticShift=lazy(loadSynaptic);
const loadPortal=()=>import('./react-bits/portal');
const Portal=lazy(loadPortal);
const cloudColors=['#967cc2','#4c3768'];
const cloudBase='#20192d';
const enter={duration:.21,ease:[.2,.75,.25,1]};

const cards=new Intl.NumberFormat(undefined,{maximumFractionDigits:1});
function latestPosition(thread) {
  const reply=thread.lastElementChild?.querySelector('.ecc-chat-turn-reply');
  const response=reply?.querySelector('.ecc-chat-response');
  return response?.offsetHeight>thread.clientHeight-32
    ? thread.scrollTop+reply.getBoundingClientRect().top-thread.getBoundingClientRect().top-12
    : thread.scrollHeight;
}
const panelVariants={
  folded:{opacity:0,scaleX:.07,scaleY:.055,borderRadius:46,transition:{duration:.27,ease:[.42,0,.22,1]}},
  spread:{opacity:1,scaleX:1,scaleY:1,borderRadius:20,transition:{duration:.38,ease:[.18,.78,.18,1]}},
};
const portalVariants={
  closed:{scale:.32,opacity:0,rotate:0},
  opening:{scale:1.72,opacity:[.52,.94,0],rotate:-32,transition:{duration:.43,ease:[.16,.68,.24,1]}},
  open:{opacity:0},
  closing:{scale:.32,opacity:[null,.76,0],rotate:0,transition:{duration:.27,ease:[.26,.1,.5,1]}},
};

function PortalFlight({phase}) {
  const moving=phase==='opening'||phase==='closing';
  return <motion.div className="ecc-chat-portal-flight" data-direction={phase} aria-hidden="true"
    variants={portalVariants} initial="closed" animate={phase}>
    <ChatShader><Suspense fallback={null}>
      <Portal mode="vortex" interactive={false} intro={false} paused={!moving} dpr={.75} layerCount={4}
        ballBgColor="transparent" primaryColor="#a38bff" secondaryColor="#e48acc" centerColor="#f2d6ff"/>
    </Suspense></ChatShader>
  </motion.div>;
}

function Thinking() {
  return <div className="ecc-chat-thinking" role="status" aria-label="Thinking">
    <span className="ecc-chat-signal" aria-hidden="true"><i/><i/><i/></span>
    <span aria-hidden="true">Thinking</span>
  </div>;
}

function Answer({turn,renderSources,linkFor,onNavigate,onRetry,onHelpful}) {
  const {analysis,projection}=turn;
  const [feedback,setFeedback]=useState('');
  const live=analysis.state==='READY';
  const recorded=projection?.state==='READY'&&projection.presentation?.reply;
  if(!live&&!recorded) return <div className="ecc-chat-fallback">
    <p>{turn.status}</p>
    {projection?.state==='READY'&&renderSources(analysis,projection)}
    {onRetry&&<button type="button" className="ecc-chat-action" onClick={()=>onRetry(turn)}>Try again</button>}
  </div>;
  const result=live?analysis:projection;
  const {answer,keyPoints=[],sections=[],nextStep,limitation}=result.presentation?.reply??result.value;
  const title=result.presentation?.heading??result.value?.title;
  const metrics=result.presentation?.metrics??[];
  const visual=result.presentation?.visual;
  return <article className="ecc-chat-reply" aria-label={live?(analysis.synthetic?'Synthetic answer':'OpenAI answer'):'Recorded answer'}>
    {title&&<h3 className="ecc-chat-answer-title">{title}</h3>}
    {visual?.kind==='activity'&&limitation&&<p className="ecc-chat-limit">{limitation}</p>}
    <EvidenceView visual={visual} result={result} linkFor={linkFor} onNavigate={onNavigate}/>
    {answer&&<p className="ecc-chat-answer-copy">{answer}</p>}
    {metrics.length>0&&<dl className="ecc-chat-metrics">
      {metrics.map(({id,label,value,unit})=><div key={id}><dt>{label}</dt>
        <dd>{cards.format(value)}{unit==='minutes'&&<small> min</small>}</dd></div>)}
    </dl>}
    {keyPoints.length>0&&<ul className="ecc-chat-points">{keyPoints.map((line,index)=><li key={index}>{line}</li>)}</ul>}
    {sections.length>0&&<div className="ecc-chat-sections">{sections.map(({heading,body,points},index)=><section key={index}>
      <h4>{heading}</h4>
      {body&&<p>{body}</p>}
      {points.length>0&&<ul className="ecc-chat-points">{points.map((point,i)=><li key={i}>{point}</li>)}</ul>}
    </section>)}</div>}
    {nextStep&&<p className="ecc-chat-next"><strong>Next step</strong> {nextStep}</p>}
    {visual?.kind!=='activity'&&limitation&&<p className="ecc-chat-limit">{limitation}</p>}
    <footer className="ecc-chat-response-footer">
      {renderSources(analysis,live?null:projection)}
      <div className="ecc-chat-answer-actions">
        <button type="button" className="ecc-chat-action" onClick={()=>{
          const values=metrics.map(item=>item.label+': '+cards.format(item.value)+(item.unit==='minutes'?' min':''));
          const details=sections.map(({heading,body,points})=>[heading,body,...points].filter(Boolean).join('\n'));
          const report=[title,...visualText(visual),answer,...values,...keyPoints,...details,nextStep,limitation].filter(Boolean).join('\n\n');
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

export function AskChatPanel({id,dialog,input,phase,onClose,close,onTravelEnd,demo,question,onChange,onSubmit,
  onPreset,onNew,onStop,onRetry,onHelpful,renderSources,linkFor,onNavigate,starters,turns,busy}) {
  const reduced=useChatReducedMotion();
  const expanded=phase!=='closed';
  const surface=useRef(null);
  const log=useRef(null);
  const scrollLatest=useRef(true);
  const scrolling=useRef(false);
  const motionInput=useRef({x:0,y:0});

  const [away,setAway]=useState(false);
  const [scene,setScene]=useState(false);
  useEffect(()=>{
    if(phase==='closed') setScene(false);
    if(phase!=='open'||reduced) return;
    const timer=window.setTimeout(()=>setScene(true),100);
    return ()=>window.clearTimeout(timer);
  },[phase,reduced]);
  const finishTravel=useRef(onTravelEnd);
  useEffect(()=>{finishTravel.current=onTravelEnd;},[onTravelEnd]);
  useEffect(()=>{
    if(phase!=='opening'&&phase!=='closing') return;
    if(reduced) { finishTravel.current(phase); return; }
    // The animation callback normally settles travel. An interrupted or
    // suspended animation must not leave an inert dialog blocking the page.
    const timeout=window.setTimeout(()=>finishTravel.current(phase),900);
    return ()=>window.clearTimeout(timeout);
  },[phase,reduced]);
  useEffect(()=>{
    if(!reduced) Promise.allSettled([loadPortal(),loadClouds(),loadSynaptic()]);
  },[reduced]);

  function moveAtmosphere(event) {
    if(reduced||phase!=='open') return;
    const el=event.currentTarget;
    const {left,top,width,height}=el.getBoundingClientRect();
    const x=Math.max(0,Math.min(1,(event.clientX-left)/width));
    const y=Math.max(0,Math.min(1,(event.clientY-top)/height));
    motionInput.current={x:x*2-1,y:1-y*2};
    el.style.setProperty('--chat-pointer-x',(x*100).toFixed(1)+'%');
    el.style.setProperty('--chat-pointer-y',(y*100).toFixed(1)+'%');
    el.style.setProperty('--chat-pointer-glow','1');
  }
  function restAtmosphere(event) {
    motionInput.current={x:0,y:0};
    event.currentTarget.style.setProperty('--chat-pointer-glow','.26');
  }

  function scrollTo(el,top,behavior) {
    scrolling.current=behavior==='smooth';
    el.scrollTo({top,behavior});
  }
  function scrollLatestTurn() {
    const el=log.current;
    if(!el) return;
    scrollLatest.current=true;
    setAway(false);
    scrollTo(el,latestPosition(el),reduced?'instant':'smooth');
  }
  useLayoutEffect(()=>{
    const el=log.current;
    if(!expanded||!scrollLatest.current||!el) return;
    const reply=el.lastElementChild?.querySelector('.ecc-chat-turn-reply');
    const response=reply?.querySelector('.ecc-chat-response');
    const follow=behavior=>{
      if(!scrollLatest.current) return;
      scrollTo(el,latestPosition(el),behavior);
    };
    const observer=new ResizeObserver(()=>follow('instant'));
    observer.observe(el);
    if(!response||reduced||phase==='opening'){
      follow(reduced||phase==='opening'?'instant':'smooth');
      return ()=>observer.disconnect();
    }
    // Follow the expanding card without queuing a second scroll animation.
    const viewport=reply.querySelector('.ecc-chat-reply-viewport');
    const settled=event=>{
      if(event.target===viewport&&event.propertyName==='grid-template-rows') observer.unobserve(reply);
    };
    observer.observe(reply);
    viewport.addEventListener('transitionend',settled);
    return ()=>{
      observer.disconnect();
      viewport.removeEventListener('transitionend',settled);
    };
  },[expanded,phase,turns,reduced]);
  const submit=event=>{
    event.preventDefault();
    scrollLatest.current=true;
    setAway(false);
    onSubmit();
  };

  return <dialog className="ecc-ask-dialog" id={id+'-dialog'} ref={dialog} aria-labelledby={id}
    data-phase={phase} onClose={onClose}
    onCancel={event=>{event.preventDefault();close();}}
    onClick={event=>{
      if(event.target!==event.currentTarget)return;
      const {left,right,top,bottom}=event.currentTarget.getBoundingClientRect();
      if(event.clientX<left||event.clientX>right||event.clientY<top||event.clientY>bottom) close();
    }}>
    {!reduced&&<PortalFlight phase={phase}/>}
    <motion.div ref={surface} className="ecc-chat-surface" inert={phase==='closing'}
      onPointerMove={moveAtmosphere} onPointerDown={moveAtmosphere}
      onPointerLeave={restAtmosphere} onPointerCancel={restAtmosphere}
      variants={panelVariants} initial={reduced?false:"folded"} animate={reduced?'spread':phase==='opening'||phase==='open'?'spread':'folded'}
      transition={reduced?{duration:0}:undefined}
      onAnimationComplete={name=>{
        if(name==='spread'&&phase==='opening') onTravelEnd('opening');
        if(name==='folded'&&phase==='closing') onTravelEnd('closing');
      }}>
      <div className="ecc-chat-cloud-layer" aria-hidden="true">{scene&&<ChatShader><Suspense fallback={null}>
        <CloudAtlas className="ecc-chat-cloud" colors={cloudColors} backgroundColor={cloudBase}
          interactionRef={surface} cursorStrength={1.6} cursorRadius={.21} speed={.68} paused={phase!=='open'}/>
      </Suspense></ChatShader>}</div>
      <div className="ecc-chat-synaptic" aria-hidden="true">{scene&&<ChatShader><Suspense fallback={null}>
        <SynapticShift className="ecc-chat-synaptic-canvas" interaction={motionInput} dpr={.62}
          paused={phase!=='open'}/>
      </Suspense></ChatShader>}</div>
      <header className="ecc-chat-header">
        <span className="ecc-chat-brand" aria-hidden="true"><AudioLines size={20}/></span>
        <div><h2 id={id}>Ask ECC</h2><p>Engineering workspace</p></div>
        {turns.length>0&&<button type="button" aria-label="New chat" title="New chat" className="ecc-chat-icon" onClick={onNew}><Plus size={20}/></button>}
        <button type="button" className="ecc-chat-icon" aria-label="Close Ask ECC" title="Close Ask ECC" onClick={close}><X size={20}/></button>
      </header>
      {demo?<p className="ecc-chat-demo">Switch to Live mode to ask about engineering records.</p>:<>
        <div ref={log} role="log" aria-label="Conversation" className="ecc-chat-thread"
          onWheel={()=>{scrolling.current=false;}}
          onTouchMove={()=>{scrolling.current=false;}}
          onPointerDown={event=>{if(event.target===event.currentTarget) scrolling.current=false;}}
          onScrollEnd={()=>{scrolling.current=false;}}
          onScroll={event=>{
            if(scrolling.current) return;
            const el=event.currentTarget;
            scrollLatest.current=el.scrollHeight-el.scrollTop-el.clientHeight<72||Math.abs(el.scrollTop-latestPosition(el))<4;
            setAway(!scrollLatest.current);
          }}>
          {!turns.length&&<div className="ecc-chat-welcome">
            <h3>What are you working on?</h3>
            <p>Ask about this workspace’s tasks, projects, CI, and Engineering Memory.</p>
            <div className="ecc-chat-starters">{starters.map(text=><button type="button" key={text} onClick={()=>onPreset(text)}>{text}</button>)}</div>
          </div>}
          {turns.map((turn,index)=><div key={turn.id} className="ecc-chat-turn">
            <motion.p className="ecc-chat-question" aria-label="You" initial={reduced?false:{opacity:0,y:7,scale:.985}}
              animate={{opacity:1,y:0,scale:1}} transition={enter}>{turn.question}</motion.p>
            <div className="ecc-chat-turn-reply" data-reply={turn.analysis?'answer':'thinking'}>
              <div className="ecc-chat-reply-viewport"><div className="ecc-chat-reply-body">
                {turn.analysis&&<div className="ecc-chat-response">
                  <Answer turn={turn} renderSources={renderSources} linkFor={linkFor} onNavigate={onNavigate}
                    onRetry={!busy&&index===turns.length-1?onRetry:null} onHelpful={onHelpful}/>
                </div>}
              </div></div>
              <AnimatePresence>
                {!turn.analysis&&<motion.div key="thinking" className="ecc-chat-thinking-layer"
                  initial={reduced?false:{opacity:0}} animate={{opacity:1}}
                  exit={reduced?undefined:{opacity:0,x:7,transition:{duration:.18,ease:'easeOut'}}}
                  transition={enter}><Thinking/></motion.div>}
              </AnimatePresence>
            </div>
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
          <button className="ecc-chat-send" aria-label={busy?'Stop response':'Ask'}
            title={busy?'Stop response':'Send message'} type={busy?'button':'submit'}
            disabled={!busy&&!question.trim()} onClick={busy?onStop:undefined}>
            <AnimatePresence initial={false}>
              <motion.span key={busy?'stop':'send'} aria-hidden="true"
                initial={reduced?false:{opacity:0,y:4,scale:.82}}
                animate={{opacity:1,y:0,scale:1}}
                exit={reduced?undefined:{opacity:0,y:-4,scale:.82}} transition={enter}>
                {busy?<Square size={14} fill="currentColor"/>:<ArrowUp size={21}/>}
              </motion.span>
            </AnimatePresence>
          </button>
        </form>
      </>}
    </motion.div>
  </dialog>;
}
