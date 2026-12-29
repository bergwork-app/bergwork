import { t as tr } from '../i18n.js';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { remainingMatches } from '../model/find-replace.js';
import { Button, Checkbox, DialogSurface, Field, Input } from '../ui/index.js';

const emptyResults = [];
const docked = panel => panel.closest('.is-phone-layout') || innerWidth <= 760;
function initialPlace(panel) {
  const shell = panel.closest('.oo-pdf-shell');
  const toolbar = shell.querySelector('.oo-pdf-topbar');
  const gap = parseFloat(getComputedStyle(panel).getPropertyValue('--pdf-chrome-inset')) || 12;
  const inspector = shell.querySelector('.oo-pdf-inspector:not(.is-headless)')?.getBoundingClientRect();
  const edge = inspector?.left > panel.offsetWidth + 2 * gap ? inspector.left : innerWidth;
  place(panel, edge - panel.offsetWidth - gap, (toolbar?.getBoundingClientRect().bottom || 0) + gap);
}
const clamp = (value, limit) => Math.max(6, Math.min(value, limit - 6));
function place(panel, x, y) {
  panel.style.left = clamp(x, innerWidth - panel.offsetWidth) + 'px';
  panel.style.top = clamp(y, innerHeight - panel.offsetHeight) + 'px';
}

function avoidHit(panel, id) {
  const hit = document.querySelector('[data-search-hit-id="' + CSS.escape(id) + '"]');
  if (!hit || !panel) return;
  const r = hit.getBoundingClientRect(), box = panel.getBoundingClientRect();
  if (r.bottom < box.top || r.top > box.bottom || r.right < box.left || r.left > box.right) return;
  if (docked(panel)) {
    const viewport = hit.closest('.oo-pdf-viewport');
    if (viewport) viewport.scrollTop += r.bottom - box.top + 16;
  } else if (r.top > box.height + 16) place(panel, box.left, r.top - box.height - 12);
  else if (innerHeight - r.bottom > box.height + 16) place(panel, box.left, r.bottom + 12);
  else if (r.left > box.width + 16) place(panel, r.left - box.width - 12, box.top);
  else place(panel, r.right + 12, box.top);
}

