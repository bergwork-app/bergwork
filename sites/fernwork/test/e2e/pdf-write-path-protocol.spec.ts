// Umbau U3b, phase 1 (docs/pdf/UMBAU-2026-11.md, "U3", Risiko): a protocol of the ways into writing. Shipped
// defaults, Writer exports, real mouse. The editor bundle is a copy with trace points (support/write-path-instrument.mjs,
// the source stays as it is): each press logs the object's state (selected, writing, line or frame, from the props of
// TextItem / TextEditObject), the element hit (elementFromPoint), which way into writing ran (each call of onStartEdit
// and setEditingText with its source line, each synthetic dblclick with the line that sent it) and whether a double
// click starts writing twice. A measurement, not a check: the protocol goes to protocol-*.json in the output folder and
// a summary into the annotations. It runs only when asked for (it builds its own bundle, about 20 s):
// FW_WRITE_PATH_PROTOCOL=1 npx playwright test pdf-write-path-protocol --project=chromium --workers=1
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { recordToasts, shippedDefaults } from './support/editor';
import {
  changedOthers, clickBar, deselect, describe, faceOf, find, mouseClick, mouseDblclick, mouseDrag, nativeObjects, note, openEveryday,
  pointOn, scaleOf, selectedText, settle, snap, surfaceBox, toScreen, unchangedIn, writeJson, type NativeObject,
} from './support/everyday';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off', serviceWorkers: 'block' });
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });
test.skip(!process.env.FW_WRITE_PATH_PROTOCOL, 'a measurement (Umbau U3b phase 1): set FW_WRITE_PATH_PROTOCOL=1');

const INSTR = path.resolve(process.env.FW_U3B_INSTR_DIR || 'test-results/u3b-instrumented-editor');

test.beforeAll(() => {
  if (!process.env.FW_WRITE_PATH_PROTOCOL) return;
  execFileSync(process.execPath, [path.resolve('test/e2e/support/write-path-instrument.mjs'), '--out', INSTR], { stdio: 'inherit' });
});

type Entry = Record<string, any>;

