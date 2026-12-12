import { useEffect, useId, useRef, useState } from 'react';
import { useIsPresent } from 'motion/react';
import { ArrowLeft, ChevronDown, X } from 'lucide-react';

export function IconButton({ label, icon: Icon, href, ...props }) {
  const Element = href ? 'a' : 'button';
  return <Element {...(href ? { href } : { type: 'button' })} className="icon-button workspace-icon-button"
    title={label} aria-label={label} {...props}><Icon size={19} aria-hidden="true"/></Element>;
}

export function BackButton({ label, ...props }) {
  return <IconButton {...props} label={label} icon={ArrowLeft}/>;
}

export function GlassDialog({ title, open, onClose, children, wide, onInvalid }) {
  const dialog = useRef(null);
  const titleId = useId();
  const isPresent = useIsPresent();
  useEffect(() => {
    const element = dialog.current;
    if (open && isPresent && !element.open) element.showModal();
    else if ((!open || !isPresent) && element.open) element.close();
  }, [open, isPresent]);
  return <dialog ref={dialog} aria-labelledby={titleId} className={'glass-dialog' + (wide ? ' glass-dialog-wide' : '')}
    onInvalidCapture={() => { if (!dialog.current.open) onInvalid?.(); }}
    onCancel={event => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }}
    onClick={event => {
      if (event.target !== event.currentTarget) return;
      const box = event.currentTarget.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) onClose();
    }}>
    <header className="glass-dialog-heading"><h2 id={titleId}>{title}</h2>
      <IconButton label={'Close ' + title} icon={X} onClick={onClose}/>
    </header>
    <div className="glass-dialog-content">{children}</div>
  </dialog>;
}

export function PopupFields({ title, children, doneLabel = 'Done', open: controlled, onOpenChange }) {
  const [internal, setInternal] = useState(false);
  const open = controlled ?? internal;
  const setOpen = onOpenChange ?? setInternal;
  const close = () => setOpen(false);
  return <div className="popup-fields">
    <button className="quiet-button" type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {title}<ChevronDown size={15} aria-hidden="true"/>
    </button>
    <GlassDialog title={title} open={open} onClose={close} onInvalid={() => setOpen(true)}>
      <div className="form">{children}</div>
      <div className="popup-done"><button type="button" className="quiet-button" onClick={close}>{doneLabel}</button></div>
    </GlassDialog>
  </div>;
}
