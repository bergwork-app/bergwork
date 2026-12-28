// Umbau U3a, measurement (runs only with FW_U3A_TIMING=1, exclusive, paired against origin/main): how long the mini
// toolbar takes to stand (its last spot within 4 s, counted from the press) after selecting a line, after Bold and after a double click into it, with the longest frame
// in each step; and the CPU time of the tab over 60 s without input while the bar is open (the 150 ms poll ran then).
import { expect, test, type Page } from '@playwright/test';
import { shippedDefaults } from './support/editor';
import { find, nativeObjects, note, openEveryday, pointOn, settle, writeJson } from './support/everyday';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.skip(!process.env.FW_U3A_TIMING, 'measurement, FW_U3A_TIMING=1');
test.setTimeout(180_000);

/** Starts a watcher in the page: from now, every animation frame, the longest frame and when the bar stands. */
async function watch(page: Page, want: string) {
  await page.evaluate(want => {
    const w = window as any;
    const t0 = performance.now();
    const state = { t0, standAt: null as number | null, longest: 0, last: t0, stableSince: null as number | null, rect: '' };
    w.__u3aWatch = state;
    const check = () => {
      const bar = [...document.querySelectorAll('.oo-pdf-mini-toolbar')].find(e => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.left > -1000 && getComputedStyle(e).visibility !== 'hidden';
      }) as HTMLElement | undefined;
      const r = bar?.getBoundingClientRect();
      const ok = Boolean(bar && bar.querySelector('.oo-pdf-mini-toolbar-body > *') &&
        (!want || bar.querySelector(want)));
      return ok ? `${Math.round(r!.left)},${Math.round(r!.top)},${Math.round(r!.width)}` : '';
    };
    const frame = (now: number) => {
      state.longest = Math.max(state.longest, now - state.last);
      state.last = now;
      const rect = check();
      if (rect && rect === state.rect) {
        // Stands: the same spot for 3 frames in a row.
        state.stableSince ??= now;
      } else state.stableSince = rect ? now : null;
      state.rect = rect;
      // Where the bar last came to rest (the spot it has at the end of the window), counted from the press.
      state.standAt = state.stableSince != null ? state.stableSince - t0 : null;
      if (now - t0 < 4000) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }, want);
}
const result = (page: Page) => page.evaluate(() => {
  const s = (window as any).__u3aWatch;
  return { standMs: s.standAt == null ? null : Math.round(s.standAt), longestFrameMs: Math.round(s.longest) };
});
async function press(page: Page, p: { x: number; y: number }, count = 1) {
  await page.mouse.move(p.x, p.y, { steps: 3 });
  await page.waitForTimeout(80);
  if (count === 2) await page.mouse.dblclick(p.x, p.y, { delay: 40 });
  else await page.mouse.click(p.x, p.y, { delay: 40 });
}

test('U3a timing: select a line, Bold, double click until the bar stands', async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  const line = find(await nativeObjects(page), 'Teilnehmer');
  const p = await pointOn(page, line, 0.5);
  await page.waitForTimeout(500);
  await watch(page, '');
  await press(page, p);
  await page.waitForTimeout(4100);
  const select = await result(page);
  const bold = page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first().locator('[aria-label="Bold"]').first();
  const box = (await bold.boundingBox())!;
  await watch(page, '[aria-label="Bold"][aria-pressed="true"]');
  await press(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  await page.waitForTimeout(4100);
  const boldStep = await result(page);
  await settle(page);
  await page.mouse.move(60, 600, { steps: 2 });
  await page.waitForTimeout(500);
  await watch(page, '');
  await press(page, await pointOn(page, find(await nativeObjects(page), 'Teilnehmer'), 0.6), 2);
  await page.waitForTimeout(4100);
  const dbl = await result(page);
  const out = { select, bold: boldStep, dblclick: dbl };
  note('timing', out);
  writeJson('timing.json', out);
  expect(select.standMs, 'the bar stands after selecting').not.toBeNull();
});

test('U3a idle: CPU time of the tab over 60 s without input, bar open', async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  const line = find(await nativeObjects(page), 'Teilnehmer');
  await press(page, await pointOn(page, line, 0.5));
  await page.waitForTimeout(3000);
  await page.mouse.move(60, 600, { steps: 2 });
  await page.waitForTimeout(2000);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const metric = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
  const a = await metric();
  await page.waitForTimeout(60_000);
  const b = await metric();
  const barOpen = await page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).count();
  const out = { taskMs: Math.round((b.TaskDuration - a.TaskDuration) * 1000), scriptMs: Math.round((b.ScriptDuration - a.ScriptDuration) * 1000),
    layoutCount: b.LayoutCount - a.LayoutCount, styleCount: b.RecalcStyleCount - a.RecalcStyleCount, barOpen };
  note('idle', out);
  writeJson('idle.json', out);
  expect(barOpen, 'the bar is open while idle').toBeGreaterThan(0);
});
