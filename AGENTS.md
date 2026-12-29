# Notes for coding agents

This repository holds **Fernwork** (fernwork.net: tools in the browser) and **berg:work** (bergwork.app: Projects, PDF
and Image as desktop and mobile apps). The products share their PDF editor and their layered image editor; they differ
in look, names and host. People: start with [README.md](README.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

berg:work is for offices and teams in any line of work. Texts, pictures, examples and new sample data stay general and
never present one trade (such as surveying) as the audience; the company templates for single trades are options.

## Before you start

Keep chat quotes, personal names, private paths and personal data out of code, tests, file names and commits. Nothing is
rewritten for you: the push check refuses the whole change if any commit in it contains private data. Never bypass it. Remove
the finding from every unpublished commit and check again; if unsure, ask a maintainer. Report a false alarm with file and
category only, never with the matched text.

Maintainers: after staging, run `bash "$(git config --path fernwork.intern)/scripts/vorab.sh" "planned commit message"`. If the
review computer is offline, wait; landing is blocked until it is back.

Every new or changed image, document or video needs a review (content, metadata, embedded files, text) and its checksum in the
maintainers' list before pushing. A maintainer runs `python3 -B "$(git config --path fernwork.intern)/internal/public-export/freigabe.py" "$PWD"`
in a clean, fully reviewed checkout without dependencies or build output and reads the diff before committing it. Contributors
ask a maintainer for this step.

## Where code goes

| Path | Owns | Rule |
| --- | --- | --- |
| `packages/pdf-editor` | The PDF editor: PDFium build and worker, engine, model, text, OCR, editor UI and base theme (`--pdf-*`), `build.mjs`. | Every PDF feature and fix goes here; both products get it. No product names outside `src/pdf-editor/brand.js`. |
| `packages/image-editor` | The layered image editor (own npm lockfile), its tests, `vite.shared.ts`. | Every image-editor feature and fix goes here. Names through `src/product.ts`. |
| `packages/web-kit` | Browser helpers both use (toast, icons, debug log, utilities, file paste, HEIC decoding) and `static/` (HEIC worker, libheif). | Fernwork's `assets/*.js` re-export these; edit them here. |
| `packages/ocr-tesseract` | Vendored Tesseract.js and language data. | Served unmodified by both products. |
| `packages/ui-bergwork`, `hardware-profile`, `host-tauri` | berg:work's design base (also the image editor's panels), device profiles, the desktop host. | |
| `sites/fernwork` | fernwork.net: every Fernwork page, its look, its other tools, Image Pro's page (`image-pro/`, `tools/image-pro.html`), tests, `build.mjs` → `dist/`. | Fernwork-only code and look. |
| `sites/bergwork` | bergwork.app: brand and download site; legacy `/app/*` URLs redirect to Fernwork. | |
| `apps/bergwork-pdf` | berg:work PDF: host page and skin (`web/`), Tauri app, agent CLI, corpus and UI-matrix tests. | berg:work's look and desktop code only. |
| `apps/bergwork-image` | berg:work Image: its window, the Tauri app, the desktop host and the agent CLI (`cli/`). | berg:work's look and desktop code only. |
| `apps/bergwork-projects` | berg:work Projects: the Microsoft 365 project app (React, Tauri), its own npm lockfile, release script. | Shares no editor code; see the section below. |
| `crates/` | Native Rust code. | |
| `branding/bergwork` | berg:work's logos and icon pipeline. | |

Direction: `sites/*` and `apps/*` use `packages/*`; packages never import from sites or apps. A product difference is
host data (mount options such as `shell.product`, `shell.desktop`, `product`), never an `if (tauri)` branch.
Desktop-only features are what a browser cannot do: default PDF app, native printing, file system, agent panel.

## Build and tests

- Install: `npm ci` at the root, `npm ci` in `packages/image-editor` and in `apps/bergwork-projects` (own lockfiles).
- Nothing built is committed for the shared editors: `npm run prepare:shared -w fernwork` builds the PDF editor and
  Image Pro into the site's gitignored `tools/vendor/` (the Playwright setup and `verify` run it).