/** Serves the instrumented editor and installs the recorder before the page loads. */
async function openWithProtocol(page: Page, fixture: Parameters<typeof openEveryday>[1], options?: Parameters<typeof openEveryday>[2]) {
  await page.route('**/tools/vendor/pdf-tools/oo-pdf-tools.js*', route => route.fulfill({ path: path.join(INSTR, 'oo-pdf-tools.js'), contentType: 'text/javascript' }));
  await page.route('**/tools/vendor/pdf-tools/chunks/**', route => {
    const file = path.join(INSTR, 'chunks', new URL(route.request().url()).pathname.split('/chunks/')[1] || '');
    return existsSync(file) ? route.fulfill({ path: file, contentType: 'text/javascript' }) : route.continue();
  });
  await page.addInitScript(() => {
    const w = window as any;
    const P = w.__u3b = { log: [] as any[], seq: 0, cur: null as any, state: {} as Record<string, any> };
    const cls = (el: Element) => [...(el.classList || [])].filter(c => /^(oo-pdf-|is-)/.test(c)).slice(0, 6).join('.');
    const desc = (el: any) => {
      if (!el || el.nodeType !== 1) return el === window ? 'window' : el === document ? 'document' : null;
      const box = el.closest?.('[data-source-id]');
      const name = `${el.tagName.toLowerCase()}${cls(el) ? `.${cls(el)}` : ''}`;
      return box ? `${name}${box === el ? ' #' : ' in #'}${box.getAttribute('data-source-id')}` : name;
    };
    const objAt = (x: number, y: number) => {
      const box = document.elementsFromPoint(x, y).map(e => e.closest?.('.oo-pdf-textbox')).find(Boolean);
      if (!box) return null;
      const id = box.getAttribute('data-source-id') || '';
      return { id, cls: cls(box), ...(P.state[id] || {}) };
    };
    const editingIds = () => Object.entries(P.state).filter(([, s]) => s.editing).map(([id]) => id);
    const stamp = () => Math.round(performance.now());
    const push = (e: any) => P.log.push({ t: stamp(), during: P.cur ? `${P.cur.type}#${P.cur.seq}${P.cur.trusted ? '' : '*'}` : null, ...e });
    w.__u3bLog = push;
    w.__u3bState = (comp: string, id: string, s: any) => {
      const prev = P.state[id];
      P.state[id] = { comp, ...s };
      if (prev ? prev.editing !== s.editing : s.editing) push({ k: 'editing', id, comp, on: s.editing });
      if (prev && prev.selected !== s.selected) push({ k: 'selected', id, comp, on: s.selected });
    };
    w.__u3bDispatchLog = (site: string, ev: Event, target: any, when: string) => {
      if (!/^(dblclick|pointerdown|mousedown|click|fernwork:pdf-text-edit-start)$/.test(ev.type)) return;
      const detail = (ev as any).detail;
      push({ k: 'dispatch', when, site, type: ev.type, detail: detail && typeof detail === 'object' ? detail.sourceId : detail, target: desc(target) });
    };
    const onEvent = (ev: any) => {
      const seq = ++P.seq;
      P.cur = { type: ev.type, seq, trusted: ev.isTrusted };
      setTimeout(() => { if (P.cur?.seq === seq) P.cur = null; }, 0);
      const e: any = { k: 'ev', seq, type: ev.type, trusted: ev.isTrusted };
      if ('clientX' in ev) {
        Object.assign(e, { detail: ev.detail, x: Math.round(ev.clientX), y: Math.round(ev.clientY), target: desc(ev.target),
          hit: desc(document.elementFromPoint(ev.clientX, ev.clientY)), obj: objAt(ev.clientX, ev.clientY) });
      }
      if (ev.type === 'keydown') Object.assign(e, { key: [ev.ctrlKey && 'Ctrl', ev.shiftKey && 'Shift', ev.altKey && 'Alt', ev.key].filter(Boolean).join('+'), target: desc(ev.target) });
      if (ev.type === 'focusin' || ev.type === 'focusout') Object.assign(e, { target: desc(ev.target), related: desc(ev.relatedTarget) });
      Object.assign(e, { active: desc(document.activeElement), editing: editingIds() });
      P.log.push({ t: stamp(), ...e });
    };
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'dblclick', 'dragstart', 'drop', 'keydown', 'focusin', 'focusout']) window.addEventListener(type, onEvent, { capture: true });
  });
  await openEveryday(page, fixture, options);
  expect(await page.evaluate(() => typeof (globalThis as any).__u3bT), 'the instrumented editor is loaded').toBe('function');
  await takeLog(page);
}

const takeLog = (page: Page): Promise<Entry[]> => page.evaluate(() => { const P = (window as any).__u3b; const log = P.log; P.log = []; return log; });

/** One record per trusted press: the state at the press, then what ran until the next press. */
function presses(log: Entry[]) {
  const out: Entry[] = [];
  let cur: Entry | null = null;
  for (const e of log) {
    if (e.k === 'ev' && e.type === 'pointerdown' && e.trusted) {
      cur = { t: e.t, detail: e.detail, hit: e.hit, target: e.target, obj: e.obj, editingAtPress: e.editing, active: e.active,
        drag: null, nativeDrag: [], starts: [], opens: [], closes: [], synthetic: [], forwarded: [], editStartEvents: 0, editingChanges: [], blur: [], dblclick: 0 };
      out.push(cur);
      continue;
    }
    if (!cur) continue;
    if (e.k === 'ev' && e.type === 'mousedown' && e.trusted && cur.mousedownDetail === undefined) { cur.mousedownDetail = e.detail; continue; }
    const at = `+${e.t - cur.t}ms`;
    if (e.k === 'startDrag' && !cur.drag) cur.drag = { comp: e.comp, editing: e.editing, selected: e.selected, detail: e.detail, trusted: e.trusted };
    else if (e.k === 'call') {
      const [name] = e.site.split('@');
      const item = `${e.site}${e.arg === null ? '(null)' : ''} ${at} during ${e.during}`;
      if (e.arg === null) cur.closes.push(item);
      else if (name === 'setEditingText') cur.opens.push(item);
      else cur.starts.push(item);
    } else if (e.k === 'dispatch' && e.when === 'before') {
      if (e.type === 'fernwork:pdf-text-edit-start') cur.editStartEvents += 1;
      else if (e.type === 'dblclick') cur.synthetic.push(`dblclick from ${e.site} ${at} on ${e.target}`);
      else cur.forwarded.push(`${e.type} from ${e.site} ${at} on ${e.target}`);
    } else if (e.k === 'editing') cur.editingChanges.push(`${e.on ? 'on' : 'off'} ${e.comp} ${e.id} ${at}`);
    else if (e.k === 'ev' && e.type === 'dblclick' && e.trusted) cur.dblclick += 1;
    else if (e.k === 'ev' && (e.type === 'dragstart' || e.type === 'drop')) cur.nativeDrag.push(`${e.type} on ${e.target} ${at}`);
    else if (e.k === 'ev' && e.type === 'focusout' && /textarea|textbox/.test(e.target || '')) cur.blur.push(`${e.target} -> ${e.related} ${at}`);
  }
  return out;
}

