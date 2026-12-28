# berg:work PDF

berg:work PDF: the PDF editor of `packages/pdf-editor` (the same editor as Fernwork's PDF Tools) in berg:work's look,
as the web app at bergwork.app/app/pdf/ and as a Tauri 2 app. Internal builds only; there is no public release.

Editor features and fixes go into `packages/pdf-editor` (both products get them); this folder owns the host page,
the skin, the desktop integration and packaging. The editor runs as berg:work through the shell capability
`product: 'bergwork'` (names, the marks it writes into PDFs, settings keys: `packages/pdf-editor/src/pdf-editor/brand.js`).

## Layout

| Path | Owns |
| --- | --- |
| `web/` | Host page owned by berg:work, built with Vite (`vite.config.ts`, root `web/`): `src/shell.tsx` (the design base's title bar from `@bergwork/ui` — mark, wordmark, document, about menu with version and licences, appearance menu, window buttons in the app — above the editor), `src/editor.ts` (loads the PDF.js and pdf-lib runtimes, the editor CSS and bundle from `tools/vendor/` and mounts it), `src/desktopWindow.ts` (Tauri window: drag, maximise, rounded corners on Linux), `src/desktopDocuments.tsx` (the editor's `desktop` capability, close question, changes from outside, the keys of a desktop app), `src/bergwork-pdf.css` (the editor's `--pdf-*` tokens from the design base's `--bw-*` tokens, buttons, corners, licences dialog), `src/native-files.js` (native open, save and drops), `src/licenses-view.js`, `public/` (pre-paint appearance script, icons). |
| `scripts/build-frontend.mjs` | Assembles `dist/` (not committed): the Vite build of `web/` at the root, the editor built from `packages/pdf-editor` under `dist/tools/vendor/` (`pdf-tools/`, `pdf-runtime/`), Tesseract from `packages/ocr-tesseract`, the HEIC worker and libheif from `packages/web-kit/static`, and `licenses.json`. The bundle finds `tools/vendor/` next to the page (`globalThis.__pdfEditorVendor`, set by `src/editor.ts`), so the same `dist/` runs in the app and at `/app/pdf/` on bergwork.app. |
| `cli/` | Agent CLI `bergwork-pdf-cli` and MCP server (`npm run cli -w @bergwork/pdf -- …`): the editor's engine headless, see `cli/README.md`. |
| `headless/` | Headless engine page shared by the CLI and the corpus suite (`tests/`): engine session, bundler, server, browser host. |
| `scripts/collect-licenses.mjs` | Licence data for the app and `THIRD_PARTY_NOTICES.md` (see Licences). |
| `scripts/tauri*.sh`, `scripts/tauri.mjs` | Tauri CLI entry points; on Linux they point the build at a rootless WebKitGTK prefix (see below). |
| `src-tauri/` | Rust app (`src/windows.rs`: the windows, document routing, state between runs), `tauri.conf.json` (window, CSP, bundles, file associations), capabilities, icons (drawn by `branding/bergwork/scripts/app-icons.mjs`), Linux desktop template and MIME definition. |

## Build and run

From the repository root:

```sh
npm install
npm run tauri:build -w @bergwork/pdf      # release binary, .deb, .rpm and .AppImage
npm run tauri:dev -w @bergwork/pdf        # debug build, serves dist/ without a dev server
npm run build:web -w @bergwork/pdf        # only assemble dist/
```

Outputs land in the workspace `target/`: the binary is `target/release/bergwork-pdf`, the packages are in
`target/release/bundle/{deb,rpm,appimage}/`. Windows (`nsis`, `msi`) is configured in
`src-tauri/tauri.windows.conf.json` but has not been built yet.

`tauri:dev` builds `dist/` once and does not watch `web/`; restart it after changes to the host page. For
`cargo build`, `cargo clippy` or running the binary by hand on Linux, source the environment first:
`source apps/bergwork-pdf/scripts/tauri-env.sh`.

### Linux without root

The WebKitGTK and GTK development packages do not have to be installed system-wide. `scripts/tauri-env.sh` uses
the prefix from `BERGWORK_TAURI_PREFIX`, else `FERNWORK_TAURI_PREFIX`, else `~/.cache/fernwork-tauri-deps` (shared
with the Fernwork compositor workspace). If `pkg-config` cannot find the libraries there,
`scripts/tauri-install-linux-deps.sh` downloads the `.deb` files with `apt-get download` and unpacks them into the
prefix (Ubuntu 24.04 amd64 only). For the AppImage, `tauri-build.sh` puts `scripts/appimage-pkgconf/` on the
`PATH`, so linuxdeploy's GTK plugin takes GTK modules, pixbuf loaders and GSettings schemas from the system rather
than from the prefix, which holds only headers and link stubs.

## Host, title bar and files

The window is the same as berg:work Image's (`apps/bergwork-image/src/app/shell.tsx`): the design base's title bar with the
PDF mark and the berg:work wordmark (`packages/ui-bergwork/schliff/brand`), `PDF`, the document name in the middle,
an about menu (version, licences), the appearance menu (light/dark/system, round/sharp corners, stored as
`bergwork.appearance` and shared with Image) and, in the app, the window buttons. The bar is the window's drag area; a
double click maximises. On Linux the window is transparent with rounded corners (`tauri.linux.conf.json`), square when
maximised. The editor follows `html[data-theme]` and `html[data-corners]`; `src/bergwork-pdf.css` restyles it from
outside the shared editor sources (`packages/pdf-editor`), whose base theme speaks only `--pdf-*` tokens.

The editor is mounted with `mount(element, { host })` and `shell.chrome: 'islands'`: the editor's `islandChrome` lays the
editor's controls out as berg:work Image does after the Builder UI — top left the document and the tools (Pan, Edit
PDF, Insert, Markup, Guides), top right Save, Undo/Redo, Print, Document tools and Layers, at the bottom status islands
for zoom and page, Pages and rotation, and Find/comments/link outlines; tool options sit under the top row. Phones and
hosts without the option keep the default layout. The controls are shared JSX variables in `pdf-tools-shell.jsx`, so a
change to one of them reaches both layouts. With `shell.inspector: 'manual'` Properties opens only on request (Layers button, *Show properties*); selecting an
object no longer opens it. Formatting lives in the **mini toolbar** (`MiniToolbarHost`, Inspector `miniToolbar`,
`RichTextInspectorEditor` `compact`): a right-click on a text object shows font, size, bold/italic/underline/strike,
colour and (for reflowing text blocks) alignment above the context menu; selecting characters in the on-page text editor
shows it faintly above the text until the pointer comes near, and Ctrl/⌘+B/I/U use it. The toolbar is filled by the
same rich-text editor as Properties (a hidden Properties copy computes the row), so it commits through the same path
and undo steps. Shapes, lines and PDF paths get fill and stroke colour wells (`ColorMenuButton`), stroke width and
opacity there, images opacity and 90° rotation, highlights and comments their colour. Text placed with Insert › Text
grows with what is typed (`autoWidth`) until its frame is resized, and keys typed before its editor mounts are kept.
`?` or a right-click on the page opens the keyboard shortcut overview (`ShortcutsDialog`). Clicking the active
Edit PDF keeps it on; Pan stops editing.

