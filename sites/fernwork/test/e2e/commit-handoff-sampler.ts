import type { CDPSession, Page } from '@playwright/test';
import { SHAPE_FRAME_OFF } from './support/selection-chrome';

// Commit hand-off oracle (PDF-F6): "once an edit has shown its result, no frame shows the old state again".
//
// The compositor's frames are captured over CDP (Page.startScreencast, PNG, acknowledged at once; Chrome sends a frame
// whenever the picture changes) from before the edit to the settled page. Each frame is cut to `clip` and compared with
// two references from the same stream, so they are drawn exactly like the frames: the first frame (the page before the
// edit) and the last one (the settled result). A frame is "old" when it is (almost) the first picture and clearly not
// the last; after a frame that had left the old picture, an old frame is a jump back. Old frames before the first
// changed one are latency (a change made in a panel shows up a little later), not a jump back. The caller hides the
// chrome (frame, handles, caret) with HANDOFF_CLEAN_CSS, so only page content counts.
//
// Why the older oracles did not see the jump back (PDF-SYNC-STATE, bug 6):
// - tile-flicker-sampler.ts classifies which layer paints a point (tile, overview, nothing). A tile of the previous
//   revision is an opaque, sharp tile, so stale content counts as painted: it sees blank and blurry frames, never old
//   ones.
// - walk.mjs (berg:work random walks) flagged a frame only after an earlier frame had "reached" the finished picture
//   (within 25 % of the change). The DOM editor draws with a substitute font and never comes that close to the
//   committed page, so the old frame between closing the editor and the new tile came before "reached" and passed. It
//   also compared CSS-pixel boxes on device-pixel pictures and sampled only 30 % of the steps.
// - Comparing screencast frames with page.screenshot() references (first version of this file) is blind as well: the
//   screenshot is drawn again for the capture and differs from every frame by more than the edit itself.

// `toMark`: pixels away from the last frame before the mark (the picture the input ended on: a draft, the editor).
export type HandoffFrame = { index: number; at: number; toBefore: number; toAfter: number; toMark: number };
export type HandoffVerdict = {
  // Pixels that differ between the first and the last picture (the edit itself).
  change: number;
  capturedFrames: number;
  // Frames the page drew (requestAnimationFrame) from the mark to the end; the screencast only sends changed ones.
  browserFrames: number;
  maxGapMs: number;
  // Index of the first frame that left the old picture, of the mark (end of the input), of the first frame showing the
  // result (-1: none).
  firstAway: number;
  markedAt: number;
  firstAfter: number;
  oldFrames: HandoffFrame[];
  // Frames that arrived in another place than they were drawn in.
  overtaken: number;
  frames: HandoffFrame[];
};
export type HandoffResult = HandoffVerdict & {
  // Date.now() when sampling started: frame `at` values count from here.
  startedEpoch: number;
  before: Buffer | null; after: Buffer | null; oldFrame: Buffer | null;
  // HANDOFF_FILMSTRIP=1: the clip of every changed frame from the mark on (at most 24), side by side, old frames red.
  filmstrip: Buffer | null;
};

export type HandoffSampler = {
  // The input has ended (commit key, pointer up, Enter in a panel): CPU throttling starts here.
  mark(): Promise<void>;
  finish(options?: { settle?: () => Promise<void> }): Promise<HandoffResult>;
  cancel(): Promise<void>;
};

type Clip = { x: number; y: number; width: number; height: number };

