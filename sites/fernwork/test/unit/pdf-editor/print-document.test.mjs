import test from 'node:test';
import assert from 'node:assert/strict';
import { canPrintPdfNatively, printPagesHtml, printPdfBytesNatively, printPdfThroughHost } from '../../../../../packages/pdf-editor/src/pdf-editor/rendering/print-document.js';

// After printing, the hidden print frame kept the focus: Ctrl+F, O, Z and S did nothing until the next click, also after Cancel in the
// preview, and each print left one more frame (click test 2026-12-26, seen three times).
function page({ print = () => {} } = {}) {
  const events = {}, frames = [], freed = [];
  const button = { isConnected: true, focus() { doc.activeElement = button; } };
  const win = {
    setTimeout: (run, ms) => globalThis.setTimeout(run, ms), focus() { win.focused = true; },
    addEventListener: (type, run) => { (events[type] ??= new Set()).add(run); }, removeEventListener: (type, run) => events[type]?.delete(run),
  };
  const body = { appendChild(frame) { frames.push(frame); frame.load(); } };
  const doc = {
    body, activeElement: body, defaultView: win, focused: true, hasFocus: () => doc.focused,
    createElement: () => {
      const listeners = {};
      const frame = {
        style: {}, setAttribute() {}, addEventListener: (type, run) => { listeners[type] = run; }, load: () => listeners.load(),
        blur() { doc.activeElement = body; }, remove() { frames.splice(frames.indexOf(frame), 1); freed.push(frame); },
        contentWindow: { addEventListener: (type, run) => { if (type === 'afterprint') frame.afterprint = run; }, focus() { doc.activeElement = frame; }, print: () => print(doc, frame) },
      };
      return frame;
    },
  };
  return { doc, win, frames, freed, button, body, fire: type => [...(events[type] || [])].forEach(run => run()) };
}

test('the focus is back at once, whether or not the print dialog ever reports its end', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.window = { setTimeout: (run, ms) => setTimeout(run, ms) };
  const p = page();
  const printing = printPdfBytesNatively(new Uint8Array([1]), { doc: p.doc, returnTo: p.button });
  t.mock.timers.tick(350);
  assert.equal(await printing, 'native');
  assert.equal(p.doc.activeElement, p.button);
  assert.equal(p.win.focused, true);
  assert.equal(p.frames.length, 1, 'the preview may still be open: its content stays');
  // The viewer takes the focus once more when its preview opens.
  p.doc.activeElement = p.frames[0];
  p.fire('blur');
  t.mock.timers.tick(0);
  assert.equal(p.doc.activeElement, p.button);
  p.frames[0].afterprint();
  t.mock.timers.tick(500);
  assert.equal(p.frames.length, 0);
});

test('an element that is gone leaves the focus with the page, and an error while printing leaves no frame', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.window = { setTimeout: (run, ms) => setTimeout(run, ms) };
  const p = page();
  const printing = printPdfBytesNatively(new Uint8Array([1]), { doc: p.doc, returnTo: { isConnected: false, focus() { throw new Error('gone'); } } });
  t.mock.timers.tick(350);
  await printing;
  assert.equal(p.doc.activeElement, p.body);
  const failing = page({ print: () => { throw new Error('no printer'); } });
  const refused = assert.rejects(printPdfBytesNatively(new Uint8Array([1]), { doc: failing.doc }), /no printer/u);
  t.mock.timers.tick(350);
  await refused;
  assert.equal(failing.frames.length, 0);
  assert.equal(failing.doc.activeElement, failing.body);
});

test('one print frame at most: the last one goes with the next print, or late once no preview has the focus', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.window = { setTimeout: (run, ms) => setTimeout(run, ms) };
  const p = page();
  for (let time = 0; time < 3; time += 1) {
    const printing = printPdfBytesNatively(new Uint8Array([1]), { doc: p.doc });
    t.mock.timers.tick(350);
    await printing;
    assert.equal(p.frames.length, 1);
  }
  p.doc.focused = false; // the preview is still open
  t.mock.timers.tick(10 * 60 * 1000);
  assert.equal(p.frames.length, 1);
  p.doc.focused = true;
  t.mock.timers.tick(10 * 60 * 1000);
  assert.equal(p.frames.length, 0);
});