- Before a pull request:
  - Repository: `npm run check:boundaries && npm run check:ui`, then `npm run verify` (licences, types, unit tests).
  - The Playwright specs of what you touched: `npx playwright test test/e2e/<spec>.spec.ts --project=chromium` in
    `sites/fernwork` (needs `qpdf`, `poppler`, `mupdf-tools`). `npm run test:affected -w fernwork -- --list` names them.
  - Image editor: `npm run typecheck` and `npm run test:unit` in `packages/image-editor`.
  - berg:work: `npm run test:cli -w @bergwork/pdf`, `npm run test:unit -w @bergwork/image`, `npm test` in
    `apps/bergwork-projects`.
- **Red means new.** Known failures are listed in `sites/fernwork/test/known-failures.json`; never add an entry to make
  a new failure go away.
- **Time limits measure the machine too.** Use `tempo.start()` and `messung.unter(name, ms, limit)` from
  `test/support/tempo.ts`, never `expect(ms).toBeLess…`.
- **Private PDFs:** some specs need real documents that are not in this repository. They skip without them, and every
  Playwright run ends with the number of such tests per spec. That is expected.
- A test must decode real bytes: do not stub a decoder or converter to test that it works. Test files are synthetic or
  freely licensed.
- In tests, wait for a state the user sees, never for a fixed time.
- **Nothing private in this repository:** no real documents, names, mail addresses, machine paths or tokens, also not
  in comments, test names or commit messages.

## PDF editor UI

- **Only building blocks:** UI in `packages/pdf-editor/src` is built from `src/pdf-editor/ui/` (Button, IconButton,
  ToggleButton, SplitButton, Checkbox, Switch, NumberField, Select, Segmented, ColorWell, ToolOptionsBar,
  ToggleGroup, Slider, PanelSection, ObjectHeader, Note, Skeleton, AnchoredPopover, PopoverPanel, Menu, Dialog, ProgressBanner; map in [docs/pdf/CODEMAP.md](docs/pdf/CODEMAP.md)). No raw
  `<button>`, `<input>`, `<select>`, `<textarea>` outside `ui/`; no class without a CSS selector; no grid properties
  without `display: grid`. The contracts live in the blocks (a toggle switches off, every bar closes, every job can be
  cancelled, popovers stay in the window): use them, do not rebuild them per call site.
- **A missing block goes into `ui/`** with a gallery entry (`ui/gallery/*.gallery.jsx`) for every state, light and
  dark, desktop and phone, and a unit test for its contract.
- **The lock:** `npm run check:ui` (part of `verify` and pre-push). Old code is listed in
  `packages/pdf-editor/ui-legacy-controls.json`, which may only shrink: after moving code onto the blocks run
  `node scripts/check-ui-controls.mjs --shrink` and commit the smaller list. Never add an entry.
- **"Done" for UI** means: gallery entry added or updated, baseline images regenerated
  (`npx playwright test test/e2e/pdf-ui-gallery.spec.ts --update-snapshots`) and looked at, and screenshots of the real
  editor with a real PDF looked at.

## Bug in berg:work

For an agent that starts from a symptom ("the PDF export hangs", "a task does not show up in Planner") and should end
with the cause in the code and an issue. How to *use* the apps as an agent: [apps/bergwork-projects/AGENTS-USAGE.md](apps/bergwork-projects/AGENTS-USAGE.md),
[apps/bergwork-pdf/AGENTS-USAGE.md](apps/bergwork-pdf/AGENTS-USAGE.md), [apps/bergwork-image/AGENTS-USAGE.md](apps/bergwork-image/AGENTS-USAGE.md).

1. **Facts first.** In the app: *Create bug report…* (Projects: account menu; PDF: Info menu; Image: Help menu), or the
   MCP tool `bug_report` (Projects), `pdf_bug_report` (PDF CLI), `image_bug_report` (Image CLI). It gives version,
   commit, platform, settings and redacted log lines. Check out that commit (`git checkout <sha>`) before reading code.
