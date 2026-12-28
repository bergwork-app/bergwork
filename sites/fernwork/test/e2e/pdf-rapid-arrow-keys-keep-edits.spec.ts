// Rapid arrow keys keep every edit (rapid-arrow-keys-recovery-bytes-unavailable, release blocker): a burst of arrow
// presses without a pause (as a held key) on a drawn rectangle (with and without Shift) and on a line of the PDF's own
// text. On main 052c05091b a burst sometimes ended in "PDF recovery resource bytes are unavailable" and "This change was
// not applied because the edit queued before it failed", with the canvas left on an older position. Here no error toast
// may show, and the object ends where the presses put it. And when an edit of a burst is refused all the same (the
// worker refuses one, or the journal cannot write the pending records or the committed markers of three moves, as in
// the field), the failure shows, the canvas and the object agree afterwards (nothing stays silently on an older
// position) and the next press moves again. A committed marker that cannot be written leaves the move in place (PDFium
// has made it); until a later save writes it the editor says crash recovery is limited.
import { test, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, selectAllObjects, selectPdfTool, uploadPdf } from './util';
import { decodePng } from '../helpers/drag-composition-pixels';
import { recordToasts, shippedDefaults } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
test.describe.configure({ timeout: 120_000 });

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision ?? -1));

async function open(page: Page, info: TestInfo, { blank = false } = {}) {
  const file = info.outputPath('rapid-arrows.pdf');
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([595, 520]);
  if (!blank) sheet.drawText('A line in the middle of the page', { x: 90, y: 470, size: 14,
    font: await doc.embedFont(StandardFonts.Helvetica), color: rgb(0, 0, 0) });
  if (!blank) sheet.drawRectangle({ x: 90, y: 300, width: 110, height: 80, color: rgb(0.2, 0.45, 0.85) });
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  const surface = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
  await expect(surface.locator('canvas.oo-pdf-page-canvas')).toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
  await selectAllObjects(page);
  return surface;
}

