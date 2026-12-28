// Shared driver for the bug-finding checks (PDF-T8): open the real editor with the shipped defaults, read its state
// through the debug snapshot, record toasts and errors, zoom to a level, put the chrome back to rest.
import { test, expect, Page, devices, BrowserContextOptions } from '@playwright/test';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { systemFixture } from './system-fixtures.mjs';
import { privatePdf } from '../util';

export type Device = 'desktop' | 'phone';

/** Context options per device. Phone = iPhone 13 viewport with touch (Chromium engine, as in the suite). */
export function deviceOptions(device: Device): BrowserContextOptions {
  if (device === 'desktop') return { viewport: { width: 1440, height: 900 } };
  const { defaultBrowserType: _ignored, ...phone } = devices['iPhone 13'] as any;
  return phone;
}

/** XC-7: `FW_NATIVE_OVERLAY=data` runs a spec with the native objects hit as data (`?nativeOverlay=data`). */
export function nativeOverlayQuery() {
  return process.env.FW_NATIVE_OVERLAY ? `?nativeOverlay=${encodeURIComponent(process.env.FW_NATIVE_OVERLAY)}` : '';
}

/** Storage with the editor's shipped defaults (snapping and mini toolbar on), cookie notice dismissed. */
export function shippedDefaults(baseURL: string) {
  return { cookies: [], origins: [{ origin: baseURL, localStorage: [{ name: 'oo-cookie-dismissed-v1', value: '1' }] }] };
}

export const DENSE_PLAN_A = privatePdf('dense-plan-a');
/** dense-plan-b: its map page has 71 886 objects, more than one inspection batch (the progressive banner). */
export const DENSE_PLAN_B = privatePdf('dense-plan-b');
export const planFixture = () => systemFixture('system-plan.pdf');
export const cadFixture = () => systemFixture('system-cad-scale.pdf');
export const embeddedFontFixture = () => systemFixture('system-embedded-font.pdf');
export const denseFixture = () => systemFixture('system-dense.pdf');
export const denseTwoPageFixture = () => systemFixture('system-dense-2p.pdf');
export const labelsFixture = () => systemFixture('system-labels.pdf');
export const dense40kFixture = () => systemFixture('system-dense-40k.pdf');
/** 36 000 path objects, all in view at the opening zoom: Ctrl+A selects them all, like the map of the real plan. */
export const dense36kFixture = () => systemFixture('system-dense-36k.pdf');
export const denseTextLastFixture = () => systemFixture('system-dense-text-last.pdf');
export const denseTextLastTwoPagesFixture = () => systemFixture('system-dense-text-last-2p.pdf');
export const mixedSizesFixture = () => systemFixture('system-mixed-sizes.pdf');
export const colourPlanFixture = () => systemFixture('system-colour-plan.pdf');

export interface Recorder { toasts: { type: string; text: string; at: number; repeat?: number }[]; errors: string[] }

/**
 * Records every toast (with type) and page error from now on; `recorder.toasts.splice(0)` reads and clears. A notice
 * shown again while its card still stands only counts up the card ("×N", web-kit toast.js); each such repeat is
 * recorded as an entry of its own with `repeat` = N (text-loss fix leftovers (4)).
 */
export async function recordToasts(page: Page): Promise<Recorder> {
  const recorder: Recorder = { toasts: [], errors: [] };
  page.on('pageerror', error => recorder.errors.push(String(error?.message || error)));
  await page.exposeFunction('__systemToast', (type: string, text: string, repeat = 0) =>
    recorder.toasts.push({ type, text, at: Date.now(), ...(repeat > 1 ? { repeat } : {}) }));
  await page.addInitScript(() => {
    const counted = new WeakMap<Element, number>();
    const scan = () => {
      for (const node of document.querySelectorAll('.toast')) {
        const type = (node.className.match(/toast-(success|error|info|warning)/) || [])[1] || 'info';
        const badge = node.querySelector('.toast-repeat-count');
        const count = Number((badge?.textContent || '').match(/(\d+)/)?.[1] || 1);
        const last = counted.get(node) || 0;
        if (count <= last) continue;
        counted.set(node, count);
        const full = node.textContent || '';
        const text = (badge && full.endsWith(badge.textContent || '') ? full.slice(0, full.length - (badge.textContent || '').length) : full).trim();
        for (let n = last + 1; n <= count; n += 1) (window as any).__systemToast?.(type, n === 1 ? full.trim() : text, n);
      }
    };
    const start = () => new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
    if (document.body) start(); else document.addEventListener('DOMContentLoaded', start, { once: true });
  });
  return recorder;
}

export async function gotoEditor(page: Page) {
  await page.goto(`/tools/pdf-tools${nativeOverlayQuery()}#organize`);
  await page.waitForFunction(() => !!document.querySelector('.oo-pdf-shell'));
}

/** Opens a PDF in the editor and waits until the live session is open and the page is painted. */
export async function openPdf(page: Page, path: string, { timeout = 90_000 } = {}) {
  const before = await page.locator('.oo-pdf-doc-tab').count();
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(path);
  await expect.poll(() => page.locator('.oo-pdf-doc-tab').count(), { timeout }).toBeGreaterThan(before);
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.oo-pdf-sheet canvas') as HTMLCanvasElement | null;
    return !!canvas && canvas.width > 0;
  }, undefined, { timeout });
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout }).toBe('open');
  await waitIdle(page, timeout);
}