export async function startHandoffSampling(page: Page, { clip, cpuThrottle = 1 }: {
  clip: Clip; cpuThrottle?: number;
}): Promise<HandoffSampler> {
  const cdp: CDPSession = await page.context().newCDPSession(page);
  const frames: { data: string; at: number; width: number; drawn: number }[] = [];
  const started = Date.now();
  cdp.on('Page.screencastFrame', (event: any) => {
    frames.push({ data: event.data, at: Date.now() - started, width: Number(event.metadata?.deviceWidth || 0),
      // When the browser drew it (ms since the epoch): on a busy machine it arrives much later.
      drawn: Number(event.metadata?.timestamp || 0) * 1000 });
    cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {});
  });
  if (process.env.HANDOFF_TRACE === '1') await startLayerTrace(page, clip);
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  // The first frame is the old picture.
  for (let waited = 0; !frames.length && waited < 5000; waited += 50) await page.waitForTimeout(50);
  if (!frames.length) throw new Error('The screencast sent no first frame');
  let markIndex = -1;
  let throttled = false;
  let stopped = false;
  const stop = async () => {
    if (stopped) return { frames: 0, maxGap: 0 };
    stopped = true;
    await cdp.send('Page.stopScreencast').catch(() => {});
    if (throttled) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {});
    const counter = await page.evaluate(() => {
      const state = (window as any).__handoffFrameCounter;
      if (state) state.running = false;
      return state ? { frames: state.frames, maxGap: Math.round(state.maxGap) } : { frames: 0, maxGap: 0 };
    }).catch(() => ({ frames: 0, maxGap: 0 }));
    if (process.env.HANDOFF_TRACE === '1') {
      const trace = await page.evaluate(() => { const t = (window as any).__handoffLayerTrace; if (t) t.running = false; return t?.events || []; }).catch(() => []);
      console.log(`[handoff-trace] ${trace.map((event: any) => `${event.at - started}ms r${event.revision}: ${event.layers}`).join('\n  ')}`);
    }
    await cdp.detach().catch(() => {});
    return counter;
  };
  return {
    mark: async () => {
      // A busy machine can hold back every frame of a gesture: the newest one then still shows the page before it, and a
      // right picture before the input counted as wrong (ellipse-preview-differs-from-committed-now-and-then). One pixel
      // in the window's corner changes, so a frame of what is on screen now has to come.
      const asked = await page.evaluate(() => {
        const id = '__handoff-now';
        let node = document.getElementById(id);
        if (!node) {
          node = Object.assign(document.createElement('div'), { id });
          node.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;pointer-events:none;z-index:2147483647';
          document.documentElement.append(node);
        }
        node.style.background = node.style.background === 'black' ? 'white' : 'black';
        return Date.now();
      });
      for (let waited = 0; !(frames.at(-1)!.drawn >= asked) && waited < 5000; waited += 50) await page.waitForTimeout(50);
      // Frames arrive a little after they were drawn: the last one before the input must be in before the mark
      // (it is the "input" picture, see HandoffFrame.toMark). The page is quiet before an input, so wait for a pause.
      for (let count = -1, waited = 0; count !== frames.length && waited < 1500; waited += 150) {
        count = frames.length;
        await page.waitForTimeout(150);
      }
      markIndex = frames.length;
      await page.evaluate(() => {
        const w = window as any;
        const state = { running: true, frames: 0, last: 0, maxGap: 0 };
        w.__handoffFrameCounter = state;
        const tick = (now: number) => {
          if (!state.running) return;
          if (state.last) state.maxGap = Math.max(state.maxGap, now - state.last);
          state.last = now;
          state.frames += 1;
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      if (cpuThrottle > 1) {
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuThrottle });
        throttled = true;
      }
    },
    cancel: async () => { await stop(); },
    finish: async ({ settle } = {}) => {
      await settle?.();
      const counter = await stop();
      const viewport = page.viewportSize() || { width: 1440, height: 900 };
      // Chrome encodes the frames side by side, so on a busy machine one can arrive behind a later one: an old picture for
      // a few ms between two new ones that was never on screen. The order they were drawn in counts. (Each half of the
      // record on its own: the pause at the mark keeps the frames before it before it.)
      const byDrawn = (a: { drawn: number }, b: { drawn: number }) => a.drawn - b.drawn;
      const cut = markIndex < 0 ? frames.length : markIndex;
      const ordered = [...frames.slice(0, cut).sort(byDrawn), ...frames.slice(cut).sort(byDrawn)];
      const overtaken = ordered.filter((frame, index) => frame !== frames[index]).length;
      const verdict = await analyse(page, { clip, viewport, frames: ordered, markIndex });
      return { ...verdict, overtaken, markedAt: markIndex, browserFrames: counter.frames, maxGapMs: counter.maxGap, startedEpoch: started };
    },
  };
}

