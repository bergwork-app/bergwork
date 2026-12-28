// Memory per history step on a dense page (inbox 2026-11-20 heapverlauf): every edit and its Undo on a dense page
// inspect the page again; the derived indexes of each inspection (display descriptors per object, the page's object
// lists and source-id maps) were cached per scene object and stayed alive with every old document state, without
// bound: ~62 MB per move+Undo, ~174 MB per text+Undo on dense plan A's map, the tab died after ~20 text edits.
// Counted, not measured in MB (no noise): live object descriptors (own `objectId` and `stableId`, which includes text
// items and layer items), page-sized arrays whose elements are objects, and page-sized maps, after forced GC, after
// each of eight edit+Undo pairs. Not counted: Sets, arrays of numbers, typed arrays and overlay maps (the base map of
// an overlay is a Map and counts). One more inspection set alive per step is thousands of descriptors and several
// page-sized lists on this page.
// Umbau U5e E2 (2026-11-22): older renders of the page stayed pinned by long-lived closures; pendel (2026-11-23)
// removed those holders (interne Notiz pinned-page-renders-heap): heap snapshots after the fix show the current
// render and React's previous one only. What still swings from pair to pair is React's own: the previous render of a
// component (kept until it renders again) and a state update React keeps queued after an unchanged result, which
// hold the values of the render before (a few page-sized lists, a map). Hard checks: descriptors, the largest count
// after pairs 6-8 against the largest after pairs 3-5; lists and maps, the same band against the bound of one held
// render (PINNED_RENDER_LISTS/MAPS, hard again since pendel), and the trend of the smallest counts, which one kept per
// step raises by three. Page-sized arrays of strings are counted
// apart: the kernel journal kept three more copies of the page's layer order per pair, and with every entry the
// edited line's text edit again (interne Notiz journal-layer-order-copies-per-step). Since the journal fix
// (2026-11-23) it keeps equal parts once; the string lists are checked hard (no growth per step), and the stored
// journal's size per pair is logged (bytes as IndexedDB holds them, shared parts once, and as JSON text).
// Resttrend (2026-11-26): every committed transaction's result holds the edited object's fresh descriptor
// (`effects[].afterBinding.descriptor`). The engine kept the last 512 settled transactions for retry coalescing, so each
// edit and each Undo kept one descriptor more alive (move +2 per pair; interne Notiz-
// journal-fix.md); it keeps 4 now. The session's debug log (`__fernworkPdfSession.transactionLog`, the last 20 results)
// is bounded by itself and counted apart: the guard empties it before each count, then the descriptors are checked
// by the trend of their smallest counts too (DESCRIPTOR_TREND_LIMIT).
import { test, expect, type Page, type Locator } from '@playwright/test';
import { gotoEditor, openPdf, labelsFixture, shippedDefaults, waitIdle, resetChrome } from './support/editor';

test.use({
  storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)),
  viewport: { width: 1440, height: 900 }, trace: 'off', video: 'off',
});

// system-labels.pdf: 3000 text labels and 3000 framed shapes on one page.
const PAGE_SIZED = 2500;
// Rückmeldung 22.11. 20:20 (last widening; the next red fixes the cause): one older render of the page that a
// long-lived closure still holds keeps at most this many page-sized lists of objects more alive (two scene-object
// lists, one text-item list) and up to two maps (interne Notiz pinned-page-renders-heap). More than one pinned
// render exceeds it; a map kept per step does too (three more by pair 8). A list kept per step reaches exactly 3
// here, so lists are also checked by their trend (LIST_TREND_LIMIT).
const PINNED_RENDER_LISTS = 3;
// Review U5e2 (finding 2): the smallest list count of pairs 6-8 over the smallest of pairs 3-5. The smallest count
// is the state without a pinned render, so the swing (bold 50 <-> 57 lists from pair to pair in the 16-pair proof)
// stays out of it; one list kept per step raises it by 3 (16-pair proof: move +1, text 0, bold 0). Maps the same.
const LIST_TREND_LIMIT = 3;
const PINNED_RENDER_MAPS = 2;
// Resttrend: the smallest descriptor count of pairs 6-8 over the smallest of pairs 3-5, the debug log emptied. One
// descriptor kept per commit (two per edit+Undo pair) raises it by 6; the swing of the pinned render (a few descriptors
// from pair to pair) stays out of the smallest counts.
const DESCRIPTOR_TREND_LIMIT = 3;
// One page-sized string list more at a single pair (see the check).
const STRING_LIST_SWING = 1;