/** A rectangle drawn with the Rect tool (about 100 × 80 px) near the top left, selected. */
async function drawRect(page: Page, surface: Locator) {
  const sheet = (await surface.boundingBox())!;
  await selectPdfTool(page, 'Rect');
  const before = await revision(page);
  const from = { x: sheet.x + 120, y: sheet.y + 60 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 100, from.y + 80, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
  const rect = surface.locator('.oo-pdf-object.type-rect').last();
  await expect(rect).toHaveClass(/is-selected/);
  await selectAllObjects(page);
  return rect;
}

const cases = {
  'Shift+Arrow on a drawn rectangle': { keys: ['Shift+ArrowRight', 'Shift+ArrowDown'], presses: 90, minMove: 200,
    make: (page: Page, surface: Locator) => drawRect(page, surface) },
  'Arrow on a drawn rectangle': { keys: ['ArrowRight', 'ArrowDown'], presses: 90, minMove: 45,
    make: (page: Page, surface: Locator) => drawRect(page, surface) },
  'Shift+Arrow on a line of PDF text': { keys: ['Shift+ArrowRight', 'Shift+ArrowDown'], presses: 25, minMove: 125,
    make: async (_page: Page, surface: Locator) => surface.locator('.oo-pdf-textbox[data-source-text*="middle of the page"]').first() },
} as const;

for (const [name, spec] of Object.entries(cases)) {
  test(`rapid keys keep every edit: ${name}`, async ({ page }, info) => {
    const recorder = await recordToasts(page);
    const surface = await open(page, info);
    const object = await spec.make(page, surface);
    await expect(object).toBeVisible();
    await page.keyboard.press('Escape');
    await object.click();
    await expect(object).toHaveClass(/is-selected/);
    await page.waitForTimeout(500);
    await object.focus();
    const start = (await object.boundingBox())!;
    recorder.toasts.splice(0);
    for (const key of spec.keys) {
      for (let press = 0; press < spec.presses; press += 1) await page.keyboard.press(key);
    }
    // Let every queued commit and the periodic checkpoint after it settle.
    await page.evaluate(() => (window as any).__fernworkPdfSession?.kernel?.idle?.());
    await page.waitForTimeout(1500);
    const errors = recorder.toasts.filter(toast => toast.type === 'error' || /unavailable|not applied/i.test(toast.text));
    const lost = errors.filter(toast => /recovery resource bytes are unavailable/i.test(toast.text)).length;
    const refused = errors.filter(toast => /not applied because the edit queued before it failed/i.test(toast.text)).length;
    info.annotations.push({ type: 'rapid-keys', description: `lost=${lost} refused=${refused} errors=${errors.length}` });
    console.log(`RAPID ${name}: lost=${lost} refused=${refused} errors=${errors.length} pageErrors=${recorder.errors.length}`);
    await page.screenshot({ path: info.outputPath('after.png') });
    expect(errors.map(toast => toast.text).slice(0, 3), `${name}: error toasts (${errors.length})`).toEqual([]);
    // The object ends well past its start (a Shift burst on the rectangle stops at the page edge's grab area).
    const end = (await object.boundingBox())!;
    const moved = { x: end.x - start.x, y: end.y - start.y };
    expect(moved.x, `${name}: moved right`).toBeGreaterThan(spec.minMove);
    expect(moved.y, `${name}: moved down`).toBeGreaterThan(spec.minMove);
  });
}

// Once `armed` is set: `worker` - the worker refuses the 6th transaction (as one it cannot apply) before it changes
// anything; `pending` / `marker` - the 4th to 6th writes of the journal record that end in a pending record (before the
// engine may commit) or in a committed marker (after it did) fail (IndexedDB).
type Failure = 'worker' | 'pending' | 'marker';
async function installMoveRefuser(page: Page, how: Failure) {
  await page.addInitScript(how => {
    const NativeWorker = window.Worker;
    const controls = { armed: false, nth: 6, seen: 0, refused: 0, writes: 0 };
    (window as any).__rapidKeysRefuser = controls;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: any[]) {
      const last = args[0]?.entries?.at?.(-1)?.status;
      const kind = last === 'pending' ? 'pending' : last === 'committed' ? 'marker' : '';
      if (how === kind && controls.armed && this.name === 'sessions' && this.transaction.db.name === 'oo-pdf-engine-journal') {
        controls.writes += 1;
        if (controls.writes >= 4 && controls.writes <= 6) {
          controls.refused += 1;
          throw new DOMException('Injected journal write failure.', 'UnknownError');
        }
      }
      return put.apply(this, args as any);
    } as any;
    if (how !== 'worker') return;
    class RefusingWorker extends EventTarget {
      private native: Worker;
      onmessage: ((event: MessageEvent) => any) | null = null;
      onerror: ((event: ErrorEvent) => any) | null = null;
      onmessageerror: ((event: MessageEvent) => any) | null = null;
      constructor(url: string | URL, options?: WorkerOptions) {
        super();
        this.native = new NativeWorker(url, options);
        for (const type of ['message', 'error', 'messageerror']) {
          this.native.addEventListener(type, event => this.forward(type, event));
        }
      }
      private forward(type: string, event: Event) {
        const copy = type === 'message' || type === 'messageerror'
          ? new MessageEvent(type, { data: (event as MessageEvent).data })
          : new ErrorEvent('error', { message: (event as ErrorEvent).message });
        this.dispatchEvent(copy);
        const handler = (this as any)[`on${type}`];
        if (typeof handler === 'function') handler.call(this, copy);
      }
      postMessage(message: any, transfer?: Transferable[]) {
        if (controls.armed && message?.type === 'applyTransaction' && (controls.seen += 1) === controls.nth) {
          controls.refused += 1;
          const response = {
            protocolVersion: message.protocolVersion, requestId: message.requestId, type: message.type, ok: false,
            sessionId: message.sessionId, revision: message.revision, transactionId: message.transactionId, result: null,
            error: { code: 'transaction-rejected', message: 'Injected refusal of one move of a burst.' },
          };
          queueMicrotask(() => this.forward('message', new MessageEvent('message', { data: response })));
          return;
        }
        this.native.postMessage(message, transfer || []);
      }
      terminate() { this.native.terminate(); }
    }
    Object.defineProperty(window, 'Worker', { configurable: true, writable: true, value: RefusingWorker });
  }, how);
}

/** Where the canvas has ink (CSS px, relative to the canvas): the canvas bitmap itself, without the DOM above it. */
async function inkOnCanvas(canvas: Locator) {
  const { url, scale } = await canvas.evaluate((node: HTMLCanvasElement) => ({
    url: node.toDataURL('image/png'), scale: node.width / node.getBoundingClientRect().width,
  }));
  const image = decodePng(Buffer.from(url.split(',')[1], 'base64'));
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const at = (y * image.width + x) * 4;
      if (image.rgba[at + 3] < 128 || Math.min(image.rgba[at], image.rgba[at + 1], image.rgba[at + 2]) > 200) continue;
      left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
  }
  return { x: left / scale, y: top / scale, width: (right - left + 1) / scale, height: (bottom - top + 1) / scale };
}

async function settle(page: Page, canvas: Locator) {
  await page.evaluate(() => (window as any).__fernworkPdfSession?.kernel?.idle?.());
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await expect.poll(async () => Number(await canvas.getAttribute('data-render-revision')) === await revision(page),
    { timeout: 20_000 }).toBe(true);
  await page.waitForTimeout(1000);
}