/** Ways into writing per press, compact: the call sites of a start, and how many there were. */
const startsOf = (p: Entry) => p.starts.map((s: string) => s.split(' ')[0]);

const report = (name: string, value: unknown) => { writeJson(`protocol-${name}.json`, value); };

/** Click, double click, then drag inside the line (A5): did the drag move the object, what did it mark, and the protocol. */
async function a5Run(page: Page, name: string, fx = 0.3, { clickFirst = true } = {}) {
  const objects = await nativeObjects(page);
  const line = find(objects, name);
  const s = scaleOf(await surfaceBox(page));
  await takeLog(page);
  if (clickFirst) await mouseClick(page, await pointOn(page, line, 0.5), { wait: 700 });
  await mouseDblclick(page, await pointOn(page, line, 0.5), { wait: 900 });
  const width = line.bounds.right - line.bounds.left;
  const a = await toScreen(page, line.bounds.left + Math.max(3, width * fx), (line.bounds.top + line.bounds.bottom) / 2);
  await mouseDrag(page, a, { x: a.x + width * 0.3 * s, y: a.y + 3 }, { steps: 15, wait: 500 });
  const marked = await selectedText(page);
  const log = await takeLog(page);
  await deselect(page);
  const after = await nativeObjects(page);
  const moved = unchangedIn(after, line) ? null : describe(find(after, name));
  const others = changedOthers(objects, after, [line]);
  const ps = presses(log);
  const drag = ps[ps.length - 1];
  const dbl = ps.find(p => p.detail === 2);
  const run = {
    line: name, fx, moved, others, marked,
    dragPress: { hit: drag?.hit, obj: drag?.obj, startDrag: drag?.drag, blurBefore: ps.slice(0, -1).flatMap(p => p.blur) },
    dblclickStarts: dbl ? startsOf(dbl) : null, synthetic: ps.flatMap(p => p.synthetic), presses: ps,
  };
  if (moved || others.length) {
    await page.keyboard.press('Control+z');
    await settle(page);
  }
  return run;
}

const brief = (r: any) => ({ line: r.line, fx: r.fx, moved: !!r.moved, others: r.others.length, marked: r.marked.slice(0, 20),
  dragObjEditing: r.dragPress.obj?.editing ?? null, dragHit: r.dragPress.hit, startDrag: r.dragPress.startDrag,
  dblclickStarts: r.dblclickStarts, synthetic: r.synthetic.length });

test('P1 A5 on five lines of the report, at the line start and at 30 % (10 runs)', async ({ page }) => {
  await openWithProtocol(page, 'office-report', { viewport: { width: 1440, height: 900 } });
  const runs: any[] = [];
  for (const fx of [0.3, 0]) for (const name of ['Projektleitung', 'Zusammengestellt', 'Stand: 1. November', 'Anlage 3', 'Ergänzungen']) runs.push(await a5Run(page, name, fx));
  report('P1-a5-lines', runs);
  note('runs', runs.map(brief));
  note('summary', `${runs.filter(r => r.moved || r.others.length).length} of ${runs.length} moved, ${runs.filter(r => !r.marked.trim()).length} marked nothing, ` +
    `double start on ${runs.filter(r => (r.dblclickStarts?.length ?? 0) > 1).length} of ${runs.length} double clicks`);
});

