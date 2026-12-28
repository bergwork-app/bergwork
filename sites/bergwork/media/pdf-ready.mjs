// Waits until berg:work PDF has really drawn what it shows, instead of a fixed time: no running change, the visible pages
// painted at the screen's own resolution (not the quick preview), and three pictures in a row the same.
import { createHash } from 'node:crypto';

/** Resolves to true when the window stands still and is sharp, to false after `limit` ms. */
export async function pdfReady(page, { limit = 45_000 } = {}) {
  const end = Date.now() + limit;
  let last = '', same = 0;
  while (Date.now() < end) {
    const drawn = await page.evaluate(() => {
      const shell = document.querySelector('.oo-pdf-shell');
      if (!shell || shell.dataset.liveCommitCount !== '0' || document.querySelector('.oo-pdf-load-overlay, .oo-pdf-inspector[data-native-busy]')) return false;
      const onScreen = (r) => r.width > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
      const sheets = [...document.querySelectorAll('.oo-pdf-sheet')].filter((el) => onScreen(el.getBoundingClientRect()));
      return sheets.length > 0 && sheets.every((sheet) => [...sheet.querySelectorAll('canvas[data-render-scale]')].some((canvas) => {
        const r = canvas.getBoundingClientRect();
        return onScreen(r) && canvas.width / r.width >= devicePixelRatio * 0.98;
      }));
    });
    const now = drawn ? createHash('sha1').update(await page.screenshot({ scale: 'device' })).digest('hex') : '';
    same = now && now === last ? same + 1 : 0;
    if (same >= 2) return true;
    last = now;
    await page.waitForTimeout(250);
  }
  return false;
}
