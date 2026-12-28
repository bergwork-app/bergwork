import { expect, Locator, Page, test } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { clickAndDownload, extractPdfText, MISSING_PRIVATE_PDF, privatePdf, privateText } from './util';
import { openRealPdf } from './real-pdf-util';

// Chrome "Save as PDF" (Skia) writes every heading glyph as its own text
// object in a Type 3 font. Rotating such a line must keep one selection box
// for the whole line, later rotate/move/resize gestures must act on all of
// its glyphs, and resizing it into a text frame must not pause the session.
const TYPE3_BOOKLET = privatePdf('type3-booklet');

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
const sessionStatus = (page: Page) => page.evaluate(() => String((window as any).__fernworkPdfSession?.status || ''));

function lineBox(page: Page, line: string) {
  return page.locator(`.oo-pdf-textbox[data-source-text="${line}"]`).first();
}

async function settle(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 60_000 });
  await expect(page.locator('[data-pdf-paused-session="true"]')).toHaveCount(0);
  expect(await sessionStatus(page)).toBe('open');
}

async function deselect(page: Page) {
  const sheet = await page.locator('.oo-pdf-sheet').first().boundingBox();
  await page.mouse.click(sheet!.x + 12, sheet!.y + sheet!.height - 12);
  await page.waitForTimeout(300);
}

async function select(page: Page, box: Locator) {
  await deselect(page);
  await box.click();
  await expect(box).toHaveClass(/is-selected/);
}

async function rotateBy(page: Page, box: Locator, degrees: number) {
  await select(page, box);
  const handle = await page.locator('.oo-pdf-rotate-handle:visible').first().boundingBox();
  const frame = await box.boundingBox();
  const center = { x: frame!.x + frame!.width / 2, y: frame!.y + frame!.height / 2 };
  const start = { x: handle!.x + handle!.width / 2, y: handle!.y + handle!.height / 2 };
  const radius = Math.hypot(start.x - center.x, start.y - center.y);
  const startAngle = Math.atan2(start.y - center.y, start.x - center.x);
  const before = await revision(page);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (let step = 1; step <= 12; step += 1) {
    const angle = startAngle + (degrees * Math.PI / 180) * step / 12;
    await page.mouse.move(center.x + radius * Math.cos(angle), center.y + radius * Math.sin(angle));
  }
  await page.mouse.up();
  await settle(page, before);
}

async function dragBy(page: Page, box: Locator, dx: number) {
  await select(page, box);
  const frame = await box.boundingBox();
  const start = { x: frame!.x + frame!.width / 2, y: frame!.y + frame!.height / 2 };
  const before = await revision(page);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (let step = 1; step <= 10; step += 1) await page.mouse.move(start.x + dx * step / 10, start.y);
  await page.mouse.up();
  await settle(page, before);
}

async function resizeBy(page: Page, box: Locator, dx: number, dy: number) {
  await select(page, box);
  const handle = await box.locator('.oo-pdf-resize.se').boundingBox();
  const start = { x: handle!.x + handle!.width / 2, y: handle!.y + handle!.height / 2 };
  const before = await revision(page);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (let step = 1; step <= 10; step += 1) await page.mouse.move(start.x + dx * step / 10, start.y + dy * step / 10);
  await page.mouse.up();
  await settle(page, before);
}