test('P2 A5 on the header, the table cell and on other lines of the everyday letter', async ({ page }) => {
  await openWithProtocol(page, 'office-everyday');
  const runs: any[] = [];
  for (const name of ['MUSTERBAU GMBH', 'Gerüst an der Nordseite', 'Erledigt', 'Teilnehmer', 'Nächster Termin']) {
    for (const fx of [0.3, 0]) runs.push(await a5Run(page, name, fx));
  }
  report('P2-a5-header-cell', runs);
  note('runs', runs.map(brief));
  note('summary', `${runs.filter(r => r.moved || r.others.length).length} of ${runs.length} moved, ${runs.filter(r => !r.marked.trim()).length} marked nothing`);
});

test('P3 A5 on a frame (the line after U), after typing and Escape, and after Undo', async ({ page }) => {
  await openWithProtocol(page, 'office-report', { viewport: { width: 1440, height: 900 } });
  const runs: any[] = [];
  // A frame: Underline turns the source line into a rich frame.
  let line = find(await nativeObjects(page), 'Stand: 1. November');
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 700 });
  const underlined = await clickBar(page, 'Underline', { wait: 1500 });
  await deselect(page);
  for (let i = 0; i < 3; i += 1) runs.push({ case: 'frame after U', underlined, ...(await a5Run(page, 'Stand: 1. November', i === 1 ? 0 : 0.3)) });
  // After typing and Escape.
  for (let i = 0; i < 3; i += 1) {
    line = find(await nativeObjects(page), 'Projektleitung');
    await mouseDblclick(page, await pointOn(page, line, 0.5));
    await page.keyboard.press('End');
    await page.keyboard.type(' X');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(800);
    await settle(page);
    runs.push({ case: 'after typing and Escape', ...(await a5Run(page, 'Projektleitung', 0.3)) });
    await deselect(page);
  }
  // After Undo (of Underline).
  for (let i = 0; i < 3; i += 1) {
    line = find(await nativeObjects(page), 'Anlage 3');
    await mouseClick(page, await pointOn(page, line, 0.5), { wait: 700 });
    await clickBar(page, 'Underline', { wait: 1500 });
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(800);
    await settle(page);
    runs.push({ case: 'after Undo', ...(await a5Run(page, 'Anlage 3', 0.3)) });
  }
  report('P3-a5-frame-typed-undo', runs);
  note('runs', runs.map(r => ({ case: r.case, ...brief(r) })));
});

test('P4 A7: type into the header, click away, grab it again and drag', async ({ page }) => {
  await openWithProtocol(page, 'office-report');
  const runs: any[] = [];
  for (let i = 0; i < 3; i += 1) {
    const header = find(await nativeObjects(page), 'NORDLICHT PLANUNG GMBH');
    await takeLog(page);
    await mouseDblclick(page, await pointOn(page, header, 0.3));
    await page.keyboard.press('End');
    await page.keyboard.type(' X');
    await page.waitForTimeout(500);
    await mouseClick(page, await toScreen(page, 650, 400), { wait: 1200 });
    await settle(page);
    const typedLog = await takeLog(page);
    const typed = await nativeObjects(page);
    const now = find(typed, 'NORDLICHT PLANUNG GMBH');
    const grab = await pointOn(page, now, 0.3);
    await mouseClick(page, grab, { wait: 900 });
    const s = scaleOf(await surfaceBox(page));
    await mouseDrag(page, grab, { x: grab.x + 30 * s, y: grab.y + 40 * s }, { wait: 300 });
    const marked = await selectedText(page);
    const log = await takeLog(page);
    await settle(page);
    if (i === 0) await snap(page, 'P4-dragged');
    await deselect(page);
    const after = await nativeObjects(page);
    const moved = find(after, 'NORDLICHT PLANUNG GMBH');
    const ps = presses(log);
    runs.push({ typed: now.text, dx: +(moved.bounds.left - now.bounds.left).toFixed(1), dy: +(moved.bounds.top - now.bounds.top).toFixed(1), marked,
      others: changedOthers(typed, after, [now]).length, typing: presses(typedLog), presses: ps,
      grab: { hit: ps[0]?.hit, obj: ps[0]?.obj, startDrag: ps[0]?.drag, starts: ps[0] ? startsOf(ps[0]) : [], synthetic: ps[0]?.synthetic },
      drag: { hit: ps[1]?.hit, obj: ps[1]?.obj, startDrag: ps[1]?.drag, starts: ps[1] ? startsOf(ps[1]) : [], synthetic: ps[1]?.synthetic } });
    // Back to the original header for the next round.
    for (let u = 0; u < 4; u += 1) { await page.keyboard.press('Control+z'); await page.waitForTimeout(400); }
    await settle(page);
  }
  report('P4-a7', runs);
  note('runs', runs.map(r => ({ dx: r.dx, dy: r.dy, marked: r.marked, others: r.others, grab: r.grab, drag: r.drag })));
});

