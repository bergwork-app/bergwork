// Text-loss fix leftovers (interne Notiz text-loss-fix-leftovers). (2): a text step whose confirmation does not
// finish. The worker's answer to one transaction is changed on its way to the page: its object metadata is missing
// (the UI transition cannot be finalized, `after-binding`), the worker refuses it (`refuse`) or the answer comes only
// after the transport's silence limit (45 s, `late`; the worker applied it). After each, what the editor shows must be
// what PDFium has, the next typing must land, and no typing may go without a notice. Shipped defaults, the Writer
// export office-report, real mouse and keyboard.
import { expect, test, type Page } from '@playwright/test';
import { recordToasts, shippedDefaults, waitIdle, type Recorder } from './support/editor';
import { selectPdfTool } from './util';
import { TAG, barState, clickBar, deselect, find, mouseClick, mouseDblclick, nativeObjects, norm, note, openEveryday, pointOn, settle, snap } from './support/everyday';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(240_000);

const START = 'Diese Liste';

type Fault = 'after-binding' | 'refuse' | 'late';
/** Wraps the page's workers: `arm(fault)` changes the answer to the next applyTransaction request. */
async function installAnswerFault(page: Page) {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    const controls = {
      fault: '' as string, lateMs: 50_000, hit: '' as string, delivered: false,
      arm(fault: string) { controls.fault = fault; controls.hit = ''; controls.delivered = false; },
    };
    (window as any).__textAnswerFault = controls;
    class AnswerFaultWorker {
      private native: Worker;
      private listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
      private marked = new Map<string, string>();
      onmessage: ((this: Worker, event: MessageEvent) => any) | null = null;
      onerror: ((this: AbstractWorker, event: ErrorEvent) => any) | null = null;
      onmessageerror: ((this: Worker, event: MessageEvent) => any) | null = null;
      constructor(url: string | URL, options?: WorkerOptions) {
        this.native = new NativeWorker(url, options);
        for (const type of ['message', 'error', 'messageerror']) this.native.addEventListener(type, event => this.dispatch(type, event));
      }
      private dispatch(type: string, event: Event) {
        const data = (event as MessageEvent).data;
        const fault = type === 'message' && data?.type === 'applyTransaction' ? this.marked.get(String(data.requestId)) : '';
        if (!fault) return this.deliver(type, event);
        this.marked.delete(String(data.requestId));
        if (fault === 'after-binding' && data.ok === true) {
          const copy = structuredClone(data);
          const last = (copy.result?.effects || []).filter((effect: any) => effect?.stableId).at(-1);
          if (last) {
            delete last.afterBinding;
            last.afterBindingError = { code: 'injected-after-binding-failure', message: 'Injected after-binding failure.' };
          }
          controls.hit = last ? 'after-binding' : 'after-binding-no-effect';
          controls.delivered = true;
          return this.deliver(type, new MessageEvent('message', { data: copy }));
        }
        // A refused attempt (a font retry follows in the same step) passes; the fault waits for the next answer.
        if (fault === 'after-binding') { controls.fault = 'after-binding'; return this.deliver(type, event); }
        if (fault === 'late') {
          controls.hit = 'late';
          setTimeout(() => { controls.delivered = true; this.deliver(type, new MessageEvent('message', { data })); }, controls.lateMs);
          return;
        }
        controls.delivered = true;
        return this.deliver(type, event);
      }
      private deliver(type: string, event: Event) {
        for (const listener of this.listeners.get(type) || []) {
          if (typeof listener === 'function') listener.call(this, event); else listener.handleEvent(event);
        }
        const handler = (this as any)[`on${type}`];
        if (typeof handler === 'function') handler.call(this, event);
      }
      postMessage(message: any, transfer?: Transferable[]) {
        if (message?.type === 'applyTransaction' && controls.fault) {
          const fault = controls.fault;
          controls.fault = '';
          if (fault === 'refuse') {
            controls.hit = 'refuse';
            const response = {
              protocolVersion: message.protocolVersion, requestId: message.requestId, type: message.type, ok: false,
              sessionId: message.sessionId, revision: message.revision, transactionId: message.transactionId, result: null,
              error: { code: 'transaction-rejected', message: 'Injected refusal of a text step.' },
            };
            queueMicrotask(() => { controls.delivered = true; this.deliver('message', new MessageEvent('message', { data: response })); });
            return;
          }
          this.marked.set(String(message.requestId), fault);
        }
        this.native.postMessage(message, transfer || []);
      }
      addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type)!.add(listener);
      }
      removeEventListener(type: string, listener: EventListenerOrEventListenerObject) { this.listeners.get(type)?.delete(listener); }
      dispatchEvent(event: Event) { this.dispatch(event.type, event); return !event.defaultPrevented; }
      terminate() { this.native.terminate(); }
    }
    Object.defineProperty(window, 'Worker', { configurable: true, writable: true, value: AnswerFaultWorker });
  });
}
const arm = (page: Page, fault: Fault) => page.evaluate(fault => (window as any).__textAnswerFault.arm(fault), fault);
const faultState = (page: Page) => page.evaluate(() => {
  const c = (window as any).__textAnswerFault;
  return { hit: c.hit as string, delivered: c.delivered as boolean };
});