**Edit as paragraph** is not offered at present. It joined the lines of a paragraph found from their positions into one
text box; since 2026-11-16 no paragraph is guessed from positions any more, and since 2026-12-23 the editor does not run
that detection at all. It comes back with the paragraphs of the structure tree (`docs/pdf/UMBAU-2026-11.md`, "Absatz aus dem
Strukturbaum"). `editTextAsParagraph` in the shell and `pdf-editor/model/paragraph-merge.js` wait for it; its tests:
`node --test sites/fernwork/test/unit/pdf-editor/paragraph-merge.test.mjs`.

The host supplies `shell.setTitle` (the window title, `• name — berg:work PDF` for unsaved changes, and the document in
the title bar), in the desktop app `shell.setFullscreen` (window fullscreen, F11) and `shell.desktop`. The editor's
`titleBar` slots are not used.

**Windows.** Every window is built from the one window of `tauri.conf.json` (`create: false`) and differs in its label:
`main` and `doc-<uuid>`. The label is the key of the window's record in the IndexedDB `oo-pdf-workbench` (`main` uses the
old key `default`); journals and writer leases were keyed by document already. Document menu › Open in new window moves
the record in one transaction (`moveWorkspaceDocument`) and opens the window, which restores the document as it would
after a crash: unsaved changes, undo, page and zoom come along. `desktop-state.json` in the app data directory
keeps the recent files, each window's geometry and the paths the page may keep using after a restart. After a start the
main page reopens the windows whose records still hold documents; an empty main window takes the first one over. Closing
a window closes its documents; closing the last one (or Ctrl+Q) keeps them for the next start. Rust handles the close
request and waits 3 s for the page's answer, so a dead page cannot keep a window open.

