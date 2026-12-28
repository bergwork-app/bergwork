// PDF-F42 S1 (Leitstand decision 2026-11-30 15:30, variant C): with a mouse the mini toolbar sits just above the selected
// text, as Word's and Acrobat's floating bars do; below it only when there is no room above (top bars, window edge),
// and then it covers neither the selected line nor the line after it. It never leaves the window and never lies over
// the open Properties panel. Writer export, shipped defaults, a real mouse; read off the page as the user sees it.
import { test, expect, Page } from '@playwright/test';
import {
  openEveryday, pointOn, mouseClick, find, openProperties, clickBar, clickProperties, barState, selectedFrames, settle, snap,
} from './support/everyday';
import { nativeObjects } from './support/office-drag';
import { tempo } from '../support/tempo';

test.use({ storageState: { cookies: [], origins: [] } });

type Box = { left: number; top: number; right: number; bottom: number };
type Geometry = { bar: Box; frame: Box; next: Box | null; cut: Box[]; chrome: number; panel: number | null; w: number; h: number; narrow: boolean };

// The bar, the selected frame, the text line right under it within the bar's span, the top bars and the panel.
const geometry = (page: Page): Promise<Geometry> => page.evaluate(() => {
  const box = (b: DOMRect) => ({ left: Math.round(b.left), top: Math.round(b.top), right: Math.round(b.right), bottom: Math.round(b.bottom) });
  const barNode = document.querySelector('.oo-pdf-mini-toolbar')!;
  const bar = barNode.getBoundingClientRect();
  const node = [...document.querySelectorAll('.oo-pdf-viewport .is-selected')].find(n => n.getBoundingClientRect().width > 0)!;
  const frame = node.getBoundingClientRect();
  const lines = [...document.querySelectorAll('.oo-pdf-viewport .oo-pdf-textbox')].filter(n => n !== node)
    .map(n => n.getBoundingClientRect())
    .filter(b => b.height > 0 && b.left < bar.right && b.right > bar.left && b.top >= frame.bottom - 2 && b.top < frame.bottom + 48)
    .sort((a, b) => a.top - b.top);
  const chrome = Math.max(0, ...[...document.querySelectorAll('.oo-pdf-island, .oo-pdf-topbar, .oo-pdf-toolbar')]
    .map(n => n.getBoundingClientRect()).filter(b => b.height && b.top < innerHeight / 3).map(b => b.bottom));
  // Text lines cut by the bar's edge at the text (its lower edge when above, its upper edge when below).
  const edge = bar.bottom <= frame.top + 1 ? bar.bottom : bar.top;
  const cut = [...document.querySelectorAll('.oo-pdf-viewport .oo-pdf-textbox')].filter(n => n !== node).map(n => n.getBoundingClientRect())
    .filter(b => b.height > 0 && b.left < bar.right && b.right > bar.left && b.top < edge - 1 && b.bottom > edge + 1).map(box);
  const panel = document.querySelector('.oo-pdf-shell.has-inspector .oo-pdf-inspector')?.getBoundingClientRect();
  return { bar: box(bar), frame: box(frame), next: lines[0] ? box(lines[0]) : null, cut, chrome: Math.round(chrome),
    panel: panel && panel.width > 0 ? Math.round(panel.left) : null, w: innerWidth, h: innerHeight,
    narrow: barNode.getAttribute('data-narrow') === 'true' };
});