test('P5 double click on a line not selected, on the selected line and on a frame: how many starts each', async ({ page }) => {
  await openWithProtocol(page, 'office-report', { viewport: { width: 1440, height: 900 } });
  const runs: any[] = [];
  const dbl = async (kind: string, name: string, prepare: (line: NativeObject) => Promise<void>) => {
    const line = find(await nativeObjects(page), name);
    await prepare(line);
    await takeLog(page);
    await mouseDblclick(page, await pointOn(page, line, 0.5), { wait: 900 });
    const log = await takeLog(page);
    const ps = presses(log);
    runs.push({ kind, name, perPress: ps.map(p => ({ detail: p.detail, mousedownDetail: p.mousedownDetail, obj: p.obj, hit: p.hit, startDrag: p.drag, starts: startsOf(p), opens: p.opens.map((o: string) => o.split(' ')[0]),
      synthetic: p.synthetic, editStartEvents: p.editStartEvents, dblclick: p.dblclick, editingChanges: p.editingChanges })),
      starts: ps.flatMap(startsOf), editing: await page.evaluate(() => Object.entries((window as any).__u3b.state).filter(([, s]: any) => s.editing).map(([id]) => id)) });
    await deselect(page);
  };
  for (let i = 0; i < 3; i += 1) {
    await dbl('not selected', 'Projektleitung', async () => {});
    await dbl('selected', 'Zusammengestellt', async line => { await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 }); });
  }
  const line = find(await nativeObjects(page), 'Stand: 1. November');
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 700 });
  await clickBar(page, 'Underline', { wait: 1500 });
  await deselect(page);
  for (let i = 0; i < 3; i += 1) {
    await dbl('frame, not selected', 'Stand: 1. November', async () => {});
    await dbl('frame, selected', 'Stand: 1. November', async l => { await mouseClick(page, await pointOn(page, l, 0.5), { wait: 900 }); });
  }
  // A second click on the selected line, no movement (the deferred cycle, 450 ms): a click that writes.
  for (let i = 0; i < 2; i += 1) {
    const l = find(await nativeObjects(page), 'Anlage 3');
    await mouseClick(page, await pointOn(page, l, 0.5), { wait: 900 });
    await takeLog(page);
    await mouseClick(page, await pointOn(page, l, 0.5), { wait: 900 });
    const ps = presses(await takeLog(page));
    runs.push({ kind: 'second click on the selected line', name: 'Anlage 3', perPress: ps.map(p => ({ detail: p.detail, obj: p.obj, starts: startsOf(p), synthetic: p.synthetic, editingChanges: p.editingChanges })), starts: ps.flatMap(startsOf) });
    await deselect(page);
  }
  report('P5-dblclick-counts', runs);
  note('runs', runs.map(r => ({ kind: r.kind, starts: r.starts, synthetic: r.perPress.flatMap((p: any) => p.synthetic).length })));
  note('summary', `double start on ${runs.filter(r => /^(not selected|selected|frame)/.test(r.kind) && r.starts.length > 1).length} of ${runs.filter(r => /^(not selected|selected|frame)/.test(r.kind)).length} double clicks`);
});