**Files.** A document opened from a file saves back to it (`nativeFile: { path, stamp }` on the document, a temporary file
with fsync and rename), except when opening repaired damage or removed protection. The page polls the stamps every 3 s
and on focus: clean documents reload at their page, others ask. It never sees a file system watcher, so this also
works on network drives. `read_file`, `write_file` and `file_stamp` run off the main thread. Contents cross in blocks
of at most 1 MiB (`web/src/blocks.js`, `packages/host-tauri/src/transfer.rs`): WebView2 hangs on a large file in one message.
Rust keeps the list of paths
the page may use (`Files`, for all windows); a path the page reports is only accepted if it is on that list.
Native drops arrive with paths and are replayed as a DOM `drop`, because Tauri keeps file drops from the DOM.

Measuring and comments are berg:work's own files next to the shell: Markup › Measure (distance, perimeter, area,
calibrate) and Markup › Comment (text box, typewriter, callout, line, polyline, polygon, cloud, stamp) draw on
`pdf-editor/interaction/measure-layer.jsx` and `comment-tools.jsx`; Document tools › Comments is
`comment-list.jsx` (filters, replies, review status, XFDF). Text boxes, typewriter text and lines use the worker's
annotation commands; measurements, page scales (`/VP`), callouts, shapes, stamps, replies and XFDF imports are
written with pdf-lib (`pdf-editor/engine/measure-annotations.js`, `markup-annotations.js`, `comment-index.js`,
`xfdf.js`) into a checkpoint and committed as one snapshot transaction (`commitMeasureChange` in the shell), because
the worker cannot write those keys yet. The shell publishes the document's measurements and markups
(`doc.pageMarkup`) and the actions through `measureStore`. Tests: the editor's unit tests (`sites/fernwork/test/unit/pdf-editor/`, run by `npm run test:pdf-architecture -w fernwork`).

Also: an image file dropped onto an image replaces it (`pdf-editor/interaction/image-drop-replace.js`,
hit test and fill crop; the shell commits an image edit), and a multi-selection's shared X/Y/Width/Height/Angle fields
with Mixed (`shared-fields.jsx`; the page applies them as one transaction through `moveSelectionItems`'
`perItemTransforms`). Hovering the font list previews the font on the selected text (`InspectorSelect` sends
`bergwork:font-hover`; the page hides the text in its raster and draws the hovered font over it).

In the web app (outside Tauri) the mark and wordmark link back to https://bergwork.app/ (`web/src/homeLink.tsx`, a
link laid over the design base's title bar), and the host passes `shell.sample` (`{ label, open }`, see
`normalizeShellHost`): the empty state then offers "Try a sample PDF" next to the file
picker. The sample is `scripts/fixtures/smoke.pdf`, emitted by Vite into `assets/` (`web/src/sample.ts`);
`/app/pdf/?sample` opens it once the editor has restored its workspace and drops the parameter. The desktop app keeps
a plain logo and offers no sample.

Images are input like PDFs: the open dialog, a drop on the empty state, a paste there and `oo-open-file-pdf` make one
new document with a page per image, in the chosen order, named after the first image; a file that is neither PDF, image
nor project gets a message. In the desktop app the native open dialog lists them (`OPEN_EXTENSIONS` in `windows.rs`) and
`openPaths` hands all images of one request over in one event (`files`). HEIC and HEIF work on every way in (append, drop on a page, paste, Insert › Image, replacing
an image, signature, watermark) through the shared decoder: `normalizeImageFile` calls
`packages/web-kit/src/heic-decoder.js`. Its worker and libheif (LGPL-3.0, a separate, replaceable file) come from
`packages/web-kit/static` and load with the first HEIC photo. They are addressed from the root of fernwork.net, so the
editor build points the worker at the host's vendor root and `build-frontend.mjs` writes the worker to
`dist/tools/js/converters/` with libheif addressed relative to it.

A page change that arrives before the document's editing session is ready waits in the page queue
(`waitForDocumentSession`), with the progress in the load overlay, instead of being refused. Appends and drops between
thumbnails run one after the other.

Page tools (`pdf-editor/model/page-tools.js`, preview in `pdf-editor/interaction/page-box-preview.jsx`,
tests in `sites/fernwork/test/unit/pdf-editor/page-tools.test.mjs`): a right-click on a thumbnail in Pages inserts a blank page (the size of that
page) before or after it, inserts pages from a file there, or crops, exports, duplicates or deletes the page (or the
selected pages). PDFs and images dropped between thumbnails are inserted at the insertion line, several files merged
into one step; a drop on the page still opens them. Add pages asks where to insert (after or before the current page,
at the end). *Crop & resize pages* (Document tools) sets the CropBox (margins in mm/pt/in, a draggable area on a
preview, *Fit to content*, or each page's white margins) or a new page size (MediaBox and CropBox, content scaled to
fit or kept centred) for the current, selected or all pages; it is one snapshot transaction, so Undo restores the
previous document. The *Export or split* row of Pages splits into several PDFs (every N pages, at the top-level
bookmarks, or by size) saved as one zip. The command palette has entries for all of these.

