// A text box that is written already, typed in again: its field is one plain text in one font, so a bold word looked plain and the old text
// showed grey under the new one until the field was left. PDFium draws the box here as it draws a line (ui/text-item.jsx): every key runs
// the command its commit will send on a private page; caret and marks stand on the drawn letters. The field takes the keys.
import React, { useEffect, useRef, useState } from 'react';
import { drawnTextPointer } from '../interaction/drawn-text-pointer.js';
import { useCommitPaintHandoff } from '../rendering/commit-paint-handoff.js';
import { createPdfiumTextEditPreview } from '../text/pdfium-text-edit-preview.js';

/**
 * `able`: the box can be drawn this way now; `source` is the page's side: { rasters(layer), scale(layer), request(payload, read, opening),
 * `read()`: the box and what it becomes; changing(box): a change of it is not in the document yet;
 * `settled()`: a promise for the changes on their way };
 * `draftOf(text)`: the box as its commit will write it with this text.
 */
export function useWrittenTextPreview({ able, editing, box, pageId, zoom, zIndex, fieldRef, source, draftOf, onFirstPaint }) {
  const latest = useRef(null);
  latest.current = { box, zoom, source, draftOf, onFirstPaint };
  // Once drawn, a box stays drawn until its field closes: a style given meanwhile is on its way to the document for a moment.
  const ableRef = useRef(false);
  const [refused, setRefused] = useState(false);
  ableRef.current = editing && (ableRef.current || able);
  const active = ableRef.current && !refused;
  useEffect(() => { if (!editing) setRefused(false); }, [editing]);
  // Opened while the box was still on its way to the document (just let go): the page has no text at its place yet, and the first picture
  // waits for that. Until then the field shows its own, and closed before that, the box (`ownText`).
  const activeRef = useRef(false), ownTextRef = useRef(false), [, drawAgain] = useState(0);
  if (active !== activeRef.current) { activeRef.current = active; if (active) ownTextRef.current = source?.changing(box) === true; }
  const inPicture = active && !ownTextRef.current;
  const [caretKnown, setCaretKnown] = useState(false);
  // The last picture stays until the page has painted what was written.
  const handoff = useCommitPaintHandoff(pageId);
  const layerRef = useRef(null), caretRef = useRef(null), previewRef = useRef(null), committedRef = useRef(false);
  const drawn = () => previewRef.current?.supported && (previewRef.current.painted || previewRef.current.pendingText != null);
  const kept = !editing && handoff.held && committedRef.current && (ownTextRef.current || drawn());
  const inPictureNow = () => { if (ownTextRef.current) { ownTextRef.current = false; drawAgain(count => count + 1); } };
  const clickRef = useRef(null), dragRef = useRef(null);
  const sync = () => {
    const field = fieldRef.current;
    if (field && previewRef.current) previewRef.current.select(field.selectionStart, field.selectionEnd);
  };
  useEffect(() => {
    const field = fieldRef.current;
    if (!active || !field || !layerRef.current) return undefined;
    previewRef.current?.clear();
    committedRef.current = false;
    setCaretKnown(false);
    let opening = true;
    const preview = createPdfiumTextEditPreview({
      editId: `written-text-${latest.current.box.id}-${Date.now()}`,
      request: payload => {
        const read = () => ({ previous: latest.current.box, next: latest.current.draftOf(payload.text || ' ') }); // nothing written has no command
        if (payload.op !== 'render' || !opening) { const now = read(); return latest.current.source.request(payload, () => now, false); }
        opening = false;
        return latest.current.source.request(payload, read, true);
      },
      layer: layerRef.current,
      caretLayer: caretRef.current,
      rasters: () => latest.current.source.rasters(layerRef.current),
      anchor: () => fieldRef.current?.parentElement,
      scale: () => latest.current.source.scale(layerRef.current),
      zoom: () => latest.current.zoom,
      caretColor: latest.current.box.color || '#111111',
      onCaretKnown: setCaretKnown,
      onUnsupported: () => { preview.clear(); setRefused(true); },
      onClosedMiss: () => { preview.clear(); if (!ownTextRef.current) handoff.track(null); },
      onClosedPicture: inPictureNow,
      onFirstPaint: () => {
        inPictureNow();
        latest.current.onFirstPaint?.();
        sync();
      },
      log: entry => (window.__fernworkTextEditPreviewLog ||= []).push({ ...entry, writtenText: true }),
    });
    previewRef.current = preview;
    // The composed letters are in the field's value; the range is underlined on the drawn ones.
    let composing = null;
    const compose = event => {
      if (event.type === 'compositionend') composing = null;
      else composing ??= Math.min(field.selectionStart, field.selectionEnd);
      if (composing === null) delete field.dataset.composing;
      else field.dataset.composing = 'true';
      preview.compose(composing === null ? null : { start: composing, end: composing + String(event.data || '').length });
      sync();
    };
    const onSelection = () => { if (document.activeElement === field) sync(); };
    const events = [['selectionchange', sync], ['keyup', sync], ['compositionstart', compose], ['compositionupdate', compose], ['compositionend', compose]];
    document.addEventListener('selectionchange', onSelection);
    for (const [type, listener] of events) field.addEventListener(type, listener);
    preview.update(field.value);
    return () => {
      document.removeEventListener('selectionchange', onSelection);
      for (const [type, listener] of events) field.removeEventListener(type, listener);
      delete field.dataset.composing;
      preview.close();
      if (!committedRef.current || !drawn()) preview.clear();
    };
  }, [active]);
  // A style given while the field is open: drawn again.
  const look = active ? JSON.stringify([box.fontKey, box.fontWeight, box.fontStyle, box.fontSize, box.color, box.fontResourceHash, box.richTextDocument, box.textAlign]) : '';
  const seen = useRef('');
  useEffect(() => {
    const changed = look && seen.current && seen.current !== look;
    seen.current = look;
    if (changed && fieldRef.current) previewRef.current?.update(fieldRef.current.value);
  }, [look]);
  // A zoom: drawn again, too. A kept picture is cut for the old zoom and goes.
  useEffect(() => {
    if (active && fieldRef.current) previewRef.current?.refit(fieldRef.current.value);
    else if (kept && !ownTextRef.current) handoff.track(null);
  }, [zoom]);
  useEffect(() => {
    if (kept || editing) return;
    committedRef.current = false;
    previewRef.current?.clear();
  }, [kept, editing]);
  useEffect(() => () => previewRef.current?.clear(), []);
  const pointer = drawnTextPointer({ active: () => active, sync, refs: { click: clickRef, drag: dragRef },
    offsetOf: event => previewRef.current?.offsetAtClient(event.clientX, event.clientY) ?? null });
  const place = { position: 'absolute', left: 0, top: 0, overflow: 'visible', pointerEvents: 'none' };
  return {
    active,
    kept,
    /** Closed, and no picture yet: the box shows its own text. */
    ownText: kept && ownTextRef.current,
    /** The input handler's: the letter is asked for before React draws the field. */
    type(text) { if (active) previewRef.current?.update(text); },
    /** The field closes with a commit; `pending` is its promise. Nothing changed: the page still has to get what was on its way. */
    keepUntilPainted(pending) {
      if (active) committedRef.current = handoff.track(ownTextRef.current && typeof pending?.then !== 'function' ? latest.current.source.settled() : pending);
    },
    /** The box is dragged: the kept picture would stay at the old place. */
    end() { previewRef.current?.clear(); handoff.track(null); },
    pointer: inPicture ? { onPointerDown: event => { event.stopPropagation(); pointer.down(event); }, onPointerMove: pointer.move, onPointerUp: pointer.up } : null,
    field: inPicture ? { className: 'is-positioned-text-input', 'data-text-edit-renderer': 'pdfium', ...(caretKnown ? {} : { 'data-own-caret': 'true' }) } : null,
    fieldStyle: inPicture ? { color: 'transparent', background: 'transparent', textShadow: 'none', ...(caretKnown ? { caretColor: 'transparent' } : {}) } : null,
    layers: (active || kept) && (
      <>
        <div ref={layerRef} data-text-edit-renderer="pdfium-written" aria-hidden="true" style={{ ...place, width: 0, height: 0, zIndex, visibility: 'hidden' }} />
        {active && <svg ref={caretRef} className="oo-pdf-positioned-text" data-text-edit-renderer="pdfium-caret" aria-hidden="true"
          style={{ left: 0, top: 0, width: 1, height: 1, zIndex: zIndex + 1 }} />}
      </>
    ),
  };
}