test('WebKitGTK prints page images: a frame with a PDF never finishes loading there, whatever it says of its viewer', () => {
  const agent = (userAgent, pdfViewerEnabled = true) => canPrintPdfNatively({ userAgent, pdfViewerEnabled });
  assert.equal(agent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'), false);
  assert.equal(agent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'), true);
  assert.equal(agent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0'), true);
  assert.equal(agent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'), true);
  assert.equal(agent('Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0'), true);
  assert.equal(agent('Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36', false), false);
});

test('each printed page has a sheet of its own in its true size, and is turned only where it would not fit', () => {
  const html = printPagesHtml([{ url: 'a', width: 595.276, height: 841.89 }, { url: 'b', width: 1190.55, height: 841.89 }, { url: 'c', width: 300, height: 300 }]);
  assert.equal(html.match(/<div /gu).length, 3);
  assert.match(html, /<img src="a" style="width:595.28pt;height:841.89pt"/u);
  // A3 lying on its side is turned on upright paper narrower than itself, A4 on paper that lies and is lower than itself.
  assert.match(html, /@container sheet \(orientation: portrait\) and \(max-width: 1189.55pt\) \{ \.wide\[data-size="1190.55pt 841.89pt"\]/u);
  assert.match(html, /@container sheet \(orientation: landscape\) and \(max-height: 840.89pt\) \{ \.tall\[data-size="595.28pt 841.89pt"\]/u);
  assert.equal(html.match(/@container/gu).length, 2);
  // WebKitGTK puts 90 CSS pixels on an inch.
  assert.match(printPagesHtml([{ url: 'a', width: 595.276, height: 841.89 }], 90 / 96), /width:558\.07pt;height:789\.27pt/u);
  // `vh` is the hidden frame, not the paper: every page came out empty with it.
  assert.doesNotMatch(html, /\dvh/u);
});

test('an app that prints itself gets every page in order with its true size, and says whether it was printed', async () => {
  const sizes = [[595.28, 841.89], [2383.94, 3370.39]], made = [], given = [], steps = [];
  const doc = { createElement: () => {
    const canvas = { width: 0, height: 0, getContext: () => ({ fillRect() {} }),
      toBlob(take, type) { made.push([canvas.width, canvas.height, type]); take(new Blob([`page ${made.length}`])); } };
    return canvas;
  } };
  const pdf = { numPages: 2, getPage: async number => ({
    getViewport: ({ scale }) => ({ width: sizes[number - 1][0] * scale, height: sizes[number - 1][1] * scale }),
    getAnnotations: async ({ intent }) => { assert.equal(intent, 'print'); return []; },
    render: () => ({ promise: Promise.resolve() }),
  }) };
  const printer = { sheet: async (bytes, index, width, height) => { given.push([new TextDecoder().decode(bytes), index, width, height]); },
    print: async title => { assert.equal(given.length, 2); return title === 'plan.pdf'; } };
  assert.equal(await printPdfThroughHost(pdf, printer, { title: 'plan.pdf', doc, onProgress: step => steps.push(step) }), true);
  assert.deepEqual(given, [['page 1', 0, 595.28, 841.89], ['page 2', 1, 2383.94, 3370.39]]);
  assert.deepEqual(steps, [0.5, 1]);
  assert.deepEqual(made[0], [2481, 3508, 'image/png']); // 300 dpi
  assert.ok(made[1][0] * made[1][1] < 24.1e6, 'a large plan stays a picture the app can hold');
  // A page the app cannot take, and Cancel while the pages are drawn: nothing is printed, the app lets go of what it has.
  let discarded = 0;
  const refuses = { ...printer, discard: async () => { discarded += 1; }, print: async () => assert.fail('must not print') };
  await assert.rejects(printPdfThroughHost(pdf, { ...refuses, sheet: async () => { throw new Error('full'); } }, { doc }), /full/u);
  const controller = new AbortController();
  await assert.rejects(printPdfThroughHost(pdf, { ...refuses, sheet: async () => controller.abort() }, { doc, signal: controller.signal }),
    { name: 'AbortError' });
  assert.equal(discarded, 2);
});
