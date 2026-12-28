// The PDF take, shared by the home page (capture-pdf-schliff.mjs, whole window) and /pdf/ (capture-pdf.mjs, the page):
// in Edit PDF with the sample (smoke.pdf), the heading is dragged above the table, the meeting table of the room plan and its label are
// picked up together with one marquee and moved, and the heading is retyped. (No turning: a selection of several objects
// has no handle for it since the round handle is hidden for a mouse.)
//
// Every press aims at what the app shows at that moment: the target's box is read from the DOM right before the
// pointer sets off (and once more on arrival), never from coordinates measured once by hand, so the take stays right
// when the app's layout or zoom changes. Each press and release is written down as a mark (where it aimed, the
// target's box, the moment), so `pointer-frames.mjs` can pull the frame of every click out of the finished take and
// show where the arrow's tip is.
import { cutList, grabFrames } from './video.mjs';

const HEADING = 'PDF text: Floor 2, Sunnyside Road';
const LABEL = 'PDF text: Meeting table';

/** A DOM box in CSS pixels, or null. `find` runs in the page (standalone, no outside names) and returns an element. */
async function rectOf(page, find, arg) {
  const handle = await page.evaluateHandle(find, arg ?? null);
  const element = handle.asElement();
  const box = element ? await element.boundingBox() : null;
  await handle.dispose();
  return box && box.width > 0 && box.height > 0 ? box : null;
}

const byLabel = (label) => [...document.querySelectorAll('[aria-label]')]
  .find((el) => el.getAttribute('aria-label') === label && el.getBoundingClientRect().width > 0) || null;
const pageSheet = () => document.querySelector('[data-page-id]');
const multiSelection = () => document.querySelector('.oo-pdf-multi-selection');

const centre = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

/**
 * Records the take. `slow`: the session runs this many times slower than a hand would (frames come only a few per
 * second); `clip`/`scale`/`quality`: the grabbed region; `switchOn`: Edit PDF is switched on in the take (otherwise
 * before it); `rest`: where the pointer waits at the start and the end (outside the page). Returns { list, clock, marks, problems }.
 */
