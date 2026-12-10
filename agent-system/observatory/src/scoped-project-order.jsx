import { useRef, useState } from 'react';
import { Grip } from 'lucide-react';

const keys = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };
const reordered = (rows, from, to) => {
  const next = [...rows];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
};

// Reorder the visible projects without moving archived siblings out of their
// existing slots. The API still receives the complete scoped sibling list.
export function projectOrderWithHidden(rows, visibleOrder) {
  const visible = new Set(visibleOrder);
  let index = 0;
  return rows.map(({ id }) => visible.has(id) ? visibleOrder[index++] : id);
}

// Preview with stable DOM slots: moving the native drag source in the DOM can
// cancel a drag, and using animated areas as hit regions can oscillate targets.
export function ScopedProjectOrder({ rows, onOrder, locked, layout = 'grid', className = '', vertical = false, render }) {
  const list = useRef(null);
  const gesture = useRef(null);
  const [preview, setPreview] = useState(null);
  const [announcement, setAnnouncement] = useState('');
  const [pending, setPending] = useState(null);
  const orderedIds = rows.map(({ id }) => id);
  const signature = orderedIds.join(',');
  const active = !locked && preview?.signature === signature ? preview : null;
  const display = pending?.signature === signature && locked
    ? reordered(rows, pending.from, pending.to) : rows;

  function reset(message) {
    gesture.current = null;
    setPreview(null);
    if (message) setAnnouncement(message);
  }

  function change(to, announce = false) {
    const current = gesture.current;
    if (!current || current.to === to) return;
    current.to = to;
    setPreview({ ...current });
    if (announce) setAnnouncement('Position ' + (to + 1) + ' of ' + rows.length);
  }

  function start(index, mode, data = {}) {
    if (!onOrder || locked || rows[index]?.reorderable === false) return false;
    const current = { from: index, to: index, mode, signature, ...data };
    gesture.current = current;
    setPreview({ ...current });
    setAnnouncement('Picked up ' + rows[index].name + '. Move to a new position or press Escape to cancel.');
    return true;
  }

  function finish() {
    const current = gesture.current;
    reset();
    if (!current || locked || current.signature !== signature || current.from === current.to) return;
    const { from, to } = current;
    setPending({ signature, from, to });
    const result = onOrder(reordered(orderedIds, from, to));
    void Promise.resolve(result).then(() => setPending(null), () => setPending(null));
    setAnnouncement('Dropped ' + rows[from].name + ' at position ' + (to + 1) + '.');
  }

  function hit(event) {
    const grid = list.current;
    if (!grid) return null;
    const rect = grid.getBoundingClientRect();
    const x = event.clientX - rect.left, y = event.clientY - rect.top;
    const elements = [...grid.children];
    if (x < 0 || y < 0 || x > rect.width || y > rect.height) return null;
    // Keep gaps valid during a drag. Translated items may leave a visual gap
    // on top of an underlying grid slot, so use stable layout coordinates.
    let best = null, distance = Infinity;
    for (const [index, el] of elements.entries()) {
      const dx = Math.max(el.offsetLeft - x, x - el.offsetLeft - el.offsetWidth, 0);
      const dy = Math.max(el.offsetTop - y, y - el.offsetTop - el.offsetHeight, 0);
      const next = dx * dx + dy * dy;
      if (next < distance) { best = index; distance = next; }
    }
    return best === null || rows[best]?.reorderable === false ? null : best;
  }

  function aim(event) {
    const to = hit(event);
    if (to === null) return false;
    change(to);
    return true;
  }

  function keyboard(event, index) {
    const current = gesture.current;
    const moving = current?.mode === 'keyboard' && current.from === index;
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      if (event.repeat || locked) return;
      if (moving) finish(); else start(index, 'keyboard');
    } else if (moving && event.key === 'Escape') {
      event.preventDefault();
      reset('Reordering canceled.');
    } else if (moving && keys[event.key]) {
      event.preventDefault();
      const target = current.to + keys[event.key];
      if (rows[target] && rows[target].reorderable !== false) change(target, true);
    }
  }

  return <>
    <span className="project-reorder-announcement" role="status" aria-live="polite">{announcement}</span>
    <ul ref={list} className={'project-order-surface ' + className} data-layout={layout} data-native-reorder={active?.mode === 'native' || undefined}
      onDragOver={event => {
        if (gesture.current?.mode !== 'native' || !aim(event)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'move';
      }}
      onDragLeave={event => {
        const current = gesture.current;
        if (current?.mode === 'native' && hit(event) === null) change(current.from);
      }}
      onDrop={event => {
        if (gesture.current?.mode !== 'native' || !aim(event)) return;
        event.preventDefault();
        event.stopPropagation();
        finish();
      }}>
      {display.map((item, index) => {
        const enabled = Boolean(onOrder) && rows.length > 1 && item.reorderable !== false;
        const pickedUp = active?.from === index;
        const to = active ? reordered(orderedIds, active.from, active.to).indexOf(item.id) : index;
        const fromNode = list.current?.children[index], toNode = list.current?.children[to];
        const shifts = active && !pickedUp && to !== index && fromNode && toNode;
        const verticalStep = vertical && pickedUp === false && shifts;
        const dx = shifts ? toNode.offsetLeft - fromNode.offsetLeft : 0;
        const dy = shifts ? (verticalStep
          ? Math.sign(to - index) * (list.current.children[active.from].offsetHeight + Math.abs(toNode.offsetTop - fromNode.offsetTop) - (to < index ? toNode.offsetHeight : fromNode.offsetHeight))
          : toNode.offsetTop - fromNode.offsetTop) : 0;

        function dragStart(event, external) {
          if (locked || (!enabled && !external)) { event.preventDefault(); return; }
          // A descendant project must never initiate a drag of its category.
          event.stopPropagation();
          if (enabled) start(index, 'native');
          event.dataTransfer.setData('text/plain', item.name);
          event.dataTransfer.effectAllowed = 'move';
          external?.(event);
        }

        const dragEnd = event => {
          event.stopPropagation();
          if (gesture.current?.mode === 'native') reset('Reordering canceled.');
        };
        const grip = enabled && <button type="button" className="icon-button project-order-grip"
          aria-label={'Reorder ' + item.name} aria-description="Space or Enter picks up or drops; arrows choose a position; Escape cancels."
          aria-pressed={Boolean(pickedUp)} aria-disabled={locked || undefined}
          draggable={!locked} onDragStart={event => dragStart(event)} onDragEnd={dragEnd}
          onKeyDown={event => keyboard(event, index)}
          onBlur={() => { if (gesture.current?.mode === 'keyboard') reset('Reordering canceled.'); }}
          onPointerDown={event => {
            if (event.pointerType !== 'touch' || !start(index, 'touch', { pointer: event.pointerId })) return;
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={event => {
            if (gesture.current?.mode === 'touch' && gesture.current.pointer === event.pointerId) aim(event);
          }}
          onPointerUp={event => {
            if (gesture.current?.mode !== 'touch' || gesture.current.pointer !== event.pointerId) return;
            if (aim(event)) finish(); else reset('Reordering canceled.');
          }}
          onLostPointerCapture={() => { if (gesture.current?.mode === 'touch') reset('Reordering canceled.'); }}
          onPointerCancel={() => { if (gesture.current?.mode === 'touch') reset('Reordering canceled.'); }}>
          <Grip size={17} aria-hidden="true"/>
        </button>;

        return <li key={item.id} className="project-order-item" data-reorder-source={pickedUp || undefined}
          data-reorder-shifting={Boolean(shifts) || undefined}
          style={{ '--reorder-x': dx + 'px', '--reorder-y': dy + 'px' }}>
          {render(item, {
            grip,
            draggable: (externalStart, externalEnd) => ({
              draggable: !locked && Boolean(enabled || externalStart),
              onDragStart: event => dragStart(event, externalStart),
              onDragEnd: event => { dragEnd(event); externalEnd?.(); },
            }),
          })}
        </li>;
      })}
    </ul>
  </>;
}
