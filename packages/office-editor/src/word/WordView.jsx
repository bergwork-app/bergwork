import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Input, Menu } from '../../../pdf-editor/src/pdf-editor/ui/index.js';
import { matchShortcut } from '../commands/keymap.js';
import { commandForKey, isNavigation } from './keys.js';
import { TileStore } from './tiles.js';
import { WordStatusBar } from './WordStatusBar.jsx';
import { WordPanes } from './WordPanes.jsx';
import { useWordFonts } from './fonts.js';
import { ObjectFrame } from './ObjectFrame.jsx';
import { contextItems } from './context-menu.js';
import { pickPicture, readClipboard, writeClipboard } from './clipboard.js';
import { DIALOGS, describeResult } from './web-support.js';

/**
 * The Word editing surface: pages one under the other, drawn by the engine in the document worker; the caret and the
 * selection are overlays from the engine's layout; an invisible text field takes the keyboard and the IME.
 *
 *   - Pages are placed from info().pages (pt) x zoom; only the pages in or near the viewport get a picture (tiles.js:
 *     one canvas per page, scale and paper colour; scale = zoom x devicePixelRatio, capped at 16 Mpx per page).
 *   - Typing repaints only the band around the caret (the worker paints it in the same round trip as the edit: see
 *     office-worker.js `band`); a full render of the page follows when typing pauses. When the number of lines per page
 *     changes the page is rendered whole at once. Renders are never queued behind each other: the loop always takes
 *     the newest wish (live ref).
 *   - Pointer: down / drag (with autoscroll) / double / triple / Shift-click go to engine.pointer(); hover asks
 *     hitInfo for the cursor; a picture or shape gets a frame with handles (ObjectFrame).
 *   - Keys: commandForKey() (keys.js) and the engine's shortcut table (matchShortcut) map keys to engine commands;
 *     typed text arrives as input events of the text field and goes in as text.insert; IME composition is live
 *     (runIme, the preedit is replaced on every update).
 *   - Zoom: Ctrl+wheel / pinch / status bar / ribbon (view.zoom*), "page width" and "whole page" follow the window.
 */
const PAD_Y = 24;
const GAP = 16;
const MAX_PIXELS = 16e6;
const OVERSCAN = 1;
const QUIET_MS = 220;
// `zoom` inside the view is the scale from points to CSS pixels; 100 % is the real size of Word (1 pt = 96/72 px).
const PT = 96 / 72;
const MIN_ZOOM = 0.25 * PT;
const MAX_ZOOM = 5 * PT;

const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || '');
const siteIsDark = () => document.documentElement.getAttribute('data-theme') !== 'light';
const PAPER_KEY = 'oo-office-paper';
const readPaper = () => { try { return localStorage.getItem(PAPER_KEY) || 'auto'; } catch { return 'auto'; } };
const clampZoom = (z) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

/** Commands that edit text inside a line or two: the band is enough after them. */
const BANDED = /^text\.(insert|backspace|delete|deleteWordBack|deleteWordForward|insertTab)$/;

function layoutOf(pages, zoom, padY = PAD_Y) {
  const offsets = [];
  let y = padY;
  let maxW = 0;
  for (const page of pages) {
    offsets.push(y);
    y += page.h * zoom + GAP;
    maxW = Math.max(maxW, page.w);
  }
  return { offsets, total: y - GAP + padY, maxW };
}

function pageAtOffset(offsets, y) {
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid] <= y) lo = mid; else hi = mid - 1;
  }
  return Math.max(0, lo);
}

function scaleFor(page, zoom, dpr) {
  const wanted = zoom * dpr;
  const area = page.w * page.h * wanted * wanted;
  return area > MAX_PIXELS ? wanted * Math.sqrt(MAX_PIXELS / area) : wanted;
}

/** Bounds (page, top, bottom in pt) of the caret or selection: what a band must cover before and after an edit. */
function boundsOf(state) {
  if (!state) return null;
  const rects = state.selection?.length ? state.selection.map((r) => ({ page: r.page, top: r.y, bottom: r.y + r.h })) : [];
  if (!rects.length && state.caret) rects.push({ page: state.caret.page, top: state.caret.top, bottom: state.caret.top + state.caret.height });
  if (!rects.length || rects.some((r) => r.page !== rects[0].page)) return null;
  return { page: rects[0].page, top: Math.min(...rects.map((r) => r.top)), bottom: Math.max(...rects.map((r) => r.bottom)) };
}

/** Shows the canvas of a tile (it lives in the tile store, so a page that scrolls away and back costs no render). */
function PageCanvas({ tile }) {
  const host = useRef(null);
  useLayoutEffect(() => {
    const node = host.current;
    if (!node || !tile) return undefined;
    node.replaceChildren(tile.canvas);
    return () => { if (tile.canvas.parentNode === node) node.removeChild(tile.canvas); };
  }, [tile]);
  return <div ref={host} className="oo-office-page-image" data-ready={tile ? 'true' : 'false'} data-exact={tile?.exact ? 'true' : 'false'} />;
}

