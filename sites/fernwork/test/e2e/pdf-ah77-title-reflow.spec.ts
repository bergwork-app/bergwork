import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { resolve } from 'node:path';
import { existsSync, writeFileSync } from 'node:fs';
import { openRealPdf } from './real-pdf-util';
import { clickAndDownload, openDetails, openPdfJsNodeDocument, openLayers, openPropertySection, redoFromChrome, rotatePage, MISSING_PRIVATE_PDF, privatePdf, privateText } from './util';

// Private regression fixture: the title on page 1 of guideline is a
// GillSansMT title written as `Tf 1` with a 21.96 text matrix, split across
// two native text objects (the words and `–`). Narrowing its frame must
// reflow at the unchanged visible size, keep the dash and remain editable.
const SOURCE = privatePdf('guideline');
const TITLE = privateText('guideline', 'title');
const TITLE_SIZE = 21.96;
const TITLE_LEFT = 49.56;
const TITLE_BASELINE = 305.64;

type TitleItem = { str: string; x: number; y: number; size: number };

const revision = (page: Page) =>
  page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function committed(page: Page, before: number) {
  const startedAt = Date.now();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  const revisionAt = Date.now();
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 90_000 });
  console.log(`[ah77] revision after ${revisionAt - startedAt} ms, commit settled after ${Date.now() - startedAt} ms`);
}

async function assertEditable(page: Page, info: TestInfo, label: string) {
  const diagnostics = await page.evaluate(() => ({
    transitionError: String((window as any).__fernworkLastLivePdfUiTransitionError?.message || ''),
    recovery: (window as any).__fernworkPdfRecovery || null,
    notices: [...document.querySelectorAll('[role="status"], [role="alert"]')].map(node => node.textContent || ''),
  }));
  writeFileSync(info.outputPath(`diagnostics-${label}.json`), JSON.stringify(diagnostics, null, 2));
  expect(diagnostics.transitionError, `${label}: recovery state must stay updatable`).toBe('');
  expect(diagnostics.recovery?.editingBlocked ?? false, `${label}: editing must not be blocked`).toBe(false);
  expect(diagnostics.notices.join('\n')).not.toMatch(/Editing is paused/u);
}

async function exportPdf(page: Page, name: string) {
  return clickAndDownload(page, async () => {
    const direct = page.getByRole('button', { name: 'Save PDF', exact: true });
    if (await direct.isVisible()) await direct.click();
    else {
      await page.getByRole('button', { name: 'More document actions', exact: true }).click();
      await page.getByRole('group', { name: 'More document actions' }).getByRole('button', { name: 'Save PDF', exact: true }).click();
    }
  }, name);
}

async function readTitleItems(bytes: Buffer): Promise<TitleItem[]> {
  const pdf = await openPdfJsNodeDocument(bytes);
  try {
    const content = await (await pdf.getPage(1)).getTextContent();
    return (content.items as any[])
      .filter(item => typeof item.str === 'string' && item.str.trim())
      .map(item => ({
        str: item.str as string,
        x: Number(item.transform[4]),
        y: Number(item.transform[5]),
        size: Math.hypot(Number(item.transform[2]), Number(item.transform[3])),
      }))
      // The title is the only 21.96 pt text on the left half below the running
      // head apart from `Dokumentensammlung`; the smaller subtitle lines are
      // 15.96 pt. Glyphs that changed size drop out here and then fail the
      // completeness check below instead of passing silently.
      .filter(item => item.x < 200 && item.y > 150 && item.y < 320 &&
        Math.abs(item.size - TITLE_SIZE) < 0.5 && item.str !== 'Dokumentensammlung');
  } finally { await pdf.destroy(); }
}

function titleText(items: TitleItem[]) {
  return [...items]
    .sort((left, right) => right.y - left.y || left.x - right.x)
    .map(item => item.str).join('').replace(/\s+/gu, '');
}

function baselines(items: TitleItem[]) {
  return [...new Set(items.map(item => Number(item.y.toFixed(2))))].sort((left, right) => right - left);
}

function expectReflowedTitle(items: TitleItem[], minimumLines: number, label: string) {
  expect(titleText(items), `${label}: complete title including the dash`).toBe(TITLE.replace(/\s+/gu, ''));
  for (const item of items) {
    expect(Math.abs(item.size - TITLE_SIZE), `${label}: visible glyph size must not change`).toBeLessThan(0.05);
  }
  const lines = baselines(items);
  expect(lines.length, `${label}: line count`).toBeGreaterThanOrEqual(minimumLines);
  for (let index = 1; index < lines.length; index += 1) {
    expect(lines[index - 1] - lines[index], `${label}: native lines must not overlap`)
      .toBeGreaterThanOrEqual(TITLE_SIZE);
  }
  expect(Math.abs(lines[0] - TITLE_BASELINE), `${label}: first baseline keeps its place`).toBeLessThan(0.5);
  expect(Math.abs(Math.min(...items.map(item => item.x)) - TITLE_LEFT), `${label}: left edge keeps its place`)
    .toBeLessThan(0.5);
}