async function analyse(page: Page, { clip, viewport, frames, markIndex }: {
  clip: Clip; viewport: { width: number; height: number }; frames: { data: string; at: number }[]; markIndex: number;
}): Promise<Omit<HandoffResult, 'overtaken' | 'browserFrames' | 'maxGapMs' | 'markedAt' | 'startedEpoch'>> {
  const markFrame = frames[Math.max(0, Math.min(frames.length - 1, (markIndex < 0 ? frames.length : markIndex) - 1))];
  const ends = await page.evaluate(async ({ first, last, mark, clip, viewport }) => {
    const w = window as any;
    const load = async (data: string) => createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const width = Math.round(clip.width);
    const height = Math.round(clip.height);
    const crop = (bitmap: ImageBitmap) => {
      const scale = bitmap.width / viewport.width;
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      context.imageSmoothingEnabled = scale !== 1;
      context.drawImage(bitmap, clip.x * scale, clip.y * scale, clip.width * scale, clip.height * scale, 0, 0, width, height);
      return canvas;
    };
    const pixels = (canvas: OffscreenCanvas) => canvas.getContext('2d')!.getImageData(0, 0, width, height).data;
    // Pixels that differ by more than 32 in any channel.
    const differing = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
      let count = 0;
      for (let index = 0; index < a.length; index += 4) {
        if (Math.max(Math.abs(a[index] - b[index]), Math.abs(a[index + 1] - b[index + 1]),
          Math.abs(a[index + 2] - b[index + 2])) > 32) count += 1;
      }
      return count;
    };
    const png = async (canvas: OffscreenCanvas) => {
      const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
      let text = '';
      for (let index = 0; index < bytes.length; index += 0x8000) text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
      return btoa(text);
    };
    const beforeCanvas = crop(await load(first));
    const afterCanvas = crop(await load(last));
    const ref = { before: pixels(beforeCanvas), after: pixels(afterCanvas), mark: pixels(crop(await load(mark))), load, crop,
      pixels, differing, png };
    w.__handoffAnalysis = ref;
    return { change: differing(ref.before, ref.after), before: await png(beforeCanvas), after: await png(afterCanvas) };
  }, { first: frames[0].data, last: frames[frames.length - 1].data, mark: markFrame.data, clip, viewport });
  const results: HandoffFrame[] = [];
  for (let start = 0; start < frames.length; start += 12) {
    const batch = frames.slice(start, start + 12);
    const scores = await page.evaluate(async ({ batch }) => {
      const ref = (window as any).__handoffAnalysis;
      const out: { toBefore: number; toAfter: number; toMark: number }[] = [];
      for (const data of batch) {
        const bitmap = await ref.load(data);
        const pixels = ref.pixels(ref.crop(bitmap));
        bitmap.close();
        out.push({ toBefore: ref.differing(pixels, ref.before), toAfter: ref.differing(pixels, ref.after),
          toMark: ref.differing(pixels, ref.mark) });
      }
      return out;
    }, { batch: batch.map(frame => frame.data) });
    scores.forEach((score, offset) => results.push({ index: start + offset, at: batch[offset].at, ...score }));
  }
  const change = ends.change;
  const firstAway = results.findIndex(frame => frame.toBefore >= 0.5 * change);
  const isOld = (frame: HandoffFrame) => frame.toBefore <= 0.2 * change && frame.toAfter >= 0.5 * change;
  const oldFrames = change < 12 || firstAway < 0 ? [] : results.filter(frame => frame.index > firstAway && isOld(frame));
  const firstAfter = results.findIndex(frame => frame.toAfter <= 0.1 * change);
  let oldFrame: Buffer | null = null;
  if (oldFrames.length) {
    oldFrame = Buffer.from(await page.evaluate(async data => {
      const ref = (window as any).__handoffAnalysis;
      return ref.png(ref.crop(await ref.load(data)));
    }, frames[oldFrames[0].index].data), 'base64');
  }
  let filmstrip: Buffer | null = null;
  if (process.env.HANDOFF_FILMSTRIP === '1') {
    // Changed frames only (the screencast repeats a frame when anything else on the screen moved).
    const from = Math.max(0, markIndex - 1);
    const shown = results.filter((frame, index) => index >= from &&
      (index === from || frame.toBefore !== results[index - 1].toBefore || frame.toAfter !== results[index - 1].toAfter));
    const picked = shown.slice(0, 24);
    const oldSet = new Set(oldFrames.map(frame => frame.index));
    filmstrip = Buffer.from(await page.evaluate(async ({ items }) => {
      const ref = (window as any).__handoffAnalysis;
      const crops: { canvas: OffscreenCanvas; at: number; old: boolean }[] = [];
      for (const item of items) crops.push({ ...item, canvas: ref.crop(await ref.load(item.data)) });
      const width = crops[0]?.canvas.width || 1;
      const height = crops[0]?.canvas.height || 1;
      const strip = new OffscreenCanvas(width, (height + 18) * crops.length);
      const context = strip.getContext('2d')!;
      context.fillStyle = '#fff';
      context.fillRect(0, 0, strip.width, strip.height);
      crops.forEach((crop, row) => {
        const top = row * (height + 18);
        context.fillStyle = crop.old ? '#c00' : '#333';
        context.font = '12px sans-serif';
        context.fillText(`${crop.at} ms${crop.old ? '  OLD' : ''}`, 4, top + 13);
        context.drawImage(crop.canvas, 0, top + 18);
        if (crop.old) { context.strokeStyle = '#c00'; context.lineWidth = 3; context.strokeRect(1, top + 18, width - 2, height - 1); }
      });
      return ref.png(strip);
    }, { items: picked.map(frame => ({ data: frames[frame.index].data, at: frame.at, old: oldSet.has(frame.index) })) }), 'base64');
  }
  await page.evaluate(() => { delete (window as any).__handoffAnalysis; });
  return {
    change, capturedFrames: frames.length, firstAway, firstAfter, oldFrames, frames: results,
    before: Buffer.from(ends.before, 'base64'), after: Buffer.from(ends.after, 'base64'), oldFrame, filmstrip,
  };
}

