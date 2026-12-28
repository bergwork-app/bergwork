// Shared checks for the company-design specs (FW-ENT-1, assets/kit/tenant.js).
import { expect, type Page } from '@playwright/test';

/** Every mention of the product name a person can read or a screen reader announces, outside the kept areas. */
export async function productMentions(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const keep = '[data-tenant-keep], .legal-doc, .oo-pdf-page-stack, script, style, noscript, textarea';
    const out: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
      if (/fernwork/i.test(n.data) && !n.parentElement?.closest(keep)) out.push(`text: ${n.data.trim().slice(0, 100)}`);
    }
    for (const el of document.body.querySelectorAll('[title], [aria-label], [alt], [placeholder], [data-tip]')) {
      if (el.closest(keep)) continue;
      for (const a of ['title', 'aria-label', 'alt', 'placeholder', 'data-tip']) {
        const v = el.getAttribute(a);
        if (v && /fernwork/i.test(v)) out.push(`${a}: ${v.slice(0, 100)}`);
      }
    }
    if (/fernwork/i.test(document.title)) out.push(`title: ${document.title}`);
    return out;
  });
}

export const cssVar = (page: Page, name: string) =>
  page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim().toLowerCase(), name);

/** WCAG contrast of an element's text colour against its background colour (both computed, opaque). */
export async function textContrast(page: Page, selector: string): Promise<number> {
  return page.locator(selector).first().evaluate((el) => {
    const rgb = (c: string) => (c.match(/[\d.]+/g) || []).slice(0, 3).map(Number).map((v) => v / 255);
    const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const lum = (c: string) => { const [r, g, b] = rgb(c).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const cs = getComputedStyle(el);
    const a = lum(cs.color); const b = lum(cs.backgroundColor);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
}

/** Quiet start: no storage notice in front of the bars, a fixed theme. */
export async function quietStart(page: Page, theme: 'light' | 'dark' = 'light') {
  await page.addInitScript((t) => {
    try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); localStorage.setItem('oo-theme', t); } catch { /* blocked */ }
  }, theme);
}

export async function expectNoProductName(page: Page, where: string) {
  await expect.poll(() => productMentions(page), { message: `"Fernwork" visible on ${where}`, timeout: 5000 }).toEqual([]);
}
