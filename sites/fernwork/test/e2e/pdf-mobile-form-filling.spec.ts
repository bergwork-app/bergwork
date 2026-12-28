import { test, expect, devices, Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { activateSelectTool, openToolbarPopover, selectPdfTool } from './util';

// Phone form filling: a focused field zooms to readable text, stays in the
// area the keyboard leaves visible and offers previous/next/done; the phone
// tool strip never scrolls sideways (overflow tools live in the "…" menu)
// and the guide settings live in that menu instead of a floating pill.

const iPhone = devices['iPhone 15'];
const TOOLS = ['Select', 'Pan', 'Text', 'Image', 'Highlight', 'Underline', 'Strikethrough', 'Rect', 'Ellipse',
  'Arrow', 'Draw', 'Comment', 'Redact', 'Visual signature', 'Text box', 'Line', 'Shape', 'Stamp',
  'Distance', 'Perimeter', 'Area', 'Dimension chain', 'Calibrate scale'];

async function makeFormPdf(path: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const form = pdf.getForm();
  const first = pdf.addPage([612, 792]);
  const second = pdf.addPage([612, 792]);
  const field = (page: typeof first, name: string, label: string, y: number) => {
    page.drawText(label, { x: 40, y: y + 16, size: 7, font });
    const text = form.createTextField(name);
    text.addToPage(page, { x: 40, y, width: 360, height: 13, font });
    text.setFontSize(8);
  };
  field(first, 'first_name', 'Your first name and middle initial', 700);
  field(first, 'last_name', 'Last name', 660);
  field(first, 'city', 'City, town, or post office', 620);
  field(second, 'signature_date', 'Date', 700);
  writeFileSync(path, await pdf.save());
}

async function openForm(page: Page, path: string, baseURL: string) {
  await page.addInitScript(() => {
    try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); localStorage.setItem('fw-consent-dismissed', '1'); } catch {}
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
  });
  await page.goto(`${baseURL}/tools/pdf-tools#document`);
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await expect(page.getByRole('textbox', { name: /first name/iu })).toBeVisible({ timeout: 30_000 });
}

async function zoomLabel(page: Page) {
  return (await page.getByRole('toolbar', { name: 'PDF canvas tools' }).getByRole('button', { name: /^\d+%$/ }).textContent())?.trim();
}

// Visible part of the document viewport: below the chrome, above the keyboard
// (visual viewport) and above the field bar.
async function visibleArea(page: Page) {
  return page.evaluate(() => {
    const view = document.querySelector('.oo-pdf-viewport')!.getBoundingClientRect();
    const bar = document.querySelector('.oo-pdf-form-accessory')?.getBoundingClientRect();
    const visual = window.visualViewport!;
    return {
      top: Math.max(view.top, visual.offsetTop),
      bottom: Math.min(view.bottom, visual.offsetTop + visual.height, bar ? bar.top : Infinity),
      left: Math.max(view.left, visual.offsetLeft),
      right: Math.min(view.right, visual.offsetLeft + visual.width),
    };
  });
}

async function expectReadableAndVisible(page: Page, name: RegExp) {
  const field = page.getByRole('textbox', { name });
  await expect(field).toBeFocused();
  await expect.poll(async () => Number.parseFloat(await field.evaluate(node => getComputedStyle(node).fontSize)))
    .toBeGreaterThanOrEqual(16);
  await expect.poll(async () => {
    const box = await field.boundingBox();
    const area = await visibleArea(page);
    return Boolean(box && box.y >= area.top && box.y + box.height <= area.bottom && box.x >= area.left - 1 && box.x < area.right);
  }).toBe(true);
}