export function WordView({ client, initialInfo, controllerRef, keymap, onFormat, onOptions, onFocusMode, onActivity, onError, onNotice, onShellRequest, metadata }) {
  const [info, setInfo] = useState(initialInfo);
  const [zoomState, setZoomState] = useState({ mode: 'custom', zoom: PT });
  const [paper, setPaper] = useState(readPaper);
  const [siteDark, setSiteDark] = useState(siteIsDark);
  const [dpr, setDpr] = useState(() => window.devicePixelRatio || 1);
  const [caretState, setCaretState] = useState(null);
  const [range, setRange] = useState([0, 0]);
  const [, setVersion] = useState(0);
  const [currentPage, setCurrentPage] = useState(0);
  const [narrow, setNarrow] = useState(false);
  const [menu, setMenu] = useState(null); // { x, y, items }
  const [pane, setPane] = useState(null); // 'navigation' | 'find' | 'comments'
  const [paneOptions, setPaneOptions] = useState({});
  const [objectBox, setObjectBox] = useState(null); // { page, x, y, w, h, floating } of the selected picture/shape
  const [cursor, setCursor] = useState('text');
  const [stats, setStats] = useState(null); // { words, characters }
  const [printing, setPrinting] = useState(false);
  const engineZoom = useRef(1);
  const [lang, setLang] = useState('');
  const [preedit, setPreedit] = useState(null); // { page, x, top, width, height }
  const scrollRef = useRef(null);
  const sheetRef = useRef(null);
  const inputRef = useRef(null);
  const storeRef = useRef(null);
  const pumping = useRef(false);
  const composing = useRef(false);
  const justEnded = useRef(false);
  const ime = useRef({ start: null, text: '', queue: Promise.resolve() });
  const drag = useRef(null);
  const clicks = useRef({ t: 0, x: 0, y: 0, n: 0 });
  const pinch = useRef({ pointers: new Map(), start: null });
  const quietUntil = useRef(0);
  const quietTimer = useRef(0);
  const stateTimer = useRef(0);
  const wordsTimer = useRef(0);
  const hover = useRef({ busy: false, last: 0, latest: null });
  const anchorRef = useRef(null);

  if (!storeRef.current) storeRef.current = new TileStore({ onPaint: () => setVersion((v) => v + 1) });
  const store = storeRef.current;

  const dark = !printing && (paper === 'auto' ? siteDark : paper === 'dark'); // paper is always light on its way to the printer
  const padX = narrow ? 8 : 24;
  const zoom = zoomState.zoom;
  const layout = useMemo(() => layoutOf(info.pages, zoom), [info.pages, zoom]);

  // Everything the async loops need, always current.
  const live = useRef({});
  live.current = { ...live.current, info, zoom, dark, dpr, range, layout, caretState, padX, narrow, zoomState, printing, objectBox };

  // ── rendering ────────────────────────────────────────────────────────────────────────
  const pump = useCallback(async () => {
    if (pumping.current) return;
    pumping.current = true;
    try {
      for (let guard = 0; guard < 200; guard += 1) {
        const s = live.current;
        const [first, last] = s.range;
        const caretPage = s.caretState?.caret?.page;
        const wanted = [];
        if (caretPage != null && caretPage >= first - OVERSCAN && caretPage <= last + OVERSCAN) wanted.push(caretPage);
        const from = live.current.printing ? 0 : Math.max(0, first - OVERSCAN);
        const to = live.current.printing ? s.info.pages.length - 1 : Math.min(s.info.pages.length - 1, last + OVERSCAN);
        for (let i = from; i <= to; i += 1) {
          if (!wanted.includes(i)) wanted.push(i);
        }
        const quiet = Date.now() >= quietUntil.current;
        const page = wanted.find((i) => {
          const size = s.info.pages[i];
          if (!size) return false;
          const tile = store.get(i, scaleFor(size, s.zoom, s.dpr), s.dark);
          if (!tile) return true;
          if (tile.rev === s.info.rev && tile.exact) return false;
          // While typing, only the caret page is brought up to date at once; the rest waits for a pause.
          return quiet || i === caretPage && tile.rev !== s.info.rev;
        });
        if (page === undefined) break;
        const size = s.info.pages[page];
        const scale = scaleFor(size, s.zoom, s.dpr);
        const rev = s.info.rev;
        const wasDark = s.dark;
        try {
          const { bitmap, w, h } = await client.render(page, scale, wasDark);
          store.paintFull(page, scale, wasDark, bitmap, w, h, rev);
          bitmap.close?.();
        } catch (error) {
          store.invalidate();
          onError?.(error);
          break;
        }
      }
    } finally {
      pumping.current = false;
    }
    // Pages near the viewport stay, the rest is trimmed to the pixel budget.
    const s = live.current;
    const keep = new Set();
    for (let i = Math.max(0, s.range[0] - 2); i <= s.range[1] + 2; i += 1) keep.add(i);
    store.trim(keep);
  }, [client, onError, store]);

  const schedulePump = useCallback(() => {
    clearTimeout(quietTimer.current);
    const wait = quietUntil.current - Date.now();
    if (wait > 0) quietTimer.current = setTimeout(() => { setVersion((v) => v + 1); pump(); }, wait + 5);
    pump();
  }, [pump]);

  useEffect(() => { schedulePump(); }, [schedulePump, info.rev, info.pages, zoom, dark, dpr, range, caretState?.caret?.page]);
  useEffect(() => () => clearTimeout(quietTimer.current), []);

  // Which pages are near the viewport (and the current page indicator).
  const updateRange = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const { offsets } = live.current.layout;
    const top = scroller.scrollTop;
    const first = pageAtOffset(offsets, top);
    const last = pageAtOffset(offsets, top + scroller.clientHeight);
    setRange((prev) => (prev[0] === first && prev[1] === last ? prev : [first, last]));
    setCurrentPage(pageAtOffset(offsets, top + scroller.clientHeight / 3));
  }, []);
  useLayoutEffect(() => { updateRange(); }, [layout, updateRange]);

  // ── zoom ─────────────────────────────────────────────────────────────────────────────
  const fitZoom = useCallback((mode) => {
    const scroller = scrollRef.current;
    const s = live.current;
    const pages = s.info.pages;
    const maxW = Math.max(...pages.map((p) => p.w));
    const w = scroller.clientWidth - 2 * s.padX - (scroller.offsetWidth - scroller.clientWidth);
    if (mode === 'width') return clampZoom(w / maxW);
    const page = pages[Math.min(s.layout ? pageAtOffset(s.layout.offsets, scroller.scrollTop + scroller.clientHeight / 3) : 0, pages.length - 1)];
    const h = scroller.clientHeight - 2 * 12;
    return clampZoom(Math.min(w / page.w, h / page.h));
  }, []);

  /** Sets the zoom; (cx, cy) is the point of the scroller that stays where it is (default: the middle). */
  const setZoom = useCallback((next, { mode = 'custom', cx, cy } = {}) => {
    const scroller = scrollRef.current;
    const s = live.current;
    const target = clampZoom(next);
    if (scroller && target !== s.zoom) {
      const x = cx ?? scroller.clientWidth / 2;
      const y = cy ?? scroller.clientHeight / 2;
      const doc = scroller.scrollTop + y;
      const page = pageAtOffset(s.layout.offsets, doc);
      anchorRef.current = { page, inPage: (doc - s.layout.offsets[page]) / s.zoom, x, y, scaleX: (scroller.scrollLeft + x) / s.zoom };
    }
    setZoomState((prev) => (prev.mode === mode && prev.zoom === target ? prev : { mode, zoom: target }));
  }, []);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const scroller = scrollRef.current;
    if (!anchor || !scroller) return;
    anchorRef.current = null;
    scroller.scrollTop = Math.max(0, layout.offsets[anchor.page] + anchor.inPage * zoom - anchor.y);
    scroller.scrollLeft = Math.max(0, anchor.scaleX * zoom - anchor.x);
  }, [zoom, layout]);

  /** "page width" / "whole page" / a number (percent): the answer of view.zoom and the status bar. */
  const zoomTo = useCallback((spec) => {
    if (spec === 'pageWidth' || spec === 'width') setZoom(fitZoom('width'), { mode: 'width' });
    else if (spec === 'onePage' || spec === 'page' || spec === 'multiplePages') setZoom(fitZoom('page'), { mode: 'page' });
    else if (Number.isFinite(Number(spec))) setZoom((Number(spec) / 100) * PT);
  }, [fitZoom, setZoom]);

  useEffect(() => {
    const scroller = scrollRef.current;
    const observer = new ResizeObserver(() => {
      setDpr(window.devicePixelRatio || 1);
      setNarrow(scroller.clientWidth < 640);
      const mode = live.current.zoomState.mode;
      if (mode === 'width' || mode === 'page') setZoom(fitZoom(mode), { mode });
      updateRange();
    });
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [updateRange, fitZoom, setZoom]);

  // Ctrl+wheel and the trackpad pinch (which arrives as Ctrl+wheel) zoom around the pointer.
  useEffect(() => {
    const scroller = scrollRef.current;
    const onWheel = (event) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const rect = scroller.getBoundingClientRect();
      setZoom(live.current.zoom * Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.0022)), { cx: event.clientX - rect.left, cy: event.clientY - rect.top });
    };
    scroller.addEventListener('wheel', onWheel, { passive: false });
    return () => scroller.removeEventListener('wheel', onWheel);
  }, [setZoom]);

  // Theme: the engine paints a dark page when the site is dark (unless the paper was set by hand).
  useEffect(() => {
    const observer = new MutationObserver(() => setSiteDark(siteIsDark()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  const choosePaper = useCallback((value) => {
    setPaper(value);
    try { localStorage.setItem(PAPER_KEY, value); } catch { /* private mode */ }
  }, []);

  // Start at 100%, or the page width on a narrow screen.
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    const isNarrow = scroller.clientWidth < 640;
    setNarrow(isNarrow);
    const maxW = Math.max(...initialInfo.pages.map((p) => p.w));
    const fit = (scroller.clientWidth - 2 * (isNarrow ? 8 : 24)) / maxW;
    if (isNarrow) setZoomState({ mode: 'width', zoom: clampZoom(fit) });
    else if (fit < PT) setZoomState({ mode: 'width', zoom: clampZoom(fit) });
    inputRef.current?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => store.clear(), [store]);

  // ── caret, state, reveal ─────────────────────────────────────────────────────────────
  const reveal = useCallback((caret) => {
    const scroller = scrollRef.current;
    if (!scroller || !caret?.caret) return;
    const s = live.current;
    const top = s.layout.offsets[caret.caret.page] + caret.caret.top * s.zoom;
    const bottom = top + caret.caret.height * s.zoom;
    if (top < scroller.scrollTop + 8) scroller.scrollTop = Math.max(0, top - 48);
    else if (bottom > scroller.scrollTop + scroller.clientHeight - 8) scroller.scrollTop = bottom - scroller.clientHeight + 48;
    const left = caret.caret.x * s.zoom + (scroller.scrollWidth - s.layout.maxW * s.zoom) / 2;
    if (scroller.scrollWidth > scroller.clientWidth) {
      if (left < scroller.scrollLeft + 16) scroller.scrollLeft = Math.max(0, left - 48);
      else if (left > scroller.scrollLeft + scroller.clientWidth - 16) scroller.scrollLeft = left - scroller.clientWidth + 48;
    }
  }, []);

  // The on-screen keyboard shrinks the visual viewport: keep the caret in sight.
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return undefined;
    const onResize = () => setTimeout(() => reveal(live.current.caretState), 60);
    viewport.addEventListener('resize', onResize);
    return () => viewport.removeEventListener('resize', onResize);
  }, [reveal]);

  /** Formatting, paragraph and view state for the ribbon (a pause after the last change, so typing is not slowed). */
  const refreshState = useCallback((delay = 70) => {
    clearTimeout(stateTimer.current);
    stateTimer.current = setTimeout(async () => {
      try {
        const selection = await client.run('document.selection', {});
        const format = selection.format || {};
        setLang(format.lang || '');
        let para = null;
        try { para = (await client.run('document.paragraph', { path: selection.focus.path, story: selection.focus.story })).resolved; } catch { /* e.g. inside a header */ }
        const view = await client.run('view.state', {});
        const inTable = selection.focus.story === 'body' && selection.focus.path.length > 1;
        onFormat?.({
          ...format,
          align: para?.align, lineSpacing: para?.lineSpacing?.value, numbering: para?.numbering, outlineLevel: para?.outlineLevel,
          view: view.mode, ruler: view.ruler, gridlines: view.gridlines, navigationPane: live.current.paneOpen === 'navigation',
          marks: view.marks, trackChanges: live.current.tracking, inTable, hasSelection: Boolean(selection.text),
          zoom: Math.round((live.current.zoom / PT) * 100),
        });
      } catch (error) { if (error.recovered) onError?.(error); }
    }, delay);
  }, [client, onFormat, onError]);
  live.current.paneOpen = pane;
  useEffect(() => { refreshState(0); }, [pane, refreshState]);

  // The engine keeps flags for the panes (view.state.navPane / commentsPane): follow what is shown.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const v = await client.run('view.state', {});
        if (!alive) return;
        if (Boolean(v.navPane) !== (pane === 'navigation')) await client.run('view.navigationPane', { value: pane === 'navigation' });
        if (Boolean(v.commentsPane) !== (pane === 'comments')) await client.run('view.commentsPane', { value: pane === 'comments' });
      } catch { /* the pane works without the flag */ }
    })();
    return () => { alive = false; };
  }, [pane, client]);

  // A zoom set by hand (wheel, slider, pinch) is told to the engine, so view.state.zoom stays true.
  useEffect(() => {
    const percent = Math.round((zoom / PT) * 100) / 100;
    if (Math.abs(percent - engineZoom.current) < 0.005) return undefined;
    const timer = setTimeout(() => {
      engineZoom.current = percent;
      client.run('view.zoom', { value: Math.round(percent * 100) }).catch(() => {});
    }, 350);
    return () => clearTimeout(timer);
  }, [zoom, client]);

  const applyCaret = useCallback((caret, { scroll = false } = {}) => {
    setCaretState(caret);
    if (scroll) reveal(caret);
  }, [reveal]);

  /** Word count for the status bar, a second after the last edit. */
  const scheduleWords = useCallback(() => {
    clearTimeout(wordsTimer.current);
    wordsTimer.current = setTimeout(async () => {
      // Only with nothing selected: with a selection the engine counts just that.
      if (live.current.caretState?.selection?.length) return;
      try { const c = await client.run('review.wordCount', {}); setStats({ words: c.words, characters: c.characters }); } catch { /* not available */ }
    }, 900);
  }, [client]);

  // ── running commands ─────────────────────────────────────────────────────────────────
  /** Runs an engine command; refreshes caret (and, unless it only moves the caret, the pages) afterwards. */
  const exec = useCallback(async (id, params = {}, { scroll = false, ime: asIme = false } = {}) => {
    try {
      const nav = isNavigation(id);
      const s = live.current;
      const banded = !nav && BANDED.test(id) && !asIme;
      let band;
      if (banded) {
        const prev = boundsOf(s.caretState);
        const tile = prev && s.info.pages[prev.page] && store.get(prev.page, scaleFor(s.info.pages[prev.page], s.zoom, s.dpr), s.dark);
        if (tile && tile.rev === s.info.rev) band = { scale: tile.scale, dark: s.dark, prev };
      }
      const call = asIme ? client.runIme.bind(client) : client.run.bind(client);
      const out = await call(id, params, { after: nav ? ['caret'] : ['caret', 'info'], band });
      if (out.info) {
        const before = live.current.info;
        if (band) {
          const tile = out.band && store.get(out.band.page, band.scale, band.dark);
          if (tile && !out.layoutChanged && tile.rev === before.rev && out.info.pages.length === before.pages.length) {
            store.paintBand(tile, out.band.bitmap, out.band.py, out.info.rev);
            store.carry(out.info.rev);
            quietUntil.current = Date.now() + QUIET_MS;
          } else {
            store.invalidate();
          }
          out.band?.bitmap?.close?.();
        } else if (!nav) {
          store.invalidate();
        }
        if (out.info.rev !== before.rev) { live.current.info = out.info; setInfo(out.info); }
        else if (!band) { setVersion((v) => v + 1); }
      }
      applyCaret(out.caret, { scroll });
      refreshState();
      if (!nav) scheduleWords();
      onActivity?.();
      schedulePump();
      return out.result;
    } catch (error) {
      onError?.(error);
      return undefined;
    }
  }, [client, store, applyCaret, refreshState, scheduleWords, onActivity, onError, schedulePump]);

  const pointer = useCallback(async (page, x, y, kind, extend, scroll = false) => {
    try {
      const caret = await client.pointer(page, x, y, kind, extend);
      applyCaret(caret, { scroll });
      refreshState();
      onActivity?.();
      if (kind !== 'drag') probeObject(page, x, y);
    } catch (error) {
      onError?.(error);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, applyCaret, refreshState, onActivity, onError]);

  /** After a click: is there a picture or shape under the point? Then it gets the frame with handles. */
  const probeObject = useCallback(async (page, x, y) => {
    try {
      const hit = await client.hitInfo(page, x, y);
      setObjectBox(hit?.object ? { page, ...hit.object } : null);
    } catch { setObjectBox(null); }
  }, [client]);

  // Initial caret and formatting.
  useEffect(() => {
    client.caret().then((caret) => { applyCaret(caret); refreshState(0); scheduleWords(); }).catch(onError);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Live lists for the ribbon: the fonts the engine has (and the ones the document names) and the paragraph styles.
  const loadOptions = useCallback(async () => {
    try {
      const [fonts, styles, missing] = await Promise.all([client.run('font.list', { all: true }), client.run('styles.list', {}), client.run('font.missing', {})]);
      const used = (missing.missing || []).map((m) => m.font);
      const base = ['Calibri', 'Cambria', 'Arial', 'Times New Roman', 'Courier New', 'Georgia', 'Verdana'];
      const names = [...new Set([...used, ...(fonts.families || []).filter((f) => !/ (Medium|SemiBold|Semibold)$/.test(f)), ...base])].sort((a, b) => a.localeCompare(b));
      const paragraph = (styles || []).filter((x) => x.kind === 'paragraph');
      const quick = paragraph.filter((x) => x.quick).map((x) => x.name);
      const rest = paragraph.filter((x) => !x.quick).map((x) => x.name);
      onOptions?.({ 'format.font': names, 'para.style': [...new Set([...quick, ...rest])] });
    } catch { /* the curated lists stay */ }
  }, [client, onOptions]);
  useEffect(() => { loadOptions(); }, [loadOptions, info.pages.length]);

  // ── fonts ────────────────────────────────────────────────────────────────────────────
  const fontNote = useWordFonts({ client, info, onError, onLoaded: async () => {
    // The engine forgets the faces it chose for missing families when fonts are added; lay out again in place.
    const next = await client.relayout();
    loadOptions();
    store.invalidate();
    live.current.info = next;
    setInfo({ ...next });
    applyCaret(await client.caret());
    schedulePump();
  } });

  // ── commands that belong to the view, not the engine ────────────────────────────────
  const openPane = useCallback((name, options = {}) => {
    setPane(name);
    setPaneOptions({ ...options, nonce: Date.now() });
  }, []);

  const doCopy = useCallback(async (cut) => {
    try {
      const copied = cut ? await exec('edit.cut', {}, { scroll: true }) : await client.run('edit.copy', {});
      const text = typeof copied === 'string' ? copied : copied?.text || '';
      const html = typeof copied === 'object' ? copied?.html || '' : '';
      if (text || html) await writeClipboard({ text, html });
    } catch (error) { onError?.(error); }
  }, [client, exec, onError]);

  const doPaste = useCallback(async (params = {}) => {
    if (params.text || params.html || params.rtf) return exec('edit.paste', params, { scroll: true });
    const data = await readClipboard();
    if (data.image) return exec('insert.picture', { data: data.image }, { scroll: true });
    if (data.text || data.html) return exec('edit.paste', { text: data.text, html: data.html }, { scroll: true });
    // Nothing readable on the system clipboard (no permission): the engine's own clipboard (its last copy or cut).
    const rev = live.current.info.rev;
    const result = await exec('edit.paste', {}, { scroll: true });
    if (live.current.info.rev === rev) {
      onNotice?.({ tone: 'info', text: data.denied
        ? 'The browser did not allow reading the clipboard. Paste with Ctrl+V (⌘V) instead.'
        : 'The clipboard is empty: copy something first.' });
    }
    return result;
  }, [exec, onNotice]);

  /** Every command of the ribbon, the palette, the shortcuts and the menus comes through here. */
  const command = useCallback(async (id, params = {}) => {
    switch (id) {
      case 'view.zoom': case 'view.zoom100': case 'view.zoomIn': case 'view.zoomOut': case 'view.pageWidth': case 'view.onePage': case 'view.multiplePages': {
        if (id === 'view.zoom' && params.value == null) break;
        const zoomBefore = live.current.zoom;
        await client.run(id, params); // the engine keeps the zoom state (view.state.zoom); the page follows it
        const v = await client.run('view.state', {});
        engineZoom.current = v.zoom;
        if (/width/i.test(v.fit || '') ) zoomTo('pageWidth');
        else if (/page/i.test(v.fit || '')) zoomTo('onePage');
        else setZoom(v.zoom * PT);
        if (Math.abs(live.current.zoom - zoomBefore) < 1e-3 && id === 'view.zoom100') onNotice?.({ tone: 'info', text: 'The zoom is already 100 %.' });
        return undefined;
      }
      case 'view.focus': {
        await client.run(id, params);
        const v = await client.run('view.state', {});
        onFocusMode?.(Boolean(v.focusMode));
        return undefined;
      }
      case 'para.normal': case 'para.heading1': case 'para.heading2': case 'para.heading3': {
        // The ribbon's style buttons work in documents that do not define the style yet (the engine adds the built-in one).
        const name = id === 'para.normal' ? 'Normal' : `Heading ${id.slice(-1)}`;
        return exec('para.style', { style: name }, { scroll: true });
      }
      case 'view.darkMode': choosePaper(live.current.dark ? 'light' : 'dark'); return undefined;
      case 'view.interfaceTheme': {
        const root = document.documentElement;
        const now = root.getAttribute('data-theme') !== 'light' ? 'dark' : 'light';
        const next = params.value === 'light' || params.value === 'dark' ? params.value : params.value === 'system'
          ? (window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : (now === 'dark' ? 'light' : 'dark');
        root.setAttribute('data-theme', next);
        try { localStorage.setItem('fw:theme', JSON.stringify(next)); } catch { /* private mode */ }
        return undefined;
      }
      case 'view.navigationPane': setPane((p) => (params.value === true ? 'navigation' : params.value === false || p === 'navigation' ? null : 'navigation')); return undefined;
      case 'review.comments': case 'review.changes': {
        const list = await client.run(id, params);
        setPane('comments'); setPaneOptions({ nonce: Date.now() });
        return list;
      }
      case 'view.commentsPane': setPane((p) => (id === 'view.commentsPane' && (params.value === false || (params.value == null && p === 'comments')) ? null : 'comments')); setPaneOptions({ nonce: Date.now() }); return undefined;
      case 'file.print': {
        setPrinting(true);
        live.current.printing = true;
        schedulePump();
        const until = Date.now() + 15000;
        const s0 = live.current;
        while (Date.now() < until) {
          await new Promise((r) => setTimeout(r, 120));
          const s2 = live.current;
          if (s2.info.pages.every((p, i) => { const t = store.get(i, scaleFor(p, s2.zoom, s2.dpr), s2.dark); return t && t.rev === s2.info.rev; })) break;
        }
        void s0;
        window.print();
        setPrinting(false);
        return undefined;
      }
      case 'edit.find': if (params.text == null) { openPane('find', { replace: false }); return undefined; } break;
      case 'edit.findReplace': openPane('find', { replace: params.tab !== 'find' }); return undefined;
      case 'edit.replace': if (params.text == null) { openPane('find', { replace: true }); return undefined; } break;
      case 'edit.copy': await doCopy(false); return undefined;
      case 'edit.cut': await doCopy(true); return undefined;
      case 'edit.paste': return doPaste(params);
      case 'insert.picture': if (!params.data && !params.path) {
        const picked = await pickPicture();
        if (!picked) return undefined;
        return exec(id, { data: picked.data, alt: picked.name, width: Math.min(picked.width || 360, 360) }, { scroll: true });
      } break;
      default:
    }
    // Every command must show something (Rückmeldung 2026-11-06: buttons that silently did nothing). Compare what the user
    // can see before and after: the document, the selection, the view flags (marks, markup, layout mode), the engine's
    // UI requests (dialogs, panes); a view change redraws the pages, a result with content is shown, and a command
    // that changed nothing says so.
    const seen = { ui: 0 };
    const off = client.subscribe?.((m) => { if (m.event === 'ui') seen.ui += m.requests.length; });
    // The view is read and the command sent in the same tick: the worker answers in order, so a key typed right after
    // (Enter, then the next word) cannot overtake the command.
    const viewBeforeRead = client.run('view.state', {}).then((v) => JSON.stringify(v), () => null);
    const before = { rev: live.current.info.rev, sel: JSON.stringify(live.current.caretState?.selection ?? null), caret: JSON.stringify(live.current.caretState?.caret ?? null) };
    const [viewBefore, result] = await Promise.all([viewBeforeRead, exec(id, params, { scroll: true })]);
    off?.();
    if (id === 'review.trackChanges' && result && typeof result.value === 'boolean') { live.current.tracking = result.value; refreshState(0); }
    let viewChanged = false;
    if (viewBefore !== null) {
      try {
        const viewAfter = await client.run('view.state', {});
        viewChanged = JSON.stringify(viewAfter) !== viewBefore;
        if (viewChanged) {
          // Marks, markup, layout mode, dark page …: the pages look different although the text did not change.
          const next = await client.info();
          store.invalidate();
          live.current.info = next;
          setInfo({ ...next });
          setVersion((v) => v + 1);
          schedulePump();
        }
      } catch { /* the command itself worked */ }
    }
    // A picture or shape the command left selected (Insert › Picture/Shape/Text box) gets its frame with handles at once.
    try {
      const object = typeof client.selectedObject === 'function' ? await client.selectedObject() : null;
      if (object) setObjectBox(object); else if (live.current.objectBox) setObjectBox(null);
    } catch { /* the frame follows the next click */ }
    const said = describeResult(id, result);
    if (said) onNotice?.({ tone: 'info', text: said });
    const after = { rev: live.current.info.rev, sel: JSON.stringify(live.current.caretState?.selection ?? null), caret: JSON.stringify(live.current.caretState?.caret ?? null) };
    if (result !== undefined && !said && !viewChanged && !seen.ui && after.rev === before.rev && after.sel === before.sel && after.caret === before.caret) {
      const label = metadata?.commands?.find?.((c) => c.id === id)?.label || id;
      onNotice?.({ tone: 'info', text: `${label}: nothing to change here.` });
    }
    return result;
  }, [zoomTo, setZoom, choosePaper, openPane, doCopy, doPaste, exec, refreshState, onFocusMode, client, store, schedulePump, onNotice, metadata]);

  const uiGuard = useRef({ key: '', at: 0 });
  // The engine's requests to its front end (Session::push_ui_request): dialogs, panes, scrolling. WordCraft's own
  // front end opens a dialog for each; this one maps them (web-support.js DIALOGS) – never silently drops them.
  useEffect(() => client.subscribe?.((m) => {
    if (m.event !== 'ui') return;
    for (const request of m.requests) {
      if (request.scrollTo === 'caret') { applyCaret(live.current.caretState, { scroll: true }); continue; }
      if (request.close || request.focus) continue;
      if (request.toggle === 'interfaceTheme') { void command('view.interfaceTheme', {}); continue; }
      const name = request.open || request.toggle;
      const how = DIALOGS[name];
      // A request the same command raises again (Insert › Chart asking for its dialog once more) is not followed twice.
      const key = `${name}`; const now = Date.now();
      if (uiGuard.current.key === key && now - uiGuard.current.at < 1500) continue;
      uiGuard.current = { key, at: now };
      if (!how) { onNotice?.({ tone: 'info', text: `“${name}” is not available in the web version yet.` }); continue; }
      if (how.reason) onNotice?.({ tone: 'info', text: `${how.reason}.` });
      else if (how.pane) openPane(how.pane, { replace: false });
      else if (how.run) void command(how.run[0], how.run[1]);
      else onShellRequest?.(how);
    }
  }), [client, command, openPane, applyCaret, onNotice, onShellRequest]);

  useEffect(() => {
    if (!controllerRef) return undefined;
    controllerRef.current = {
      run: command,
      focus: () => inputRef.current?.focus({ preventScroll: true }),
      zoomIn: () => setZoom(live.current.zoom * 1.25),
      zoomOut: () => setZoom(live.current.zoom / 1.25),
      zoomTo,
      openPane,
      get zoom() { return live.current.zoom; },
    };
    return () => { controllerRef.current = null; };
  }, [controllerRef, command, setZoom, zoomTo, openPane]);

  // ── pointer ──────────────────────────────────────────────────────────────────────────
  const pointOf = (clientX, clientY) => {
    const { offsets } = live.current.layout;
    const rect = sheetRef.current.getBoundingClientRect();
    const z = live.current.zoom;
    const y = clientY - rect.top;
    const page = pageAtOffset(offsets, y);
    const size = live.current.info.pages[page];
    const left = (rect.width - size.w * z) / 2;
    return { page, x: (clientX - rect.left - left) / z, y: (y - offsets[page]) / z };
  };

  const focusInput = () => inputRef.current?.focus({ preventScroll: true });

  const onPointerDown = (event) => {
    if (event.pointerType === 'touch') {
      pinch.current.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pinch.current.pointers.size === 2) {
        const [a, b] = [...pinch.current.pointers.values()];
        pinch.current.start = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom: live.current.zoom };
        drag.current = null;
        return;
      }
      drag.current = { touch: true, x: event.clientX, y: event.clientY, moved: false };
      return;
    }
    if (event.button === 2) return;
    if (event.button !== 0) return;
    event.preventDefault();
    setMenu(null);
    focusInput();
    const now = event.timeStamp;
    const c = clicks.current;
    c.n = now - c.t < 450 && Math.abs(event.clientX - c.x) < 5 && Math.abs(event.clientY - c.y) < 5 ? Math.min(3, c.n + 1) : 1;
    Object.assign(c, { t: now, x: event.clientX, y: event.clientY });
    const p = pointOf(event.clientX, event.clientY);
    const kind = c.n === 3 ? 'triple' : c.n === 2 ? 'double' : 'down';
    drag.current = { pointerId: event.pointerId, busy: false, latest: null, client: { x: event.clientX, y: event.clientY }, scrolling: false };
    sheetRef.current.setPointerCapture?.(event.pointerId);
    if (c.n === 2) {
      const header = headerZoneAt(p);
      if (header) { command(header.id, header.params); return; }
    }
    pointer(p.page, p.x, p.y, kind, event.shiftKey);
  };

  /** Double click in the header or footer zone of a page opens it for editing. */
  const headerZoneAt = (p) => {
    const size = live.current.info.pages[p.page];
    if (p.y < 46) return { id: 'insert.editHeader', params: { page: p.page } };
    if (p.y > size.h - 46) return { id: 'insert.editFooter', params: { page: p.page } };
    return null;
  };

  const sendDrag = async () => {
    const d = drag.current;
    if (!d || d.busy || !d.latest) return;
    const p = d.latest;
    d.latest = null;
    d.busy = true;
    await pointer(p.page, p.x, p.y, 'drag', true, false);
    d.busy = false;
    if (drag.current === d) sendDrag();
  };

  // While the pointer is held near or beyond the top/bottom edge of the scroller the page scrolls and the drag goes on.
  const autoscroll = useCallback(() => {
    const d = drag.current;
    const scroller = scrollRef.current;
    if (!d || d.touch || !scroller || d.scrolling) return;
    const step = () => {
      const current = drag.current;
      if (current !== d) { d.scrolling = false; return; }
      const rect = scroller.getBoundingClientRect();
      const y = d.client.y;
      const edge = 36;
      let speed = 0;
      if (y < rect.top + edge) speed = -Math.min(40, (rect.top + edge - y) / 3 + 2);
      else if (y > rect.bottom - edge) speed = Math.min(40, (y - (rect.bottom - edge)) / 3 + 2);
      if (speed) {
        const before = scroller.scrollTop;
        scroller.scrollTop += speed;
        if (scroller.scrollTop !== before) {
          d.latest = pointOf(d.client.x, Math.min(rect.bottom - 1, Math.max(rect.top + 1, y)));
          sendDrag();
        }
        requestAnimationFrame(step);
      } else {
        d.scrolling = false;
      }
    };
    d.scrolling = true;
    requestAnimationFrame(step);
  }, []);

  const onPointerMove = (event) => {
    if (event.pointerType === 'touch') {
      const known = pinch.current.pointers.get(event.pointerId);
      if (known) { known.x = event.clientX; known.y = event.clientY; }
      const start = pinch.current.start;
      if (start && pinch.current.pointers.size >= 2) {
        const [a, b] = [...pinch.current.pointers.values()];
        const rect = scrollRef.current.getBoundingClientRect();
        setZoom(start.zoom * Math.hypot(a.x - b.x, a.y - b.y) / start.dist, { cx: (a.x + b.x) / 2 - rect.left, cy: (a.y + b.y) / 2 - rect.top });
        return;
      }
    }
    const d = drag.current;
    if (!d) { if (event.pointerType === 'mouse') hoverAt(event); return; }
    if (d.touch) { if (Math.hypot(event.clientX - d.x, event.clientY - d.y) > 8) d.moved = true; return; }
    if (!(event.buttons & 1) || d.pointerId !== event.pointerId) return;
    d.client = { x: event.clientX, y: event.clientY };
    d.latest = pointOf(event.clientX, event.clientY);
    sendDrag();
    autoscroll();
  };

  const onPointerUp = (event) => {
    if (event.pointerType === 'touch') {
      pinch.current.pointers.delete(event.pointerId);
      if (pinch.current.pointers.size < 2) pinch.current.start = null;
    }
    const d = drag.current;
    drag.current = null;
    if (d?.touch && !d.moved && event.type === 'pointerup' && !pinch.current.start) {
      focusInput();
      const p = pointOf(event.clientX, event.clientY);
      pointer(p.page, p.x, p.y, 'down', false);
    }
  };

  /** The mouse cursor over the page: text, link hand, object move, header zone. One question at a time. */
  const hoverAt = (event) => {
    const h = hover.current;
    h.latest = { x: event.clientX, y: event.clientY };
    if (h.busy || performance.now() - h.last < 70) return;
    h.busy = true;
    h.last = performance.now();
    const ask = async () => {
      const at = h.latest;
      h.latest = null;
      try {
        const p = pointOf(at.x, at.y);
        const hit = await client.hitInfo(p.page, p.x, p.y);
        const size = live.current.info.pages[p.page];
        const zone = p.y < 46 || p.y > size.h - 46;
        setCursor(hit?.object ? 'move' : hit?.link ? 'pointer' : zone || hit?.headerFooter ? 'default' : 'text');
      } catch { /* the worker is busy or restarting */ }
      h.busy = false;
    };
    ask();
  };

  const onContextMenu = async (event) => {
    event.preventDefault();
    focusInput();
    const { clientX: x, clientY: y } = event;
    const p = pointOf(x, y);
    // A right click inside the selection keeps it; elsewhere it puts the caret there first.
    const rects = live.current.caretState?.selection || [];
    const inside = rects.some((r) => r.page === p.page && p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h);
    if (!inside) await pointer(p.page, p.x, p.y, 'down', false);
    let state = null;
    try { state = await client.run('document.selection', {}); } catch { /* the menu works without it */ }
    setMenu({ x, y, items: contextItems({ state, command, hasObject: Boolean(objectBox), page: p.page }) });
  };

  // ── keyboard ─────────────────────────────────────────────────────────────────────────
  const onKeyDown = (event) => {
    if (event.nativeEvent?.isComposing || event.key === 'Process') return;
    const mod = isMac() ? event.metaKey : event.ctrlKey;
    if (mod && !event.altKey && !event.shiftKey && (event.key === 'c' || event.key === 'x')) {
      event.preventDefault();
      doCopy(event.key === 'x');
      return;
    }
    if (mod && !event.altKey && (event.key === '-' || event.key === '_')) { event.preventDefault(); command('view.zoomOut'); return; }
    if (mod && !event.altKey && (event.key === '=' || event.key === '+')) { event.preventDefault(); command('view.zoomIn'); return; }
    if (mod && !event.altKey && event.key === '0') { event.preventDefault(); command('view.zoom100'); return; }
    const nav = commandForKey(event, { mac: isMac() });
    if (nav) {
      event.preventDefault();
      typingCommand(nav.id, nav.params);
      return;
    }
    // Every other shortcut of the engine's metadata (Ctrl+Alt+1, Ctrl+L, F7 …); Ctrl+K is the palette (useOfficeShortcuts).
    const match = keymap && matchShortcut(keymap, event);
    if (match) {
      event.preventDefault();
      typingCommand(match.id, match.params);
    }
  };
  // Keys that edit or move (Enter, Tab, arrows, Backspace …) go to the engine at once and in the order typed, with no
  // "nothing to change" notice (an arrow at the end of the text is not news); other shortcuts take the full path.
  const typingCommand = (id, params) => (/^(text|caret|select)\./.test(id) ? exec(id, params, { scroll: true }) : command(id, params));

  const insertTyped = (text) => { if (text) exec('text.insert', { text }, { scroll: true }); };

  const onInput = (event) => {
    if (composing.current || event.nativeEvent?.isComposing) return;
    const text = event.target.value;
    event.target.value = '';
    if (justEnded.current) return; // Safari fires input after compositionend with the text we already took
    insertTyped(text);
  };

  // IME, live: the engine shows the composition as real text; every update replaces the previous one (select.range over
  // what was inserted, then text.insert), all as IME-origin commands (runIme). Calls run in order on one queue.
  const imeStep = (task) => {
    const state = ime.current;
    state.queue = state.queue.then(task).catch((error) => onError?.(error));
    return state.queue;
  };
  const focusOf = async () => (await client.run('document.selection', {})).focus;
  const imeSet = async (text) => {
    const state = ime.current;
    if (state.start == null) {
      const sel = await client.run('document.selection', {});
      if (sel.text) await exec('text.delete', {}, { ime: true });
      state.start = (await client.run('document.selection', {})).focus;
      state.text = '';
    }
    if (state.text) {
      await client.runIme('select.range', { anchor: state.start, focus: await focusOf() });
      if (!text) { await exec('text.backspace', {}, { ime: true, scroll: true }); state.text = ''; return; }
    }
    if (text) await exec('text.insert', { text }, { ime: true, scroll: true });
    state.text = text;
  };
  const onCompositionStart = () => {
    composing.current = true;
    ime.current.start = null;
    ime.current.text = '';
  };
  const onCompositionUpdate = (event) => {
    const text = event.data ?? '';
    imeStep(() => imeSet(text));
  };
  const onCompositionEnd = (event) => {
    composing.current = false;
    const text = event.data ?? event.target.value ?? '';
    event.target.value = '';
    justEnded.current = true;
    setTimeout(() => { justEnded.current = false; }, 0);
    imeStep(async () => {
      if (ime.current.text !== text) await imeSet(text);
      ime.current.start = null;
      ime.current.text = '';
      setPreedit(null);
    });
  };

  const onPaste = (event) => {
    event.preventDefault();
    const files = [...(event.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (files.length) {
      const reader = new FileReader();
      reader.onload = () => exec('insert.picture', { data: String(reader.result).split(',')[1], alt: files[0].name }, { scroll: true });
      reader.readAsDataURL(files[0]);
      return;
    }
    const text = event.clipboardData?.getData('text/plain') || '';
    const html = event.clipboardData?.getData('text/html') || '';
    if (text || html) exec('edit.paste', { text, html }, { scroll: true });
  };

  // The underline of the composition: from where it started to the caret, on the caret's line.
  const caret = caretState?.caret;
  useEffect(() => {
    if (!composing.current || !caret) { setPreedit(null); return; }
    const text = ime.current.text;
    if (!text) { setPreedit(null); return; }
    const width = Math.max(4, text.length * (caret.height * 0.5));
    setPreedit({ page: caret.page, x: Math.max(0, caret.x - width), top: caret.top, width, height: caret.height });
  }, [caret]);

  // ── the pane (navigation, find, comments) ───────────────────────────────────────────
  const jumpTo = useCallback(async (pos) => {
    await exec('caret.set', { pos }, { scroll: true });
    focusInput();
  }, [exec]);

  const pages = info.pages;
  const selectionRects = caretState?.selection || [];
  const painted = (i) => store.best(i);
  const exactTile = (i) => store.get(i, scaleFor(pages[i], zoom, dpr), dark) || painted(i);

  return <div className="oo-office-word" data-printing={printing ? 'true' : undefined} data-paper={dark ? 'dark' : 'light'} data-zoom-mode={zoomState.mode}>
    <div className="oo-office-body">
      <div className="oo-office-scroll" ref={scrollRef} onScroll={updateRange} data-testid="office-scroll">
        <div className="oo-office-sheet" ref={sheetRef} style={{ width: layout.maxW * zoom + 2 * padX, height: layout.total, cursor }}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
          onContextMenu={onContextMenu} data-testid="office-sheet">
          {pages.map((page, i) => {
            const width = page.w * zoom;
            const height = page.h * zoom;
            const visible = printing || (i >= range[0] - OVERSCAN && i <= range[1] + OVERSCAN);
            return <div key={i} className="oo-office-page" data-page={i} style={{ top: layout.offsets[i], width, height, marginLeft: -width / 2, '--oo-page-w': `${page.w}pt`, '--oo-page-h': `${page.h}pt` }}>
              {visible && <PageCanvas tile={exactTile(i)} />}
              {selectionRects.filter((r) => r.page === i).map((r, n) => (
                <div key={n} className="oo-office-selection" style={{ left: r.x * zoom, top: r.y * zoom, width: r.w * zoom, height: r.h * zoom }} />
              ))}
              {preedit?.page === i && <div className="oo-office-preedit" style={{ left: preedit.x * zoom, top: (preedit.top + preedit.height) * zoom - 2, width: preedit.width * zoom }} />}
              {caret?.page === i && selectionRects.length === 0 && (
                <div key={`${caret.x}:${caret.top}`} className="oo-office-caret" data-office-caret
                  style={{ left: caret.x * zoom, top: caret.top * zoom, height: caret.height * zoom }} />
              )}
              {objectBox?.page === i && <ObjectFrame box={objectBox} zoom={zoom} client={client} command={command} onBox={setObjectBox} pointOf={pointOf} />}
            </div>;
          })}
        </div>
        <Input ref={inputRef} className="oo-office-textfield" label="Document text" autoCapitalize="off" autoCorrect="off" spellCheck={false}
          onKeyDown={onKeyDown} onInput={onInput} onPaste={onPaste}
          onCompositionStart={onCompositionStart} onCompositionUpdate={onCompositionUpdate} onCompositionEnd={onCompositionEnd} />
      </div>
      {pane && <WordPanes pane={pane} options={paneOptions} client={client} command={command} jumpTo={jumpTo} info={info} caretState={caretState}
        onClose={() => { setPane(null); focusInput(); }} onSwitch={setPane} onError={onError} metadata={metadata} />}
    </div>
    <WordStatusBar page={Math.min(currentPage + 1, pages.length)} pages={pages.length} stats={stats} lang={lang} zoom={zoom / PT}
      zoomMode={zoomState.mode} onZoom={zoomTo} onZoomValue={(z) => setZoom(z * PT)} paper={paper} dark={dark} onPaper={choosePaper} fontNote={fontNote} narrow={narrow}
      onGoToPage={(n) => { const scroller = scrollRef.current; scroller.scrollTop = Math.max(0, layout.offsets[n - 1] - 12); }} />
    {menu && <Menu anchor={{ x: menu.x, y: menu.y }} label="Document menu" items={menu.items} onClose={() => { setMenu(null); focusInput(); }} />}
  </div>;
}