type Counts = { descriptors: number; lists: number; maps: number; stringLists: number; logDescriptors: number };
// Eight pairs; PDF_HISTORY_HEAP_PAIRS for a longer proof (the checks keep reading pairs 3-8).
const PAIRS = Math.max(8, Number(process.env.PDF_HISTORY_HEAP_PAIRS || 8));

// The kernel journal as stored in IndexedDB (oo-pdf-engine-journal, all documents): its entries, their size with
// every shared object once and every string where it occurs (as structured clone writes it), and as JSON text.
async function journalSize(page: Page) {
  return page.evaluate(async () => {
    const request = <T,>(make: () => IDBRequest<T>) => new Promise<T>((resolve, reject) => {
      const r = make(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const db = await request(() => indexedDB.open('oo-pdf-engine-journal'));
    let entries = 0, bytes = 0, text = 0;
    try {
      if (db.objectStoreNames.contains('sessions')) {
        const records: any[] = await request(() => db.transaction('sessions').objectStore('sessions').getAll());
        for (const record of records) {
          const list = record?.entries || [];
          entries += list.length;
          text += JSON.stringify(list).length;
          const seen = new Set();
          const stack: unknown[] = [list];
          while (stack.length) {
            const value = stack.pop();
            if (value === null || typeof value !== 'object') {
              bytes += typeof value === 'string' ? value.length + 2 : String(value).length;
              continue;
            }
            if (seen.has(value)) { bytes += 4; continue; }
            seen.add(value);
            for (const [key, item] of Object.entries(value)) { bytes += key.length + 3; stack.push(item); }
          }
        }
      }
    } finally {
      db.close();
    }
    return { entries, kb: Math.round(bytes / 1024), textKb: Math.round(text / 1024) };
  });
}

async function liveCounts(page: Page, label: string): Promise<Counts> {
  const cdp = await page.context().newCDPSession(page);
  const query = async (prototype: string, fn: string) => {
    const { result } = await cdp.send('Runtime.evaluate', { expression: prototype });
    const { objects } = await cdp.send('Runtime.queryObjects', { prototypeObjectId: result.objectId! });
    const { result: out } = await cdp.send('Runtime.callFunctionOn', {
      objectId: objects.objectId!, functionDeclaration: fn, returnByValue: true });
    await cdp.send('Runtime.releaseObject', { objectId: objects.objectId! }).catch(() => {});
    await cdp.send('Runtime.releaseObject', { objectId: result.objectId! }).catch(() => {});
    return out.value;
  };
  // The debug log's descriptors (bounded to the last 20 results), counted before it is emptied for the count below.
  const logDescriptors = await page.evaluate(() => {
    const session = (window as any).__fernworkPdfSession;
    const seen = new Set<object>();
    let count = 0;
    const walk = (value: unknown, depth: number) => {
      if (value === null || typeof value !== 'object' || depth > 8 || seen.has(value)) return;
      seen.add(value);
      if (Object.prototype.hasOwnProperty.call(value, 'objectId') && Object.prototype.hasOwnProperty.call(value, 'stableId')) count += 1;
      for (const item of Object.values(value)) walk(item, depth + 1);
    };
    walk(session?.transactionLog || [], 0);
    if (session?.transactionLog?.length) (window as any).__fernworkPdfSession = { ...session, transactionLog: [] };
    return count;
  });
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('HeapProfiler.collectGarbage');
  const descriptors = await query('Object.prototype', `function () { let n = 0; for (const o of this)
    if (o && Object.prototype.hasOwnProperty.call(o, 'objectId') && Object.prototype.hasOwnProperty.call(o, 'stableId')) n += 1;
    return n; }`);
  const lists = await query('Array.prototype', `function () { let n = 0; for (const a of this) {
    if (a.length < ${PAGE_SIZED}) continue;
    const first = a[0];
    const middle = a[a.length >> 1];
    if (first !== null && typeof first === 'object' && middle !== null && typeof middle === 'object') n += 1;
  } return n; }`);
  const stringLists = await query('Array.prototype', `function () { let n = 0; for (const a of this)
    if (a.length >= ${PAGE_SIZED} && typeof a[0] === 'string') n += 1; return n; }`);
  const maps = await query('Map.prototype', `function () { let n = 0; for (const m of this) if (m.size >= ${PAGE_SIZED}) n += 1; return n; }`);
  // Which page-sized maps (size, first key, first value's shape): read in the log when maps move.
  const mapKinds = await query('Map.prototype', `function () { const kinds = {}; for (const m of this) {
    if (m.size < ${PAGE_SIZED}) continue;
    const [key, value] = m.entries().next().value;
    const valueKind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value === 'object'
      ? Object.keys(value).slice(0, 3).join('+') : typeof value;
    const kind = String(typeof key === 'string' ? key.replace(/[0-9a-z]{6,}/giu, '#') : typeof key).slice(0, 40)
      + ' -> ' + valueKind;
    kinds[kind] = (kinds[kind] || 0) + 1;
  } return kinds; }`);
  // Which page-sized lists of objects (their first element's first keys): read in the log when lists move.
  const listKinds = await query('Array.prototype', `function () { const kinds = {}; for (const a of this) {
    if (a.length < ${PAGE_SIZED} || a[0] === null || typeof a[0] !== 'object') continue;
    const kind = Object.keys(a[0]).slice(0, 3).join('+');
    kinds[kind] = (kinds[kind] || 0) + 1;
  } return kinds; }`);
  await cdp.detach().catch(() => {});
  const counts = { descriptors, lists, maps, stringLists, logDescriptors };
  console.log(`[history-heap] ${label} ${JSON.stringify(counts)} maps ${JSON.stringify(mapKinds)}`
    + ` lists ${JSON.stringify(listKinds)}`);
  return counts;
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
const undoButton = (page: Page) => page.getByRole('button', { name: 'Undo', exact: true }).first();

// No Undo still settling (its inspection may lag a few seconds on a dense page), nothing selected.
async function quiet(page: Page) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.mouse.move(2, 2);
  await waitIdle(page, 60_000);
  await page.waitForTimeout(800);
}

async function committed(page: Page, act: () => Promise<unknown>) {
  const from = await revision(page);
  await act();
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(from);
  await waitIdle(page, 60_000);
}

async function withUndo(page: Page, edit: () => Promise<unknown>) {
  await quiet(page);
  await committed(page, edit);
  await quiet(page);
  await expect(undoButton(page)).toBeEnabled({ timeout: 30_000 });
  await committed(page, () => undoButton(page).click());
  await quiet(page);
}

async function drag(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let step = 1; step <= 8; step += 1) await page.mouse.move(x + 5 * step, y + 4 * step);
  await page.mouse.up();
}

async function typeInto(page: Page, line: Locator) {
  await line.scrollIntoViewIfNeeded();
  await line.dblclick();
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 30_000 });
  await page.keyboard.press('End');
  await page.keyboard.type(' N', { delay: 40 });
  await page.keyboard.press('Control+Enter');
}

