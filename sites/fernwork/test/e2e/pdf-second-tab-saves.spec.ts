// Two browser tabs restore the same drafts from one record (interne Notiz second-tab-overwrites-draft). A second tab
// that only looked wrote its older copy of everything over the first tab's newer state: after its own open, on a zoom,
// when it was hidden. Each case: the second tab is open, the first one changes something, the second one zooms and is
// left, then both are loaded again. What the first tab had must still be there.
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { clickZoom, openPdfTools, selectAllObjects, switchDocument } from './util';

test.setTimeout(150_000);

async function makePdf(path: string, text: string, field = '') {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  page.drawText(text, { x: 60, y: 760, size: 20, font });
  if (field) pdf.getForm().createTextField(field).addToPage(page, { x: 60, y: 640, width: 330, height: 26 });
  writeFileSync(path, await pdf.save());
  return path;
}

type Stored = { name: string; edits: number; values: string; at: number };

/** The documents of the shared record, and when it was written. */
const stored = (page: Page) => page.evaluate(async () => {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('oo-pdf-workbench', 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<Stored[]>((resolve, reject) => {
      const request = database.transaction('workspaces', 'readonly').objectStore('workspaces').get('default');
      request.onsuccess = () => resolve((request.result?.docs || []).map((doc: any) => ({ name: doc.name,
        edits: Number(doc.editVersion || 0), values: JSON.stringify(doc.formValues || {}), at: request.result.savedAt })));
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
});

const pick = (page: Page, path: string) =>
  page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(path);
const ready = (page: Page, status: RegExp) =>
  expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', status, { timeout: 60_000 });
const field = (page: Page) => page.locator('.oo-pdf-form-layer [data-field-name="vorname"]').first();

const line = (page: Page, text: string) => page.locator(`.oo-pdf-textbox[data-current-text="${text}"]`).first();

async function changeText(page: Page, from: string, to: string) {
  await selectAllObjects(page);
  const before = JSON.stringify((await stored(page)).map(doc => doc.edits));
  await line(page, from).dblclick();
  await page.locator('.oo-pdf-textbox textarea').first().fill(to);
  await page.locator('.oo-pdf-textbox textarea').first().press('Control+Enter');
  await expect.poll(async () => JSON.stringify((await stored(page)).map(doc => doc.edits)), { timeout: 30_000 }).not.toBe(before);
}

async function oneTab(context: BrowserContext, path: string) {
  await context.addInitScript(() => {
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    if (!document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
  });
  const first = await context.newPage();
  await openPdfTools(first, 'document');
  await pick(first, path);
  await ready(first, /^open$/);
  await expect.poll(async () => (await stored(first)).length, { timeout: 15_000 }).toBe(1);
  return first;
}

async function twoTabs(context: BrowserContext, path: string) {
  const first = await oneTab(context, path);
  const second = await context.newPage();
  await openPdfTools(second, 'document');
  await ready(second, /^read-only$/);
  return { first, second };
}

/** What the browser tells a tab that goes to the background. */
const hide = (page: Page) => page.evaluate(() => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('pagehide'));
});

/** The second tab zooms and is hidden; its save, if it makes one, has a second to land (nothing to wait for if not). */
async function lookAround(second: Page, before: Stored[]) {
  await clickZoom(second, 'in');
  await hide(second);
  const until = Date.now() + 2_000;
  await expect.poll(async () => Date.now() > until || (await stored(second))[0]?.at !== before[0]?.at, { timeout: 10_000 }).toBe(true);
}

async function reloadBoth(first: Page, second: Page) {
  // Without the first tab's own last save: a phone's browser ends a tab without one.
  await first.goto('about:blank');
  await second.goto('about:blank');
  await openPdfTools(first, 'document');
  await ready(first, /^open$/);
  await openPdfTools(second, 'document');
  await ready(second, /^read-only$/);
}

test('a changed text stays', async ({ context }, info) => {
  const { first, second } = await twoTabs(context, await makePdf(info.outputPath('plan.pdf'), 'ALTER TEXT'));
  await changeText(first, 'ALTER TEXT', 'NEUER TEXT');
  const before = await stored(first);
  await lookAround(second, before);
  expect.soft((await stored(second))[0].edits, 'stored state').toBe(before[0].edits);
  await reloadBoth(first, second);
  await selectAllObjects(first);
  await expect(line(first, 'NEUER TEXT')).toBeVisible({ timeout: 30_000 });
});

test('a form value stays', async ({ context }, info) => {
  const { first, second } = await twoTabs(context, await makePdf(info.outputPath('form.pdf'), 'Vorname', 'vorname'));
  await field(first).click();
  await first.keyboard.type('Max');
  await first.keyboard.press('Tab');
  await expect.poll(async () => (await stored(first))[0]?.values, { timeout: 30_000 }).toContain('Max');
  const before = await stored(first);
  await lookAround(second, before);
  expect.soft((await stored(second))[0].values, 'stored state').toContain('Max');
  await reloadBoth(first, second);
  await expect(field(first)).toHaveValue('Max', { timeout: 30_000 });
});

// The value is still being typed when the tab goes: no Tab key, no blur, no pause for the autosave.
for (const way of ['hidden, then closed', 'closed at once'] as const) {
  test(`a form value still being typed stays: one tab, ${way}`, async ({ context }, info) => {
    const first = await oneTab(context, await makePdf(info.outputPath('form.pdf'), 'Vorname', 'vorname'));
    await field(first).click();
    await first.keyboard.type('Max');
    if (way === 'hidden, then closed') await hide(first);
    await first.goto('about:blank');
    await openPdfTools(first, 'document');
    await ready(first, /^open$/);
    await expect(field(first)).toHaveValue('Max', { timeout: 30_000 });
  });
}

test('a form value still being typed stays: a second tab was only looked at', async ({ context }, info) => {
  const { first, second } = await twoTabs(context, await makePdf(info.outputPath('form.pdf'), 'Vorname', 'vorname'));
  await field(first).click();
  await first.keyboard.type('Max');
  await hide(first);
  await lookAround(second, await stored(first));
  await reloadBoth(first, second);
  await expect(field(first)).toHaveValue('Max', { timeout: 30_000 });
});

test('a second PDF opened in the first tab stays, with its changes', async ({ context }, info) => {
  const { first, second } = await twoTabs(context, await makePdf(info.outputPath('plan.pdf'), 'PLAN'));
  await pick(first, await makePdf(info.outputPath('brief.pdf'), 'BRIEF'));
  await expect.poll(async () => (await stored(first)).length, { timeout: 30_000 }).toBe(2);
  await ready(first, /^open$/);
  await changeText(first, 'BRIEF', 'BRIEF NEU');
  await lookAround(second, await stored(first));
  expect.soft((await stored(second)).length, 'stored state').toBe(2);
  await reloadBoth(first, second);
  await switchDocument(first, 'brief');
  await ready(first, /^open$/);
  await selectAllObjects(first);
  await expect(line(first, 'BRIEF NEU')).toBeVisible({ timeout: 30_000 });
});

test('the first tab saves once more after the second one was looked at: both PDFs keep all changes', async ({ context }, info) => {
  const { first, second } = await twoTabs(context, await makePdf(info.outputPath('plan.pdf'), 'PLAN'));
  await pick(first, await makePdf(info.outputPath('brief.pdf'), 'BRIEF'));
  await expect.poll(async () => (await stored(first)).length, { timeout: 30_000 }).toBe(2);
  await ready(first, /^open$/);
  await changeText(first, 'BRIEF', 'BRIEF NEU');
  await lookAround(second, await stored(first));
  await changeText(first, 'BRIEF NEU', 'BRIEF NOCH NEUER');
  await expect.poll(async () => (await stored(first)).length, { timeout: 15_000 }).toBe(2);
  await reloadBoth(first, second);
  await switchDocument(first, 'brief');
  await ready(first, /^open$/);
  await selectAllObjects(first);
  await expect(line(first, 'BRIEF NOCH NEUER')).toBeVisible({ timeout: 30_000 });
});