/** Double-click the line, End, type, Escape: a user adding to a line. */
async function typeInto(page: Page, text: string) {
  const line = find(await nativeObjects(page), START);
  await mouseDblclick(page, await pointOn(page, line, 0.5));
  await page.keyboard.press('End');
  await page.keyboard.type(text);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);
}
async function quiet(page: Page) {
  await deselect(page);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 60_000 });
  await waitIdle(page);
  await settle(page);
}
/** What PDFium has on the line and what the editor shows for it (the text items of the page). */
async function both(page: Page) {
  const pdf = norm(find(await nativeObjects(page), START).text);
  const shown = await page.evaluate(start => [...document.querySelectorAll('.oo-pdf-textbox[data-current-text]')]
    .map(node => (node.getAttribute('data-current-text') || '').replace(/\s+/g, ' ').trim())
    .filter(text => text.startsWith(start)), START);
  return { pdf, shown };
}
const errorsOf = (recorder: Recorder) => recorder.toasts.filter(t => t.type === 'error' || t.type === 'warning')
  .map(t => t.text.replace(/×\d*$/u, '').trim());
const sessionState = (page: Page) => page.evaluate(() => ({
  status: (window as any).__fernworkPdfSession?.status || '',
  blocked: (window as any).__fernworkPdfRecovery?.editingBlocked === true,
  transitionError: (window as any).__fernworkLastLivePdfUiTransitionError?.message || '',
  notices: [...document.querySelectorAll('.oo-pdf-session-notice')].map(n => (n.textContent || '').trim()).filter(Boolean),
}));

test.beforeEach(async ({ page }) => { await installAnswerFault(page); });

test('a typing whose confirmation cannot be finalized stays, and the next typing lands', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-report');
  const original = norm(find(await nativeObjects(page), START).text);
  await arm(page, 'after-binding');
  await typeInto(page, ' F1');
  await quiet(page);
  const first = { ...(await both(page)), fault: await faultState(page), session: await sessionState(page) };
  note('after F1 (finalizer fault)', first);
  await typeInto(page, ' F2');
  await quiet(page);
  const second = { ...(await both(page)), session: await sessionState(page), errors: errorsOf(recorder) };
  note('after F2', second);
  await snap(page, 'after-binding-f2');
  expect(first.fault.hit, 'the fault caught the typing').toBe('after-binding');
  expect.soft(first.pdf, 'F1 is in the PDF').toBe(`${original} F1`);
  expect.soft(second.pdf, 'both typings are in the PDF').toBe(`${original} F1 F2`);
  expect.soft(second.shown, 'the editor shows what the PDF has').toEqual([second.pdf]);
  expect.soft(second.errors, 'no error notice').toEqual([]);
  expect.soft(second.session.blocked, 'editing goes on').toBe(false);
});