export async function recordPdfTake(page, { slow, clip, scale, quality = 88, frames, switchOn, rest }) {
  const problems = [];
  const marks = [];
  const pause = (ms) => page.waitForTimeout(ms * slow);
  const must = async (what, find, arg) => {
    const box = await rectOf(page, find, arg);
    if (!box) throw new Error(`pdf take: ${what} not found`);
    return box;
  };
  let at = rest;
  async function sweep(to, ms, { path = null } = {}) {
    // By the clock, not by counted steps: on a busy machine a step takes longer, and the take must not.
    const from = at, start = Date.now(), total = Math.max(32, ms * slow);
    for (let done = 0; done < 1;) {
      done = Math.min(1, (Date.now() - start) / total);
      const p = path ? path(ease(done)) : { x: from.x + (to.x - from.x) * ease(done), y: from.y + (to.y - from.y) * ease(done) };
      await page.mouse.move(p.x, p.y);
      await page.waitForTimeout(16);
    }
    at = to;
  }
  const mark = (name, point, box = null) => marks.push({ name, at: Date.now(), x: point.x, y: point.y, box });
  // Before a press the pointer rests a moment on the target, so the take shows where it presses.
  const settle = () => pause(70);
  /** Glides to a point computed from a fresh box: aimed once on setting off and again on arrival (an island or a
   * panel may still have been moving), then pressed there. */
  const aim = async (name, locate, ms = 350) => {
    let target = await locate();
    await sweep(target.point, ms);
    const again = await locate();
    if (Math.hypot(again.point.x - target.point.x, again.point.y - target.point.y) > 0.5) {
      target = again;
      await sweep(target.point, 120);
    }
    await settle();
    mark(name, target.point, target.box);
    return target;
  };
  const click = async (name, locate, ms) => {
    await aim(name, locate, ms);
    await page.mouse.down();
    await page.mouse.up();
  };
  /** Presses on the target, drags by `by` (or along `path`), releases; marks the release with the object's new box. */
  const drag = async (name, locate, { by, path, ms = 450, after }) => {
    const { point } = await aim(name, locate);
    await page.mouse.down();
    const to = path ? path(1) : { x: point.x + by.x, y: point.y + by.y };
    await sweep(to, ms, { path });
    await settle();
    await page.mouse.up();
    mark(`${name}-release`, to, after ? await rectOf(page, after.find, after.arg) : null);
  };

  await page.mouse.move(at.x, at.y);
  const clock = cutList();
  const grab = await grabFrames(page, frames, clip, { scale, quality });
  await pause(250);

  if (switchOn) {
    await click('edit-pdf', async () => {
      const box = await must('Edit PDF', byLabel, 'Edit PDF');
      return { box, point: centre(box) };
    }, 400);
    await pause(300);
  }
  // Points per CSS pixel of the page: the moves below are in PDF points, so they stay the same on any zoom.
  const sheet = await must('page', pageSheet);
  const pt = sheet.width / 595.28;

  // The heading: picked up on its first words and set straight down, into the middle of the free space above the table.
  const heading = async () => {
    const box = await must('heading', byLabel, HEADING);
    return { box, point: { x: box.x + box.width * 0.22, y: box.y + box.height / 2 } };
  };
  await drag('heading', heading, { by: { x: 0, y: 108 * pt }, ms: 500, after: { find: byLabel, arg: HEADING } });
  await pause(250);

  // The meeting table and its label: one marquee from the free floor above-left of the table to below-right of it.
  const table = await tableBox(page);
  const margin = 14 * pt;
  await drag('marquee', async () => ({ box: table, point: { x: table.x - margin, y: table.y - margin } }), {
    by: { x: table.width + 2 * margin, y: table.height + 2 * margin }, ms: 350, after: { find: multiSelection },
  });
  await pause(150);
  // Both picked up at the middle of the selection and set to the right.
  await drag('move', async () => {
    const box = await must('selection', multiSelection);
    return { box, point: centre(box) };
  }, { by: { x: 85 * pt, y: 28 * pt }, ms: 450, after: { find: multiSelection } });
  await pause(200);

  // Retype the heading in place: a click into the page's empty right margin beside the heading ends the selection, a
  // double click on the heading opens it.
  const besideHeading = async () => {
    const sheetNow = await must('page', pageSheet);
    const headingBox = await must('heading', byLabel, HEADING);
    return { box: null, point: { x: sheetNow.x + sheetNow.width - 24 * pt, y: headingBox.y + headingBox.height / 2 } };
  };
  await click('deselect', besideHeading, 250);
  const word = async () => {
    const box = await must('heading', byLabel, HEADING);
    return { box, point: { x: box.x + box.width * 0.62, y: box.y + box.height / 2 } };
  };
  await aim('retype', word, 300);
  await page.mouse.dblclick(at.x, at.y);
  await pause(200);
  await page.keyboard.press('End');
  await page.keyboard.type(' (revised)', { delay: 60 * slow });
  await pause(250);
  await click('done', besideHeading, 300);
  await pause(250);
  await sweep(rest, 300);
  await pause(600);
  const list = await grab.stop();
  return { list, clock, marks, problems };
}

/**
 * The drawn meeting table together with its label, in CSS pixels. The label is a text object; the table is the
 * smallest vector shape the editor offers for picking under the label (its hit path or object box), so the box is the
 * one the editor itself would select.
 */
async function tableBox(page) {
  const box = await page.evaluate((labelText) => {
    const label = [...document.querySelectorAll('[aria-label]')].find((el) => el.getAttribute('aria-label') === labelText);
    if (!label) return null;
    const l = label.getBoundingClientRect();
    const inside = (r) => r.left <= l.left && r.top <= l.top && r.right >= l.right && r.bottom >= l.bottom && r.width > l.width;
    const shapes = document.elementsFromPoint(l.x + l.width / 2, l.y + l.height / 2)
      .filter((el) => el.tagName.toLowerCase() === 'path' || el.classList.contains('oo-pdf-native-object'))
      .map((el) => el.getBoundingClientRect())
      .filter(inside)
      .sort((a, b) => a.width * a.height - b.width * b.height);
    const s = shapes[0] || l;
    const x0 = Math.min(l.left, s.left), y0 = Math.min(l.top, s.top), x1 = Math.max(l.right, s.right), y1 = Math.max(l.bottom, s.bottom);
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0, shape: Boolean(shapes[0]) };
  }, LABEL);
  if (!box) throw new Error('pdf take: table label not found');
  if (!box.shape) throw new Error('pdf take: no shape under the table label');
  return box;
}
