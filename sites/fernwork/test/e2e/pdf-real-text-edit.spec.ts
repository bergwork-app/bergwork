// Changing text in real-world PDFs, judged by what is on the page and in the saved file (test/support/text-edit-measure.mjs).
// Two tests per file of test/fixtures/text-edit-corpus.json, a heading and a line of running text, edited the way a
// person does: double click, type, click beside it, undo, redo, save, reopen. Every edit is one cell, one JSON line in
// <output>/zellen.jsonl, written at once. The PDFs are not in the repository (apps/bergwork-pdf/tests/corpus).
//
//   TEXT_EDIT_SET=klein|gross   only the small set, or all files
// In the full PDF set (PW_SPEC_SET=parallel) only the small set runs, 15 files across the programs. All 100 files take an hour and run on
// their own: every night (scripts/nightly/fernwork-text.sh) and before a landing that touches text:
//   run-queued.sh <sha> spec test/e2e/pdf-real-text-edit.spec.ts
// Known deviations stand in test/fixtures/text-edit-offen.json, by file, operation and check: red is only what is new, and what
// is gone has to come out (scripts/text-edit-offen.mjs).
// Two operations are two steps in a row on the whole line (smaller, then moved; recoloured, then smaller).
//   TEXT_EDIT_ONLY=loeschen     only operations with this in their name
//   TEXT_EDIT_FILES=a.pdf,b.pdf own files instead, e.g. a private one; page 1
import { test, expect, type Page } from '@playwright/test';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPdfTools, resetAppState, uploadPdf } from './util';
import { previewReadyInPage, TEXT_FIDELITY_CSS } from '../../../../packages/pdf-editor/scripts/text-fidelity-target.mjs';
import { judgeEdits, loadKnownEdits } from '../support/text-edit-known.mjs';
import { decodePng, differingOutside, glyphLine, inkDifference, judgeLine, judgeNewLine, judgeRoomBelow, judgeStyle, judgeWholeLine, letters, LIMITS, linePitch, lostGlyphs, mupdfGlyphs, normal,
  popplerPage, popplerText, popplerWords, wordGlyphs } from '../support/text-edit-measure.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
// The test machine keeps the files of the set in ~/fw/text-corpus.
const ROOT = process.env.BERGWORK_PDF_CORPUS || [['Workspace', 'bergwork-pdf-corpus'], ['fw', 'text-corpus']]
  .map(parts => path.join(os.homedir(), ...parts)).find(folder => existsSync(folder)) || '';
type Entry = { id: string; group: string; producer: string; page: number; sha256?: string; small?: boolean };
const own = (process.env.TEXT_EDIT_FILES || '').split(',').filter(Boolean);
const entries: Entry[] = own.length
  ? own.map((file, index) => ({ id: path.resolve(file), group: 'eigene', producer: `eigene Datei ${index + 1}`, page: Number(process.env.TEXT_EDIT_PAGE || 1) }))
  : (JSON.parse(readFileSync(path.join(here, '..', 'fixtures', 'text-edit-corpus.json'), 'utf8')).files as Entry[])
    .filter(item => (process.env.TEXT_EDIT_SET !== 'klein' && !['parallel', 'serial'].includes(process.env.PW_SPEC_SET ?? '')) || item.small);
const known = loadKnownEdits(path.join(here, '..', 'fixtures', 'text-edit-offen.json'));

// Asked for by name, a measurement without its files is no result; in the full suite the tests skip and are listed.
if (process.env.TEXT_EDIT_SET) test('the files of the text edit set are there', () => {
  expect(entries.filter(item => !existsSync(path.join(ROOT, item.id))).map(item => item.id)).toEqual([]);
});

const DPR = 2;
const MOVE = { x: 40, y: 14 };
test.use({ viewport: { width: 1300, height: 1250 }, deviceScaleFactor: DPR, trace: 'off', video: 'off', screenshot: 'off' });
test.describe.configure({ mode: 'parallel' });

type Box = { x: number; y: number; w: number; h: number };
type Line = { key: string; box: Box; text: string; size: number; words: { x0: number; y0: number; x1: number; y1: number; text: string }[]; word: number };
type Edit = { oldFrom: number; oldTo: number; newFrom: number; newTo: number };
// `below`: a line typed with Enter under the line, `restyled`: the word stays and gets another style.
// `whole`: two steps in a row on the selected line, without writing in it; `moved` in pixels of the window.
type Operation = { name: string; text: string; edits: Edit[]; act: () => Promise<void>; below?: string; restyled?: boolean; whole?: { moved?: { x: number; y: number }; color?: string } };
type Picture = { w: number; h: number; g: Uint8Array; scale: number; ox: number; oy: number };

const sheetBox = (page: Page, index: number) => page.evaluate(i => {
  const box = document.querySelectorAll('.oo-pdf-sheet')[i].getBoundingClientRect();
  return { x: box.left, y: box.top, w: box.width, h: box.height };
}, index);

async function centre(page: Page, index: number, share: number) {
  await page.evaluate(({ i, y }) => {
    const sheet = document.querySelectorAll('.oo-pdf-sheet')[i];
    const view = sheet.closest('.oo-pdf-viewport')!;
    const rect = sheet.getBoundingClientRect(); const port = view.getBoundingClientRect();
    view.scrollBy({ top: Math.round(rect.top + rect.height * y - (port.top + port.height / 2)), behavior: 'instant' as ScrollBehavior });
  }, { i: index, y: share });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(null)))));
}