// Diagnostics (HANDOFF_TRACE=1): every animation frame, which layers lie over the middle of the clip (tiles with their
// revision and slot, the page canvas, the editor's overlays, the DOM draft and cover), logged when it changes.
async function startLayerTrace(page: Page, clip: Clip) {
  await page.evaluate(({ clip }) => {
    const w = window as any;
    const trace = { running: true, events: [] as any[], last: '' };
    w.__handoffLayerTrace = trace;
    const x = clip.x + clip.width * 0.3;
    const y = clip.y + clip.height / 2;
    const tick = () => {
      if (!trace.running) return;
      const layers: string[] = [];
      for (const node of document.querySelectorAll<HTMLElement>('.oo-pdf-sheet canvas, .oo-pdf-sheet img, [data-text-edit-overlay], .oo-pdf-text-inline, .oo-pdf-text-cover, .oo-pdf-positioned-text')) {
        const rect = node.getBoundingClientRect();
        if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) continue;
        const style = getComputedStyle(node);
        if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) < 0.01 || !(rect.width > 0)) continue;
        if (node instanceof HTMLCanvasElement && !(node.width > 0)) continue;
        layers.push(`${node.tagName.toLowerCase()}.${String(node.className || '').replace(/\s+/gu, '.')}` +
          `${node.dataset.renderRevision ? `@${node.dataset.renderRevision}` : ''}${node.dataset.textEditOverlay != null ? '[overlay]' : ''}`);
      }
      const key = layers.join(' | ');
      if (key !== trace.last && trace.events.length < 400) {
        trace.last = key;
        trace.events.push({ at: Date.now(), revision: w.__fernworkPdfSession?.revision, layers: key });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, { clip });
}

// Only the page and what is drawn on it: no frame, handles, caret, selection, toolbars or notices over the sheet. A
// selected line's ::before is its frame too (a tight line's frame, or the tint with side edges of a line closer than
// 9 pt to its neighbours, selection-frame-tight-line-reads-as-underline); a style change resizes it with the line.
export const HANDOFF_CLEAN_CSS = `
${SHAPE_FRAME_OFF}
.oo-pdf-resize, .oo-pdf-rotate-handle, .oo-pdf-mini-toolbar, [role="tooltip"], .oo-pdf-hit-cycle-hint, .oo-pdf-stack-chip,
.oo-pdf-mini-stat, .oo-pdf-text-overflow-warning, .toast, .oo-consent-notice { visibility: hidden !important; }
.oo-pdf-textbox, .oo-pdf-textbox:hover, .oo-pdf-textbox.is-selected, [data-selection-key], [data-selection-key]:hover,
[data-selection-key].is-selected, [data-selection-key].is-overlap-candidate, .oo-pdf-selection-outline, .oo-pdf-marquee {
  outline: none !important; box-shadow: none !important; border-color: transparent !important; }
.oo-pdf-textbox, .oo-pdf-textbox.is-selected { background-color: transparent !important; }
.oo-pdf-textbox.is-selected::before { visibility: hidden !important; }
.oo-pdf-oriented-hit-surface { opacity: 0 !important; }
.oo-pdf-textbox textarea { border-color: transparent !important; caret-color: transparent !important; box-shadow: none !important; outline: none !important; }
.oo-pdf-positioned-caret, .oo-pdf-positioned-selection, [data-text-edit-renderer="pdfium-caret"] { display: none !important; }
`;