// Character origins of the first contiguous occurrence of `line` (spaces
// ignored) in mutool's structured text, in page points with y downwards.
function glyphOrigins(pdfPath: string, line: string) {
  const run = spawnSync('mutool', ['draw', '-q', '-F', 'stext', '-o', '-', pdfPath, '1'], { encoding: 'utf8' });
  expect(run.status, run.stderr).toBe(0);
  // Attributes by name: mutool 1.23 writes `c` after x and y, 1.28 before them.
  const chars = [...run.stdout.matchAll(/<char\b([^>]*)>/gu)]
    .map(match => Object.fromEntries([...match[1].matchAll(/([\w-]+)="([^"]*)"/gu)].map(([, key, value]) => [key, value])))
    .filter(attrs => attrs.x !== undefined && attrs.y !== undefined && attrs.c !== undefined)
    .map(attrs => ({ x: Number(attrs.x), y: Number(attrs.y), c: attrs.c
      .replace(/&#x([0-9a-f]+);/giu, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
      .replace(/&amp;/gu, '&') }))
    .filter(char => char.c.trim());
  const wanted = [...line.replace(/\s+/gu, '')];
  for (let start = 0; start + wanted.length <= chars.length; start += 1) {
    if (wanted.every((c, index) => chars[start + index].c === c)) return chars.slice(start, start + wanted.length);
  }
  return null;
}

function baselineFit(points: Array<{ x: number; y: number }>) {
  const n = points.length;
  const mx = points.reduce((sum, point) => sum + point.x, 0) / n;
  const my = points.reduce((sum, point) => sum + point.y, 0) / n;
  const sxx = points.reduce((sum, point) => sum + (point.x - mx) ** 2, 0);
  const sxy = points.reduce((sum, point) => sum + (point.x - mx) * (point.y - my), 0);
  const slope = sxy / sxx;
  const residual = Math.max(...points.map(point => Math.abs(point.y - (my + slope * (point.x - mx))) / Math.hypot(1, slope)));
  return { degrees: Math.atan(slope) * 180 / Math.PI, residual };
}

for (const [line, firstTurn] of [
  [privateText('type3-booklet', 'heading'), 8],
  [privateText('type3-booklet', 'title1'), -20],
  [privateText('type3-booklet', 'title2'), -8],
] as const) {
  test(`rotated Skia heading at ${firstTurn}° stays one line through rotate, move and resize`, async ({ page }, testInfo) => {
    test.skip(!existsSync(TYPE3_BOOKLET), MISSING_PRIVATE_PDF);
    test.skip(spawnSync('mutool', ['-v']).error != null, 'mutool is required to verify glyph baselines');
    test.setTimeout(300_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openRealPdf(page, TYPE3_BOOKLET);
    const box = lineBox(page, line);
    await expect(box).toHaveCount(1, { timeout: 30_000 });
    const lineWidth = await box.evaluate(node => (node as HTMLElement).offsetWidth);

    await rotateBy(page, box, firstTurn);
    await deselect(page);
    // The selection box is the whole rotated line, not its first glyph.
    const rotatedWidth = await box.evaluate(node => (node as HTMLElement).offsetWidth);
    expect(Math.abs(rotatedWidth - lineWidth) / lineWidth).toBeLessThan(0.1);

    await rotateBy(page, box, 6);
    await deselect(page);
    expect(Math.abs(await box.evaluate(node => (node as HTMLElement).offsetWidth) - lineWidth) / lineWidth).toBeLessThan(0.1);
    await dragBy(page, box, 30);
    // Resizing converts the glyph run into a text frame in its Type 3 font.
    await resizeBy(page, box, 15, 3);
    expect(await sessionStatus(page)).toBe('open');

    const exported = await clickAndDownload(page, () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      `rotated-run-${firstTurn}`);
    const origins = glyphOrigins(exported.path, line);
    expect(origins, `every glyph of "${line}" is present in order`).not.toBeNull();
    const fit = baselineFit(origins!);
    expect(fit.residual, 'all glyphs sit on one straight baseline').toBeLessThan(0.75);
    expect(Math.abs(Math.abs(fit.degrees) - Math.abs(firstTurn + 6))).toBeLessThan(1.5);
    expect((await extractPdfText(readFileSync(exported.path))).replace(/\s+/gu, '')).toContain(line.replace(/\s+/gu, ''));
    await testInfo.attach('export', { path: exported.path, contentType: 'application/pdf' });
  });
}