async function makeBold(page: Page, line: Locator) {
  await line.scrollIntoViewIfNeeded();
  await line.click();
  await expect(line).toHaveClass(/is-selected/u);
  const bold = page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first()
    .getByRole('button', { name: 'Bold', exact: true });
  if (await bold.isVisible().catch(() => false)) await bold.click();
  else await page.keyboard.press('Control+b');
}

const kinds: [string, (page: Page, target: Locator) => Promise<unknown>][] = [
  ['move', drag],
  ['text', typeInto],
  ['bold', makeBold],
];

test.describe('memory per history step on a dense page', () => {
  for (const [kind, edit] of kinds) {
    test(`${kind} and Undo eight times keep no more inspections alive once the first ones settled`, async ({ page }) => {
      // Counts, no time budget: alone a test takes ~300 s (cloud, 1 worker); next to other workers and cloud jobs
      // 500-616 s (27.11.: 15 of 19 red results on main and its diag stands were this timeout at 600 s, with sane counts
      // up to then). spec-sets.mjs runs the file alone; the limit leaves room for a loaded machine too.
      test.setTimeout(Math.max(1_200_000, PAIRS * 150_000));
      await gotoEditor(page);
      await openPdf(page, await labelsFixture(), { timeout: 120_000 });
      await resetChrome(page);
      // Edit mode (resetChrome leaves the Pan tool on).
      await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').click();
      await quiet(page);
      const sheet = '.oo-pdf-sheet';
      // A label (the shapes of a page this dense have no handles of their own, they are hit as data).
      const kindSelector = `${sheet} .oo-pdf-textbox`;
      const first = page.locator(kindSelector).filter({ visible: true }).nth(40);
      await expect(first).toBeVisible({ timeout: 60_000 });
      const id = await first.getAttribute('data-source-id');
      const target = page.locator(`${kindSelector}[data-source-id="${id}"]`);
      await liveCounts(page, `${kind} opened`);
      const rows: Counts[] = [];
      const journal: { entries: number; kb: number; textKb: number }[] = [];
      for (let rep = 1; rep <= PAIRS; rep += 1) {
        await withUndo(page, () => edit(page, target));
        rows.push(await liveCounts(page, `${kind} ${rep}`));
        journal.push(await journalSize(page));
        console.log(`[history-heap] ${kind} ${rep} journal ${JSON.stringify(journal.at(-1))}`);
      }
      const max = (from: number, to: number, field: keyof Counts) =>
        Math.max(...rows.slice(from - 1, to).map(row => row[field]));
      const growth = (field: keyof Counts) => max(6, 8, field) - max(3, 5, field);
      // Rückmeldung 22.11. (b): the earlier reading, pair 1 to pair 5, stays in the log as a number (no verdict).
      const pairOneToFive = Object.fromEntries((['descriptors', 'lists', 'maps', 'stringLists'] as const)
        .map(field => [field, rows[4][field] - rows[0][field]]));
      // (c): the journal's layer-order copies (page-sized string lists), per pair, shown and not judged here.
      const stringListsPerPair = rows.slice(1).map((row, index) => row.stringLists - rows[index].stringLists);
      const summary = { descriptors: growth('descriptors'), lists: growth('lists'), maps: growth('maps'),
        stringLists: growth('stringLists') };
      console.log(`[history-heap] ${kind} descriptors per pair ${JSON.stringify(rows.map(row => row.descriptors))}`
        + ` (debug log ${JSON.stringify(rows.map(row => row.logDescriptors))})`);
      console.log(`[history-heap] ${kind} growth pairs 3-5 -> 6-8 ${JSON.stringify(summary)}`);
      console.log(`[history-heap] ${kind} pair 1 -> 5 ${JSON.stringify(pairOneToFive)}`);
      console.log(`[history-heap] ${kind} journal layer-order lists per pair ${JSON.stringify(stringListsPerPair)}`);
      const journalKbPerPair = journal.slice(1).map((row, index) => row.kb - journal[index].kb);
      const journalTextKbPerPair = journal.slice(1).map((row, index) => row.textKb - journal[index].textKb);
      console.log(`[history-heap] ${kind} stored journal KB per pair ${JSON.stringify(journalKbPerPair)}`
        + ` (as JSON text ${JSON.stringify(journalTextKbPerPair)})`);
      if (rows.length > 8) {
        const late = (field: keyof Counts) => Math.max(...rows.slice(8).map(row => row[field])) - max(3, 8, field);
        console.log(`[history-heap] ${kind} pairs 9-${rows.length} over max of 3-8 `
          + JSON.stringify({ descriptors: late('descriptors'), lists: late('lists'), maps: late('maps'),
            stringLists: late('stringLists') }));
        // A longer proof: the smallest descriptor count of the last three pairs over the smallest of pairs 3-5.
        const lateTrend = Math.min(...rows.slice(-3).map(row => row.descriptors))
          - Math.min(...rows.slice(2, 5).map(row => row.descriptors));
        console.log(`[history-heap] ${kind} descriptor trend, last three pairs over 3-5: ${lateTrend}`);
        expect(lateTrend, `descriptors, smallest of the last three pairs over smallest of 3-5 (${kind}+Undo)`)
          .toBeLessThan(DESCRIPTOR_TREND_LIMIT);
      }
      // Rückmeldung 22.11. (a): flatness is the check. One inspection set more per step is >= 3000 descriptors and >= 1
      // page-sized list here, so a kept set shows by pair 8 however the pinned renders fall.
      expect(summary.descriptors, `descriptors, max of pairs 6-8 over max of pairs 3-5 (${kind}+Undo)`).toBeLessThan(1000);
      // Pendel (Rückmeldung 22.11. 22:15, condition 1): the bands are hard again. A render held by a closure keeps at
      // least three lists and two maps more (the guard went red at +5 lists with two held renders, 65eb25545).
      console.log(`[history-heap] ${kind} bands: lists ${summary.lists} of ${PINNED_RENDER_LISTS},`
        + ` maps ${summary.maps} of ${PINNED_RENDER_MAPS}`);
      expect(summary.lists, `page-sized lists, max of pairs 6-8 over max of pairs 3-5 (${kind}+Undo)`)
        .toBeLessThanOrEqual(PINNED_RENDER_LISTS);
      expect(summary.maps, `page-sized maps, max of pairs 6-8 over max of pairs 3-5 (${kind}+Undo)`)
        .toBeLessThanOrEqual(PINNED_RENDER_MAPS);
      const min = (from: number, to: number, field: keyof Counts) =>
        Math.min(...rows.slice(from - 1, to).map(row => row[field]));
      const descriptorTrend = min(6, 8, 'descriptors') - min(3, 5, 'descriptors');
      console.log(`[history-heap] ${kind} descriptor trend (smallest of 6-8 over smallest of 3-5) ${descriptorTrend}`);
      expect(descriptorTrend, `descriptors, trend of the smallest counts, debug log emptied (${kind}+Undo)`)
        .toBeLessThan(DESCRIPTOR_TREND_LIMIT);
      const listTrend = min(6, 8, 'lists') - min(3, 5, 'lists');
      console.log(`[history-heap] ${kind} list trend (smallest of 6-8 over smallest of 3-5) ${listTrend}`);
      expect(listTrend, `page-sized lists of objects, trend of the smallest counts (${kind}+Undo)`)
        .toBeLessThan(LIST_TREND_LIMIT);
      // Rückmeldung 22.11. 18:50: maps have no trend. Three page-sized maps swing by one with the pinned renders
      // (interne Notiz pinned-page-renders-heap): the page's object hit grid (createObjectHitIndex cells), its
      // per-line render props (textItemRenderProps) and the candidate index's compacted text map; a map kept per step
      // is three more by pair 8.
      // Rückmeldung 22.11. 21:30: the same trend of the smallest counts for maps (a map kept per step adds 3).
      const mapTrend = min(6, 8, 'maps') - min(3, 5, 'maps');
      console.log(`[history-heap] ${kind} map trend (smallest of 6-8 over smallest of 3-5) ${mapTrend}`);
      expect(mapTrend, `page-sized maps, trend of the smallest counts (${kind}+Undo)`).toBeLessThan(LIST_TREND_LIMIT);
      // Journal fix (2026-11-23): the journal holds the page's layer order once, not three more copies per pair
      // (+3 per pair before, unbounded). Any page-sized string list kept per step shows here by pair 6.
      // Cloud 27.11. (3 workers, 1 of 9): under load the smallest count swung by one too (move 5,6,7,6,7,7,7,7: trend
      // 1, flat from pair 5). One list kept per step raises the trend by 3 by pair 8, so the swing of one stays allowed.
      const stringListTrend = min(6, 8, 'stringLists') - min(3, 5, 'stringLists');
      expect(stringListTrend, `page-sized string lists (layer orders), trend of the smallest counts (${kind}+Undo)`)
        .toBeLessThanOrEqual(STRING_LIST_SWING);
      // Resttrend (2026-11-26): the largest count swings by one string list from pair to pair, the smallest never
      // (cloud: bold 5,5,5,5,5,6 at pair 8 on main and again with the fix, move/bold 6 at single pairs 10-14 in the
      // 16-pair proofs), so the maximum may rise by STRING_LIST_SWING. One list kept per step raises it by 3 by pair 8
      // and the smallest counts too (the trend above stays at 0).
      expect(summary.stringLists, `page-sized string lists, max of pairs 6-8 over max of pairs 3-5 (${kind}+Undo)`)
        .toBeLessThanOrEqual(STRING_LIST_SWING);
    });
  }
});
