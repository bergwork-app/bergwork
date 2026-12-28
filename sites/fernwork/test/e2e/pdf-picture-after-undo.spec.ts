import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { openPagesPanel, openPdfTools, selectAllObjects, uploadPdf } from './util';
import { settle, surfaceOf } from './support/text-over-shape';

// picture-late-after-undo (2026-12-23): after Ctrl+Z or Ctrl+Y the editor was done while the page still showed the old
// picture, for up to 1.5 s. The tests do not wait for a slow machine: they hold back what the workers draw, and look at
// the order of the requests.

type Request = { type: string; page: number | null; warm: boolean; at: number; done: number };
declare global { interface Window { __workerRequests: Request[]; __holdPictures: boolean; __releasePictures: () => void } }

/** Every request to a PDFium worker with the place of its sending and its answer in one count; drawn pictures can be held. */
function watchWorkers() {
  let place = 0;
  const held: (() => void)[] = [], Base = window.Worker;
  window.__workerRequests = [];
  window.__holdPictures = false;
  window.__releasePictures = () => { window.__holdPictures = false; held.splice(0).forEach(deliver => deliver()); };
  window.Worker = class extends Base {
    sent = new Map<string, Request>();
    addEventListener(type: string, listener: any, options?: any) {
      super.addEventListener(type, type !== 'message' ? listener : (event: MessageEvent) => {
        const answer = event.data, request = answer && typeof answer === 'object' && 'ok' in answer ? this.sent.get(answer.requestId) : undefined;
        const deliver = () => { if (request) request.done = place += 1; listener.call(this, event); };
        if (window.__holdPictures && request?.type === 'render' && !request.warm) held.push(deliver); else deliver();
      }, options);
    }
    postMessage(message: any, transfer?: any) {
      if (message?.requestId) {
        const request = { type: message.type, page: message.payload?.pageIndex ?? null, warm: message.payload?.scale === 0.02, at: place += 1, done: 0 };
        this.sent.set(message.requestId, request);
        window.__workerRequests.push(request);
      }
      super.postMessage(message, transfer);
    }
  };
}

const LINE = 'Erste Zeile';
async function open(page: Page, info: TestInfo, pages: number) {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < pages; index += 1) {
    const sheet = pdf.addPage([400, 300]);
    sheet.drawText(LINE, { x: 40, y: 240, size: 18, font });
    sheet.drawText(`Seite ${index + 1}`, { x: 40, y: 60, size: 14, font });
  }
  const file = info.outputPath('pages.pdf');
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  await page.addInitScript(watchWorkers);
  await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); });
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 60_000 }).toBe('open');
  await selectAllObjects(page);
  await settle(page);
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision));
const shown = async (page: Page) => Number(await surfaceOf(page).getAttribute('data-shown-revision'));
const shell = (page: Page) => page.locator('.oo-pdf-shell');
const note = (page: Page) => page.locator('.oo-pdf-apply-status');
async function changeLine(page: Page) {
  const box = (await surfaceOf(page).boundingBox())!, before = await revision(page);
  await page.mouse.dblclick(box.x + box.width * 80 / 400, box.y + box.height * 55 / 300);
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.type(' neu');
  await page.mouse.click(box.x + box.width * 380 / 400, box.y + box.height * 180 / 300);
  await expect.poll(() => revision(page)).toBeGreaterThan(before);
  await settle(page);
  await expect.poll(async () => await shown(page) === await revision(page)).toBe(true);
}

for (const slower of [1, 6]) test(`Undo and Redo are not done before their picture is on screen (CPU ${slower}x slower)`, async ({ page }, info) => {
  test.setTimeout(180_000);
  await open(page, info, 1);
  await changeLine(page);
  if (slower > 1) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: slower });
  for (const key of ['ControlOrMeta+z', 'ControlOrMeta+y']) {
    const before = await revision(page);
    await page.evaluate(() => { window.__holdPictures = true; });
    await page.keyboard.press(key);
    await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
    await expect(shell(page)).toHaveAttribute('data-live-commit-count', '0', { timeout: 30_000 });
    expect(await shown(page), 'the page still shows the old picture').toBe(before);
    await expect(shell(page), 'the editor knows that').toHaveAttribute('data-picture-pending', 'true');
    await expect(note(page), 'and says so').toBeVisible();
    await page.evaluate(() => window.__releasePictures());
    await expect.poll(() => shown(page), { timeout: 30_000 }).toBe(before + 1);
    await expect(shell(page)).not.toHaveAttribute('data-picture-pending');
    await expect(note(page)).toHaveCount(0);
  }
});

test('the picture is asked for as soon as the step is done, and only for the page that changed', async ({ page }, info) => {
  await open(page, info, 8);
  await openPagesPanel(page);
  await expect(page.locator('.oo-pdf-page-surface').first()).toBeVisible();
  await settle(page);
  await changeLine(page);
  for (const key of ['ControlOrMeta+z', 'ControlOrMeta+y']) {
    const before = await revision(page);
    await page.evaluate(() => { window.__workerRequests.length = 0; });
    await page.keyboard.press(key);
    await expect.poll(() => shown(page), { timeout: 30_000 }).toBe(before + 1);
    await settle(page);
    const requests = await page.evaluate(() => window.__workerRequests);
    const pictures = requests.filter(request => request.type === 'render' && !request.warm);
    expect([...new Set(pictures.map(request => request.page))], `${key}: pages drawn again`).toEqual([0]);
    const inspected = requests.filter(request => request.type === 'inspectPage' && request.done).map(request => request.done);
    expect(pictures[0].at, `${key}: asked for before the page is read again`).toBeLessThan(Math.min(...inspected));
  }
});