test('P6 Ctrl+I while writing on an italic line', async ({ page }) => {
  const recorder = await recordToasts(page);
  await openWithProtocol(page, 'office-report', { viewport: { width: 1440, height: 900 } });
  const runs: any[] = [];
  for (const how of ['word marked', 'all marked', 'caret at end, then typing', 'caret at end', 'edited line: caret at end, then typing', 'edited line: all marked']) {
    if (how.startsWith('edited line')) {
      // A line edited before (typing): it writes with the DOM editor afterwards.
      const l = find(await nativeObjects(page), 'Diese Liste nennt');
      await mouseDblclick(page, await pointOn(page, l, 0.5), { wait: 900 });
      await page.keyboard.press('End');
      await page.keyboard.type(' Q');
      await deselect(page);
    }
    const line = find(await nativeObjects(page), 'Diese Liste nennt');
    await takeLog(page);
    await mouseDblclick(page, await pointOn(page, line, 0.5), { wait: 900 });
    if (how.endsWith('all marked')) await page.keyboard.press('Control+a');
    if (how.includes('caret at end')) await page.keyboard.press('End');
    const barBefore = await page.evaluate(() => document.querySelector('.oo-pdf-mini-toolbar [aria-label="Italic"]')?.getAttribute('aria-pressed') ?? null);
    await page.keyboard.press('Control+i');
    await page.waitForTimeout(1500);
    if (how.endsWith('then typing')) { await page.keyboard.type(' Y'); await page.waitForTimeout(800); }
    const barAfter = await page.evaluate(() => document.querySelector('.oo-pdf-mini-toolbar [aria-label="Italic"]')?.getAttribute('aria-pressed') ?? null);
    const log = await takeLog(page);
    await snap(page, `P6-${how.replace(/\s+/g, '-')}`);
    await deselect(page);
    const after = find(await nativeObjects(page), 'Diese Liste nennt');
    const faces = await faceOf(page, 'Diese Liste nennt');
    runs.push({ how, barBefore, barAfter, faces, italic: faces.some(n => /italic|oblique/i.test(n)), before: describe(line), after: describe(after),
      keys: log.filter(e => e.k === 'ev' && e.type === 'keydown').map(e => ({ key: e.key, target: e.target, active: e.active, editing: e.editing })),
      calls: log.filter(e => e.k === 'call' || e.k === 'editing').map(e => `${e.k === 'call' ? e.site : `editing ${e.on}`} during ${e.during}`),
      toasts: recorder.toasts.splice(0).map(t => `${t.type}: ${t.text}`) });
    for (let u = 0; u < (how.startsWith('edited line') ? 4 : 2); u += 1) { await page.keyboard.press('Control+z'); await page.waitForTimeout(400); }
    await settle(page);
  }
  report('P6-ctrl-i', runs);
  note('runs', runs);
});