async function dragHandle(page: Page, title: ReturnType<Page['locator']>, corner: string, dx: number, dy: number) {
  const handle = title.locator(`.oo-pdf-resize.${corner}`);
  const box = await handle.boundingBox();
  expect(box, `${corner} handle`).toBeTruthy();
  const before = await revision(page);
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width / 2 + dx / 2, box!.y + box!.height / 2 + dy / 2, { steps: 6 });
  await page.mouse.move(box!.x + box!.width / 2 + dx, box!.y + box!.height / 2 + dy, { steps: 6 });
  await page.mouse.up();
  await committed(page, before);
}

async function selectTitle(page: Page) {
  const title = page.locator(`.oo-pdf-textbox[data-source-text*="${TITLE}"]`).first();
  await expect(title).toBeVisible({ timeout: 30_000 });
  await title.focus();
  await expect(title).toHaveAttribute('aria-pressed', 'true');
  return title;
}

for (const device of [
  { name: 'mobile', use: { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true } },
  { name: 'desktop', use: { viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false } },
]) {
  test.describe(device.name, () => {
    test.use(device.use);
    test(`AH77 title narrowing reflows at the source size, keeps its dash and stays editable (${device.name})`, async ({ page }, info) => {
      test.setTimeout(240_000);
      test.skip(!existsSync(SOURCE), MISSING_PRIVATE_PDF);
      await openRealPdf(page, SOURCE);
      let title = await selectTitle(page);
      const frame = await title.boundingBox();
      expect(frame).toBeTruthy();
      await title.screenshot({ path: info.outputPath('title-before.png') });

      const original = await readTitleItems((await exportPdf(page, 'ah77-original')).bytes);
      expect(titleText(original)).toBe(TITLE.replace(/\s+/gu, ''));
      title = await selectTitle(page);

      // 1. Narrow to roughly half width: more lines, same glyph size, dash kept.
      await dragHandle(page, title, 'se', -frame!.width * 0.55, 12);
      await assertEditable(page, info, 'narrowed');
      await page.screenshot({ path: info.outputPath(`title-narrowed-${device.name}.png`) });
      const narrowed = await readTitleItems((await exportPdf(page, 'ah77-narrowed')).bytes);
      writeFileSync(info.outputPath('narrowed-items.json'), JSON.stringify(narrowed, null, 2));
      expectReflowedTitle(narrowed, 2, 'narrowed');

      // 2. Undo restores the exact original objects; Redo restores the frame.
      let before = await revision(page);
      await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
      await committed(page, before);
      await assertEditable(page, info, 'undone');
      const undone = await readTitleItems((await exportPdf(page, 'ah77-undone')).bytes);
      expect(undone.map(item => [item.str, Number(item.x.toFixed(2)), Number(item.y.toFixed(2))]))
        .toEqual(original.map(item => [item.str, Number(item.x.toFixed(2)), Number(item.y.toFixed(2))]));
      before = await revision(page);
      await redoFromChrome(page);
      await committed(page, before);
      await assertEditable(page, info, 'redone');
      expectReflowedTitle(await readTitleItems((await exportPdf(page, 'ah77-redone')).bytes), 2, 'redone');

      // 3. Widen the frame again: the title flows back onto fewer lines.
      title = await selectTitle(page);
      await dragHandle(page, title, 'se', frame!.width * 0.7, 0);
      await assertEditable(page, info, 'widened');
      const widened = await readTitleItems((await exportPdf(page, 'ah77-widened')).bytes);
      expectReflowedTitle(widened, 1, 'widened');
      expect(baselines(widened).length).toBeLessThan(baselines(narrowed).length);

      // 4. Cold reopen of the export keeps the frame editable with its font.
      const exported = await exportPdf(page, 'ah77-reopen');
      await openRealPdf(page, exported.path);
      title = await selectTitle(page);
      const reopenedFrame = await title.boundingBox();
      await dragHandle(page, title, 'se', -reopenedFrame!.width * 0.45, 0);
      await assertEditable(page, info, 'reopened');
      const reopened = await readTitleItems((await exportPdf(page, 'ah77-reopened-narrowed')).bytes);
      expectReflowedTitle(reopened, 2, 'reopened');
      await page.screenshot({ path: info.outputPath(`title-reopened-${device.name}.png`) });
    });
  });
}

async function openTitleDetails(page: Page) {
  if (!await page.locator('.oo-pdf-inspector').isVisible()) {
    await openLayers(page);
  }
  const layer = page.locator('.oo-pdf-layer-item.is-active');
  await expect(layer).toBeVisible();
  const row = layer.locator('.oo-pdf-layer-row');
  if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
  const details = layer.locator('.oo-pdf-layer-details');
  await expect(details).toBeVisible();
  return details;
}

