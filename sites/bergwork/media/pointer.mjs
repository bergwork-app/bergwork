// A visible pointer for headless screen recordings: Chromium draws none, so an overlay follows the real pointer
// events, and `glide` moves the mouse in small steps the way a hand would.

/**
 * Init script (`context.addInitScript(cursorOverlay, { size })`): an arrow whose tip follows the pointer and that dips
 * while a button is down. Runs in the page.
 *
 * Position and dip are one `transform` (translate, then scale around the tip). The arrow used to dip with the separate
 * CSS `scale` property next to `transform: translate(…)`; CSS applies `scale` outside `transform` around the element's
 * origin, which sits at the window's top-left corner, so while a button was down the whole translation shrank to 85 %:
 * during every drag the arrow stood 15 % of its distance from the window's corner up and left of the pointer (about
 * 90 px in the middle of the page) – beside the object it was moving.
 *
 * It follows pointer events (and drag events for native drag and drop): the image editor cancels `pointerdown` on its
 * canvas, after which Chromium sends no compatibility `mousemove`, and a native drag sends none either.
 */
export function cursorOverlay({ size = 22 } = {}) {
  const install = () => {
    // The tip of the arrow is the path's first point (4, 2) of the 24-unit view box; the arrow is placed and dips
    // around that point, so the tip is exactly on the pointer, pressed or not.
    const tipX = (4 * size) / 24;
    const tipY = (2 * size) / 24;
    const arrow = document.createElement('div');
    arrow.setAttribute('aria-hidden', 'true');
    arrow.dataset.recordingPointer = '';
    arrow.style.cssText = `position:fixed;left:0;top:0;width:${size}px;height:${size}px;z-index:2147483647;pointer-events:none;`
      + `transform-origin:${tipX}px ${tipY}px;transform:translate(-100px,-100px);filter:drop-shadow(0 1px 2px rgba(0,0,0,.5))`;
    arrow.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}"><path d="M4 2l15 11-6.5 1.2L16 21l-3 1.4-3.6-6.9L4 20z" fill="#fff" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
    document.documentElement.append(arrow);
    let x = -100;
    let y = -100;
    let down = false;
    const place = () => { arrow.style.transform = `translate(${x - tipX}px, ${y - tipY}px) scale(${down ? 0.85 : 1})`; };
    const follow = (event) => { if (event.pointerType === 'mouse') { x = event.clientX; y = event.clientY; } };
    addEventListener('pointermove', (event) => { follow(event); place(); }, true);
    addEventListener('pointerdown', (event) => { follow(event); down = true; place(); }, true);
    addEventListener('pointerup', (event) => { follow(event); down = false; place(); }, true);
    addEventListener('pointercancel', () => { down = false; place(); }, true);
    addEventListener('dragover', (event) => { x = event.clientX; y = event.clientY; down = true; place(); }, true);
    addEventListener('dragend', () => { down = false; place(); }, true);
  };
  if (document.documentElement) install(); else addEventListener('DOMContentLoaded', install);
}

let last = { x: 960, y: 540 };

/** Moves the mouse to the centre of a locator (or a point) over ~0.6 s. */
export async function glide(page, target, steps = 30) {
  const box = typeof target.boundingBox === 'function' ? await target.boundingBox() : null;
  const point = box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : target;
  await page.mouse.move(last.x, last.y);
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const ease = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    await page.mouse.move(last.x + (point.x - last.x) * ease, last.y + (point.y - last.y) * ease);
    await page.waitForTimeout(16);
  }
  last = point;
  await page.waitForTimeout(150);
}
