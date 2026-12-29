import { t as tr } from '../i18n.js';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { lineLabel } from './selection-stack.js';
import { afterTap } from './tap-pause.js';
import { Button, ContextCard, IconButton, ObjectPreview, StackSwitcher } from '../ui/index.js';

/** Opacity as the card writes it: "80 %" with a narrow no-break space (as everywhere in the editor). */
function opacityText(host) {
  const input = host?.querySelector('.oo-pdf-mini-opacity input[type="range"]');
  if (!input) return '';
  const max = Number(input.max || 1);
  const value = Number(input.value);
  if (!Number.isFinite(value)) return '';
  return `${Math.round(max <= 1 ? value * 100 : value)}\u202F%`;
}

/**
 * The phone's selection card (PDF-F14, variant A): one surface above the bottom island with the object's name, the
 * stack switcher (↑ n / m ↓) and its quick tools (the mini toolbar's controls, which the Properties panel renders into
 * `onHost`), then "Edit points", Opacity, Duplicate and Delete. Opacity drills in: the slider replaces the tool row in
 * place. Pulling the card up opens the Properties sheet; while the sheet is open the card is not shown, so the two never
 * stack. The page scrolls so the selection, with its handles, stays in the free band between the top bar and the card
 * (also when the keyboard takes the lower half).
 */
export function PhoneSelectionCard({ entry, stack, onStackPick, onStackPreview, onHost, onOpenProperties, getSelectionRect,
  viewport, pathEditable = false, onEditPoints, onDuplicate, onDelete, typingSave = null, onDone = null, onClose = null }) {
  const hostRef = useRef(null);
  const [drill, setDrill] = useState(null);
  const [opacity, setOpacity] = useState('');
  // The second tap of a double tap belongs to the object under the finger, also where the card has just come up.
  const [fresh, setFresh] = useState(true);
  useLayoutEffect(() => {
    setFresh(true);
    return afterTap(() => setFresh(false));
  }, [entry?.key]);
  // The stack entry describes the original text. Follow just this line's field and
  // committed value, without re-rendering the page on each key.
  const [lineTitle, setLineTitle] = useState(null);
  useLayoutEffect(() => {
    const node = entry?.key && viewport?.querySelector(`.oo-pdf-textbox[data-selection-key="${CSS.escape(entry.key)}"]`);
    if (!node) { setLineTitle(null); return undefined; }
    const read = () => {
      const text = node.querySelector('textarea')?.value ?? node.dataset.currentText;
      setLineTitle(text == null ? null : lineLabel(text));
    };
    read();
    const observer = new MutationObserver(read);
    observer.observe(node, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-current-text'] });
    // The native event bubbles here before React's delegated onChange. A
    // synchronous card render can restore the controlled field's old value
    // while the new key is still on its way to the draft.
    let pending = 0;
    const schedule = () => {
      if (!pending) pending = requestAnimationFrame(() => { pending = 0; read(); });
    };
    node.addEventListener('input', schedule);
    return () => {
      observer.disconnect();
      node.removeEventListener('input', schedule);
      cancelAnimationFrame(pending);
    };
  }, [entry?.key, viewport]);
  // The drill-in belongs to one object.
  useEffect(() => { setDrill(null); }, [entry?.key]);
  // The quick tools are rendered into the host by the Properties panel: follow its opacity control.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const read = () => setOpacity(opacityText(host));
    read();
    const observer = new MutationObserver(read);
    observer.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['value'] });
    host.addEventListener('input', read);
    return () => { observer.disconnect(); host.removeEventListener('input', read); };
  }, []);
  // Keep the selection and its handles (the rotation handle stands above the frame) between the top bar and the card.
  useLayoutEffect(() => {
    let frame = 0;
    const keepVisible = () => {
      frame = 0;
      const card = document.querySelector('.oo-pdf-phone-card');
      const rect = getSelectionRect?.();
      if (!card || !rect || !viewport) return;
      const handles = 56;
      const top = rect.top - handles;
      const bottom = rect.bottom + 16;
      const cardTop = card.getBoundingClientRect().top;
      const barBottom = Math.max(0, ...[...document.querySelectorAll('.oo-pdf-topbar, .oo-pdf-island')]
        .map(bar => bar.getBoundingClientRect()).filter(box => box.height && box.top < window.innerHeight / 3).map(box => box.bottom));
      const room = cardTop - barBottom - 16;
      if (bottom > cardTop - 8 || top < barBottom + 8) {
        // Centre it in the free band when it fits, else show its top.
        const target = bottom - top <= room ? barBottom + 8 + (room - (bottom - top)) / 2 : barBottom + 8;
        viewport.scrollTop += top - target;
      }
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(keepVisible); };
    const cancel = afterTap(schedule, { movesPage: true });
    window.visualViewport?.addEventListener('resize', schedule);
    window.addEventListener('resize', schedule);
    return () => {
      cancel();
      if (frame) cancelAnimationFrame(frame);
      window.visualViewport?.removeEventListener('resize', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [entry?.key, drill, viewport]);
  const row = <>
    {onDone && typingSave}
    <div ref={node => { hostRef.current = node; onHost?.(node); }} className="oo-pdf-mini-toolbar is-in-card" role="toolbar"
      aria-label={tr("Format")} data-touch="true" />
    {!drill && !onDone && pathEditable && <Button variant="quiet" icon="pen-tool" className="oo-pdf-card-tool" onClick={onEditPoints}>{tr("Edit points")}</Button>}
    {!drill && !onDone && opacity && <Button variant="quiet" icon="circle" className="oo-pdf-card-tool oo-pdf-card-opacity"
      aria-label={tr("Opacity {opacity}", { opacity })} onClick={() => setDrill('opacity')}>{opacity}</Button>}
    {!drill && !onDone && onDuplicate && <IconButton icon="copy" label={tr("Duplicate")} className="oo-pdf-card-tool" onClick={onDuplicate} />}
    {!drill && !onDone && onDelete && <IconButton icon="trash-2" label={tr("Delete")} className="oo-pdf-card-tool" onClick={onDelete} />}
  </>;
  return <ContextCard className={`oo-pdf-phone-card${fresh && !onDone ? ' is-fresh' : ''}`} label={tr("Selection")} title={lineTitle || entry?.label || tr("Object")}
    icon={entry?.preview ? <ObjectPreview entry={entry} size={16} /> : entry?.icon}
    stack={stack?.entries?.length > 1
      ? <StackSwitcher compact shortcuts={false} items={stack.entries} index={stack.index} onPick={onStackPick} onPreview={onStackPreview} />
      : null}
    detent="peek" onDetentChange={detent => { if (detent !== 'peek') onOpenProperties?.(detent); }}
    drill={drill ? { id: drill, title: tr("Opacity"), onBack: () => setDrill(null) } : null}
    row={row} onDone={onDone} onClose={onClose} />;
}