async function fillOnPhone(page: Page, path: string, baseURL: string) {
  await openForm(page, path, baseURL);

  // Tool strip: no sideways scrolling, no clipped buttons, every tool reachable.
  const toolbar = page.getByRole('toolbar', { name: 'PDF canvas tools' });
  // The floating toolbar fits the phone; Pan and Select are direct, every other
  // tool is in the Add or Markup popover.
  const fit = await toolbar.evaluate(node => ({
    clientWidth: node.clientWidth, scrollWidth: node.scrollWidth,
    left: node.getBoundingClientRect().left, right: node.getBoundingClientRect().right, width: window.innerWidth,
  }));
  expect(fit.scrollWidth).toBeLessThanOrEqual(fit.clientWidth + 1);
  expect(fit.left).toBeGreaterThanOrEqual(0);
  expect(fit.right).toBeLessThanOrEqual(fit.width + 0.5);
  const groupTools = async (group: 'Add' | 'Markup') => {
    const popover = await openToolbarPopover(page, group);
    const names = (await popover.getByRole('button').allTextContents()).map(text => text.trim());
    await toolbar.getByRole('button', { name: group === 'Add' ? 'Insert' : group, exact: true }).tap();
    return names;
  };
  const reachable = ['Select', 'Pan', ...await groupTools('Add'), ...await groupTools('Markup')];
  expect(reachable.sort()).toEqual([...TOOLS].sort());
  await activateSelectTool(page, 'Text');
  await activateSelectTool(page, 'Text');
  await expect(toolbar.getByRole('button', { name: 'Edit PDF', exact: true })).toHaveAttribute('aria-pressed', 'true');
  // Guide settings do not float over the page.
  await expect(page.locator('.oo-pdf-placement-options')).toHaveCount(0);
  await selectPdfTool(page, 'Rect');
  await expect(toolbar.getByRole('button', { name: 'Insert', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await toolbar.getByRole('button', { name: 'Pan', exact: true }).tap();

  // Focus a tiny field: zoom to readable text, field bar, kept visible.
  const before = await zoomLabel(page);
  const firstName = page.getByRole('textbox', { name: /first name/iu });
  expect(Number.parseFloat(await firstName.evaluate(node => getComputedStyle(node).fontSize))).toBeLessThan(10);
  await firstName.tap();
  await expectReadableAndVisible(page, /first name/iu);
  await expect(page.getByRole('toolbar', { name: 'Form field navigation' })).toBeVisible();
  await page.keyboard.type('Florian');
  await expect(firstName).toHaveValue('Florian');

  // An on-screen keyboard shrinks the visual viewport: the field moves up.
  await page.evaluate(() => {
    const visual = window.visualViewport!;
    Object.defineProperty(visual, 'height', { configurable: true, get: () => Math.round(window.innerHeight * 0.45) });
    visual.dispatchEvent(new Event('resize'));
  });
  await expectReadableAndVisible(page, /first name/iu);
  const bar = await page.getByRole('toolbar', { name: 'Form field navigation' }).boundingBox();
  expect(bar!.y + bar!.height).toBeLessThanOrEqual(await page.evaluate(() => window.innerHeight * 0.45) + 1);

  // Next / previous walk the fields, across pages too.
  await expect(page.getByRole('button', { name: 'Previous field' })).toBeDisabled();
  await page.getByRole('button', { name: 'Next field' }).tap();
  await expectReadableAndVisible(page, /last name/iu);
  await page.getByRole('button', { name: 'Previous field' }).tap();
  await expectReadableAndVisible(page, /first name/iu);
  await page.getByRole('button', { name: 'Next field' }).tap();
  await page.getByRole('button', { name: 'Next field' }).tap();
  await expectReadableAndVisible(page, /city/iu);
  await page.getByRole('button', { name: 'Next field' }).tap();
  await expectReadableAndVisible(page, /date/iu);

  // Done closes the field bar and returns to the zoom before filling in.
  await page.getByRole('button', { name: 'Done filling in' }).tap();
  await expect(page.getByRole('toolbar', { name: 'Form field navigation' })).toHaveCount(0);
  await expect.poll(() => zoomLabel(page)).toBe(before);
  await expect(firstName).toHaveValue('Florian');
}

test.describe('phone form filling', () => {
  test.use({
    viewport: iPhone.viewport,
    userAgent: iPhone.userAgent,
    deviceScaleFactor: iPhone.deviceScaleFactor,
    isMobile: true,
    hasTouch: true,
  });

  test('Chromium mobile emulation', { tag: '@critical' }, async ({ page, baseURL }, testInfo) => {
    test.setTimeout(180_000);
    const path = testInfo.outputPath('phone-form.pdf');
    await makeFormPdf(path);
    await fillOnPhone(page, path, baseURL!);
  });

  test('WebKit iPhone 15', async ({ playwright, baseURL }, testInfo) => {
    test.setTimeout(180_000);
    const path = testInfo.outputPath('phone-form.pdf');
    await makeFormPdf(path);
    // This test explicitly launches WebKit even when the enclosing project uses Edge.
    const browser = await playwright.webkit.launch({ channel: undefined });
    try {
      const context = await browser.newContext({ ...iPhone });
      await fillOnPhone(await context.newPage(), path, baseURL!);
      await context.close();
    } finally {
      await browser.close();
    }
  });

  test('holding Next keeps the current field focused until release across a page break', async ({ page, baseURL }, info) => {
    const path = info.outputPath('phone-form.pdf');
    await makeFormPdf(path);
    await openForm(page, path, baseURL!);
    const city = page.getByRole('textbox', { name: /city/iu });
    await city.tap();
    await expectReadableAndVisible(page, /city/iu);
    await page.evaluate(() => {
      const visual = window.visualViewport!;
      Object.defineProperty(visual, 'height', { configurable: true, get: () => Math.round(window.innerHeight * 0.45) });
      visual.dispatchEvent(new Event('resize'));
    });
    await expectReadableAndVisible(page, /city/iu);
    const next = page.getByRole('button', { name: 'Next field' });
    await expect(next).toBeEnabled();
    const point = await next.evaluate(button => {
      button.addEventListener('pointerdown', () => button.setAttribute('data-test-pressed', ''), { once: true });
      const box = button.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      return { x, y, hit: button.contains(document.elementFromPoint(x, y)) };
    });
    expect(point.hit).toBe(true);
    const session = await page.context().newCDPSession(page);
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.x, y: point.y }] });
    // Let the blur task and a paint run before releasing the finger. A single tap
    // may dispatch click before either of them and hide the lost focus.
    const held = await city.evaluate(node => new Promise<boolean>(resolve => {
      setTimeout(() => requestAnimationFrame(() => resolve(document.activeElement === node
        && Boolean(document.querySelector('[data-test-pressed]')))), 0);
    }));
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await session.detach();
    expect(held, 'City still focused while Next is pressed').toBe(true);
    await expectReadableAndVisible(page, /date/iu);
  });
});