test('Bold whose confirmation cannot be finalized, then typing: the text lands, no notice', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-report');
  const original = norm(find(await nativeObjects(page), START).text);
  const line = find(await nativeObjects(page), START);
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  await arm(page, 'after-binding');
  expect(await clickBar(page, 'Bold'), 'the bar has Bold').toBe(true);
  await quiet(page);
  const bold = { ...(await both(page)), fault: await faultState(page), session: await sessionState(page) };
  note('after Bold (finalizer fault)', bold);
  await typeInto(page, ' F1');
  await quiet(page);
  const typed = { ...(await both(page)), session: await sessionState(page), errors: errorsOf(recorder) };
  note('after F1', typed);
  await snap(page, 'after-binding-bold-f1');
  expect(bold.fault.hit, 'the fault caught Bold').toBe('after-binding');
  expect.soft(typed.pdf, 'the typing is in the PDF').toBe(`${original} F1`);
  expect.soft(typed.shown, 'the editor shows what the PDF has').toEqual([typed.pdf]);
  expect.soft(typed.errors, 'no error notice').toEqual([]);
});

// The case of the note: the line is a frame (Underline made one), a typing's confirmation cannot be finalized (its
// rich-text document stays the predicted one), then Bold and a second typing, then Undo and Redo of that typing.
// Suspected: the next step starts from the old document and fails "no longer matches its confirmed formatting".
test('in a frame: a typing whose confirmation cannot be finalized, then Bold, a typing, Undo and Redo: the text is right, no notice', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-report');
  const original = norm(find(await nativeObjects(page), START).text);
  await mouseClick(page, await pointOn(page, find(await nativeObjects(page), START), 0.5), { wait: 900 });
  expect(await clickBar(page, 'Underline', { wait: 1500 }), 'the bar has Underline').toBe(true);
  await quiet(page);
  await arm(page, 'after-binding');
  await typeInto(page, ' F1');
  await quiet(page);
  const first = { ...(await both(page)), fault: await faultState(page), session: await sessionState(page) };
  note('after F1 (finalizer fault)', first);
  await mouseClick(page, await pointOn(page, find(await nativeObjects(page), START), 0.5), { wait: 900 });
  const bold = await clickBar(page, 'Bold', { wait: 1500 });
  await quiet(page);
  await typeInto(page, ' F2');
  await quiet(page);
  const second = { ...(await both(page)), bold, session: await sessionState(page), errors: errorsOf(recorder) };
  note('after Bold, F2', second);
  await snap(page, 'frame-bold-f2');
  await page.keyboard.press('Control+z');
  await quiet(page);
  const undone = await both(page);
  await page.keyboard.press('Control+y');
  await quiet(page);
  const redone = { ...(await both(page)), errors: errorsOf(recorder) };
  note('Undo, Redo', { undone, redone });
  expect(first.fault.hit, 'the fault caught the typing').toBe('after-binding');
  expect.soft(first.pdf, 'F1 is in the PDF').toBe(`${original} F1`);
  expect.soft(bold, 'the bar has Bold').toBe(true);
  expect.soft(second.pdf, 'both typings are in the PDF').toBe(`${original} F1 F2`);
  expect.soft(second.shown, 'the editor shows what the PDF has').toEqual([second.pdf]);
  expect.soft(undone.pdf, 'Undo takes F2 back').toBe(`${original} F1`);
  expect.soft(undone.shown, 'after Undo the editor shows what the PDF has').toEqual([undone.pdf]);
  expect.soft(redone.pdf, 'Redo brings F2 again').toBe(`${original} F1 F2`);
  expect.soft(redone.shown, 'after Redo the editor shows what the PDF has').toEqual([redone.pdf]);
  expect.soft(redone.errors, 'no error notice').toEqual([]);
});