**Save as PDF/A…** (Save menu, palette; `pdf-editor/persistence/pdfa.js`) writes an archival copy of the
finished export bytes as PDF/A-2b, or PDF/A-3b when the PDF carries attachments, in pdf-lib without an engine change:
missing fonts are embedded as TrueType subsets (Helvetica/Arial, Times/Times New Roman, Courier, Calibri, Cambria,
Georgia, Segoe UI by their metric-compatible bundled faces; Symbol and ZapfDingbats with DejaVu Sans glyphs at the
original widths; any other missing font that gives its widths as the closest Liberation face with those widths), an
sRGB OutputIntent from a generated ICC profile (DeviceCMYK gets a plain CMYK profile as `DefaultCMYK`), XMP with
`pdfaid` that matches the Info dictionary, and forbidden content (JavaScript and other actions, `/AA`, XFA, transfer
functions, unknown annotation types) is removed; annotations become printable with an appearance. Encrypted and
signed PDFs and missing fonts without widths are refused with the reason. qpdf packs the result with an end-of-line
before every `endstream`. The document keeps its own file; the copy is saved as `<name>-PDFA.pdf`.

**OCR** (Document tools): besides the six bundled languages, 40 Latin, Greek and Cyrillic languages are downloaded
from jsDelivr on first use (`pdf-editor/ocr/ocr-languages.js`: Tesseract.js's own packages, pinned by size
and SHA-256, kept in the engine's IndexedDB cache; `connect-src` allows `https://cdn.jsdelivr.net` for this only).
Skewed scans are straightened before recognition (`deskew.js`, projection profile) and the searchable text is
mapped back onto the skewed lines. *Only an area* reads one marked area of the current page (the preview of Crop
pages), rendered at up to 216 dpi.

Files (`web/src/native-files.js`, commands in `src-tauri/src/lib.rs`):

- Opening a PDF or `.bwpdf`/`.fwdoc` project from the file manager, or passing it on the command line, opens it
  in the editor; a second launch forwards its files to the running window (single instance).
- Save, Save as and Export use the native save dialog (`window.showSaveFilePicker` is provided for the editor),
  so Save overwrites the chosen file afterwards. Other downloads the editor starts also go through the dialog.
- The Rust side reads and writes only paths the user chose or the system passed in; writes go to a temporary
  file that replaces the target.

Outside Tauri all window and file calls fall back to the browser behaviour and the controls stay hidden, so
`dist/` can be opened in a normal browser for tests (serve it with `Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp`, as the app does); `?preview` shows the window controls inert.

The palette follows VS Code's Dark/Light Modern surfaces with a warm stone grey as accent (red would read as
Close, blue does not fit berg:work); the page accent is a mid grey because it also draws selection frames and
handles on the white page.

## Known limits

- **Print on Linux** sends page images with 300 dpi, 200 dpi from 30 pages on. For large plans in full sharpness, save the PDF and
  print it from another program. Pages larger than the paper are made smaller.

## Licences

`npm run licenses -w @bergwork/pdf` regenerates `THIRD_PARTY_NOTICES.md` (committed) from the editor
build's `licenses.json` (run `build:web` first) and the Rust crates compiled into the app (`cargo metadata`, normal dependencies, host
target). `build:web` writes the same data to `dist/licenses.json`, which the app shows under Settings →
Licences. `npm run licenses:check -w @bergwork/pdf` fails when the notices are out of date.

The rest of the host contract (native PDFium/OCR, fonts, printing, close with unsaved changes) is drafted in
`../../docs/PDF-HOST-CONTRACT.md` and has to land in Fernwork first.

## Naming

The product name in `tauri.conf.json` is `bergwork PDF`: Tauri rejects `:` there because the name also becomes
file names, the Windows install directory and shortcut names. Everything the user reads says `berg:work PDF`: the
window title, the Linux launcher (`src-tauri/linux/bergwork-pdf.desktop`) and the package descriptions. The
binary is `bergwork-pdf`, the Debian package `bergwork-pdf`, the identifier `app.bergwork.pdf`.