test('P7 after typing: click, double click, drag in the line with the DOM editor (text, place, marking)', async ({ page }) => {
  await openWithProtocol(page, 'office-report', { viewport: { width: 1440, height: 900 } });
  const field = () => page.evaluate(() => {
    const e = document.activeElement as HTMLTextAreaElement | null;
    return e && typeof e.value === 'string' ? { tag: e.tagName, cls: e.className, value: e.value, sel: [e.selectionStart, e.selectionEnd], marked: e.value.slice(e.selectionStart ?? 0, e.selectionEnd ?? 0) } : null;
  });
  const runs: any[] = [];
  for (const variant of [{ leave: 'Escape', fx: 0.3 }, { leave: 'click away', fx: 0.3 }, { leave: 'Escape', fx: 0 }, { leave: 'none (fresh line)', fx: 0.3 }]) {
    const name = variant.leave === 'none (fresh line)' ? 'Zusammengestellt' : 'Projektleitung';
    const line0 = find(await nativeObjects(page), name);
    if (variant.leave !== 'none (fresh line)') {
      await mouseDblclick(page, await pointOn(page, line0, 0.5));
      await page.keyboard.press('End');
      await page.keyboard.type(' X');
      if (variant.leave === 'Escape') await page.keyboard.press('Escape');
      else await mouseClick(page, await toScreen(page, 650, 400), { wait: 400 });
      await page.waitForTimeout(800);
      await settle(page);
    }
    const line1 = find(await nativeObjects(page), name);
    const s = scaleOf(await surfaceBox(page));
    await takeLog(page);
    await mouseClick(page, await pointOn(page, line1, 0.5), { wait: 700 });
    const afterClick = await field();
    await mouseDblclick(page, await pointOn(page, line1, 0.5), { wait: 900 });
    const afterDbl = await field();
    const tag = `P7-${runs.length + 1}`;
    await snap(page, `${tag}-a-dblclick`);
    const width = line1.bounds.right - line1.bounds.left;
    const a = await toScreen(page, line1.bounds.left + Math.max(3, width * variant.fx), (line1.bounds.top + line1.bounds.bottom) / 2);
    await mouseDrag(page, a, { x: a.x + width * 0.3 * s, y: a.y + 3 }, { steps: 15, wait: 500 });
    const afterDrag = await field();
    await snap(page, `${tag}-b-drag`);
    const ps = presses(await takeLog(page));
    await deselect(page);
    const line2 = find(await nativeObjects(page), name);
    await snap(page, `${tag}-c-after`);
    runs.push({ ...variant, name, line0: describe(line0), text0: line0.text, line1: describe(line1), text1: line1.text, afterClick, afterDbl, afterDrag,
      line2: describe(line2), text2: line2.text, nativeDrag: ps.flatMap(p => p.nativeDrag),
      presses: ps.map(p => ({ md: p.mousedownDetail, obj: p.obj, hit: p.hit, startDrag: p.drag, starts: startsOf(p), synthetic: p.synthetic, editingChanges: p.editingChanges, nativeDrag: p.nativeDrag })) });
    for (let u = 0; u < 4; u += 1) { await page.keyboard.press('Control+z'); await page.waitForTimeout(400); }
    await settle(page);
  }
  report('P7-after-typing', runs);
  note('runs', runs.map(r => ({ leave: r.leave, fx: r.fx, text1: r.text1, text2: r.text2, line1: r.line1, line2: r.line2, dbl: r.afterDbl, drag: r.afterDrag, nativeDrag: r.nativeDrag })));
});

test('P8 a click beside the page: does it deselect a selected line, before and after typing (A7)', async ({ page }) => {
  await openWithProtocol(page, 'office-report');
  const selectedIds = () => page.evaluate(() => Object.entries((window as any).__u3b.state).filter(([, s]: any) => s.selected).map(([id]) => id));
  const runs: any[] = [];
  for (const how of ['selected by a click', 'after typing']) {
    const header = find(await nativeObjects(page), 'NORDLICHT PLANUNG GMBH');
    if (how === 'after typing') {
      await mouseDblclick(page, await pointOn(page, header, 0.3));
      await page.keyboard.press('End');
      await page.keyboard.type(' X');
      await page.waitForTimeout(500);
    } else await mouseClick(page, await pointOn(page, header, 0.3), { wait: 900 });
    const before = await selectedIds();
    const beside = await toScreen(page, 650, 400);
    await takeLog(page);
    await mouseClick(page, beside, { wait: 1200 });
    await settle(page);
    const log = await takeLog(page);
    const press = log.find(e => e.k === 'ev' && e.type === 'pointerdown' && e.trusted);
    runs.push({ how, before, after: await selectedIds(), besideHit: press?.hit, besideTarget: press?.target, calls: log.filter(e => e.k === 'call' || e.k === 'selected' || e.k === 'editing').map(e => e.site || `${e.k} ${e.on}`) });
    await deselect(page);
    if (how === 'after typing') { await page.keyboard.press('Control+z'); await settle(page); }
  }
  report('P8-beside-page', runs);
  note('runs', runs);
});
