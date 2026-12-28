# Tests

Automated + manual QA for Fernwork.

## Layout

```
test/
├── pdfs/                   private real-world PDFs (gitignored) — input for manual tests and the sweep
├── reports/                findings, committed: <date_time>/ from manual debug capture,
│                           sweep-<date>/ from the object sweep (workflow: root AGENTS.md)
├── e2e/                    Playwright specs, grouped by file prefix (pdf-*, calc-*, crypto-*, …)
│   ├── util.ts             shared helpers (upload, download, parse, ...)
│   ├── corpus-objects.spec.ts  object sweep over pdfs/ (npm run test:corpus:objects)
│   ├── corpus.spec.ts      page-level corpus smoke (npm run test:corpus)
│   └── debug-capture.spec.ts   debug report capture
├── unit/                   node:test unit tests (npm run test:pdf-architecture, test:pointcloud)
├── native-pdfium/          PDFium runtime probes and gates
├── perf/                   performance probes
├── helpers/                fixture builders and PDF inspectors used by specs
├── fixtures/               generated on demand — see fixtures/README.md
├── assets/                 static inputs (OCR sample)
├── artifacts/              saved downloads from tests (gitignored)
├── global-setup.ts         ensures fixtures exist before tests run
└── manual-checklist.md     release checklist for things the E2E suite cannot check
```

Testing loop: explore manually with `?debug=1` and capture findings → run the
object sweep → an agent fixes reports by first adding a failing spec to `e2e/`.

## Running

```bash
# 1. Install once
npm install
npx playwright install --with-deps chromium

# 2. Generate fixtures (global-setup also does this automatically)
npm run fixtures

# 3. Run all tests (Playwright boots `serve.py` itself)
npm test

# Useful variants
npm run test:ui            # interactive UI mode
npm run test:headed        # visible browser
npm run test:report        # open last HTML report
SKIP_OCR=1 npm test        # skip the OCR spec locally
PW_PORT=9090 npm test      # a fixed port; without it every run takes a free one and starts its own server on it
```

## Real-world PDF corpus tier

On top of the synthetic fixtures, a **corpus suite** drives the core tools
against a deterministic subset of the Mozilla pdf.js test corpus
([`mozilla/pdf.js`](https://github.com/mozilla/pdf.js), MPL-2.0). This catches
issues that synthetic PDFs never surface (quirky producers, obscure fonts,
malformed xref tables, PDF 1.4…2.0 range, etc.).

The corpus is **not committed**. It is downloaded on demand into
`test/fixtures/corpus/`.

```bash
# Fetch ~100 real PDFs (default). Env knobs:
#   CORPUS_REF     pdf.js git ref (default v4.7.76)
#   CORPUS_LIMIT   how many to download (default 100)
#   CORPUS_SEED    shuffle the list with this string seed before slicing
#   CORPUS_FORCE=1 re-download even if cached
npm run corpus:fetch

# Run the corpus suite (Playwright boots the static server itself).
npm run test:corpus

# Shrink the corpus locally for faster iteration:
CORPUS_LIMIT=20 npm run corpus:fetch
npm run test:corpus
```

Each file runs a breadth smoke: `open → organize → watermark → optimize →
metadata → split → merge-pair`. Failures are isolated per-file per-op so one
bad PDF cannot abort the run. Aggregated results land at:

- `test/artifacts/corpus-report.json` — machine-readable summary.
- `test/artifacts/corpus-report.md`   — human-readable, lists failing files.

OCR / Edit / Sign / Forms tabs are intentionally excluded from the corpus
breadth smoke (too slow, or require interactive canvas placement) — they are
covered by their own focused specs.

## Manual testing with debug reports

Run `npm run serve` and open `http://127.0.0.1:8765/tools/pdf-tools?debug=1`
(remembered per browser; `?debug=0` turns it off). Press **Cmd/Ctrl+Shift+B**
or click the "Debug · Report" badge, type a short note, pick Bug or Idea and
press Enter (Save) or Cmd/Ctrl+Enter (Save + screenshot). The event log and
app state are frozen when the dialog opens. `serve.py` writes
`test/reports/<session>/<NN>-<slug>/` with `note.md`,
`events.jsonl` (the 2 min before the dialog opened), `state.json` and, only
for "Save + screenshot", `screenshot.png` of the browser window (macOS
`screencapture`, needs the Screen Recording permission for the app running the
server). Each report is listed in `<session>/index.md`. The agent workflow for
these reports is in the root `AGENTS.md`.

Edge and Chrome on macOS also bind Cmd+Shift+B to the favourites/bookmarks
bar; if the dialog does not open, use Ctrl+Shift+B or the badge.

## Object sweep over `test/pdfs`

```bash
npm run test:corpus:objects
# Knobs: SWEEP_FILES=Zeitplan,Graph  SWEEP_PAGES=2  SWEEP_OBJECTS_PER_TYPE=2
#        SWEEP_PIXEL_TOLERANCE=0.002  PW_CHANNEL=msedge (use the installed Edge)
```

For sampled text, image and path objects it checks selection, a no-op text
edit, move-and-back, rotate (selection box = rotated hull) and undo-all, and
compares exported pages with pdf.js against a baseline export. Each finding
becomes a report in `test/reports/sweep-<date>/`; the
summary is `test/artifacts/corpus-objects-report.json`. Known findings can be
allow-listed in `test/fixtures/corpus-allowlist.json` as `objects:*` or
`objects:<check>`.

## Adding a new test

1. Pick the tab's spec file (or create a new one).
2. Use helpers from `util.ts` — `openPdfTools`, `uploadPdf`,
   `clickAndDownload`, `parsePdf`, `extractPdfText`, `switchTab`.
3. Use hash-based navigation (`switchTab(page, 'pages')`) to swap tabs — the
   app reacts to `hashchange`.
4. Downloads are saved to `test/artifacts/` for post-mortem inspection.
5. For any new asset the test needs, add it to `fixtures/generate.js`.

## Before merging to main

There is no GitHub CI; run the checks locally:

- `npm run verify` — rebuilds the PDF tools bundle and fails if the committed
  bundle is stale, then licenses, type-check, source bindings, fixtures, the
  mandatory PDF corpus and the PDF architecture unit tests.
- `npm test -- --workers=4` — the full Playwright suite. PDF validation needs
  `qpdf`, `poppler` (`pdftotext`, `pdftocairo`, `pdffonts`) and `mupdf-tools`
  (`mutool`), e.g. `brew install qpdf poppler mupdf-tools`.
