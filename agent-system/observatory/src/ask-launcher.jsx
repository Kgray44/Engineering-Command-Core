import { lazy, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { ChatShader } from './chat-shader.jsx';

const AuraBlob=lazy(()=>import('./react-bits/aura-blob'));

export function AskLauncher({buttonRef,dialogId,expanded,onOpen}) {
  return createPortal(
    <button ref={buttonRef} type="button" className="ecc-ask-launcher"
      aria-label="Ask ECC" aria-haspopup="dialog" aria-controls={dialogId}
      aria-expanded={expanded} aria-keyshortcuts="Alt+K" onClick={onOpen}>
      <span className="ecc-ask-aura" aria-hidden="true">
        <ChatShader><Suspense fallback={null}>
          <AuraBlob className="ecc-ask-aura-canvas"
            stagger={2.35} density={1.6500000000000001} warp={0.24}
            cameraDistance={13.200000000000001} focal={0.9500000000000001}
            backgroundColor="transparent" gain={4.2} exposure={88} paused={expanded} cursorInteraction={false} dpr={1.5} targetFps={30}/>
        </Suspense></ChatShader>
      </span>
    </button>,
    document.body,
  );
}
