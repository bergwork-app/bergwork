// Canvas → Draw: Excalidraw's chrome follows the kit in both site themes. No Excalidraw violet / light-blue focus
// colour in its variables, the sidebar tab switcher (Find on canvas / Library) keeps both icons visible (in the
// dark theme it was a white pill with a white search icon), Help shows no external Excalidraw links and the empty
// library uses the kit's neutral empty state.
import { test, expect, type Page } from '@playwright/test';

const UPSTREAM = ['#6965db', '#5b57d1', '#4a47b1', '#4440bf', '#a5d8ff', '#228be6', '#3530c4', '#1c7ed6'];

function rgb(value: string): [number, number, number] {
  const m = value.match(/\d+(\.\d+)?/g)!.map(Number);
  return [m[0], m[1], m[2]];
}
function luminance([r, g, b]: [number, number, number]) {
  const f = (c: number) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function contrast(a: string, b: string) {
  const [l1, l2] = [luminance(rgb(a)), luminance(rgb(b))].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

async function openDraw(page: Page, theme: 'dark' | 'light') {
  await page.addInitScript((t) => {
    try { localStorage.setItem('oo-theme', t); localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch { /* ignore */ }
  }, theme);
  await page.goto('/tools/canvas#draw');
  await expect(page.locator('#draw-host .excalidraw')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#draw-host [data-testid="toolbar-rectangle"]')).toBeAttached({ timeout: 20_000 });
}

for (const theme of ['dark', 'light'] as const) {
  test.describe(`${theme} theme`, () => {
    test('Excalidraw variables use the kit accent, not Excalidraw violet or light blue', async ({ page }) => {
      await openDraw(page, theme);
      const vars = await page.locator('#draw-host .excalidraw').evaluate((el) => {
        const cs = getComputedStyle(el);
        const names = ['--color-selection', '--focus-highlight-color', '--color-primary', '--color-primary-darker',
          '--color-brand-active', '--select-highlight-color', '--link-color', '--default-bg-color', '--input-border-color'];
        const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent-fill').trim();
        return { accent, ...Object.fromEntries(names.map((n) => [n, cs.getPropertyValue(n).trim().toLowerCase()])) };
      });
      for (const [name, value] of Object.entries(vars)) {
        if (name === 'accent') continue;
        expect(UPSTREAM, `${name} = ${value}`).not.toContain(value);
      }
      expect(vars['--color-selection']).toBe(vars.accent.toLowerCase());
      expect(vars['--focus-highlight-color']).toBe(vars.accent.toLowerCase());
      if (theme === 'dark') expect(vars['--default-bg-color']).not.toBe('#ffffff');
    });

    test('sidebar tabs: both icons stay visible against the switcher', async ({ page }) => {
      await openDraw(page, theme);
      await page.locator('#draw-host canvas.interactive').first().click({ position: { x: 400, y: 300 } });
      await page.keyboard.press('Control+f');
      const triggers = page.locator('#draw-host .default-sidebar .sidebar-triggers');
      await expect(triggers).toBeVisible();
      const tabs = triggers.locator('.sidebar-tab-trigger');
      await expect(tabs).toHaveCount(2);
      const bg = await triggers.evaluate((el) => getComputedStyle(el).backgroundColor);
      for (let i = 0; i < 2; i++) {
        const { color, own } = await tabs.nth(i).evaluate((el) => ({ color: getComputedStyle(el.querySelector('svg') || el).color, own: getComputedStyle(el).backgroundColor }));
        const behind = /rgba\(0, 0, 0, 0\)|transparent/.test(own) ? bg : own;
        expect(contrast(color, behind), `tab ${i}: ${color} on ${behind}`).toBeGreaterThan(3);
      }
    });

    test('Help has no external Excalidraw links; the empty library is neutral', async ({ page }) => {
      await openDraw(page, theme);
      await page.locator('#draw-host canvas.interactive').first().click({ position: { x: 400, y: 300 } });
      await page.keyboard.press('Shift+?');
      const help = page.locator('.HelpDialog, .Modal:has(.HelpDialog__islands-container)').first();
      await expect(help).toBeVisible();
      await expect(help.locator('a[href*="excalidraw"], a[href*="github"], a[href*="youtube"]').filter({ visible: true })).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(help).toBeHidden();

      await page.locator('#draw-host .sidebar-trigger, #draw-host .default-sidebar-trigger').first().click();
      const label = page.locator('#draw-host .library-menu-items__no-items__label');
      await expect(label).toHaveText('No items yet');
      const { color, text1 } = await label.evaluate((el) => ({
        color: getComputedStyle(el).color,
        text1: (() => { const p = document.createElement('span'); p.style.color = 'var(--text-1)'; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; })(),
      }));
      expect(color).toBe(text1);
    });
  });
}
