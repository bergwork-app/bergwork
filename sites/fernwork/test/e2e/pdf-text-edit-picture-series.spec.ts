import { expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEXT_FIDELITY_CSS } from '../../../../packages/pdf-editor/scripts/text-fidelity-target.mjs';
import { differing, judgeSeries } from '../support/picture-series.mjs';
import { decodePng, popplerWords } from '../support/text-edit-measure.mjs';
import { openPdfTools, resetAppState, uploadPdf } from './util';

// Films a line of text from the click beside it until its picture is final: when is the right picture there, how long does a
// wrong one stand (another font, cut letters), and did the editor say it was done meanwhile? A measurement, green as long as it can
// measure; compare two states with scripts/text-edit-series.mjs. Lines: test/fixtures/text-edit-series.json.
//   run-queued.sh <sha> spec test/e2e/pdf-text-edit-picture-series.spec.ts --workers=1 --repeat-each=3 [--grep=marathon]
// One worker: several survey maps at once took the whole Oracle machine down to load 99 (2026-12-23), and the times mean nothing then.
//   TEXT_SERIES_FILE=/path/x.pdf TEXT_SERIES_WORD=Word [TEXT_SERIES_PAGE=2 TEXT_SERIES_NTH=0]    a line of your own, not on Oracle
type Line = { name: string; file: string; page: number; word: string; nth?: number };
const own = process.env.TEXT_SERIES_FILE;
const lines: Line[] = own ? [{ name: 'own', file: path.resolve(own), page: Number(process.env.TEXT_SERIES_PAGE || 1), word: process.env.TEXT_SERIES_WORD || '', nth: Number(process.env.TEXT_SERIES_NTH || 0) }]
  : JSON.parse(readFileSync(fileURLToPath(new URL('../fixtures/text-edit-series.json', import.meta.url)), 'utf8')).lines;
const locate = (file: string) => [file, ...[process.env.BERGWORK_PDF_CORPUS, path.join(os.homedir(), 'fw', 'pdf-corpus'), path.join(os.homedir(), 'fw', 'text-corpus'), path.join(os.homedir(), 'Workspace', 'bergwork-pdf-corpus')]
  .filter(Boolean).map(root => path.join(root!, file))].find(existsSync);
const LIMIT = 150_000, QUIET = 5_000; // ms after the click at most; so long nothing may change before the picture counts as final

test.use({ viewport: { width: 1300, height: 1000 }, deviceScaleFactor: 2, trace: 'off', video: 'off', screenshot: 'off' });

async function openAt(page: Page, pdf: string, line: Line, word: { x0: number; y0: number }, pageWidth: number) {
  await resetAppState(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, pdf);
  await page.waitForFunction(() => (window as any).__fernworkPdfSession?.status === 'open', null, { timeout: 120_000 });
  await page.getByRole('button', { name: 'Edit PDF', exact: true }).first().click();
  const sheet = page.locator('.oo-pdf-sheet').nth(line.page - 1);
  await sheet.waitFor({ state: 'attached', timeout: 60_000 });
  await sheet.evaluate((node, share) => {
    const box = node.getBoundingClientRect(), view = node.closest('.oo-pdf-viewport')!, port = view.getBoundingClientRect();
    view.scrollBy({ top: box.top + share.y * box.width - (port.top + port.height / 2), left: box.left + share.x * box.width - (port.left + port.width / 2), behavior: 'instant' as ScrollBehavior });
  }, { x: word.x0 / pageWidth, y: word.y0 / pageWidth });
  await sheet.locator('.oo-pdf-textbox').first().waitFor({ state: 'attached', timeout: 60_000 });
  return sheet;
}

