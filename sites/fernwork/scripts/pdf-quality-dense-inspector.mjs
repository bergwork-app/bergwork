import { chromium, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

// A local document is deliberately supplied by the caller, never downloaded
// or embedded in the repository. Evidence stays in ignored test artifacts.
const fixture = process.argv[2];
if (!fixture) throw new Error('Usage: node scripts/pdf-quality-dense-inspector.mjs /path/to/dense.pdf');
const baseURL = process.env.PW_BASE_URL || 'http://127.0.0.1:8765';
const phase = process.env.PDF_QUALITY_PHASE || 'dense-inspector';
if (!/^[a-z0-9-]+$/i.test(phase)) throw new Error('Invalid evidence directory');
const output = path.resolve('test/artifacts/pdf-quality', phase);
await mkdir(output, { recursive: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    window.__inspectorLongTasks = [];
    new PerformanceObserver(list => window.__inspectorLongTasks.push(
      ...list.getEntries().map(entry => ({ start: entry.startTime, duration: entry.duration })),
    )).observe({ type: 'longtask', buffered: true });
  });
  await page.goto(`${baseURL}/tools/pdf-tools#document`);
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(path.resolve(fixture));
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await expect(page.locator('.oo-pdf-textbox').first()).toBeVisible({ timeout: 60_000 });
  const drawer = page.locator('.oo-pdf-drawer');
  if ((await drawer.getAttribute('class'))?.includes('is-open')) await page.getByRole('button', { name: 'PDF tools', exact: true }).click();
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await settle();
  const openedAt = await page.evaluate(() => performance.now());
  await page.getByRole('button', { name: 'Layers', exact: true }).click();
  await expect(page.locator('.oo-pdf-layer-row').first()).toBeVisible({ timeout: 60_000 });
  await settle();
  const list = await page.evaluate(start => ({
    openMs: performance.now() - start,
    rows: document.querySelectorAll('.oo-pdf-layer-row').length,
    totalLayers: Number(document.querySelector('.oo-pdf-layer-list')?.getAttribute('data-layer-count') || document.querySelectorAll('.oo-pdf-layer-row').length),
    totalDomNodes: document.querySelectorAll('*').length,
    scrollHeight: document.querySelector('.oo-pdf-layer-list')?.scrollHeight,
    longTasks: window.__inspectorLongTasks.filter(entry => entry.start >= start),
  }), openedAt);
  await page.screenshot({ path: path.join(output, 'layers.png') });
  const label = process.argv[3] ? `Text: ${process.argv[3]}` : await page.locator('.oo-pdf-layer-row > span').evaluateAll(nodes =>
    nodes.map(node => node.textContent || '').filter(text => text.startsWith('Text: ') && text.length > 12).at(-1),
  );
  if (!label) throw new Error('Dense fixture has no searchable text layer');
  const searchStarted = await page.evaluate(() => performance.now());
  await page.getByRole('searchbox', { name: 'Find a layer' }).fill(label.replace(/^Text: /, ''));
  await settle();
  const search = await page.evaluate(start => ({
    inputToPaintMs: performance.now() - start,
    rows: document.querySelectorAll('.oo-pdf-layer-row').length,
    longTasks: window.__inspectorLongTasks.filter(entry => entry.start >= start),
  }), searchStarted);
  const target = page.locator('.oo-pdf-layer-row').filter({ hasText: label }).first();
  await target.click();
  await expect(target).toHaveAttribute('aria-pressed', 'true');
  await expect(target).toHaveAttribute('aria-expanded', 'true');
  await page.screenshot({ path: path.join(output, 'selected-search-result.png') });
  const report = { fixture: path.basename(fixture), list, search, errors };
  await writeFile(path.join(output, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
  expect(errors).toEqual([]);
} finally {
  await browser.close();
}