/** `reading`: the file's comments are still being read. Searched before that, a comment was listed as one that cannot be changed. */
export function ReplaceWindow({ query, setQuery, revision, layers, reading, find, apply, onShow, onClose, focusTick }) {
  const panel = useRef(null), input = useRef(null), drag = useRef(null), task = useRef(null);
  const api = useRef(null);
  api.current = { find, apply, onShow, onClose };
  const replacementInput = useRef(null);
  const [replacement, setReplacement] = useState('');
  const [caseSensitive, setCase] = useState(false), [wholeWord, setWhole] = useState(false);
  const [result, setResult] = useState(null), [index, setIndex] = useState(0);
  const [notice, setNotice] = useState(''), [busy, setBusy] = useState(''), [writing, setWriting] = useState(false);
  const publishing = useRef(false);
  const [rest, setRest] = useState([]);
  const [retry, setRetry] = useState(0);
  const matches = result?.matches || emptyResults, hit = matches[index];
  const options = { caseSensitive, wholeWord };
  const stamp = JSON.stringify([query, caseSensitive, wholeWord]);
  const current = result?.stamp === stamp && result?.revision === revision && result.layers === layers;
  useLayoutEffect(() => {
    const element = panel.current;
    const resize = () => initialPlace(element);
    resize();
    // A warning or the list of skipped matches may grow below the screen after the user moved the window.
    const grow = new ResizeObserver(() => {
      const box = element.getBoundingClientRect();
      if (!docked(element) && box.bottom > innerHeight - 6) place(element, box.left, box.top);
    });
    grow.observe(element);
    window.addEventListener('resize', resize);
    return () => { grow.disconnect(); window.removeEventListener('resize', resize); };
  }, []);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, [focusTick]);
  useEffect(() => () => { task.current?.abort(); api.current.onShow(null); }, []);
  useEffect(() => {
    if (writing || current) return;
    const controller = new AbortController();
    task.current = controller;
    const { signal } = controller;
    setResult(null); setIndex(0); setRest([]); setNotice('');
    setBusy(query.trim() ? tr("Searching…") : '');
    if (!query.trim() || reading) return;
    const timer = setTimeout(async () => {
      try {
        const answer = await api.current.find(query, options, signal, (n, total) => {
          if (!signal.aborted) setBusy(tr("Searching ") + n + ' / ' + total);
        });
        if (!signal.aborted) setResult({ ...answer, stamp });
      } catch (error) {
        if (!signal.aborted) setNotice(error.message);
      } finally { if (!signal.aborted) setBusy(''); }
    }, 140);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [stamp, revision, layers, reading, retry, writing]);
  useEffect(() => {
    api.current.onShow(hit || null, matches);
    if (!hit) return;
    let frame;
    const adjust = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => avoidHit(panel.current, hit.id)); };
    const observer = new MutationObserver(adjust);
    const viewport = panel.current.closest('.oo-pdf-shell')?.querySelector('.oo-pdf-viewport');
    if (viewport) observer.observe(viewport, { subtree: true, childList: true });
    let viewWidth = viewport?.clientWidth;
    const resize = new ResizeObserver(() => {
      // Changing to the phone layout can crop the current word at the edge of a centred sheet.
      // Reuse Find's reveal on a viewport resize, never while the reader is panning by hand.
      if (viewport && viewport.clientWidth !== viewWidth) {
        viewWidth = viewport.clientWidth;
        api.current.onShow(hit, matches);
      }
      adjust();
    });
    if (viewport) resize.observe(viewport);
    resize.observe(panel.current);
    window.addEventListener('scroll', adjust, true);
    adjust();
    return () => { cancelAnimationFrame(frame); resize.disconnect(); observer.disconnect(); window.removeEventListener('scroll', adjust, true); };
  }, [hit, matches]);
  function next(step = 1) {
    if (!current || !matches.length) { setRetry(n => n + 1); return; }
    if (!result.finished) { setNotice(''); setRest([]); }
    setIndex(i => (i + step + matches.length) % matches.length);
  }
  async function replace(all) {
    if (busy || !current || !hit || result.readOnly) return;
    if (all && matches.every(row => row.reason)) {
      setNotice(tr("0 replaced, ") + matches.length + tr(" not replaced."));
      setRest(matches);
      setResult({ ...result, finished: true });
      setIndex(0);
      return;
    }
    // The action buttons and inputs lose focus when they are removed or disabled. Keep Escape with this
    // dialog during the write and afterwards, including when there are no more matches.
    panel.current.focus({ preventScroll: true });
    const controller = new AbortController(), { signal } = controller;
    task.current = controller;
    setWriting(true); setBusy(tr("Preparing…")); setNotice(''); setRest([]);
    try {
      const answer = await api.current.apply(result, all ? matches : [hit], replacement, signal,
        (phase, n, total) => {
          if (phase === 'Finishing') publishing.current = true;
          if (!signal.aborted) setBusy(phase + ' ' + n + ' / ' + total);
        });
      const { count, left, fonts } = answer;
      const summary = count + ' replaced' + (left.length ? ', ' + left.length + tr(" not replaced.") : '.') +
        (fonts.length ? tr(" Substitute font used for ") + [...new Set(fonts)].join(', ') + '.' : '');
      setNotice(summary);
      setRest(left);
      if (all) {
        setResult({ ...result, matches: left, revision: answer.revision, finished: true });
        setIndex(0);
      } else if (count) {
        // Carry only original occurrences into the new revision. A second Replace must not revisit
        // text inserted by the first one, even across a wrap back to page one.
        setBusy(tr("Finding next…"));
        const fresh = await api.current.find(query, options, signal, () => {});
        const remaining = remainingMatches(matches, hit, fresh.matches);
        setResult({ ...fresh, matches: remaining, stamp, finished: !remaining.length });
        setIndex(index < remaining.length ? index : 0);
      } else {
        setResult({ ...result, matches: matches.map(row => row === hit ? left[0] : row) });
        setIndex((index + 1) % matches.length);
      }
    } catch (error) {
      if (signal.aborted && !publishing.current) setNotice(tr("Cancelled. Nothing changed."));
      else setNotice(error.message);
    } finally { publishing.current = false; setWriting(false); setBusy(''); }
  }
  const cancel = () => {
    if (publishing.current) return;
    task.current?.abort();
    if (!writing) { setBusy(''); setNotice(tr("Search cancelled.")); }
  };
  const actions = writing ? <Button disabled={publishing.current} onClick={cancel}>{tr("Cancel")}</Button> : <>
    <Button onClick={() => next()} disabled={Boolean(busy) || !query.trim() || (current && !matches.length)}>{tr("Find next")}</Button>
    <Button disabled={Boolean(busy) || !current || !hit || result?.readOnly || Boolean(hit.reason)} onClick={() => replace(false)}>{tr("Replace")}</Button>
    <Button variant="primary" disabled={Boolean(busy) || !current || !matches.length || result?.finished || result?.readOnly} onClick={() => replace(true)}>{tr("Replace all")}</Button>
  </>;
  return <section ref={panel} tabIndex={-1} role="dialog" aria-label={tr("Find and replace")} className="oo-pdf-replace"
    onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (writing) cancel(); else onClose(); }
      if (event.key === 'Enter' && !event.nativeEvent.isComposing &&
          (event.target === input.current || event.target === replacementInput.current)) {
        event.preventDefault();
        if (event.target === input.current) next(event.shiftKey ? -1 : 1);
        else if (!hit?.reason) void replace(false);
      }
    }}
    onPointerDown={event => {
      if (docked(panel.current) || !event.target.closest('.oo-ui-dialog-head') || event.target.closest('button')) return;
      const rect = panel.current.getBoundingClientRect();
      drag.current = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      event.currentTarget.setPointerCapture(event.pointerId);
    }} onPointerMove={event => {
      if (drag.current) place(panel.current, event.clientX - drag.current.x, event.clientY - drag.current.y);
    }} onLostPointerCapture={() => { drag.current = null; }}>
    <DialogSurface title={tr("Find and replace")} closeLabel={tr("Close replace")} onClose={writing ? cancel : onClose} actions={actions}>
      <Field label={tr("Find")} htmlFor="pdf-find-value">
        <Input id="pdf-find-value" ref={input} label={tr("Find")} value={query} disabled={writing} onChange={event => setQuery(event.target.value)} />
      </Field>
      <Field label={tr("Replace with")} htmlFor="pdf-replace-value">
        <Input id="pdf-replace-value" ref={replacementInput} label={tr("Replace with")} value={replacement} disabled={writing} onChange={event => {
          setReplacement(event.target.value);
          if (result?.finished || rest.length) { setResult(null); setRetry(n => n + 1); }
        }} />
      </Field>
      <div className="oo-pdf-replace-options">
        <Checkbox label={tr("Match case")} checked={caseSensitive} disabled={writing} onChange={setCase} />
        <Checkbox label={tr("Whole words only")} checked={wholeWord} disabled={writing} onChange={setWhole} />
      </div>
      <div role="status" aria-live="polite" key={hit?.id}>
        {busy && !writing && <Button variant="quiet" size="sm" onClick={cancel}>{tr("Cancel")}</Button>}
        {busy || notice || (current ? (hit ? (index + 1) + tr(" of ") + matches.length + ' · Page ' + (hit.pageIndex + 1) : tr("No matches")) : '')}
        {!busy && notice && hit && !result?.finished && <div>{index + 1} {tr("of")} {matches.length} {tr("· Page")} {hit.pageIndex + 1}</div>}
        {!busy && hit?.reason && !rest.length && <div>{hit.reason}</div>}
        {!busy && result?.warnings.map(warning => <div key={warning}>{warning}</div>)}
      </div>
      {rest.length > 0 && <ol aria-label={tr("Not replaced")}>{rest.map(row => <li key={row.id}>
        <Button variant="quiet" size="sm" onClick={() => { setIndex(matches.indexOf(row)); api.current.onShow(row, matches); }}>
          {tr("Page")} {row.pageIndex + 1} · {row.context}
        </Button>
        <div>{row.reason}</div>
      </li>)}</ol>}
    </DialogSurface>
  </section>;
}
