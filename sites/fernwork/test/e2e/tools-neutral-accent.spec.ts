// The tools are neutral (wave 17, Rückmeldung 2026-11-14): no computed colour in the green range inside a tool, light and
// dark, except on success elements (a finished job, a valid value) and in document or image content. One tool per
// category; the shell (app bar, rail, skip link) carries the brand and is not checked here.
import { expect, test, type Page } from '@playwright/test';
import { fixturePath, resetAppState } from './util';

const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><rect width="400" height="300" fill="#e5e7eb"/><circle cx="200" cy="150" r="80" fill="#2563eb"/></svg>');

type Tool = { name: string; url: string; setup?: (page: Page) => Promise<void> };
const TOOLS: Tool[] = [
  { name: 'PDF Tools', url: '/tools/pdf-tools#organize' },
  {
    name: 'PDF editor', url: '/tools/pdf-tools#edit', setup: async (page) => {
      await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(fixturePath('ux-audit-objects.pdf'));
      await page.waitForFunction(() => (document.querySelector('.oo-pdf-sheet canvas') as HTMLCanvasElement | null)?.width);
      await page.getByRole('button', { name: 'Edit PDF', exact: true }).first().click();
      const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
      await page.mouse.click(sheet.x + sheet.width * 0.65, sheet.y + sheet.height * 0.53);
      await expect(page.locator('.is-selected').first()).toBeVisible();
    },
  },
  {
    name: 'Image', url: '/tools/image-tools', setup: async (page) => {
      await page.locator('input[type="file"]').first().setInputFiles({ name: 'blue.svg', mimeType: 'image/svg+xml', buffer: SVG });
      await expect(page.getByText('blue.svg').first()).toBeVisible();
    },
  },
  { name: 'Canvas', url: '/tools/canvas', setup: async (page) => { await page.locator('.excalidraw').first().waitFor(); } },
  { name: 'Convert', url: '/tools/converters' },
  { name: 'Grapher', url: '/tools/calculator#graph', setup: async (page) => { await page.locator('#graph-board svg').waitFor(); await page.waitForTimeout(500); } },
  { name: 'Units', url: '/tools/unit-converter' },
  { name: 'Text', url: '/tools/text-tools' },
  { name: 'Security', url: '/tools/crypto' },
  {
    name: 'Viewer', url: '/tools/viewers', setup: async (page) => {
      await page.locator('input[type="file"]').first().setInputFiles({ name: 'drawing.svg', mimeType: 'image/svg+xml', buffer: SVG });
      await page.waitForTimeout(800);
    },
  },
];

/** Every green computed colour on visible tool elements (not the shell, not success, not content). */
async function greens(page: Page) {
  return page.evaluate(() => {
    const SKIP = '.fw-appbar, .fw-rail, .fw-rail-flyout, .skip-link, [href="#main"], canvas, img, video, .oo-pdf-sheet, .excalidraw__canvas';
    // Success means "done / valid": its own tokens stay green.
    const SUCCESS = /success|is-valid|is-ok|\bok\b|done|complete|privacy-badge|strength-meter|savings/i;
    const probe = document.createElement('i');
    document.body.append(probe);
    const rgba = (value: string) => {
      probe.style.color = ''; probe.style.color = value;
      const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/.exec(getComputedStyle(probe).color);
      return m ? [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]] : null;
    };
    const green = (value: string) => {
      const c = rgba(value);
      if (!c || c[3] < 0.08) return false;
      const [r, g, b] = c; const max = Math.max(r, g, b); const min = Math.min(r, g, b);
      if (max - min < 40 || max !== g) return false;
      const hue = 60 * ((b - r) / (max - min) + 2);
      return hue >= 85 && hue <= 165;
    };
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement | SVGElement>('body *')) {
      if (el.closest(SKIP)) continue;
      const box = el.getBoundingClientRect();
      if (box.width < 1 || box.height < 1 || box.bottom < 0 || box.top > innerHeight) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) continue;
      let node: Element | null = el; let success = false;
      for (let i = 0; node && i < 6; i++, node = node.parentElement) {
        if (SUCCESS.test(`${typeof node.className === 'string' ? node.className : node.getAttribute('class') ?? ''} ${node.getAttribute('data-state') ?? ''}`)) { success = true; break; }
      }
      if (success) continue;
      const props: [string, string][] = [['color', cs.color], ['background', cs.backgroundColor]];
      for (const side of ['Top', 'Right', 'Bottom', 'Left'] as const) {
        if (parseFloat(cs[`border${side}Width`]) > 0) props.push([`border-${side.toLowerCase()}`, cs[`border${side}Color`]]);
      }
      if (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) props.push(['outline', cs.outlineColor]);
      if (el instanceof SVGElement) { props.push(['fill', cs.fill], ['stroke', cs.stroke]); }
      for (const m of cs.boxShadow.matchAll(/rgba?\([^)]*\)/g)) props.push(['box-shadow', m[0]]);
      for (const m of cs.backgroundImage.matchAll(/rgba?\([^)]*\)/g)) props.push(['background-image', m[0]]);
      // Only text colour counts on text-less elements when it would be drawn (currentColor icons are SVG fills).
      for (const [prop, value] of props) {
        if (prop === 'color' && !el.textContent?.trim()) continue;
        if (green(value)) {
          const id = el.id ? `#${el.id}` : '';
          const cls = typeof el.className === 'string' ? el.className.split(/\s+/).slice(0, 3).join('.') : el.getAttribute('class') ?? '';
          out.push(`${el.tagName.toLowerCase()}${id}${cls ? `.${cls}` : ''} ${prop} ${value}`);
        }
      }
    }
    probe.remove();
    return [...new Set(out)];
  });
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`${theme}`, () => {
    test.use({ colorScheme: theme });
    for (const tool of TOOLS) {
      test(`${tool.name} shows no green outside success (${theme})`, async ({ page }) => {
        await resetAppState(page);
        await page.addInitScript((t) => { localStorage.setItem('oo-theme', t); }, theme);
        await page.goto(tool.url);
        await page.waitForLoadState('load');
        await tool.setup?.(page);
        // A keyboard focus ring on the first button of the tool.
        await page.keyboard.press('Tab');
        await page.evaluate(() => {
          const main = document.querySelector('main') ?? document.body;
          [...main.querySelectorAll('button')].find((b) => b.getBoundingClientRect().width > 0 && !b.disabled)?.focus();
        });
        await page.waitForTimeout(250);
        expect(await greens(page)).toEqual([]);
      });
    }
  });
}
