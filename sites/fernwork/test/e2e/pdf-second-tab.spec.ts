// The same draft in two browser tabs (interne Notiz phone-back-key-rest, F06b). Before: the second tab was read-only
// with no way out, and 350 ms after it had opened it wrote its older copy of the draft over the first tab's newer one.
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { openPdfTools, selectAllObjects } from './util';

test.setTimeout(150_000);

async function textPdf(path: string, lines: string[]) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  lines.forEach((line, index) => page.drawText(line, { x: 60, y: 760 - 60 * index, size: 20, font }));
  writeFileSync(path, await pdf.save());
  return path;
}

const viewport = (page: Page) => page.locator('.oo-pdf-viewport');
const notice = (page: Page) => page.getByTestId('edited-elsewhere');
const line = (page: Page, text: string) => page.locator(`.oo-pdf-textbox[data-current-text="${text}"]`).first();
const status = (page: Page, value: string) =>
  expect(viewport(page)).toHaveAttribute('data-pdf-session-status', value, { timeout: 45_000 });

async function openFirst(context: BrowserContext, path: string) {
  await context.addInitScript(() => {
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    if (!document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
  });
  const page = await context.newPage();
  await openPdfTools(page, 'document');
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(path);
  await status(page, 'open');
  await selectAllObjects(page);
  return page;
}

async function openAgain(context: BrowserContext) {
  const page = await context.newPage();
  await openPdfTools(page, 'document');
  await expect(notice(page)).toBeVisible({ timeout: 45_000 });
  return page;
}

async function type(page: Page, from: string, to: string, { finish = true } = {}) {
  await expect(line(page, from)).toBeVisible({ timeout: 30_000 });
  await line(page, from).dblclick();
  const field = page.locator('.oo-pdf-textbox textarea').first();
  await field.fill(to);
  if (finish) await field.press('Control+Enter');
}

async function edit(page: Page, from: string, to: string) {
  const before = await revision(page);
  await type(page, from, to);
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  await expect(line(page, to)).toBeVisible();
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

/** The text of every stored document, as the workspace record holds it. */
const storedNames = (page: Page) => page.evaluate(async () => {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('oo-pdf-workbench', 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<Array<{ name: string; edits: number }>>((resolve, reject) => {
      const request = database.transaction('workspaces', 'readonly').objectStore('workspaces').get('default');
      request.onsuccess = () => resolve((request.result?.docs || [])
        .map((doc: any) => ({ name: doc.name, edits: Number(doc.editVersion || 0) })));
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
});

async function continueHere(page: Page) {
  await notice(page).getByRole('button', { name: 'Continue here' }).click();
  await expect(notice(page)).toHaveCount(0, { timeout: 60_000 });
  await status(page, 'open');
  await selectAllObjects(page);
}

test('Continue here takes the draft over with its last change; the other tab turns read-only and can take it back',
  async ({ context }, testInfo) => {
    const first = await openFirst(context, await textPdf(testInfo.outputPath('plan.pdf'), ['ERSTE ZEILE', 'ZWEITE ZEILE']));
    const second = await openAgain(context);
    await status(second, 'read-only');
    await edit(first, 'ERSTE ZEILE', 'IM ERSTEN TAB');

    await continueHere(second);
    await expect(line(second, 'IM ERSTEN TAB')).toBeVisible({ timeout: 30_000 });
    await status(first, 'read-only');
    await expect(notice(first)).toContainText('Open in another tab');

    await edit(second, 'ZWEITE ZEILE', 'IM ZWEITEN TAB');
    await continueHere(first);
    await expect(line(first, 'IM ERSTEN TAB')).toBeVisible({ timeout: 30_000 });
    await expect(line(first, 'IM ZWEITEN TAB')).toBeVisible();
    await expect(notice(second)).toBeVisible();
    // One history: the change made in the other tab can be undone here.
    await first.getByRole('button', { name: /^Undo/ }).first().click();
    await expect(line(first, 'ZWEITE ZEILE')).toBeVisible({ timeout: 30_000 });
  });

test('text still being typed in the other tab, also a hidden one, comes along', async ({ context }, testInfo) => {
  const first = await openFirst(context, await textPdf(testInfo.outputPath('plan.pdf'), ['ERSTE ZEILE', 'ZWEITE ZEILE']));
  const second = await openAgain(context);
  await type(first, 'ERSTE ZEILE', 'NOCH OFFEN', { finish: false });
  // A tab in the background: no animation frames, and it says so.
  await first.evaluate(() => {
    window.requestAnimationFrame = () => 0;
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await continueHere(second);
  await expect(line(second, 'NOCH OFFEN')).toBeVisible({ timeout: 30_000 });
});

test('a tab that only looks writes nothing over the newer draft, and a PDF opened in it stays', async ({ context }, testInfo) => {
  const first = await openFirst(context, await textPdf(testInfo.outputPath('plan.pdf'), ['ERSTE ZEILE']));
  const second = await openAgain(context);
  await edit(first, 'ERSTE ZEILE', 'NEUER STAND');
  await expect.poll(async () => (await storedNames(first))[0]?.edits, { timeout: 15_000 }).toBeGreaterThan(0);
  const saved = await storedNames(first);

  await second.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first()
    .setInputFiles(await textPdf(testInfo.outputPath('other.pdf'), ['ANDERES PDF']));
  await expect.poll(async () => (await storedNames(second)).length, { timeout: 30_000 }).toBe(2);
  expect((await storedNames(second))[0]).toEqual(saved[0]);

  // The first tab saves again; the document of the second one stays.
  await edit(first, 'NEUER STAND', 'NOCH NEUER');
  await expect.poll(async () => (await storedNames(first))[0]?.edits, { timeout: 15_000 }).toBeGreaterThan(saved[0].edits);
  expect((await storedNames(first)).map(item => item.name.replace('.pdf', ''))).toEqual(['plan', 'other']);
});

test('a frozen tab is taken over, and overwrites nothing when it wakes up', async ({ context }, testInfo) => {
  const first = await openFirst(context, await textPdf(testInfo.outputPath('plan.pdf'), ['ERSTE ZEILE', 'ZWEITE ZEILE']));
  await edit(first, 'ERSTE ZEILE', 'VOR DEM EINFRIEREN');
  await expect.poll(async () => (await storedNames(first))[0]?.edits, { timeout: 15_000 }).toBeGreaterThan(0);
  const cdp = await context.newCDPSession(first);
  await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });

  const second = await openAgain(context);
  await continueHere(second);
  await expect(line(second, 'VOR DEM EINFRIEREN')).toBeVisible({ timeout: 30_000 });
  await edit(second, 'ZWEITE ZEILE', 'NACH DEM EINFRIEREN');
  await expect.poll(async () => (await storedNames(second))[0]?.edits, { timeout: 15_000 }).toBeGreaterThan(1);
  const saved = await storedNames(second);

  await cdp.send('Page.setWebLifecycleState', { state: 'active' });
  await expect(notice(first)).toBeVisible({ timeout: 45_000 });
  await status(first, 'read-only');
  // What a tab writes when it is left must not reach the record any more.
  await first.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await second.reload();
  await status(second, 'open');
  await selectAllObjects(second);
  await expect(line(second, 'NACH DEM EINFRIEREN')).toBeVisible({ timeout: 30_000 });
  expect((await storedNames(second))[0].edits).toBe(saved[0].edits);
});

test('after a crash of the first tab the second one goes on with its last change', async ({ context }, testInfo) => {
  const first = await openFirst(context, await textPdf(testInfo.outputPath('plan.pdf'), ['ERSTE ZEILE']));
  const second = await openAgain(context);
  await edit(first, 'ERSTE ZEILE', 'VOR DEM ABSTURZ');
  await first.goto('chrome://crash').catch(() => {});
  await continueHere(second);
  await expect(line(second, 'VOR DEM ABSTURZ')).toBeVisible({ timeout: 30_000 });
});
