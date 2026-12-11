import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { MessageCircleMore } from 'lucide-react';
import CursorWave from './react-bits/cursor-wave';

const colors = ['#b1f4ff', '#79c7ff', '#b8a6ff', '#5edbce'];
const shapes = ['circle', 'triangle', 'square'];
const motionPreference = '(prefers-reduced-motion: reduce)';
const reduceMotion = () => window.matchMedia(motionPreference).matches;
function observeMotion(listener) {
  const preference = window.matchMedia(motionPreference);
  preference.addEventListener('change', listener);
  return () => preference.removeEventListener('change', listener);
}

export function AskLauncher({ buttonRef, dialogId, expanded, onOpen }) {
  const reducedMotion = useSyncExternalStore(observeMotion, reduceMotion, () => true);
  const wave = useRef(null);
  const timer = useRef(null);
  const [pulse, setPulse] = useState(0);

  useEffect(() => {
    if (pulse && !reducedMotion) wave.current?.burst();
  }, [pulse, reducedMotion]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  function playWave() {
    if (reducedMotion) return;
    window.clearTimeout(timer.current);
    setPulse(value => value + 1);
    timer.current = window.setTimeout(() => setPulse(0), 720);
  }

  return createPortal(
    <button ref={buttonRef} type="button" className="ecc-ask-launcher"
      aria-label="Ask ECC" aria-haspopup="dialog" aria-controls={dialogId}
      aria-expanded={expanded} aria-keyshortcuts="Alt+K"
      onPointerEnter={event => { if (event.pointerType === 'mouse') playWave(); }}
      onFocus={event => { if (event.currentTarget.matches(':focus-visible')) playWave(); }}
      onClick={() => { playWave(); onOpen(); }}>
      {pulse > 0 && !reducedMotion && <span className="ecc-ask-launcher-wave" aria-hidden="true">
        <CursorWave ref={wave} cellSize={16} influenceRadiusVmin={46} idleScale={0.04}
          minPeakScale={0.55} maxPeakScale={1.2} attackTime={0.07} releaseTime={0.34}
          burstSpeed={250} burstThickness={42} backgroundColor="#17283c"
          shapes={shapes} colors={colors} opacity={0.8} dpr={1}/>
      </span>}
      <MessageCircleMore className="ecc-ask-launcher-icon" size={26} strokeWidth={1.9} aria-hidden="true"/>
    </button>,
    document.body,
  );
}