// Headings of all files first, producers mixed: a run that is cut short still says something about all of them.
const mixed = [...entries].sort((a, b) => (a.sha256 || '').localeCompare(b.sha256 || ''));
for (const kind of ['ueberschrift', 'fliesstext']) for (const entry of mixed) {
  const file = path.isAbsolute(entry.id) ? entry.id : path.join(ROOT, entry.id);
  // Every run takes the small set; the other files take about an hour and run with the weekly and nightly full set.
  const tag = own.length || entry.small || process.env.TEXT_EDIT_SET ? [] : ['@weekly'];
  test(`text edit ${kind} ${entry.group}: ${own.length ? entry.producer : entry.id}`, { tag }, async ({ browser, baseURL }, testInfo) => {
    test.skip(!existsSync(file), 'corpus file missing (apps/bergwork-pdf/tests/corpus/fetch-corpus.mjs)');
    test.setTimeout(20 * 60_000);
    const log = testInfo.outputPath('zellen.jsonl');
    // Every planned operation ends as ok, as rot or fehler, or as nicht-anwendbar with its reason; the sum is checked at the end.
    const failures: { bedienung: string; grund: string }[] = [], measured: string[] = [], written: string[] = [];
    const write = (cell: Record<string, unknown>) => {
      appendFileSync(log, `${JSON.stringify({ datei: own.length ? entry.producer : entry.id, erzeuger: entry.group, ...cell })}\n`);
      written.push(String(cell.bedienung));
      if (['ok', 'rot'].includes(String(cell.ergebnis))) measured.push(String(cell.bedienung));
      if (cell.ergebnis === 'rot') failures.push({ bedienung: String(cell.bedienung), grund: String(cell.grund) });
      // An edit that broke off is no result either: a crash of the editor ended as "fehler", and the test stayed green.
      if (cell.ergebnis === 'fehler') failures.push({ bedienung: String(cell.bedienung), grund: `${cell.grund} (abgebrochen)` });
    };
    const sheet = entry.page - 1;
    const { width: pageWidth, height: pageHeight, words } = await popplerWords(file, entry.page);
    const originalGlyphs = await mupdfGlyphs(file, entry.page);

    // Its own context each time: nothing of an earlier edit (storage, caches, open documents) comes along.
    const fresh = async () => (await browser.newContext({ baseURL, viewport: { width: 1300, height: 1250 }, deviceScaleFactor: DPR })).newPage();
    let page!: Page;
    // Ctrl+B on marked letters goes through the bar at the text, which the tests switch off and every user has.
    let bar = false;
    const open = async (target: Page, pdf: string) => {
      await resetAppState(target);
      if (bar) await target.addInitScript(() => localStorage.setItem('oo-pdf-mini-toolbar', 'on'));
      await target.addInitScript(() => {
        (window as any).showSaveFilePicker = async (options: any) => ({
          name: options?.suggestedName || 'out.pdf', kind: 'file', queryPermission: async () => 'granted', requestPermission: async () => 'granted',
          createWritable: async () => {
            const chunks: any[] = [];
            return { write: async (data: any) => { chunks.push(data?.data ?? data); }, close: async () => { (window as any).__saved = await new Blob(chunks).arrayBuffer(); } };
          },
        });
      });
      await openPdfTools(target, 'document', { disableNativeSavePicker: false });
      await uploadPdf(target, pdf);
      await target.waitForFunction(() => (window as any).__fernworkPdfSession?.status === 'open', null, { timeout: 90_000 });
      await target.locator('.oo-pdf-sheet').nth(sheet).waitFor({ state: 'attached', timeout: 30_000 });
    };
    // The page alone: bars, frames, caret and text selection are hidden for the moment of the picture.
    let position: { x: number; y: number } | null = null;
    const picture = async (target: Page): Promise<{ image: Picture; png: Buffer }> => {
      // A notice above the page or focus may scroll it; comparisons need it where it was.
      const now = await sheetBox(target, sheet);
      if (position && target === page && Math.abs(now.y - position.y) > 0.01) {
        await target.evaluate(top => { document.querySelector('.oo-pdf-viewport')!.scrollTop += top; }, now.y - position.y);
      }
      const style = await target.addStyleTag({ content: TEXT_FIDELITY_CSS });
      const rect = await sheetBox(target, sheet);
      const x = Math.max(0, Math.ceil(rect.x)); const y = Math.max(0, Math.ceil(rect.y));
      const clip = { x, y, width: Math.floor(Math.min(1300, rect.x + rect.w)) - x, height: Math.floor(Math.min(1250, rect.y + rect.h)) - y };
      const png = await target.screenshot({ clip, animations: 'disabled', caret: 'hide' });
      await style.evaluate(node => (node as Element).remove());
      const zoom = rect.w / pageWidth;
      return { png, image: { ...decodePng(png), scale: zoom * DPR, ox: (x - rect.x) / zoom, oy: (y - rect.y) / zoom } };
    };
    // Two equal pictures in a row; returns the last one and how long it took until it stood.
    const stable = async (target: Page, limit: number, ready?: () => Promise<boolean>, before = ready) => {
      const started = Date.now(); let last = await picture(target); let since = Date.now();
      while (Date.now() - started < limit) {
        await target.waitForTimeout(250);
        // Redo can finish between taking a picture of the previous revision and testing readiness (govdocs1/567674).
        // Keep checking for a font question after the shot, but only accept a picture that started idle too.
        const readyBefore = !before || await before();
        const next = await picture(target);
        const same = next.png.equals(last.png);
        if (!same) since = Date.now();
        last = next;
        if (same && Date.now() - since > 500 && (!ready || await ready()) && readyBefore) return { ...last, ms: since - started, ruhig: true };
      }
      return { ...last, ms: since - started, ruhig: false };
    };
    const idle = (target: Page) => target.evaluate(() => {
      const shell = document.querySelector<HTMLElement>('.oo-pdf-shell');
      // The history step can finish before its tiles arrive. ApplyStatus keeps the page busy until they do.
      return shell?.dataset.liveCommitCount === '0' && !shell.dataset.picturePending &&
        !document.querySelector('.oo-pdf-load-overlay, .oo-pdf-textbox textarea, canvas[data-text-edit-overlay]');
    });

    const start = async () => {
      await page?.context().close();
      page = await fresh();
      await open(page, file);
      await page.getByRole('button', { name: 'Edit PDF', exact: true }).first().click();
      await centre(page, sheet, 0.5);
      await page.locator('.oo-pdf-sheet').nth(sheet).locator('.oo-pdf-textbox').first().waitFor({ state: 'attached', timeout: 30_000 }).catch(() => {});
      await stable(page, 15_000);
    };
    await start();

    // ---- The lines to edit: chosen by the words Poppler sees in the editor's boxes ----------------------------------
    const collect = async (): Promise<Line[]> => {
      const rect = await sheetBox(page, sheet); const zoom = rect.w / pageWidth;
      const boxes = await page.evaluate(i => {
        const root = document.querySelectorAll('.oo-pdf-sheet')[i]; const base = root.getBoundingClientRect();
        return [...root.querySelectorAll<HTMLElement>('.oo-pdf-textbox')].filter(node => !node.matches('.is-invisible-text, .is-locked, .has-oriented-hit-surface')).map(node => {
          const box = node.getBoundingClientRect();
          return { key: node.dataset.selectionKey!, text: node.dataset.currentText ?? '', size: Number(node.dataset.fontSize) || 0,
            box: { x: box.left - base.left, y: box.top - base.top, w: box.width, h: box.height } };
        });
      }, sheet);
      return boxes.map(item => {
        const box = { x: item.box.x / zoom, y: item.box.y / zoom, w: item.box.w / zoom, h: item.box.h / zoom };
        const inside = words.filter(word => (word.x0 + word.x1) / 2 > box.x && (word.x0 + word.x1) / 2 < box.x + box.w &&
          (word.y0 + word.y1) / 2 > box.y && (word.y0 + word.y1) / 2 < box.y + box.h);
        const usable = inside.map((word, index) => ({ index, length: /^[A-Za-zÀ-ÿ]{3,}$/u.test(word.text) ? word.text.length : 0 }))
          .filter(word => word.length && inside.filter(other => other.text === inside[word.index].text).length === 1);
        const inner = usable.filter(word => word.index > 0 && word.index < inside.length - 1);
        const word = (inner.length ? inner : usable).sort((a, b) => b.length - a.length)[0]?.index ?? -1;
        const flat = inside.length > 0 && Math.max(...inside.map(other => other.y0)) - Math.min(...inside.map(other => other.y0)) < box.h * 0.5;
        return { ...item, box, words: inside, word: flat ? word : -1 };
      }).filter(item => item.word >= 0);
    };
    const lines = await collect();
    const heights = lines.map(item => Math.round(item.words[item.word].y1 - item.words[item.word].y0));
    const usual = [...new Set(heights)].sort((a, b) => heights.filter(value => value === b).length - heights.filter(value => value === a).length)[0];
    const tall = (item: Line) => item.words[item.word].y1 - item.words[item.word].y0;
    const heading = [...lines].sort((a, b) => (b.words.length > 1 ? 1 : 0) - (a.words.length > 1 ? 1 : 0) || tall(b) - tall(a) || a.box.y - b.box.y)[0];
    const running = lines.filter(item => item !== heading && Math.round(tall(item)) === usual).sort((a, b) => b.words.length - a.words.length);
    const body = running[Math.floor(Math.min(running.length - 1, 6) / 2)];
    const line = kind === 'ueberschrift' ? heading : body;
    if (!line) {
      write({ bedienung: `${kind}/alle`, ergebnis: 'nicht-anwendbar', grund: 'keine sichtbare Textzeile mit Wort gefunden', messwerte: { felder: lines.length } });
      await page.context().close();
      return;
    }
    position = null;
    await centre(page, sheet, (line.box.y + line.box.h / 2) / pageHeight);
    const word = line.words[line.word]; const oldText = normal(line.words.map(item => item.text).join(' '));
    const pick = wordGlyphs(originalGlyphs, word);
    const oldLine = pick.length ? glyphLine(originalGlyphs, { baseline: pick[0].y, em: pick[0].em, x0: line.words[0].x0, x1: line.words.at(-1)!.x1 }) : [];
    const readable = oldLine.length > 0 && oldLine.map(item => letters(item.text)).join('') === letters(oldText);
    const popplerBefore = await popplerPage(file, entry.page, 2);
    const lead = letters(line.words.slice(0, line.word).map(item => item.text).join('')).length;
    const target = normal(word.text); const middle = Math.floor(target.length / 2);
    const other = line.words.map(item => normal(item.text)).find((text, index) => index !== line.word && /^[A-Za-zÀ-ÿ]{3,}$/u.test(text) && text !== target)
      || [...target.toLowerCase()].reverse().join('');
    const before = line.words.slice(0, line.word).map(item => normal(item.text)); const behind = line.words.slice(line.word + 1).map(item => normal(item.text));
    const join = (middleText: string) => normal([...before, middleText, ...behind].join(' '));
    const letter = target[middle];
    const total = letters(oldText).length;
    const swap = (text: string) => ({ text: join(text), edits: [{ oldFrom: lead, oldTo: lead + target.length, newFrom: lead, newTo: lead + letters(text).length }] });
    const operations: Operation[] = [
      { name: 'wort_gleiche_buchstaben', ...swap(other), act: async () => { await page.keyboard.type(other, { delay: 40 }); } },
      { name: 'wort_fremde_zeichen', ...swap('Übergröße 5 €'), act: async () => { await page.keyboard.type('Übergröße 5 €', { delay: 40 }); } },
      { name: 'leerzeichen', text: join(`${target.slice(0, middle)} ${target.slice(middle)}`),
        edits: [{ oldFrom: lead + middle, oldTo: lead + middle, newFrom: lead + middle, newTo: lead + middle }],
        act: async () => { await caretInWord(middle); await page.keyboard.type(' ', { delay: 40 }); } },
      { name: 'anfang_mitte_ende', text: normal(`${letter}${join(`${target.slice(0, middle)}${letter}${target.slice(middle)}`)}${letter}`),
        edits: [{ oldFrom: 0, oldTo: 0, newFrom: 0, newTo: 1 }, { oldFrom: lead + middle, oldTo: lead + middle, newFrom: lead + middle + 1, newTo: lead + middle + 2 },
          { oldFrom: total, oldTo: total, newFrom: total + 2, newTo: total + 3 }],
        act: async () => {
          await caretInWord(middle); await page.keyboard.type(letter, { delay: 40 });
          await page.keyboard.press('Home'); await page.keyboard.type(letter, { delay: 40 });
          await page.keyboard.press('End'); await page.keyboard.type(letter, { delay: 40 });
        } },
      { name: 'loeschen', text: join(''), edits: [{ oldFrom: lead, oldTo: lead + target.length, newFrom: lead, newTo: lead }],
        act: async () => { await page.keyboard.press('Backspace'); } },
      // The whole line away: nothing of it may stay, on the page or in the file (PDFium broke off at an empty text, 2026-12-23).
      { name: 'zeile_loeschen', text: '', edits: [{ oldFrom: 0, oldTo: total, newFrom: 0, newTo: 0 }],
        act: async () => { await page.keyboard.press('Control+a'); await page.keyboard.press('Backspace'); } },
      { name: 'alles_loeschen_neu_tippen', text: 'gut Übergröße 5 € neu', edits: [{ oldFrom: 0, oldTo: total, newFrom: 0, newTo: letters('gut Übergröße 5 € neu').length }],
        act: async () => {
          await page.keyboard.press('Control+a'); await page.keyboard.press('Backspace');
          await stable(page, 3_000); // the emptied line is drawn before the new text begins
          await page.keyboard.type('gut Übergröße 5 € neu', { delay: 40 });
        } },
      { name: 'wort_fett', ...swap(target), restyled: true, act: async () => {
        const depth = await page.evaluate(() => document.querySelector<HTMLElement>('.oo-pdf-shell')?.dataset.historyDepth);
        await page.keyboard.press('Control+b');
        // The style is a change of its own: the field closes for it and opens again with the word marked. On a loaded machine that
        // takes seconds, and the picture "while typing" was taken before it. A key that does nothing ends the wait, too.
        await page.waitForFunction(before => { const shell = document.querySelector<HTMLElement>('.oo-pdf-shell');
          return shell?.dataset.historyDepth !== before && shell?.dataset.liveCommitCount === '0' && document.activeElement?.tagName === 'TEXTAREA'; }, depth, { timeout: 12_000 }).catch(() => {});
        // Bold off first asks the line's own letters, then another face: between the two nothing runs for a moment.
        const styled = () => page.evaluate(() => document.querySelector<HTMLElement>('.oo-pdf-shell')?.dataset.liveCommitCount === '0');
        for (let quiet = 0, started = Date.now(); quiet < 5 && Date.now() - started < 12_000; await page.waitForTimeout(200)) quiet = await styled() ? quiet + 1 : 0;
      } },
      { name: 'neue_zeile', text: oldText, below: 'Neue Zeile 12', edits: [{ oldFrom: total, oldTo: total, newFrom: total, newTo: total }],
        act: async () => { await page.keyboard.press('End'); await page.keyboard.press('Enter'); await page.keyboard.type('Neue Zeile 12', { delay: 40 }); } },
      // What random runs broke where every single step was right: a second step on a line the first one has just changed.
      { name: 'zeile_kleiner_verschoben', text: oldText, edits: [], whole: { moved: MOVE }, act: async () => { await step(smaller); await drag(MOVE); } },
      { name: 'zeile_farbe_kleiner', text: oldText, edits: [], whole: { color: '0.863 0.149 0.149' }, act: async () => { await step(red); await step(smaller); } },
    ];
    const historyDepth = () => page.evaluate(() => Number(document.querySelector<HTMLElement>('.oo-pdf-shell')?.dataset.historyDepth));
    // One step, and the next as soon as the bar shows it is done: a person sees the line change and goes on.
    const step = async (act: () => Promise<void>) => {
      const before = await historyDepth();
      await act();
      await page.waitForFunction(depth => Number(document.querySelector<HTMLElement>('.oo-pdf-shell')?.dataset.historyDepth) > depth, before, { timeout: 12_000 }).catch(() => {});
      await page.waitForTimeout(300);
    };
    const smaller = () => page.locator('.oo-pdf-mini-toolbar button[aria-label*="Decrease"]').first().click({ timeout: 8_000 });
    const red = async () => {
      await page.locator('.oo-pdf-mini-toolbar [aria-label="Text colour"]').first().click({ timeout: 8_000 });
      await page.locator('.oo-pdf-color-pop button[aria-label="Red"]').first().click({ timeout: 8_000 });
    };
    const wordSpot = async () => {
      const rect = await sheetBox(page, sheet); const zoom = rect.w / pageWidth;
      return { x: rect.x + (word.x0 + word.x1) / 2 * zoom, y: rect.y + (word.y0 + word.y1) / 2 * zoom };
    };
    const drag = ({ x, y }: { x: number; y: number }) => step(async () => {
      const from = await wordSpot();
      await page.mouse.move(from.x, from.y); await page.mouse.down();
      await page.mouse.move(from.x + x / 2, from.y + y / 2, { steps: 6 }); await page.mouse.move(from.x + x, from.y + y, { steps: 6 });
      await page.waitForTimeout(100); await page.mouse.up();
    });
    const field = () => page.evaluate(() => {
      const node = document.activeElement as HTMLTextAreaElement | null;
      return node?.tagName === 'TEXTAREA' ? { value: node.value, from: node.selectionStart, to: node.selectionEnd } : null;
    });
    // Arrow keys from the start of the selected word, as a person would.
    const caretInWord = async (offset: number) => {
      await page.keyboard.press('ArrowLeft');
      for (let step = 0; step < offset; step += 1) await page.keyboard.press('ArrowRight');
    };

    const chosenOnly = (process.env.TEXT_EDIT_ONLY || '').split(',').filter(Boolean);
    const leftOut = (name: string) => chosenOnly.length > 0 && !chosenOnly.some(part => `${kind}/${name}`.includes(part));
    position = await sheetBox(page, sheet);
    let base = await stable(page, 8_000);
    for (const operation of operations) {
      if (leftOut(operation.name)) continue;
      // Never left out in silence: that hid that an emptied line broke the editor. A line of one word is emptied by zeile_loeschen.
      if (!operation.text && operation.name !== 'zeile_loeschen') {
        write({ bedienung: `${kind}/${operation.name}`, ergebnis: 'nicht-anwendbar', grund: 'die Zeile hat nur dieses Wort, siehe zeile_loeschen' });
        continue;
      }
      let clean = false;
      if (bar !== !!(operation.restyled || operation.whole)) {
        bar = !bar;
        position = null;
        await start();
        await centre(page, sheet, (line.box.y + line.box.h / 2) / pageHeight);
        position = await sheetBox(page, sheet);
        base = await stable(page, 8_000);
      }
      const name = `${kind}/${operation.name}`; const stem = `${kind}-${operation.name}`;
      const shots = { bild_vorher: `${stem}-vorher.png`, bild_nachher: `${stem}-nachher.png` };
      const checks: Record<string, { ok: boolean; wert?: unknown }> = {}; const values: Record<string, unknown> = { zeichen: oldText.length };
      try {
        const rect = await sheetBox(page, sheet); const zoom = rect.w / pageWidth;
        const spot = { x: rect.x + (word.x0 + word.x1) / 2 * zoom, y: rect.y + (word.y0 + word.y1) / 2 * zoom };
        const strip = async (suffix: string, png?: Buffer) => {
          // Only the line and its neighbours go into the result folder.
          const top = Math.max(0, rect.y + (word.y0 - tall(line) * 1.6) * zoom); const bottom = Math.min(1250, rect.y + (word.y1 + tall(line) * 1.6) * zoom);
          const style = await page.addStyleTag({ content: TEXT_FIDELITY_CSS });
          const left = Math.max(0, rect.x);
          writeFileSync(testInfo.outputPath(`${stem}-${suffix}.png`), await page.screenshot({ animations: 'disabled',
            clip: { x: left, y: top, width: Math.min(1300, rect.x + rect.w) - left, height: bottom - top } }));
          await style.evaluate(node => (node as Element).remove());
        };
        await strip('vorher');
        const depth = await historyDepth();
        const previewStart = () => page.evaluate(() => (window as any).__fernworkTextEditPreviewLog?.length ?? 0);
        const opening = await previewStart();
        if (operation.whole) {
          // A click on the line that is still selected from the operation before opens its text, and a step there is for the word.
          for (let count = 0; count < 2; count += 1) await page.keyboard.press('Escape');
          await expect(page.locator('.oo-pdf-textbox.is-selected')).toHaveCount(0);
          await page.waitForTimeout(600);
          await page.mouse.click(spot.x, spot.y);
          await page.locator('.oo-pdf-mini-toolbar').first().waitFor({ state: 'visible', timeout: 15_000 });
          await page.waitForTimeout(400);
        } else await page.mouse.dblclick(spot.x, spot.y);
        if (!operation.whole) await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA', null, { timeout: 15_000 }).catch(() => {});
        // The word is selected a moment after the field opens; a slow machine gets its time.
        if (!operation.whole) await page.waitForFunction(() => {
          const node = document.activeElement as HTMLTextAreaElement | null;
          return node?.tagName === 'TEXTAREA' && node.selectionEnd > node.selectionStart;
        }, null, { timeout: 3_000 }).catch(() => {});
        // The first PDFium paint places the word selection using the drawn glyphs.
        if (!operation.whole) await page.waitForFunction(previewReadyInPage, opening, { timeout: 5_000 }).catch(() => {});
        const opened = operation.whole ? null : await field();
        if (operation.whole) await operation.act(); else checks.feld_oeffnet = { ok: !!opened };
        const from = await previewStart();
        if (opened) {
          const value = normal(opened.value);
          checks.feld_text = { ok: value === oldText, wert: letters(value) !== letters(oldText) ? 'andere Buchstaben' : value === oldText ? undefined
            : `${oldText.split(' ').length - value.split(' ').length} Leerzeichen fehlen` };
          const chosen = normal(opened.value.slice(opened.from, opened.to));
          checks.doppelklick_wort = { ok: chosen === target, wert: chosen.length - target.length };
          if (chosen !== target) {
            // Go on as a person would who selects the word by hand.
            const at = opened.value.indexOf(target);
            if (at < 0) throw Object.assign(new Error('Wort nicht im Feld'), { rot: true });
            await page.keyboard.press('Home');
            for (let step = opened.value.lastIndexOf('\n', at) + 1; step < at; step += 1) await page.keyboard.press('ArrowRight');
            for (let step = 0; step < target.length; step += 1) await page.keyboard.press('Shift+ArrowRight');
          }
          await operation.act();
          const typed = await field();
          const wanted = operation.below ? normal(`${operation.text} ${operation.below}`) : operation.text;
          checks.feld_nach_tippen = { ok: !!typed && normal(typed.value) === wanted,
            wert: typed && letters(typed.value) === letters(wanted) ? 'nur Leerzeichen' : undefined };
        }
        if (opened || operation.whole) {
          // Two equal pictures can both show an earlier key. A move, unlike typing, is already a committed step.
          const preview = await stable(page, 5_000, operation.whole ? () => idle(page) : () => page.evaluate(previewReadyInPage, from));
          await strip('tippen');
          values.vorschau = await page.evaluate(() => {
            const last = ((window as any).__fernworkTextEditPreviewLog || []).at(-1);
            const costs = ((window as any).__fernworkTextEditPreviewLog || []).slice(-40).map((entry: any) => Math.round(entry.costMs ?? (entry.timing?.writeMs + entry.timing?.renderMs))).filter(Number.isFinite).sort((a: number, b: number) => a - b);
            return last ? { route: last.route, reason: last.reason, tasten: costs.length, ms_mittel: costs[Math.floor(costs.length / 2)], ms_max: costs.at(-1) } : null;
          });
          // Click beside: a spot on the page without an object.
          const beside = await page.evaluate(({ i, y }) => {
            const rect = document.querySelectorAll('.oo-pdf-sheet')[i].getBoundingClientRect();
            const view = document.querySelector('.oo-pdf-viewport')!.getBoundingClientRect();
            const found: { x: number; y: number; d: number }[] = [];
            for (let px = Math.max(rect.left, view.left) + 12; px < Math.min(rect.right, view.right) - 12; px += 30) {
              for (let py = Math.max(rect.top, view.top) + 90; py < Math.min(rect.bottom, view.bottom) - 60; py += 24) {
                const node = document.elementFromPoint(px, py);
                if (node?.closest('.oo-pdf-sheet') && !node.closest('[data-selection-key], button, textarea')) found.push({ x: px, y: py, d: Math.abs(py - y) });
              }
            }
            const far = found.filter(point => point.d > 60).sort((a, b) => a.d - b.d);
            return far[0] || found[0] || { x: Math.max(view.left + 4, rect.left - 12), y: y + 80, d: 0 };
          }, { i: sheet, y: spot.y });
          const clicked = Date.now();
          await page.mouse.click(beside.x, beside.y);
          // The editor may ask for another font; a person takes the one it offers. That it asked is recorded.
          const offered = page.getByRole('button', { name: /^Use / }).first();
          const done = await stable(page, 40_000, async () => {
            if (await offered.isVisible().catch(() => false)) {
              values.schriftfrage = true;
              await offered.click();
              await page.waitForTimeout(500);
              return false;
            }
            return idle(page);
          }, () => idle(page));
          values.ms_bis_fertig = done.ms; values.uebernommen_ms = Date.now() - clicked;
          await strip('nachher');
          const top = word.y0 - tall(line) * 0.35; const further = operation.below && readable ? linePitch(originalGlyphs, oldLine) ?? oldLine[0].em * 1.4 : 0;
          const zoomed = (await sheetBox(page, sheet)).w / pageWidth; const moved = { x: (operation.whole?.moved?.x ?? 0) / zoomed, y: (operation.whole?.moved?.y ?? 0) / zoomed };
          const bottom = word.y1 + tall(line) * 0.35 + further * 1.15 + moved.y + (moved.y ? 5 : 0);
          const band = { x0: Math.max(done.image.ox, line.box.x), x1: Math.min(pageWidth, line.box.x + line.box.w * 1.3), y0: word.y0 - 1, y1: word.y1 + 1 + further };
          checks.fertig = { ok: done.ruhig };
          const steps = operation.whole ? await historyDepth() - depth : 1;
          if (operation.whole) checks.zwei_schritte = { ok: steps === 2, wert: steps };
          const changed = inkDifference(done.image, base.image, { ...band, slack: 0 }) ?? 1;
          const shownWhileTyping = inkDifference(preview.image, base.image, { ...band, slack: 0 }) ?? 1;
          checks.seite_geaendert = { ok: changed > 0.01, wert: Math.round(changed * 100) / 100 };
          checks.vorschau_neu = { ok: shownWhileTyping > Math.min(0.01, changed / 3), wert: Math.round(shownWhileTyping * 100) / 100 };
          const jump = inkDifference(done.image, preview.image, { ...band, slack: 1 }) ?? 0;
          checks.vorschau_gleich_ergebnis = { ok: jump <= LIMITS.previewInk, wert: Math.round(jump * 100) / 100 };
          const rest = differingOutside(base.image, done.image, top, bottom);
          checks.rest_der_seite = { ok: rest <= LIMITS.restPixels, wert: rest };
          let roomBox: { x0: number; x1: number; y0: number; y1: number } | null = null;

          // ---- Save, judge the file ------------------------------------------------------------------------------
          await page.evaluate(() => { (window as any).__saved = null; });
          // A broken document cannot be saved: the button stays off, and without a limit the run stood here until the test ended.
          await page.getByRole('button', { name: 'Save PDF', exact: true }).first().click({ timeout: 30_000 });
          await page.waitForFunction(() => (window as any).__saved, null, { timeout: 60_000 });
          const saved = testInfo.outputPath(`${stem}.pdf`);
          writeFileSync(saved, Buffer.from(await page.evaluate(() => {
            const bytes = new Uint8Array((window as any).__saved); let text = '';
            for (let index = 0; index < bytes.length; index += 0x8000) text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
            return btoa(text);
          }), 'base64'));
          if (readable && !operation.text) {
            // Letters still standing on the old line's baseline, where it stood.
            const left = letters(glyphLine(await mupdfGlyphs(saved, entry.page), { baseline: oldLine[0].y, em: oldLine[0].em, x0: line.words[0].x0, x1: line.words.at(-1)!.x1 }).map(item => item.text).join(''));
            checks.zeile_leer = { ok: left.length === 0, wert: left.length };
          } else if (readable && operation.whole) {
            const newGlyphs = await mupdfGlyphs(saved, entry.page);
            Object.assign(checks, judgeWholeLine({ oldText, oldLine, originalGlyphs, newGlyphs, moved, color: operation.whole.color }).checks);
            const lost = lostGlyphs(originalGlyphs, newGlyphs, oldLine);
            checks.andere_zeilen = { ok: lost === 0, wert: lost };
          } else if (readable) {
            const newGlyphs = await mupdfGlyphs(saved, entry.page);
            const verdict = judgeLine({ oldText, newText: operation.text, oldLine, newGlyphs, edits: operation.edits, restyled: operation.restyled, redrawn: operation.restyled || !!operation.below,
              before: base.image, after: done.image, popplerBefore, popplerAfter: await popplerPage(saved, entry.page, 2),
              box: { y0: word.y0 - 1, y1: word.y1 + 1 } });
            Object.assign(checks, verdict.checks); Object.assign(values, verdict.info);
            if (operation.below || operation.restyled) {
              const lost = lostGlyphs(originalGlyphs, newGlyphs, oldLine);
              checks.andere_zeilen = { ok: lost === 0, wert: lost };
            }
            if (operation.below) {
              const added = judgeNewLine({ text: operation.below, oldText, oldLine, originalGlyphs, newGlyphs });
              // The text right below goes down by the new line: that and nothing else, in the file and on the screen.
              const room = judgeRoomBelow({ oldLine, added: added.line, originalGlyphs, newGlyphs });
              checks.andere_zeilen = { ok: room.lost === 0, wert: room.lost };
              if (room.box) {
                values.nachgerueckt = { zeichen: room.moved, zeilen: room.rows, um: Math.round(room.down * 10) / 10 };
                roomBox = room.box;
                const rest = differingOutside(base.image, done.image, top, bottom, room.box);
                checks.rest_der_seite = { ok: rest <= LIMITS.restPixels, wert: rest };
              }
              Object.assign(checks, added.checks);
              if (added.line) {
                const look = await judgeStyle({ file, saved, page: entry.page, glyphs: originalGlyphs, oldLine, newLine: added.line, edits: [{ oldFrom: total, newFrom: 0, newTo: letters(operation.below).length }] });
                for (const [check, value] of Object.entries(look)) checks[`neue_zeile_${check}`] = value;
              }
            }
            if (checks.text_gespeichert?.ok && operation.name.startsWith('wort_') && !operation.restyled) {
              Object.assign(checks, await judgeStyle({ file, saved, page: entry.page, glyphs: originalGlyphs, oldLine, newLine: verdict.line, edits: operation.edits }));
            }
          } else values.glyphen_unlesbar = true;
          const savedWords = (await popplerWords(saved, entry.page)).words.map(item => normal(item.text)).join(' ');
          if (operation.text && !operation.whole) checks.poppler_text = { ok: savedWords.includes(operation.text) || (await popplerText(saved, entry.page)).includes(operation.text), wert: letters(savedWords).includes(letters(operation.text)) ? 'nur Leerzeichen' : undefined };

          if (operation.name === 'wort_fremde_zeichen' || operation.below || operation.restyled || operation.whole) {
            const second = await fresh();
            try {
              await open(second, saved); await centre(second, sheet, (line.box.y + line.box.h / 2) / pageHeight);
              const again = await stable(second, 15_000);
              const seen = roomBox ? { x0: Math.max(done.image.ox, Math.min(band.x0, roomBox.x0)), x1: Math.min(pageWidth, Math.max(band.x1, roomBox.x1)), y0: band.y0, y1: roomBox.y1 } : band;
              const gone = inkDifference(done.image, again.image, { ...seen, slack: 1 }) ?? 0;
              checks.neu_geoeffnet = { ok: gone <= LIMITS.reopenInk, wert: Math.round(gone * 100) / 100 };
            } finally { await second.context().close(); }
          }

          // ---- Undo and redo -------------------------------------------------------------------------------------
          // A step whose picture is not there yet is red; whether it came later, and what the editor held, says if the key was
          // lost or the picture late.
          const late = async (wanted: Picture) => {
            const state = await page.evaluate(() => { const shell = document.querySelector<HTMLElement>('.oo-pdf-shell'); return { tiefe: shell?.dataset.historyDepth,
              laufend: shell?.dataset.liveCommitCount, fokus: document.activeElement?.tagName, revision: (window as any).__fernworkPdfSession?.revision }; });
            const from = Date.now(); let left = -1;
            while (Date.now() - from < 6000) { left = differingOutside(wanted, (await picture(page)).image, 0, -1); if (left <= LIMITS.restPixels) break; await page.waitForTimeout(200); }
            return { ...state, spaeter_da: left <= LIMITS.restPixels, nach_ms: Date.now() - from };
          };
          const history = async (key: string) => {
            let last = done;
            for (let count = 0; count < Math.max(1, steps); count += 1) { await page.keyboard.press(key); last = await stable(page, 15_000, () => idle(page)); }
            return last;
          };
          const undone = await history('Control+z');
          const undo = differingOutside(base.image, undone.image, 0, -1);
          checks.undo = { ok: undo <= LIMITS.restPixels, wert: undo };
          if (!checks.undo.ok) values.undo_verlauf = { gewartet: undone.ms, ...await late(base.image) };
          // The whole page of a deviation outside the line: the strips do not show it.
          const evidence = (name: string, expected: Buffer, got: Buffer) => {
            writeFileSync(testInfo.outputPath(`${stem}-${name}-soll.png`), expected); writeFileSync(testInfo.outputPath(`${stem}-${name}-ist.png`), got);
          };
          if (!checks.undo.ok) evidence('undo', base.png, undone.png);
          const redone = await history('Control+y');
          const redo = differingOutside(done.image, redone.image, 0, -1);
          checks.redo = { ok: redo <= LIMITS.restPixels, wert: redo };
          if (!checks.redo.ok) values.redo_verlauf = { gewartet: redone.ms, ...await late(done.image) };
          if (!checks.redo.ok) evidence('redo', done.png, redone.png);
          if (!checks.rest_der_seite.ok) evidence('rest', base.png, done.png);
          if (checks.undo.ok && checks.redo.ok) {
            const back = await history('Control+z');
            clean = back.ruhig && differingOutside(base.image, back.image, 0, -1) === 0;
          }
        }
        const bad = Object.entries(checks).filter(([, check]) => !check.ok).map(([check]) => check);
        write({ bedienung: name, ergebnis: bad.length ? 'rot' : 'ok', grund: bad.join(','), messwerte: { ...values, ...checks }, ...shots });
      } catch (error: any) {
        const red = !!error.rot;
        const bad = Object.entries(checks).filter(([, check]) => !check.ok).map(([check]) => check);
        write({ bedienung: name, ergebnis: red ? 'rot' : 'fehler', grund: [...bad, String(error.message).split('\n')[0].slice(0, 200)].join(','),
          messwerte: { ...values, ...checks }, ...shots });
      }
      // Every operation starts from the untouched page: undone exactly, or opened anew.
      if (clean) continue;
      position = null;
      await start();
      await centre(page, sheet, (line.box.y + line.box.h / 2) / pageHeight);
      position = await sheetBox(page, sheet);
      base = await stable(page, 8_000);
    }
    await page!.context().close();
    const planned = operations.filter(operation => !leftOut(operation.name)).map(operation => `${kind}/${operation.name}`);
    // Everything that is off, known or not: scripts/text-edit-offen.mjs compares the list with it.
    await testInfo.attach('abweichungen.json', { body: JSON.stringify({ datei: own.length ? entry.producer : entry.id, gemessen: measured, rot: failures }), contentType: 'application/json' });
    expect(written, 'every planned operation has one result').toEqual(planned);
    if (process.env.TEXT_EDIT_MEASURE_ONLY) return;
    const { neu, weg } = judgeEdits(own.length ? {} : known, entry.id, failures, measured);
    expect.soft(weg, 'known deviations that are gone: take them out (node scripts/text-edit-offen.mjs)').toEqual([]);
    expect(neu, 'edits that look wrong and are not known').toEqual([]);
  });
}