async function setFrameWidth(page: Page, details: ReturnType<Page['locator']>, width: number) {
  const geometry = details.locator('.oo-pdf-geometry-section');
  await openDetails(geometry);
  const input = geometry.getByRole('group', { name: 'Position and size' }).getByLabel('Width', { exact: true });
  const before = await revision(page);
  await input.fill(String(width));
  await input.press('Enter');
  await committed(page, before);
}

test.describe('desktop inspector', () => {
  test.use({ viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false });

  test('AH77 title font size shows and edits the visible size, not the Tf 1 operand', async ({ page }, info) => {
    test.setTimeout(180_000);
    test.skip(!existsSync(SOURCE), MISSING_PRIVATE_PDF);
    await openRealPdf(page, SOURCE);
    await selectTitle(page);
    const details = await openTitleDetails(page);
    await openPropertySection(details, 'Font');
    const size = details.getByLabel('Size', { exact: true });
    await expect.poll(async () => Number(await size.inputValue())).toBeGreaterThan(20);
    expect(Math.abs(Number(await size.inputValue()) - TITLE_SIZE)).toBeLessThan(0.05);
    const before = await revision(page);
    await size.fill('30');
    await size.press('Enter');
    await committed(page, before);
    await assertEditable(page, info, 'font-size');
    const pdf = await openPdfJsNodeDocument((await exportPdf(page, 'ah77-font-size')).bytes);
    try {
      const items = (await (await pdf.getPage(1)).getTextContent()).items as any[];
      const title = items.filter(item => typeof item.str === 'string' && item.str.trim() &&
        item.str !== 'Dokumentensammlung' &&
        // Its pieces stay pieces: at 30 the last one starts at about 241, at 21.96 it was 189.5.
        item.transform[4] < 260 && item.transform[5] > 290 && item.transform[5] < 320);
      expect(title.map(item => item.str).join('').replace(/\s+/gu, '')).toBe(TITLE.replace(/\s+/gu, ''));
      for (const item of title) {
        expect(Math.hypot(item.transform[2], item.transform[3]), 'visible size after the edit').toBeCloseTo(30, 1);
      }
    } finally { await pdf.destroy(); }
  });

  test('AH77 title retyping keeps the Tf 1 / Tm 21.96 glyph size and its font', async ({ page }, info) => {
    test.setTimeout(180_000);
    test.skip(!existsSync(SOURCE), MISSING_PRIVATE_PDF);
    await openRealPdf(page, SOURCE);
    const title = await selectTitle(page);
    await title.dblclick();
    const editor = title.locator('textarea');
    await expect(editor).toBeVisible();
    const before = await revision(page);
    // The title's GillSansMT subset only carries the glyphs of the original
    // title, so retype with letters it has: a "W" is correctly rejected by
    // the glyph proof (and offered a replacement font), which is a different
    // scenario from keeping the exact source font.
    await editor.fill(privateText('guideline', 'titleRetyped'));
    await editor.press('Control+Enter');
    await committed(page, before);
    await assertEditable(page, info, 'retyped');
    const pdf = await openPdfJsNodeDocument((await exportPdf(page, 'ah77-retyped')).bytes);
    try {
      const items = (await (await pdf.getPage(1)).getTextContent()).items as any[];
      const retyped = items.filter(item => typeof item.str === 'string' && item.str.trim() &&
        item.str !== 'Dokumentensammlung' &&
        item.transform[4] < 200 && item.transform[5] > 290 && item.transform[5] < 320);
      expect(retyped.map(item => item.str).join('').replace(/\s+/gu, '')).toBe('DieMesse–');
      for (const item of retyped) {
        expect(Math.abs(Math.hypot(item.transform[2], item.transform[3]) - TITLE_SIZE), 'retyped glyph size').toBeLessThan(0.05);
        expect(item.fontName, 'retyped glyphs keep a GillSans resource').toBeTruthy();
      }
      expect(Math.abs(Math.min(...retyped.map(item => item.transform[4])) - TITLE_LEFT)).toBeLessThan(0.5);
    } finally { await pdf.destroy(); }
  });

  for (const rotation of [90, 180, 270]) {
    test(`AH77 title narrows through the numeric width at page rotation ${rotation}`, async ({ page }, info) => {
      test.setTimeout(180_000);
      test.skip(!existsSync(SOURCE), MISSING_PRIVATE_PDF);
      await openRealPdf(page, SOURCE);
      for (let angle = 0; angle < rotation; angle += 90) {
        const before = await revision(page);
        await rotatePage(page, 'right');
        await committed(page, before);
      }
      await selectTitle(page);
      const details = await openTitleDetails(page);
      await setFrameWidth(page, details, 70);
      await assertEditable(page, info, `rotation-${rotation}`);
      await page.screenshot({ path: info.outputPath(`title-rotated-${rotation}.png`) });
      const narrowed = await readTitleItems((await exportPdf(page, `ah77-rotated-${rotation}`)).bytes);
      expectReflowedTitle(narrowed, 2, `rotation ${rotation}`);
    });
  }
});