const centreOf = async (locator: ReturnType<Page['locator']>) => {
  const b = (await locator.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

const overlaps = (a: Box, b: Box) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

// What holds in every state: inside the window, never over the selected line or the next one, never over the panel.
function expectClear(g: Geometry) {
  const text = JSON.stringify(g);
  expect(g.bar.left, `inside the window (${text})`).toBeGreaterThanOrEqual(0);
  expect(g.bar.right, `inside the window (${text})`).toBeLessThanOrEqual(g.w);
  expect(g.bar.top, `inside the window (${text})`).toBeGreaterThanOrEqual(0);
  expect(g.bar.bottom, `inside the window (${text})`).toBeLessThanOrEqual(g.h);
  expect(overlaps(g.bar, g.frame), `not over the selected line (${text})`).toBe(false);
  if (g.next) expect(overlaps(g.bar, g.next), `not over the line after it (${text})`).toBe(false);
  expect(g.cut, `the bar's edge at the text cuts no line (${text})`).toEqual([]);
  if (g.panel != null) expect(g.bar.right, `not over the Properties panel (${text})`).toBeLessThanOrEqual(g.panel);
}

function expectAbove(g: Geometry) {
  const text = JSON.stringify(g);
  expect(g.bar.bottom, `above the text (${text})`).toBeLessThanOrEqual(g.frame.top);
  // 8 px over the frame, or over the line above when the bar's edge would cut it (one line pitch more).
  expect(g.frame.top - g.bar.bottom, `close above the text, as in Word (${text})`).toBeLessThanOrEqual(24);
}

// Scrolls the page with the wheel until the line's click point sits at `y`.
async function scrollLineTo(page: Page, text: string, y: number) {
  const target = find(await nativeObjects(page), text);
  let p = await pointOn(page, target, 0.3);
  await page.mouse.move(60, 500);
  for (let i = 0; i < 14 && Math.abs(p.y - y) > 2; i += 1) {
    await page.mouse.wheel(0, p.y - y);
    await page.waitForTimeout(350);
    p = await pointOn(page, target, 0.3);
  }
  return p;
}

async function selectLine(page: Page, p: { x: number; y: number }) {
  await mouseClick(page, p, { wait: 900 });
  await expect(page.locator('.oo-pdf-mini-toolbar')).toBeVisible();
  // The pointer leaves the bar's area, as a user's hand does; the bar must not follow it.
  await page.mouse.move(40, page.viewportSize()!.height - 40, { steps: 3 });
  await page.waitForTimeout(500);
  return geometry(page);
}

const LINE = 'Ergänzungen';

test.describe('mini toolbar beside the text (PDF-F42 S1)', () => {
  test('a line in the middle of a paragraph: just above it, both lines under it free', async ({ page }) => {
    await openEveryday(page, 'office-report', { viewport: { width: 1440, height: 900 } });
    const g = await selectLine(page, await pointOn(page, find(await nativeObjects(page), LINE), 0.3));
    expectClear(g);
    expectAbove(g);
  });

  test('a line right under the top bars: below it, under the next line', async ({ page }) => {
    await openEveryday(page, 'office-report', { viewport: { width: 1440, height: 900 } });
    const p = await scrollLineTo(page, LINE, 0);
    // As high as the page scrolls without leaving the line under the bars: right under them.
    const chrome = (await page.evaluate(() => Math.max(0, ...[...document.querySelectorAll('.oo-pdf-island, .oo-pdf-topbar, .oo-pdf-toolbar')]
      .map(n => n.getBoundingClientRect()).filter(b => b.height && b.top < innerHeight / 3).map(b => b.bottom))));
    const q = p.y < chrome + 12 ? await scrollLineTo(page, LINE, chrome + 14) : p;
    const g = await selectLine(page, q);
    const text = JSON.stringify(g);
    expectClear(g);
    expect(g.bar.top, `below the text (${text})`).toBeGreaterThanOrEqual(g.frame.bottom);
    expect(g.next, `a line follows (${text})`).not.toBeNull();
    expect(g.bar.top - g.next!.bottom, `right under the next line (${text})`).toBeLessThanOrEqual(12);
  });

  test('a line near the bottom of the window: above it, inside the window', async ({ page }) => {
    await openEveryday(page, 'office-report', { viewport: { width: 1440, height: 900 } });
    const g = await selectLine(page, await scrollLineTo(page, LINE, 900 - 100));
    expectClear(g);
    expectAbove(g);
  });

  // With Properties open the object's bar gives way to the panel (its controls are there); a bar that shows then (the
  // context bar of a right click) stays left of the panel, also when the object reaches under it (PDF-F51).
  for (const width of [1440, 1100]) {
    test(`with Properties open at ${width} px no bar lies over the panel`, async ({ page }) => {
      await openEveryday(page, 'office-report', { viewport: { width, height: 900 } });
      const p = await pointOn(page, find(await nativeObjects(page), LINE), 0.8);
      await selectLine(page, p);
      await openProperties(page);
      const panel = page.locator('.oo-pdf-shell.has-inspector .oo-pdf-inspector').first();
      await expect(panel).toBeVisible();
      await page.waitForTimeout(800);
      const bars = () => page.evaluate(() => {
        const panel = document.querySelector('.oo-pdf-shell.has-inspector .oo-pdf-inspector')!.getBoundingClientRect();
        return { panel: Math.round(panel.left), bars: [...document.querySelectorAll('.oo-pdf-mini-toolbar')].map(n => n.getBoundingClientRect())
          .filter(b => b.width > 0 && b.right > 0 && b.left < innerWidth && b.bottom > 0 && b.top < innerHeight)
          .map(b => ({ left: Math.round(b.left), right: Math.round(b.right), top: Math.round(b.top), bottom: Math.round(b.bottom) })), w: innerWidth };
      });
      const check = (state: { panel: number; bars: { left: number; right: number }[]; w: number }, when: string) => {
        for (const bar of state.bars) {
          expect(bar.right, `${when}: no bar over the panel (${JSON.stringify(state)})`).toBeLessThanOrEqual(state.panel);
          expect(bar.left, `${when}: inside the window (${JSON.stringify(state)})`).toBeGreaterThanOrEqual(0);
        }
      };
      check(await bars(), 'Properties open');
      // The context bar of a right click on the line, right next to the panel.
      const q = await pointOn(page, find(await nativeObjects(page), LINE), 0.8);
      await page.mouse.click(q.x, q.y, { button: 'right' });
      await page.waitForTimeout(700);
      const state = await bars();
      test.info().annotations.push({ type: 'context', description: JSON.stringify(state) });
      check(state, 'context bar');
    });
  }

  // BW-UI-7: Properties opened over a selected line takes the bar away (its controls are in the panel); closing the
  // panel brings it back at its place over the still selected line. It stayed away until the next selection.
  for (const how of ['the Properties button', 'the panel\'s close button'] as const) {
    test(`closing Properties with ${how} brings the bar back over the selected line`, async ({ page }) => {
      await openEveryday(page, 'office-report', { viewport: { width: 1440, height: 900 } });
      const before = await selectLine(page, await pointOn(page, find(await nativeObjects(page), LINE), 0.3));
      const shown = page.locator('.oo-pdf-mini-toolbar').filter({ visible: true });
      await openProperties(page);
      await expect(page.locator('.oo-pdf-shell.has-inspector .oo-pdf-inspector').first()).toBeVisible();
      await expect(shown, 'Properties open: the bar gives way to the panel').toHaveCount(0);
      const close = how === 'the Properties button'
        ? page.getByRole('button', { name: 'Properties', exact: true }).first()
        : page.locator('.oo-pdf-inspector').filter({ visible: true }).first().getByRole('button', { name: 'Close layers' }).first();
      const box = (await close.boundingBox())!;
      await mouseClick(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, { wait: 700 });
      await expect(page.locator('.oo-pdf-shell.has-inspector'), 'Properties closed').toHaveCount(0);
      await expect(page.locator('.oo-pdf-viewport .is-selected').first(), 'the line is still selected').toBeVisible();
      await expect(shown, 'the bar is back').toHaveCount(1, { timeout: 5000 });
      await page.mouse.move(40, page.viewportSize()!.height - 40, { steps: 3 });
      await page.waitForTimeout(500);
      const after = await geometry(page);
      await page.screenshot({ path: test.info().outputPath('bar-back.png') });
      const text = JSON.stringify({ before: before.bar, after: after.bar });
      expectClear(after);
      expectAbove(after);
      expect(Math.abs(after.bar.left - before.bar.left) + Math.abs(after.bar.top - before.bar.top), `at its place (${text})`)
        .toBeLessThanOrEqual(4);
    });
  }

  // Mini toolbar closes on a click in Properties (blocker, visible): with Properties open, a style change in the bar,
  // then a click in the panel (its Properties tab, Bold) closed the bar. U3a kept it first, but then it lay under the
  // text over the next lines and took the click meant for them (A16). Since S1 it sits above the text, below it only without room and then clear of
  // the next line: it stays for a click in Properties, and the next click on the line under the text selects that line.
  for (const place of ['above', 'below'] as const) {
    test(`Properties open, Underline in the bar, Bold in Properties: the bar stays (${place} the text), a click on the next line selects it`, async ({ page }) => {
      await openEveryday(page, 'office-report', { viewport: { width: 1440, height: 900 } });
      const shown = page.locator('.oo-pdf-mini-toolbar').filter({ visible: true });
      await openProperties(page);
      await expect(page.locator('.oo-pdf-shell.has-inspector .oo-pdf-inspector').first()).toBeVisible();
      let p = await pointOn(page, find(await nativeObjects(page), LINE), 0.3);
      if (place === 'below') {
        // Right under the top bars, as in "a line right under the top bars": no room above, the bar goes below.
        p = await scrollLineTo(page, LINE, 0);
        const chrome = (await page.evaluate(() => Math.max(0, ...[...document.querySelectorAll('.oo-pdf-island, .oo-pdf-topbar, .oo-pdf-toolbar')]
          .map(n => n.getBoundingClientRect()).filter(b => b.height && b.top < innerHeight / 3).map(b => b.bottom))));
        if (p.y < chrome + 12) p = await scrollLineTo(page, LINE, chrome + 14);
      }
      const selected = await selectLine(page, p);
      const before = JSON.stringify(selected);
      if (place === 'below') expect(selected.bar.top, `below the text (${before})`).toBeGreaterThanOrEqual(selected.frame.bottom);
      else expectAbove(selected);
      expect(await clickBar(page, 'Underline', { wait: 1500 }), 'the bar has Underline').toBe(true);
      await expect(shown, 'after Underline in the bar the bar is there').toHaveCount(1);
      // Properties opened without a selection shows its Layers tab: the user switches to Properties, then sets Bold there.
      const panel = page.locator('.oo-pdf-inspector').filter({ visible: true }).first();
      await mouseClick(page, await centreOf(panel.getByRole('tab', { name: 'Properties', exact: true }).first()), { wait: 900 });
      await expect(page.locator('.oo-pdf-inspector.is-tab-properties').filter({ visible: true }), 'the Properties tab').toHaveCount(1);
      await expect(shown, 'after a click on the Properties tab the bar is still there').toHaveCount(1);
      expect(await clickProperties(page, 'Bold'), 'Properties has Bold').toBe(true);
      await page.waitForTimeout(1500);
      await settle(page);
      await page.mouse.move(40, page.viewportSize()!.height - 40, { steps: 3 });
      await page.waitForTimeout(500);
      await snap(page, `properties-click-${place}`);
      await expect(shown, 'after Bold in Properties the bar is still there').toHaveCount(1);
      await expect.poll(async () => (await barState(page))?.pressed, { timeout: 5000, message: 'the bar shows Underline and Bold' })
        .toMatchObject({ Underline: true, Bold: true });
      const g = await geometry(page);
      const text = JSON.stringify(g);
      expectClear(g);
      if (place === 'below') expect(g.bar.top, `still below the text (${text})`).toBeGreaterThanOrEqual(g.frame.bottom);
      else expectAbove(g);
      // A16: the next line under the text takes the next click (again every second as a user would, at most 60 s).
      expect(g.next, `a line follows under the text (${text})`).not.toBeNull();
      const next = g.next!;
      const target = { x: next.left + Math.min(40, (next.right - next.left) / 2), y: (next.top + next.bottom) / 2 };
      const messung = tempo.start();
      const t0 = Date.now();
      let usableMs = -1;
      while (usableMs < 0 && Date.now() - t0 < 60_000) {
        await mouseClick(page, target, { wait: 0 });
        const until = Date.now() + 1000;
        while (Date.now() < until) {
          const frames = await selectedFrames(page);
          if (frames.some(f => target.x >= f[0] - 3 && target.x <= f[0] + f[2] + 3 && target.y >= f[1] - 3 && target.y <= f[1] + f[3] + 3)) {
            usableMs = Date.now() - t0;
            break;
          }
          await page.waitForTimeout(50);
        }
      }
      await snap(page, `next-line-${place}`);
      test.info().annotations.push({ type: 'next line', description: JSON.stringify({ target, usableMs, bar: g.bar, next }) });
      expect(usableMs, `a click on the next line selects it (${JSON.stringify({ target, bar: g.bar, next })})`).toBeGreaterThanOrEqual(0);
      messung.unter('a click selects the next line', usableMs, 2000);
    });
  }

  // Typing in a line with Properties open in a narrow window: the bar is wider than the room left of the panel. It is
  // held to that room and stays put (a wrapping first version flipped every frame until the editor went blank).
  test('typing with Properties open in a 900 × 700 window: the bar stays left of the panel and still', async ({ page }) => {
    await openEveryday(page, 'office-report', { viewport: { width: 900, height: 700 } });
    const start = 'Zusammengestellt';
    await selectLine(page, await pointOn(page, find(await nativeObjects(page), start), 0.3));
    await openProperties(page);
    await page.waitForTimeout(800);
    const at = await pointOn(page, find(await nativeObjects(page), start), 0.3);
    await mouseClick(page, at, { wait: 900 });
    await page.mouse.dblclick(at.x, at.y);
    await page.waitForTimeout(900);
    await page.keyboard.press('End');
    await page.keyboard.type(' X');
    await page.waitForTimeout(600);
    const samples = await page.evaluate(() => new Promise<string[]>(resolve => {
      const out: string[] = [];
      const tick = () => {
        const bar = [...document.querySelectorAll('.oo-pdf-mini-toolbar')].find(n => n.getBoundingClientRect().width > 0 && n.getBoundingClientRect().left > -1000);
        const b = bar?.getBoundingClientRect();
        out.push(b ? `${Math.round(b.left)},${Math.round(b.top)},${Math.round(b.right)}` : 'none');
        if (out.length < 30) requestAnimationFrame(tick); else resolve(out);
      };
      requestAnimationFrame(tick);
    }));
    expect(await page.locator('.oo-pdf-shell').count(), 'the editor is still there').toBe(1);
    expect(new Set(samples).size, `the bar stands still over 30 frames: ${[...new Set(samples)].join(' ')}`).toBe(1);
    const panel = await page.evaluate(() => [...document.querySelectorAll('.oo-pdf-shell.has-inspector .oo-pdf-inspector:not(.is-headless)')]
      .map(n => n.getBoundingClientRect()).find(b => b.width > 0)?.left ?? innerWidth);
    if (samples[0] !== 'none') {
      const [left, , right] = samples[0].split(',').map(Number);
      expect(left, `inside the window (${samples[0]})`).toBeGreaterThanOrEqual(0);
      expect(right, `left of the panel at ${Math.round(panel)} (${samples[0]})`).toBeLessThanOrEqual(panel);
    }
    await page.keyboard.press('Escape');
  });

  test('in a narrow window the bar stays inside it', async ({ page }) => {
    await openEveryday(page, 'office-report', { viewport: { width: 860, height: 800 } });
    const g = await selectLine(page, await pointOn(page, find(await nativeObjects(page), LINE), 0.3));
    expectClear(g);
  });
});