// Test gap of the note: an inserted text box. Typing into it whose confirmation cannot be finalized, a second typing,
// Undo and Redo of that typing.
test('an inserted text box: a typing whose confirmation cannot be finalized, another typing, Undo and Redo: the text is right', { tag: TAG }, async ({ page }) => {
  const BOX = 'NEW BOX';
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-report');
  await selectPdfTool(page, 'Text');
  const surface = page.locator('.oo-pdf-page-surface').first();
  const sb = (await surface.boundingBox())!;
  await surface.click({ position: { x: sb.width * 0.35, y: sb.height * 0.93 } });
  const editor = page.locator('.oo-pdf-object.type-text textarea').last();
  await expect(editor).toBeVisible();
  await editor.fill(BOX);
  await editor.blur();
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 60_000 });
  await selectPdfTool(page, 'Select');
  await quiet(page);
  const boxText = async () => norm(find(await nativeObjects(page), BOX).text);
  const typeIntoBox = async (text: string) => {
    await mouseDblclick(page, await pointOn(page, find(await nativeObjects(page), BOX), 0.5));
    await page.keyboard.press('End');
    await page.keyboard.type(text);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
    await quiet(page);
  };
  expect(await boxText(), 'the box is in the PDF').toBe(BOX);
  await arm(page, 'after-binding');
  await typeIntoBox(' F1');
  const first = { pdf: await boxText(), fault: await faultState(page), session: await sessionState(page) };
  await typeIntoBox(' F2');
  const second = await boxText();
  await page.keyboard.press('Control+z');
  await quiet(page);
  const undone = await boxText();
  await page.keyboard.press('Control+y');
  await quiet(page);
  const redone = await boxText();
  const result = { first, second, undone, redone, errors: errorsOf(recorder) };
  note('inserted box', result);
  await snap(page, 'inserted-box');
  expect(first.fault.hit, 'the fault caught the typing').toBe('after-binding');
  expect.soft(first.pdf, 'F1 is in the PDF').toBe(`${BOX} F1`);
  expect.soft(second, 'both typings are in the PDF').toBe(`${BOX} F1 F2`);
  expect.soft(undone, 'Undo takes F2 back').toBe(`${BOX} F1`);
  expect.soft(redone, 'Redo brings F2 again').toBe(`${BOX} F1 F2`);
  expect.soft(result.errors, 'no error notice').toEqual([]);
});

// Since 2026-12-23 (refused-change-missing-in-saved-file) the refused text is kept: the line opens with it again.
test('a typing the worker refuses is kept with a notice, and the next typing in the line brings both into the PDF', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-report');
  const original = norm(find(await nativeObjects(page), START).text);
  await arm(page, 'refuse');
  await typeInto(page, ' F1');
  await quiet(page);
  const refused = { ...(await both(page)), fault: await faultState(page), session: await sessionState(page), errors: errorsOf(recorder) };
  note('after F1 (refused)', refused);
  await typeInto(page, ' F2');
  await quiet(page);
  const next = { ...(await both(page)), session: await sessionState(page), errors: errorsOf(recorder) };
  note('after F2', next);
  await snap(page, 'refuse-f2');
  expect(refused.fault.hit, 'the fault caught the typing').toBe('refuse');
  expect.soft(refused.pdf, 'the refused typing is not in the PDF').toBe(original);
  expect.soft(refused.shown, 'the editor shows what the PDF has').toEqual([refused.pdf]);
  expect.soft(refused.session.notices.join(' '), 'a notice keeps the typing').toContain(`${original.slice(-30)} F1” is kept`);
  expect.soft(next.pdf, 'both typings are in the PDF').toBe(`${original} F1 F2`);
  expect.soft(next.session.notices, 'nothing is left to decide').toEqual([]);
  expect.soft(next.shown, 'the editor shows what the PDF has').toEqual([next.pdf]);
});