test.describe('a changed line until its final picture', { tag: '@weekly' }, () => {
  test.skip(!['all', undefined].includes(process.env.PW_SPEC_SET), 'a measurement, run by name');
  for (const line of lines) for (const op of ['space', 'delete'] as const) test(`${line.name} ${op}`, async ({ page, browser, baseURL }, info) => {
    test.setTimeout(900_000);
    const file = locate(line.file);
    test.skip(!file, 'corpus file missing (apps/bergwork-pdf/tests/corpus/fetch-corpus.mjs)');
    const { width, words } = await popplerWords(file!, line.page);
    const word = words.filter((item: any) => item.text === line.word)[line.nth ?? 0];
    expect(word, `Poppler reads "${line.word}" on page ${line.page}`).toBeTruthy();
    const place = async (target: Page, sheet: Awaited<ReturnType<typeof openAt>>) => {
      const box = (await sheet.boundingBox())!, zoom = box.width / width, tall = Math.max(8, (word.y1 - word.y0) * zoom);
      const x = box.x + (word.x0 + word.x1) / 2 * zoom, y = box.y + (word.y0 + word.y1) / 2 * zoom, wide = Math.max(240, (word.x1 - word.x0) * zoom * 3);
      const left = Math.max(0, x - wide), top = Math.max(0, y - tall * 2.2);
      return { x, y, tall, clip: { x: left, y: top, width: Math.min(1300, x + wide) - left, height: tall * 4.4 } };
    };
    // Two equal pictures a second apart, so a heavy page has drawn before anything is compared.
    const rest = async (target: Page, clip: any) => {
      let last = await target.screenshot({ clip, animations: 'disabled', caret: 'hide' });
      for (let i = 0; i < 40; i += 1) { await target.waitForTimeout(1000); const next = await target.screenshot({ clip, animations: 'disabled', caret: 'hide' }); if (next.equals(last)) break; last = next; }
      return last;
    };

    const sheet = await openAt(page, file!, line, word, width);
    const style = await page.addStyleTag({ content: TEXT_FIDELITY_CSS }); // hides the frames, and all of the bars
    await page.waitForTimeout(1500);
    const at = await place(page, sheet), before = await rest(page, at.clip);
    await page.mouse.dblclick(at.x, at.y);
    await page.waitForFunction(() => { const node = document.activeElement as HTMLTextAreaElement | null; return node?.tagName === 'TEXTAREA' && node.selectionEnd > node.selectionStart; }, null, { timeout: 30_000 });
    await page.waitForTimeout(400);
    const chosen = await page.evaluate(() => { const node = document.activeElement as HTMLTextAreaElement; return node.value.slice(node.selectionStart, node.selectionEnd).trim(); });
    expect(chosen, 'the double click takes the word').toBe(line.word);
    if (op === 'space') {
      await page.keyboard.press('ArrowLeft');
      for (let i = 0; i < Math.floor(line.word.length / 2); i += 1) await page.keyboard.press('ArrowRight');
      await page.keyboard.type(' ');
    } else await page.keyboard.press('Backspace');
    await page.waitForTimeout(1500);
    const typing = await page.screenshot({ clip: at.clip, animations: 'disabled', caret: 'hide' });

    const sheetBox = (await sheet.boundingBox())!;
    const state = () => page.evaluate(() => {
      const shell = document.querySelector<HTMLElement>('.oo-pdf-shell');
      return { open: shell?.dataset.liveCommitCount ?? null, pending: shell?.dataset.picturePending ?? null, field: document.activeElement?.tagName === 'TEXTAREA', revision: (window as any).__fernworkPdfSession?.revision ?? null,
        shown: document.querySelector<HTMLElement>('.oo-pdf-page-surface')?.dataset.shownRevision ?? null,
        locked: [...document.querySelectorAll('[role="alert"]')].map(node => node.textContent ?? '').find(text => text.includes('Editing and export paused')) ?? null };
    });
    const quiet = (now: Awaited<ReturnType<typeof state>>) => now.open === '0' && !now.pending && !now.field;
    const click = Date.now(), shots: { from: number; to: number; png: Buffer; a: any; b: any }[] = [];
    await page.mouse.click(Math.max(3, sheetBox.x - 12), at.y + at.tall * 6);
    let changed = click, revision = 0;
    while (Date.now() - click < LIMIT) {
      const a = await state(), from = Date.now() - click, png = await page.screenshot({ clip: at.clip, animations: 'disabled', caret: 'hide' }), to = Date.now() - click, b = await state();
      if (!shots.length || !png.equals(shots.at(-1)!.png) || JSON.stringify(b) !== JSON.stringify(shots.at(-1)!.b)) changed = Date.now();
      shots.push({ from, to, png, a, b });
      revision = Math.max(revision, Number(b.revision) || 0);
      if (b.locked) break;
      if (revision > 0 && quiet(b) && Date.now() - changed > QUIET) break;
      await page.waitForTimeout(60);
    }

    // The editor gave up on the edit: no final picture to compare with, and the thing to see is the reason.
    const locked = shots.at(-1)!.b.locked;
    if (locked) await info.attach('series.json', { body: JSON.stringify({ line: line.name, op, fehlt: `gesperrt: ${locked}` }), contentType: 'application/json' });
    expect(locked, 'the editor locked itself after the edit').toBeNull();

    // The final picture has to be the one of the saved file, else "right" would only mean "last".
    await style.evaluate(node => (node as Element).remove());
    const started = Date.now(), arrives = page.waitForEvent('download', { timeout: 150_000 }); // a map takes its time
    arrives.catch(() => {});
    await page.getByRole('button', { name: 'Save PDF', exact: true }).click({ timeout: 60_000 });
    const saved = info.outputPath('saved.pdf');
    await (await arrives).saveAs(saved);
    const saving = Date.now() - started;
    const other = await (await browser.newContext({ baseURL, viewport: { width: 1300, height: 1000 }, deviceScaleFactor: 2 })).newPage();
    const again = await openAt(other, saved, line, word, width);
    await other.addStyleTag({ content: TEXT_FIDELITY_CSS });
    await other.waitForTimeout(1500);
    const there = await place(other, again), reopened = await rest(other, { ...there.clip, width: at.clip.width, height: at.clip.height });
    await other.context().close();

    // When the edit was in the document and no commit open any more, for good.
    const waiting = shots.map(shot => shot.b.open !== '0' || !(Number(shot.b.revision) > 0)).lastIndexOf(true), taken = shots[waiting + 1]?.to ?? null;
    const final = decodePng(shots.at(-1)!.png), old = decodePng(before);
    const frames = shots.map(shot => { const picture = decodePng(shot.png); return { from: shot.from, to: shot.to, off: differing(picture, final), moved: differing(picture, old), quiet: quiet(shot.a) && quiet(shot.b) }; });
    const verdict = judgeSeries(frames), result = { line: line.name, op, file: own ? 'own' : line.file, ...verdict, kinds: undefined, bilder: shots.length,
      vorschau_beim_tippen: differing(decodePng(typing), old) > 20, wie_gespeichert: differing(final, decodePng(reopened)) <= 20, uebernommen_ms: taken, speichern_ms: saving, beendet: shots.at(-1)!.to < LIMIT };

    // The board: the old line, then every picture that was new, with its time and what the editor said.
    const rows = shots.filter((shot, i) => !i || !shot.png.equals(shots[i - 1].png)).map(shot => { const i = shots.indexOf(shot);
      return { label: `${(shot.from / 1000).toFixed(1)} s ${verdict.kinds[i]}${verdict.kinds[i] === 'falsch' && frames[i].quiet ? ', sagt fertig' : ''}`, png: shot.png, red: verdict.kinds[i] === 'falsch' }; });
    const board = await (await browser.newContext({ viewport: { width: 980, height: 200 } })).newPage();
    await board.setContent(`<body style="margin:8px;font:13px sans-serif;background:#c8cdd7"><b>${line.name} ${op}: ${verdict.richtig_ab === null ? 'nie richtig' : `richtig ab ${(verdict.richtig_ab / 1000).toFixed(1)} s`}, falsch ${(verdict.falsch_ms / 1000).toFixed(1)} s, fertig gemeldet, aber falsch: ${verdict.fertig_aber_falsch} Bilder</b>${
      [{ label: 'vorher', png: before, red: false }, { label: 'beim Tippen', png: typing, red: false }, ...rows, { label: 'gespeichert, neu geöffnet', png: reopened, red: false }]
        .map(row => `<div style="display:flex;gap:8px;margin-top:6px;align-items:center"><span style="width:200px;color:${row.red ? '#a00' : '#000'}">${row.label}</span><img style="width:740px" src="data:image/png;base64,${row.png.toString('base64')}"></div>`).join('')}</body>`);
    await info.attach(`tafel-${line.name}-${op}.png`, { body: await board.screenshot({ fullPage: true }), contentType: 'image/png' });
    await board.context().close();
    await info.attach('series.json', { body: JSON.stringify({ ...result, frames: frames.map((frame, i) => ({ ...frame, kind: verdict.kinds[i], ...shots[i].b })) }), contentType: 'application/json' });
    console.log(`[series] ${JSON.stringify(result)}`);
    expect(revision, 'the edit was taken over').toBeGreaterThan(0);
  });
});
