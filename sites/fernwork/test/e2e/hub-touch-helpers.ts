import { expect, type Page } from '@playwright/test';

export const hubPath = process.env.FW_GAMES_PATH || '/tools/games.html';
export const GAME_IDS = ['fern-rangers', 'pips-tower', 'momo', 'tanks'];
export const GPU_ARGS = ['--enable-gpu', '--ignore-gpu-blocklist', `--use-angle=${process.env.FW_GPU_ANGLE || 'gl'}`];

export interface OpenOptions { coins?: number; theme?: 'light' | 'dark'; reducedMotion?: boolean }

/** Opens the hub with the cookie banner dismissed, optional starting coins and a fixed theme, and waits until it is ready. */
export async function openHub(page: Page, { coins = 0, theme = 'light' }: OpenOptions = {}) {
  await page.addInitScript(([c, t]) => {
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    localStorage.setItem('fw:games:help', '{"intro":{"*":1},"tips":{}}');
    if (c) localStorage.setItem('fw:games:profile:v1', JSON.stringify({ v: 1, coins: c, games: {}, upgrades: {}, cosmetics: { owned: [], equipped: {} }, achievements: {}, daily: {}, stats: {} }));
    void t;
  }, [coins, theme] as const);
  await page.goto(`${hubPath}#arcade`);
  await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
  await settled(page);
}

export async function settled(page: Page) {
  await page.waitForFunction(() => (window as any).__hubView?.ready, null, { timeout: 60_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.waitForFunction(() => !(window as any).__hubView.moving);
}

export const project = (page: Page, kind: 'cabinet' | 'actor' | 'head' | 'screen', key: string | number) =>
  page.evaluate(([k, v]) => (window as any).__hubView.project(k, v), [kind, key] as const);

/** Mouse/touch tap on the screen position of a 3D object (the same hit-testing a finger goes through). */
export async function tapScene(page: Page, kind: 'cabinet' | 'actor', key: string | number, touch = false) {
  await settled(page);
  const box = await project(page, kind, key);
  if (touch) await page.touchscreen.tap(box.x, box.y); else await page.mouse.click(box.x, box.y);
  await settled(page);
}

export async function canvasBox(page: Page) {
  const box = await page.locator('.gm-hub__canvas').boundingBox();
  expect(box).toBeTruthy();
  return box!;
}

export async function fingerSwipe(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
  for (let n = 1; n <= 12; n++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + (to.x - from.x) * n / 12, y: from.y + (to.y - from.y) * n / 12 }] });
    await page.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
  await settled(page);
}

/** Collects page errors and 4xx/5xx responses; call `expect(errors).toEqual([])` at the end. */
export function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  page.on('response', r => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`); });
  return errors;
}
