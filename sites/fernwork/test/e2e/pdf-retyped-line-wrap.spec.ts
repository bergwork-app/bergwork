// PDF-F5 (interne Notiz pdf-f5-small-bugs-2026-10-31, 31.10.): "a word typed at the end of a line wraps onto the
// next line". Shipped defaults, LibreOffice Writer export, real mouse and keyboard: double click a line, End, type a
// word. While writing, the editor keeps one line; after the commit the object is one line with the word at its end.
import { expect, test, type Page } from '@playwright/test';
import { shippedDefaults } from './support/editor';
import { TAG, deselect, find, inkIn, mouseDblclick, nativeObjects, norm, openEveryday, pointOn, rendered, settle, snap, type NativeObject } from './support/everyday';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(180_000);

const editorBox = (page: Page) => page.evaluate(() => {
  const el = document.activeElement as HTMLElement | null;
  if (!el || el === document.body) return null;
  const r = el.getBoundingClientRect();
  return { tag: el.tagName, height: r.height, width: r.width, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
});

/** One-line text objects of the page, widest first (a line as wide as the column is where a typed word would wrap). */
function lines(objects: NativeObject[]) {
  return objects.filter(o => /text/i.test(o.type) && norm(o.text).length >= 12 && !/\n/.test(o.text.trim())
    && o.bounds.top - o.bounds.bottom < 20)
    .sort((a, b) => (b.bounds.right - b.bounds.left) - (a.bounds.right - a.bounds.left));
}

for (const which of ['widest', 'short'] as const) {
  test(`F5: a word typed at the end of a ${which} line stays on that line, in the editor and after the commit`, { tag: TAG }, async ({ page }) => {
    await openEveryday(page, 'office-report');
    const all = lines(await nativeObjects(page));
    const line = which === 'widest' ? all[0] : all[all.length - 1];
    expect(line, 'a one-line text on the page').toBeTruthy();
    const start = norm(line.text).slice(0, 10);
    const height0 = line.bounds.top - line.bounds.bottom;
    // The band of one line height below the line, from its left edge to 80 pt past its end: a wrapped word lands there.
    const band = { left: line.bounds.left, right: Math.min(595, line.bounds.right + 80), top: line.bounds.bottom - 0.5, bottom: line.bounds.bottom - height0 * 1.25 };
    const below0 = inkIn(await rendered(page, `f5-wrap-${which}-before`), band);
    await mouseDblclick(page, await pointOn(page, line, 0.5));
    await page.keyboard.press('End');
    const before = await editorBox(page);
    await page.keyboard.type(' Wortende', { delay: 30 });
    await page.waitForTimeout(400);
    const during = await editorBox(page);
    await snap(page, `f5-wrap-${which}-typing`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(800);
    await deselect(page);
    await settle(page);
    const after = find(await nativeObjects(page), start);
    const height1 = after.bounds.top - after.bounds.bottom;
    const below1 = inkIn(await rendered(page, `f5-wrap-${which}-after`), band);
    const info = { line: norm(line.text), before, during, height0, height1, below0, below1, text: after.text };
    expect(before && during, `an editor has the focus ${JSON.stringify(info)}`).toBeTruthy();
    expect(during!.height, `the editor stays one line while writing ${JSON.stringify(info)}`).toBeLessThan(before!.height * 1.4);
    expect(during!.scrollHeight, `the editor does not scroll a second line ${JSON.stringify(info)}`).toBeLessThanOrEqual(during!.clientHeight + 2);
    expect(norm(after.text), `the word is at the end of the line ${JSON.stringify(info)}`).toBe(`${norm(line.text)} Wortende`);
    expect(after.text.trim(), `no line break in the text ${JSON.stringify(info)}`).not.toMatch(/\n/);
    // The page: nothing new is drawn in the line height below the line (the word did not go onto the next line).
    expect(Math.abs(below1.dark - below0.dark), `no ink of the word below the line ${JSON.stringify(info)}`).toBeLessThanOrEqual(4);
  });
}
