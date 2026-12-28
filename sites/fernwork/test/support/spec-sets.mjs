// The specs that must not share the machine with other workers (docs/testing/STRATEGY.md, "Zwei Durchgänge"), split by
// why. playwright.config.ts turns them into PW_SPEC_SET=parallel|serial|timing|resource; scripts/test-critical.mjs,
// scripts/test-affected.mjs and scripts/weekly/run-weekly.mjs run them in passes of their own.
//
// TIMING: assert a time or frame budget that a loaded machine can break (budgets within a few times the measured
// value). Only meaningful alone on the machine: `npm run test:critical -- --set timing` under `heavy --exclusive`.
// RESOURCE: serial for another reason (memory, worker counts, event order, one shared resource) or because the time
// they assert is a loose guard against a regression of minutes (20 s for a 3 s operation). One worker, but they may
// share the machine, so they run with the parallel set (`--set parallel`), not in the exclusive block.
//
// Add a spec that measures time to TIMING, one that only needs a worker of its own to RESOURCE. The unit test in
// test/unit/pdf-editor/test-suite-tooling.test.mjs checks the lists against the spec files.

export const TIMING = {
  'pdf-time-budgets': 'time budgets of everyday commands on dense plans, visible and usable (PDF-T8)',
  'pdf-performance': 'cold and warm open p95, long tasks and nudge latency per fixture',
  'pdf-plan-performance': 'raster, DOM and move latency budgets of the ultrawide plan',
  'pdf-plan-text-latency': 'feedback, commit and settle milliseconds of text edits on a plan',
  'pdf-drag-release-latency': 'release to shown picture, transaction worker and press to composition budgets',
  'pdf-render-edit-split': 'zoom 400 % must be sharp within 500 ms while a commit holds the edit worker',
  'pdf-scan-touch-performance': 'input to first scroll within 250 ms on a scan',
  'pdf-drag-composition-performance': 'frame and composition budgets while dragging',
  'pdf-dirty-commit-tiles': 'a commit repaints only the changed tiles within the budget (the dense plan A guard)',
  'pdf-hold-handoff': 'frame by frame handoff oracle under CPU x4: answer slack in milliseconds, one worker only',
};

export const RESOURCE = {
  'pdf-page-delete-dense': 'loose guards (8 s, 20 s, 40 s) against a quadratic inspection that took minutes',
  'pdf-page-command-times': 'reports page command and Undo times against PDF-XChange, asserts none (PDF-F15): measure it under heavy --exclusive',
  'pdfium-worker-smoke': 'worker lifecycle and mounted page counts; two tests assert frame time (p99 16.7 ms, render p95 100 ms): split them out',
  'pdf-snapshot-resource-pressure': 'snapshot memory pressure; the 20 s / 240 s limits are loose',
  'pdf-progressive-loading': 'inspected page counts of a 120 page file; the 10 s limit is loose',
  'pdf-drag-composition-prewarm-capacity': 'withheld worker reply and the 48 MiB reservation: order of messages, not time',
  'pdf-drag-tile-prewarm': 'prewarm must not replace an armed drag lease: tile zoom factor and distances',
  'pdf-tile-flicker-measure': 'diagnostic matrix counting blank and flash frames (FERNWORK_TILE_FLICKER_MEASURE=1)',
  'pdf-tile-flicker': 'blank and flash frames per animation frame: visual continuity, "never speed"',
  'pdf-text-edit-commit-cost': 'CPU-independent counts of requests, cache hits and misses',
  'pointcloud-large-las': 'a large file through the cache: memory and one browser',
  // Cloud 26./27.11.: next to other workers its three tests (each ~300 s alone on the 3000-label page, forced GC and
  // heap counts) took 500-616 s and timed out at 600 s, and one count caught a whole inspection set still alive.
  'pdf-history-heap': 'live heap counts after forced GC on a 3000-label page: memory and CPU of its own, ~300 s per test',
  // The handoff oracles judge frame by frame under CPU x4 (commit-handoff-sampler.ts) and some assert a median in ms
  // (pdf-transform-preview: 100 / 400 ms). Next to three other workers the throttled page gets less CPU than the
  // oracle assumes ("picture before release is not the committed one", Inbox 2026-11-14), so they run one at a time.
  // Not TIMING: their milliseconds are far above the budgets of the guards, and the exclusive block would grow by
  // about ten minutes (history medians). If one still wobbles on a quiet machine, move it to TIMING.
  'pdf-transform-preview': 'handoff oracle for resize/rotate drawn by PDFium: frames and a median rest-to-picture time under CPU x4',
  'pdf-draw-preview': 'handoff oracle for shapes drawn by PDFium while drawn: frames and a median time under CPU x4',
  'pdf-commit-handoff': 'handoff oracle after a commit: frames until the preview is gone, under CPU x4',
  'pdf-style-handoff': 'handoff oracle after a style change: frame by frame under CPU x4',
};

export const TIMING_SPECS = Object.keys(TIMING);
export const RESOURCE_SPECS = Object.keys(RESOURCE);
export const SERIAL_SPECS = [...TIMING_SPECS, ...RESOURCE_SPECS];

export const SPEC_SETS = ['all', 'parallel', 'serial', 'timing', 'resource'];

// The files of a set as a Playwright testIgnore pattern (null: nothing is ignored).
export function specSetIgnore(set) {
  if (!SPEC_SETS.includes(set)) throw new Error(`PW_SPEC_SET must be ${SPEC_SETS.join(', ')}, not ${set}`);
  const names = list => list.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const only = list => new RegExp(`^(?!.*[\\\\/](${names(list)})\\.spec\\.ts$)`);
  if (set === 'parallel') return new RegExp(`[\\\\/](${names(SERIAL_SPECS)})\\.spec\\.ts$`);
  if (set === 'serial') return only(SERIAL_SPECS);
  if (set === 'timing') return only(TIMING_SPECS);
  if (set === 'resource') return only(RESOURCE_SPECS);
  return null;
}