2. **Reproduce headless.** PDF: `npm run cli -w @bergwork/pdf -- <command> file.pdf --json` runs the editor's own
   engine; Image: `npm run cli -w @bergwork/image -- <command> --json` mounts the editor headless; Projects: the domain
   functions run without the app (`npx vitest run src/features/api` in `apps/bergwork-projects`, sample data in
   `src/domain/seed.ts`, Microsoft 365 mock in `mock-graph/`). A failing test that shows the bug is the best issue.
3. **Find the code** with the map below, then `rg` for the visible text (UI strings live in `i18n` files; search the
   string, then its key).
4. **Search, then file.** Look for an existing issue first. The issue form (`.github/ISSUE_TEMPLATE/bug.yml`) takes the
   report; add the cause (`path:line`) and the failing test or command. Never paste mails, file contents, customer
   names or tokens. The public repository is named in `packages/ui-bergwork/schliff/agents/repo.json`.

| Symptom is in … | Look here |
| --- | --- |
| PDF: opening, saving, page operations, redaction, forms, encryption | `packages/pdf-editor/src/pdf-editor/engine/` (PDFium session: `session-orchestrator.js`, `protocol.js`), `src/pdfium-worker.js`, save pipeline and helpers in `src/pdf-tools-shell.jsx`; map: [docs/pdf/CODEMAP.md](docs/pdf/CODEMAP.md) |
| PDF: editing text, selecting, dragging, toolbars, panels | `packages/pdf-editor/src/pdf-editor/interaction/`, `text/`, `ui/` (building blocks), `rendering/` |
| PDF: OCR | `packages/pdf-editor/src/pdf-editor/ocr/`, `packages/ocr-tesseract/` |
| PDF desktop app only: file association, windows, printing, title bar | `apps/bergwork-pdf/src-tauri/src/`, `apps/bergwork-pdf/web/src/` |
| PDF CLI / MCP | `apps/bergwork-pdf/cli/` (`lib/commands.mjs`: every tool, `page/entry.js`: in-page operations) |
| Image: layers, filters, adjustments, history | `packages/image-editor/src/core/` |
| Image: open/import, export formats, PSD, HEIC, RAW | `packages/image-editor/src/io/` (`imageImport.ts`, `exportPipeline.ts`, `batch.ts`, `psd/`) |
| Image: drawing on screen, speed, GPU | `packages/image-editor/src/render/`, `src/workers/` |
| Image: panels, dialogs, menus | `packages/image-editor/src/ui/` |
| Image desktop app only | `apps/bergwork-image/src-tauri/src/`, `apps/bergwork-image/src/` |
| Image CLI / MCP | `apps/bergwork-image/cli/` (`lib/commands.mjs`: every tool, `page/entry.ts`: in-page operations) |
| Projects: what the app does with projects, tasks, mails, files, time (rules, no UI) | `apps/bergwork-projects/src/domain/` (pure functions, unit-tested) |
| Projects: sync with Microsoft 365 (Planner, Outlook, OneDrive/SharePoint, Teams) | `apps/bergwork-projects/src/graph/` (`sync.ts`, `queue.ts`; one contract test per bug class) |
| Projects: screens | `apps/bergwork-projects/src/features/<area>/`, `src/shell/` |
| Projects: local REST/MCP interface | `apps/bergwork-projects/src/features/api/` (`ops/` one file per area), Rust transport `src-tauri/src/api/` |
| Projects desktop: files on disk, sign-in, logs, updates | `apps/bergwork-projects/src-tauri/src/` (`auth/`, `applog.rs`, `diagzip.rs`, `update.rs`) |
| Look shared by all three (title bar, dialogs, menus, tokens) | `packages/ui-bergwork/` (`schliff/` for Projects, enterprise, bug report, connect) |
| fernwork.net only | `sites/fernwork/` |

## Notes in the code

Comments such as `Rückmeldung 23.11.2026: …` give the reason for a behaviour in the words of the maintainers; "interne
Notiz" means a longer note that is not public. Numbers like `#282` in `apps/bergwork-projects` are internal task numbers,
not GitHub issues.