async function expectCanvasAtObject(object: Locator, canvas: Locator, info: TestInfo, when: string) {
  const [box, canvasBox] = [(await object.boundingBox())!, (await canvas.boundingBox())!];
  const element = { x: box.x - canvasBox.x, y: box.y - canvasBox.y, width: box.width, height: box.height };
  const ink = await inkOnCanvas(canvas);
  info.annotations.push({ type: when, description: JSON.stringify({ element, ink }) });
  for (const side of ['x', 'y'] as const) {
    expect(Math.abs(element[side] - ink[side]), `${when}: the canvas draws the rectangle where its object is (${side}: ` +
      `element ${element[side].toFixed(1)}, canvas ${ink[side].toFixed(1)})`).toBeLessThan(6);
  }
  return element;
}

for (const how of ['worker', 'pending', 'marker'] as const) test(`a move that fails in the middle of a burst (${how}) leaves canvas and object in agreement`, async ({ page }, info) => {
  await installMoveRefuser(page, how);
  const recorder = await recordToasts(page);
  const surface = await open(page, info, { blank: true });
  const rect = await drawRect(page, surface);
  await page.keyboard.press('Escape');
  await rect.click();
  await expect(rect).toHaveClass(/is-selected/);
  await page.waitForTimeout(500);
  await rect.focus();
  await page.evaluate(() => { (window as any).__rapidKeysRefuser.armed = true; });
  for (const key of ['Shift+ArrowRight', 'Shift+ArrowDown']) {
    for (let press = 0; press < 20; press += 1) await page.keyboard.press(key);
  }
  const canvas = surface.locator('canvas.oo-pdf-page-canvas');
  await settle(page, canvas);
  const refused = await page.evaluate(() => (window as any).__rapidKeysRefuser.refused);
  await page.evaluate(() => { (window as any).__rapidKeysRefuser.armed = false; });
  const shown = recorder.toasts.filter(toast => toast.type === 'error' || toast.type === 'warning').map(toast => toast.text);
  console.log(`RAPID ${how} refused=${refused} toasts=${shown.length} ${JSON.stringify(shown.slice(0, 3))}`);
  await page.screenshot({ path: info.outputPath('after-refusal.png') });
  // A refused pending record cancels the moves queued after it, so fewer than three may be written; markers fail all three.
  if (how === 'pending') expect(refused, 'the injected failure happened').toBeGreaterThan(0);
  else expect(refused, 'the injected failure happened').toBe(how === 'worker' ? 1 : 3);
  if (how === 'marker') {
    // The moves stand; what is limited is crash recovery, and the editor says so.
    expect(shown.some(text => /crash recovery is currently limited/i.test(text)), `recovery warning (${shown})`).toBe(true);
    expect(shown.some(text => /not applied|could not be moved/i.test(text)), `no move refused (${shown})`).toBe(false);
  } else {
    expect(shown.length, 'the refusal is shown').toBeGreaterThan(0);
  }
  const after = await expectCanvasAtObject(rect, canvas, info, 'after the burst');
  // Editing goes on: the next press moves the rectangle, canvas included.
  const before = await revision(page);
  await rect.focus();
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
  await settle(page, canvas);
  const next = await expectCanvasAtObject(rect, canvas, info, 'after one more press');
  expect(next.x - after.x, 'the next press moved it').toBeGreaterThan(5);
});

// The burst above met this in 1 to 4 of 40 runs: a key between the refusal and the next render moved the rectangle from the refused place
// and took that for the confirmed one. Its frame stood beside the picture from then on (frame-beside-the-picture-after-a-failed-backup).
test('a key pressed right after a refused move starts where the object really is', async ({ page }, info) => {
  await installMoveRefuser(page, 'pending');
  const surface = await open(page, info, { blank: true });
  const rect = await drawRect(page, surface);
  await page.keyboard.press('Escape');
  await rect.click();
  await expect(rect).toHaveClass(/is-selected/);
  await page.waitForTimeout(500);
  await rect.focus();
  await page.evaluate(() => {
    (window as any).__rapidKeysRefuser.armed = true;
    // The editor says a refused move is taken back; the key comes a few microtasks later, before anything is rendered.
    window.addEventListener('oo-pdf-cancel-dependent-drag', async () => {
      if ((window as any).__keyAfterRefusal) return;
      (window as any).__keyAfterRefusal = 1;
      for (let turn = 0; turn < 50; turn += 1) await null;
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true }));
      document.activeElement!.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', code: 'ArrowRight', shiftKey: true, bubbles: true }));
    });
  });
  for (let press = 0; press < 20; press += 1) await page.keyboard.press('Shift+ArrowRight');
  const canvas = surface.locator('canvas.oo-pdf-page-canvas');
  await settle(page, canvas);
  expect(await page.evaluate(() => (window as any).__rapidKeysRefuser.refused), 'the injected failure happened').toBeGreaterThan(0);
  expect(await page.evaluate(() => (window as any).__keyAfterRefusal), 'the key was pressed').toBe(1);
  await expectCanvasAtObject(rect, canvas, info, 'after the refusal and the key');
});