export interface EditorState {
  document: { id: string; name: string; pageCount: number } | null;
  pageIndex: number; zoom: number; tool: string; selection: any; history: { past: number; future: number } | null;
}

export async function editorState(page: Page): Promise<EditorState> {
  return page.evaluate(() => {
    const snap = (globalThis as any).__fernworkDebugLog?.snapshot?.()?.pdf || {};
    return { document: snap.document ?? null, pageIndex: snap.pageIndex, zoom: snap.zoom, tool: snap.tool,
      selection: snap.selection ?? null, history: snap.history ?? null };
  });
}

/** True while the editor shows a busy notice ("Applying change", "Opening the PDF safely", …). */
export async function busyNotices(page: Page): Promise<string[]> {
  return page.evaluate(() => [...document.querySelectorAll('.oo-pdf-session-notice:not([aria-label="Text not applied"]), .oo-pdf-busy, [aria-busy="true"]')]
    .filter(node => {
      const r = node.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && !node.classList.contains('oo-pdf-progressive-inspection');
    })
    .map(node => (node.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 120)).filter(Boolean));
}

/** Waits until no busy notice is shown (the last write or page command has settled). */
export async function waitIdle(page: Page, timeout = 60_000) {
  await expect.poll(() => busyNotices(page), { timeout, intervals: [100, 250, 500] }).toEqual([]);
}

/**
 * Zooms with the Zoom in / Zoom out buttons (×1.12 per step) until the zoom is within one step of `target`
 * (1 = 100 %), as a user would. Works with a dialog open: the zoom island stays reachable.
 */
export async function zoomTo(page: Page, target: number) {
  const level = page.locator('.oo-pdf-zoom-level').filter({ visible: true }).first();
  const tap = page.viewportSize()!.width <= 600;
  const open = async () => { if (await level.getAttribute('aria-expanded') !== 'true') await (tap ? level.tap() : level.click()); };
  for (let i = 0; i < 60; i += 1) {
    const { zoom } = await editorState(page);
    if (Math.abs(Math.log(zoom / target)) < Math.log(1.12) / 2) break;
    await open();
    const name = zoom < target ? 'Zoom in' : 'Zoom out';
    const button = page.getByRole('group', { name: 'Zoom', exact: true }).getByRole('button', { name, exact: true });
    await (tap ? button.tap() : button.click());
    await expect.poll(async () => (await editorState(page)).zoom, { timeout: 3_000 }).not.toBe(zoom).catch(() => {});
    if ((await editorState(page)).zoom === zoom) break;
  }
  if (await level.getAttribute('aria-expanded') === 'true') await (tap ? level.tap() : level.click());
  await page.waitForTimeout(300);
  return (await editorState(page)).zoom;
}

/** Puts the chrome back to rest: menus, popovers, drawers, dialogs closed, Pan tool, nothing selected. */
export async function resetChrome(page: Page) {
  for (let i = 0; i < 3; i += 1) await page.keyboard.press('Escape');
  await page.evaluate(() => {
    document.querySelectorAll('.toast').forEach(node => node.remove());
    for (const trigger of document.querySelectorAll<HTMLElement>('[aria-expanded="true"]')) {
      if (trigger.closest('.oo-pdf-shell')) trigger.click();
    }
  });
  const drawerClose = page.locator('.oo-pdf-drawer.is-open .oo-pdf-drawer-head [aria-label="Close"]');
  if (await drawerClose.isVisible().catch(() => false)) await drawerClose.click();
  const inspector = page.locator('.oo-pdf-inspector:not(.is-headless) [aria-label="Close layers"]').filter({ visible: true }).first();
  if (await inspector.count()) await inspector.click().catch(() => {});
  const pan = page.locator('.oo-pdf-shell button[aria-label="Pan"]').filter({ visible: true }).first();
  if (await pan.count() && await pan.getAttribute('aria-pressed') !== 'true') await pan.click().catch(() => {});
}

/** Page point (PDF user space, origin bottom left) of the active page to a screen point. */
export async function pagePoint(page: Page, pageIndex: number, x: number, y: number, { scroll = true } = {}) {
  const sheet = page.locator('.oo-pdf-sheet').nth(pageIndex);
  if (scroll) await sheet.scrollIntoViewIfNeeded();
  const box = await sheet.boundingBox();
  if (!box) throw new Error(`page ${pageIndex + 1} not on screen`);
  // The system fixtures are 842 × 595 pt landscape pages.
  const scale = box.width / 842;
  return { x: box.x + x * scale, y: box.y + (595 - y) * scale };
}

/** Appends a readable result to test-results/system-checks/<file>.md (the checks' report, next to Playwright's). */
export function appendReport(file: string, text: string) {
  const dir = join(process.cwd(), 'test-results', 'system-checks');
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, `${file}.md`), `${text}\n`);
}

/**
 * Marks the running test as a known, filed defect (`test.fail` with its TODO ID): green while the defect is there, red
 * once it is fixed. PDF_SYSTEM_SHOW_KNOWN=1 runs them as normal tests, to read why each one fails.
 */
export function knownDefect(reason: string) {
  if (!process.env.PDF_SYSTEM_SHOW_KNOWN) test.fail(true, reason);
  else test.info().annotations.push({ type: 'known defect', description: reason });
}
