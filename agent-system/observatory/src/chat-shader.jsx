import { Component, useSyncExternalStore } from 'react';

const motionPreference='(prefers-reduced-motion: reduce)';
const prefersReducedMotion=()=>window.matchMedia(motionPreference).matches;
let supported;
function canAnimate() {
  if(prefersReducedMotion()) return false;
  if(supported!==undefined) return supported;
  try {
    const context=document.createElement('canvas').getContext('webgl2');
    supported=Boolean(context);
    context?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    supported=false;
  }
  return supported;
}
function observeMotion(listener) {
  const preference=window.matchMedia(motionPreference);
  preference.addEventListener('change',listener);
  return ()=>preference.removeEventListener('change',listener);
}

class ShaderBoundary extends Component {
  state={failed:false};
  static getDerivedStateFromError() { return {failed:true}; }
  render() { return this.state.failed?null:this.props.children; }
}

export function useChatReducedMotion() {
  return useSyncExternalStore(observeMotion,prefersReducedMotion,()=>true);
}

export function ChatShader({children}) {
  const enabled=useSyncExternalStore(observeMotion,canAnimate,()=>false);
  return enabled?<ShaderBoundary>{children}</ShaderBoundary>:null;
}