// Text-loss fix leftovers (4): the same refusal twice. The second notice only counts up the standing card ("×2");
// the recorder (support/editor.ts recordToasts) sees it as a second entry with `repeat: 2`.
test('the same refusal twice: the recorder sees both notices', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-report');
  // Bold: a refused typing is kept with a notice of its own, any other refused step names itself in a toast.
  for (const press of [1, 2]) {
    await mouseClick(page, await pointOn(page, find(await nativeObjects(page), START), 0.5), { wait: 900 });
    await arm(page, 'refuse');
    expect(await clickBar(page, 'Bold', { wait: 1500 }), 'the bar has Bold').toBe(true);
    await quiet(page);
    expect((await faultState(page)).hit, `the fault caught press ${press}`).toBe('refuse');
  }
  const refusals = recorder.toasts.filter(t => t.type === 'error' && /Injected refusal of a text step/u.test(t.text));
  note('refusals', refusals);
  expect(refusals.map(t => t.repeat || 1), 'two notices, the second as a repeat of the standing card').toEqual([1, 2]);
});

test('a typing whose answer comes after the time limit: the editor and the PDF agree, nothing goes silently', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-report');
  const original = norm(find(await nativeObjects(page), START).text);
  await arm(page, 'late');
  await typeInto(page, ' F1');
  await expect.poll(() => faultState(page).then(s => s.delivered), { timeout: 90_000, intervals: [1000] }).toBe(true);
  await quiet(page);
  const late = { ...(await both(page)), fault: await faultState(page), session: await sessionState(page), errors: errorsOf(recorder) };
  note('after F1 (late answer)', late);
  await snap(page, 'late-f1');
  await typeInto(page, ' F2').catch(error => note('F2 failed', String(error).slice(0, 300)));
  await quiet(page).catch(error => note('quiet failed', String(error).slice(0, 300)));
  const next = { ...(await both(page)), session: await sessionState(page), errors: errorsOf(recorder) };
  note('after F2', next);
  await snap(page, 'late-f2');
  expect(late.fault.hit, 'the fault caught the typing').toBe('late');
  expect.soft(late.shown, 'the editor shows what the PDF has').toEqual([late.pdf]);
  if (late.pdf === original) expect.soft(late.errors.length + late.session.notices.length, 'a typing that is not in the PDF comes with a notice').toBeGreaterThan(0);
  expect.soft(next.shown, 'after the next typing the editor shows what the PDF has').toEqual([next.pdf]);
  expect.soft(next.pdf.endsWith(' F2'), `the next typing is in the PDF (${next.pdf})`).toBe(true);
});

// Text-loss fix leftovers (3), the bar's path (registerBundledLibrarySiblingFaces): Underline on a Writer line turns it
// into a frame in the library face of its font and registers that family's other faces for Bold/Italic first. Every
// Bold face of the library is missing (404). Before, one missing sibling failed the whole step: no underline, an error.
// Now the underline is applied, and a notice names the face that is missing.
test('Underline while a Bold face of the library is missing: the underline is applied, a notice names the face', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  let boldAsked = 0;
  await page.route(/fallback-fonts\/latin\/[^/?]*-Bold\.(?:ttf|otf)/u, route => { boldAsked += 1; return route.fulfill({ status: 404, body: '' }); });
  await openEveryday(page, 'office-report');
  const line = find(await nativeObjects(page), START);
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  expect(await clickBar(page, 'Underline', { wait: 1500 }), 'the bar has Underline').toBe(true);
  await quiet(page);
  await mouseClick(page, await pointOn(page, find(await nativeObjects(page), START), 0.5), { wait: 900 });
  const bar = await barState(page);
  const result = {
    boldAsked, underline: bar?.pressed?.Underline ?? null, disabled: bar?.disabled || [],
    toasts: recorder.toasts.map(t => `${t.type}: ${t.text}`), session: await sessionState(page),
  };
  note('Underline without Bold faces', result);
  await snap(page, 'underline-no-bold');
  expect(boldAsked, 'a Bold face of the library was asked for').toBeGreaterThan(0);
  expect.soft(result.underline, 'the line is underlined').toBe(true);
  expect.soft(recorder.toasts.filter(t => t.type === 'error').map(t => t.text), 'no error notice').toEqual([]);
  expect.soft(recorder.toasts.filter(t => t.type === 'warning' && /Bold.* could not be loaded/u.test(t.text)).length,
    'a notice names the missing face').toBeGreaterThan(0);
});
