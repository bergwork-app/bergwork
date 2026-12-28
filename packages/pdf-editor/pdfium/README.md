# Fernwork PDFium runtime

`runtime/` is the reviewed native runtime used by the PDF editor build and
native inspection helpers. It is not sourced from `node_modules`.

## Authority

`build-manifest.json` records the complete source/tool revisions, source and
recipe hashes, artifact hashes, and isolated native gate. The pinned roots are:

- EmbedPDF runtime superproject `2cf7df3b594dfe46de2d85e6973ff50ea447a1ed`
- EmbedPDF PDFium fork `cb29e78f2ba00c9298714d5f4a8bf7765f1e802f`
- Chromium build checkout `06d247cb917bb5fac3103b1b7dccb75368a553ce`
- Emscripten `3.1.70`, emsdk commit `2514ec738de72cebbba7f4fdba0cf2fabcb779a5`
- depot_tools `36a8df4ad006eaa0572fb446edb8145fe5403592`
- simdutf `f7356eed293f8208c40b3c1b344a50bd70971983`
- Node `v20.18.0`, GN `2319 (bd3356ac13f4)`, Ninja `1.10.1`

The ordered 50-patch PDFium series covers graphics-state persistence, the public
object-state extension, per-instance image replacement, FreeText appearance
cleanup, owned text envelopes, standard-font resource caching, and read-only
object-isolated rendering, re-registration of retained graphics states in
the page an object is written to (cross-page moves), structure-preserving page
operations, Form XObject content regeneration with path-local copy-on-write,
direct child insertion/reordering inside parsed Form content, per-stream save
encodings, packed object inspection, the transform-only page writer, and direct
annotation/page dictionary entries as PDF syntax (/Measure, /VP, /BE, /CL, …) with
annotation reattach and an unparsed page load for annotation-only edits, WinAnsi
Unicode for symbolic TrueType subsets whose program declares the Windows code page
(Ghostscript/PDF24 text; PDF.js gets the same rule from scripts/pdfjs-worker-patches.mjs),
the spliced page writer (see below), and paths written as they are (`re` only for the path `re` parses to).
The character codes of a text object can be read, and written with TJ offsets (text-char-codes): a changed line keeps the
glyphs nobody touched, ligatures included, and a font says which characters it has a glyph for.
A separate patch supplies superproject wrapper
declarations. Bitmap replacement detaches only the target from a shared image
resource; its page-object handle, matrix, graphics state, clipping, and content
marks remain intact. Licenses are retained alongside the patches.

Isolated rendering works on the original page, without content generation or
serialization, and restores every top-level object's active and dirty state.
The target-only bitmap is transparent; its paired background omits the target.
The source manifest and candidate gates, not compilation alone, establish which
version has actually been imported for product testing.
Target-only isolation rejects backdrop-dependent blend modes, soft masks and
non-isolated or knockout groups before touching pixels or object state. Those
objects need an outline preview, not an inaccurately composited bitmap.

## Rebuild

Use an isolated Linux/WSL workspace; do not build in this repository or replace
`runtime/` directly. Clone the exact superproject commit into `/workspace`,
install the pinned emsdk and depot_tools commits under `/opt/fernwork` (or set
`FERNWORK_PDFIUM_TOOLCHAIN` to another disk), then run
the tracked dependency sync and build:

```bash
git clone https://github.com/embedpdf/embed-pdf-viewer.git /workspace
git -C /workspace checkout --detach 2cf7df3b594dfe46de2d85e6973ff50ea447a1ed
export FERNWORK_REPO_MOUNT=/mnt/c/codex-worktrees/fernwork-ux-audit-20260910
export FERNWORK_PDFIUM_WORKSPACE=/workspace
bash "$FERNWORK_REPO_MOUNT/vendor/pdfium/sync-deps.sh"
bash "$FERNWORK_REPO_MOUNT/vendor/pdfium/rebuild-runtime.sh"
```

On the Linux laptop, keep the toolchains and source/build trees on the large
secondary disk; the recipe needs no `/opt` symlink or elevated permissions:

```bash
export FERNWORK_PDFIUM_TOOLCHAIN=/mnt/daten/fernwork-pdfium
export FERNWORK_PDFIUM_WORKSPACE="$FERNWORK_PDFIUM_TOOLCHAIN/workspace"
export FERNWORK_PDFIUM_NINJA="$FERNWORK_PDFIUM_TOOLCHAIN/bin/ninja" # pinned 1.10.1
export FERNWORK_PDFIUM_JOBS=6
export PATH="$FERNWORK_PDFIUM_TOOLCHAIN/bin:$PATH" # bin/node -> emsdk's Node 20 if emsdk_env.sh leaves a newer one first
export TMPDIR="$FERNWORK_PDFIUM_TOOLCHAIN/tmp"
export CIPD_CACHE_DIR="$FERNWORK_PDFIUM_TOOLCHAIN/cipd-cache"
export VPYTHON_VIRTUALENV_ROOT="$FERNWORK_PDFIUM_TOOLCHAIN/vpython-cache"
```

Run fetch/build in a user systemd unit with `MemoryMax=14G`; use at most six
Ninja jobs and do not overlap full corpus runs. Dependency sync explicitly pins
the unmanaged PDFium solution before resolving its dependencies, including on
an already initialized checkout.

The scripts refuse wrong revisions and partial patch states. The build uses the
tracked `args.gn`, regenerates bindings from the patched headers, builds both
glue formats, and prints hashes. It deliberately does not import artifacts.

Before replacing `runtime/`, compare the five generated files with the manifest,
run ABI comparison plus every native candidate gate, record a new manifest, and
copy `pdfium.wasm`, `pdfium.js`, `pdfium.cjs`, `functions.ts`, generated
`functions.js`, `runtime-methods.ts`, and the small `index.js` wrapper together.
A successful native build is not product or release approval.

`EPDFFormObj_GenerateContent` regenerates the directly edited Form holder. If
the invocation is shared, the runtime clones the affected resource path before
writing, so another invocation keeps its original content and resources.
Product callers must discard cached stream/resource identities and refresh the
page epoch and Stable-ID bindings after every successful Form generation.
`EPDFFormObj_InsertObjectAtIndex` transfers an unowned object into a Form at a
specific paint index, and `EPDFFormObj_MoveObjectToIndex` reorders an existing
direct child. Both detach a shared invocation path before changing ownership or
order; callers still generate the Form and refresh the full affected path.

The manifest's `buildInputSha256` records the original audited builder inputs
used for the checked-in artifact. These tracked scripts are their normalized,
path-parameterized recipe; a future import must write a new manifest with the
new recipe hashes rather than claiming the old manifest describes a rebuild.

## Remaining issues runtime (2026-10-27)

The `fix/pdfium-remaining` import adds `structure-empty-page-parent-tree-repair.patch`
(**29 native patches** total). Before page operations, Analyze computes repairs
without mutation; Apply installs them inside its existing rollback snapshot.
Only missing mappings for provably unmarked, unclaimed pages and an unambiguous
scalar MCID-0 parent are repaired. Conflicting owners, duplicate page keys and
unmapped marked content remain malformed. No structure or pixels are dropped.

This build uses a separate `/mnt/daten/fernwork-pdfium/workspace-remaining` tree
and `candidate-remaining` output with the same pinned toolchains, six jobs and
`MemoryMax=12G`. It passed 109 C++ tests, 34 native checks and all eight gates.
Evidence: `docs/pdf/remaining-evidence/`.

Conifer/Boston also exposed overlapping native decoder caches in the worker's
fidelity probes. The worker keeps every baseline pixel in owned JS tiles, closes
that native page before rendering the regenerated snapshot, releases the finished
writer clone and evicts idle display-page handles while owning the session queue.
Cached display handles are also explicitly closed before document reload, snapshot restore and session close; PDFium does not release leaked page handles with their document. The resolution, rendering flags, work limit and pixel tolerance are unchanged.
The real Boston memory regression is separate from the small native tests:

```bash
node --test test/native-pdfium/native-remaining-fidelity-memory.test.mjs
```

## Build flags (2026-10-30)

`args.gn` compiles with `-O3 -msimd128` (the toolchain copy `wasm-toolchain.gn` appends its
`fernwork_wasm_extra_cflags` after the build's own `-O2`). `rebuild-runtime.sh` links with
`-O1 -msimd128 -Wl,--stack-first` and `ASSERTIONS=0`:

- `ASSERTIONS=0` makes `cwrap` return the raw export for numeric signatures, 3.6–9.6× cheaper per JS↔WASM call. Boolean
  results then arrive as 0/1: `runtime/index.js` and the test loaders convert them back. Six assertion-only exports and
  one import disappear; the ABI gate names them.
- `--stack-first` keeps a stack overflow trapping. Without assertions it is no longer the default.
- `-O1`, not `-O2`/`-O3`: from `-O2` on Emscripten minifies export names, and callers use `wasmExports.malloc`.
  Binaryen's passes bought nothing measurable anyway.
- LTO (`-flto`, `-Wl,--lto-O3`) was measured and not taken: parsing 10–13 % faster, the rest ≤ 2 %, 4 % larger download,
  a 4-minute link per native change.

On the PC with two jobs a clean build takes 25–30 minutes. Numbers: `interne Notiz 2026-10-30-pdfium-perf`.

## Save encoding (2026-10-30)

`save-stream-encoding-cache.patch` caches each stream's Flate encoding for one level until its data changes, and adds
`EPDF_SetSaveCompressionLevel`. The worker uses level 1 for internal snapshots only. Default-level saves keep their
bytes; `FPDF_INCREMENTAL` is no alternative, because it writes every loaded object and deflates the same streams.

## Packed inspection (2026-10-30)

`packed-object-inspection.patch` adds `EPDFPageObj_Inspect`, one read-only record per page object from the same public
getters a caller would use one by one. The slot layout is in `public/fpdf_fernwork.h`; the worker decodes it in
`readPackedPageObject` and falls back to the individual getters when a runtime lacks it.

## Partial page writer (2026-10-30)

`partial-page-content-writer.patch` adds `EPDFPage_GenerateTransformOnlyContent`: moved top-level paths and images are
wrapped in `q <matrix> cm .. Q`, and every other byte of the parsed content stays. The parser records paint spans and,
for a span directly inside `q … cm`, the CTM outside it. The writer refuses (document unchanged) unless nothing else is
dirty, the content streams are the parsed ones, no clip can cut the object and the reopened matrix is bit-exact. The worker
then uses `FPDFPage_GenerateContent`. Go/No-Go (`test/perf/pdfium/go-nogo.mjs`) and numbers: round report.

## Weiterer Ausbau

Mögliche tiefere Fork-Arbeit (Zugriffs-/Annotations-Patches, Content-Stream-Writer für geänderte Objekte, inkrementeller Undo-Snapshot) ist als optionales TODO mit Go/No-Go-Kriterien in docs/pdf/STATUS.md beschrieben.

## Native TODO runtime (2026-10-27)

The imported runtime adds twelve patches to the earlier 15-patch series:
resource-name cursors, annotation-array COW, quad removal, Form output-matrix
compensation, complete color-space definitions, a positioned-text TJ setter,
synchronous Form-sharing batches, nested redaction/image/Matte isolation,
pre-mutation ParentTree input validation, accurate Form output inverses, and
bounded retained ExtGState replay, destination-owned imported annotation links, and paint-only state copying for reconstructed text. The ExtGState patch removes earlier
applications of the same dictionary while retaining the order of its last application.

Both the default rebuild and the retained `--native-todo` compatibility flag
build this exact **28-patch** source series. New imports still require matching
glue/bindings, a new manifest and every native/product gate.

```bash
bash "$FERNWORK_REPO_MOUNT/vendor/pdfium/rebuild-runtime.sh"
node "$FERNWORK_REPO_MOUNT/vendor/pdfium/collect-runtime.mjs" \
  "$FERNWORK_PDFIUM_WORKSPACE/packages/pdfium/build/wasm" /path/to/isolated/runtime
PDFIUM_CANDIDATE_RUNTIME=/path/to/isolated/runtime \
  node --test --test-concurrency=1 test/native-pdfium/native-todo-*.test.mjs
node test/native-pdfium/run-native-pdfium-gates.mjs /path/to/gate-output /path/to/isolated/runtime
```

The imported build passed **106 C++ tests**, **22 native TODO checks** (including
seven separately reported color families and direct pattern/shading cases),
and all eight ABI/raster/structure gates. Evidence is committed under
`docs/pdf/native-todo-evidence/`; product and corpus results are recorded in
STATUS.md and the task report. Run the C++ executable
from `out/wasm`, with the pinned test-font archive unpacked and its `test_fonts`
folder linked there; copy the extensionless generated glue to `.cjs` before
running it inside the ESM superproject.

To diagnose an abort/trap without importing another runtime, link the same
archive with readable WASM function names and assertions:

```bash
export FERNWORK_PDFIUM_DIAGNOSTIC_RUNTIME=/path/to/isolated/diagnostic
bash "$FERNWORK_REPO_MOUNT/vendor/pdfium/link-diagnostic-runtime.sh"
# Optional, considerably slower: export FERNWORK_PDFIUM_SAFE_HEAP=1
```

This creates a separate `runtime/` below that output directory and symbol maps;
it leaves the normal runtime/glue untouched. Heap/stack instrumentation is for
diagnosis only. The Conifer/Boston rendering guards remain active. The post-import session
reopen is removed after the unbuffered import/duplicate/save repro passes both
the normal and SAFE_HEAP builds with destination-owned Popup/Parent links.

## Spliced page writer (2026-11-14)

`spliced-page-content-writer.patch` (PDF-P1/K7): the canonical page writer records, on the page handle, the stream it
wrote and where each object's operators sit in it (`CPDF_PageObject::CanonicalSpan`, a process-wide serial).
`EPDFPage_GenerateSplicedContent` writes the same page again by copying every object that is not dirty from that
stream, with the marked-content operators between unchanged neighbours, and serializes only the dirty ones: the
whole-page writer's program byte for byte (Musterdorf's map, 43 518 objects: ~0.3 s for the whole page). It refuses,
changing nothing, when the handle wrote no stream, the stream changed since (data generation) or streams are dirty;
with `verify` it writes the whole-page program and reports whether the splice was the same.
`EPDFPage_ReparseRewrittenObjects` then replaces every object that was dirty in that write with the object the page
parser makes from its written operators (same header, same marked content, the page parser's clip pass), so the
handle holds what `FPDF_LoadPage` of the new content holds and the worker can keep it as the committed page instead of
parsing the page again. The worker calls both behind switches (`writeSplicedPageContent`, `reparseRewrittenObjects`).

## Paths as they are (2026-11-27)

`path-rectangle-operator-exact.patch`: `CPDF_PageContentGenerator::ProcessPathPoints` wrote every path that
`CFX_Path::IsRect()` accepts as `re` of its points 0 and 2. `IsRect()` also accepts four points without a close, a line
of zero height or width drawn as four points, a rectangle with a repeated point (it normalizes those away, but the
writer then took points 0 and 2 of the raw path) and a rectangle traced left edge first. The page's first whole-page
write (any first text edit or delete) therefore shortened such lines (Musterdorf's map: 85 lines, 75 up to 7.8 pt
shorter), closed open paths and turned rectangles with a repeated point into lines, also as clip paths; upstream
PDFium and every earlier runtime did the same. The writer now writes `re` only for exactly the path the parser makes of
`re` (corners in `re` order, closed on the last point, `x + (x2 - x)` giving the corners back) and every other path
point by point, so a parse of the written stream gives every path back with its segments and points. Rectangles made
by `FPDFPageObj_CreateNewRect` (`AppendRect`, left edge first) are written as `m l l l l h` now. Tests:
`ProcessPathsThatAreNotRectangles` (C++), `sites/fernwork/test/unit/pdf-editor/first-write-keeps-path-points.test.mjs`.

## List box scroll position (2026-12-14)

`listbox-top-index.patch` persists the form filler's top visible row on the field before
PDFium regenerates the appearance. The widget can be a child of the dictionary holding /V
and /I. The C++ test `ListSelectionScrollsTheFieldRatherThanTheChildWidget` goes from the
first row to the last and back through the same form fill APIs as the worker.

## One clip per run of objects (2026-12-13)

`clip-run-grouping.patch`: the whole-page writer (`WriteCanonicalPage`, `ProcessGraphics`) wrote each object's clip
paths inside the object's own `q .. Q`. A CAD page that sets one page-wide clip in front of tens of thousands of paths
was so written with that clip once per object; a parse then gave every object a clip of its own, and the renderer,
which keeps a clip region only while the clip is the same one, built it again for each object, for a non-rectangular
clip a page-sized mask each time (Musterdorf-4681's map after its first edit: one render 163 s, the original 0.8 s).
Consecutive objects with the same path clip (and the same marked content) are now written inside one
`q <clip> W n .. Q`, as such a source has it; objects without a clip or with another clip close the run. The spliced
writer copies object spans, which no longer hold the clip, and writes the run transitions itself (its verify mode
still matches the whole-page program byte for byte); `ReparseRewrittenObjects` puts the object's clip in front of its
span. Tests: `SharedClipIsWrittenOncePerRun`, `MovedClipStartsItsOwnRun`, `SplicedWriteOfAClipRunEqualsTheWholePage`,
`ObjectsWithoutClipAroundARunStayUnclipped` (C++, `fernwork_partial_content_unittest.cpp`),
`sites/fernwork/test/unit/pdf-editor/first-write-shares-page-clip.test.mjs`.

## Annotation page references (2026-12-13)

`annotation-page-reference.patch` keeps an annotation's optional /P in sync with its new /Annots array when
`EPDFPage_InsertAnnotObject` reattaches it. A same-page reattachment leaves the reference untouched. The test
`ReattachingAnAnnotationUpdatesOnlyAnExistingPageReference` covers both directions, with and without /P.

### Adjacent path graphics (PDF-A1, 2026-12-15)

`canonical-path-runs.patch` shares a local graphics scope only across adjacent
path paints whose generated setup is identical byte for byte, including the
matrix. Resource resolution still runs per object. Each paint ends its own
path. Marked content, text and clip group changes break adjacency. The page
keeps an index of the removed operators to recover the exact logical spans
for a verified splice or a partial reparse. Only the compact program is saved.
Tests cover the repeated setup and independent pixels across clip, text,
marked content and soft-mask boundaries in `first-write-shares-page-clip.test.mjs`.

## Pen of outlined text and text clips (2026-12-22)

`text-stroke-space-and-clips.patch`: rewriting a page left two parts of the graphics state behind, for every text on
the page, touched or not. Untouched EmbedPDF 2.15.0 has both defects, so Fernwork had them since its first true edit
(2026-06-27).

- **Pen of outlined text.** PDFium keeps a text object's matrix (Tm × CTM) and, for stroked text (Tr 1, 2, 5, 6), the
  CTM beside it, because the CTM alone scales the line width and dashes. The writer wrote the matrix and the raw line
  width but not that CTM: `2.1 w` under a scale of 0.24 became 2.1 pt. `ProcessText` now writes the CTM as a `cm` in
  front of `BT` and the Tm that multiplies back to the same matrix bit for bit. Paths were never affected.
- **Text as a clip** (Tr 4 to 7: a picture or colour inside letters). The writer dropped it, so the clipped object
  showed in full. It is now written as the glyphs' outlines, the geometry the renderer clips to. Showing the text again
  would add a text object per clipped object and per write.
- `PDFiumExt_CopyObjectPaintState` copies the CTM with the line width it belongs to (editing outlined text).
- The renderer read that CTM with b and c swapped (uneven scale plus rotation) and ignored it for pattern strokes.

Tests: `sites/fernwork/test/unit/pdf-editor/pdf-rewritten-text-keeps-its-stroke.test.mjs` (28 cases, three writes each,
pictures equal to the bit; 25 of them red before), `sites/fernwork/test/e2e/pdf-outlined-text-keeps-its-weight.spec.ts`.

`word-gap-without-space-glyph.patch` (`CalculateSpaceThreshold` in `cpdf_textpage.cpp`): a CID font without a space
answers code 0 for it, and its words are separated by an offset only. A gap from 0.1 em on is now a space there,
whatever letter follows; Poppler uses the same limit.

`shared-resource-entries.patch`: after a write, the page's resource dictionaries lose the entries the page no longer
uses; a dictionary someone else uses is copied first. Upstream's count of the users skips a reference as circular when
both its ends hold references themselves, so the second user was missed: a Form XObject sharing the page's ExtGState (TeX's
pgf writes that; `/pgf@bmSoftLight` was gone after any edit), or a page at another depth of the page tree. Every
reference counts now; a real cycle only costs a copy. Test: `pdf-rewritten-page-keeps-shared-resources.test.mjs`.

## Layers of copied pages (2026-12-22)

`imported-page-layers.patch` (`CPDF_PageOrganizer`, used by `FPDF_ImportPages*`, page duplication and N-up): the import cloned
a layer (`/OCG`) like any other object. The clone stood in no list of `/OCProperties`, and an unlisted layer is visible, so
content somebody had switched off showed on the copy. Within one document the copied page now refers to the layers that are
there. From another document they are entered into the destination's `/OCProperties`: `/OCGs`, the state (in `/D` and every
entry of `/Configs`, against the destination's own `/BaseState`), `/Locked`, `/Order` (children of a layer that did not come
along move up), `/RBGroups` and `/AS`. Layers the source does not list stay unlisted: they were visible there too. Merging
(qpdf) and the pdf-lib export do the same in `src/pdf-editor/persistence/optional-content.js`.

Test: `sites/fernwork/test/unit/pdf-editor/pdf-layers-travel-with-pages.test.mjs`.

## Measuring substitute fonts; form field signs and borders (2026-12-22)

`substitute-font-measure.patch`: fonts a file does not embed are drawn with one built-in face of adjustable weight and width.
`CPDF_SimpleFont::LoadCharMetrics` and `CFX_Font::GetGlyphBBox` measured with the setting the last drawing had left on it, so
the box of the same text changed after each drawing (490.87 or 492.96 for one line) while its picture did not. After Undo no
command found the line any more. Both measure at the default setting now, the value of a freshly opened file. Test:
`undo-then-edit-again-worker.test.mjs`.

`form-field-latin-signs.patch` (`cpdf_bafontmap.cpp`) and `form-field-thin-border.patch` (`cpdfsdk_baannot.cpp`): typed signs such
as „ • – … came from a Chinese substitute, and borders under 1 pt were rounded to none. See
`interne Notiz form-fields-wrong-punctuation`. Tests: `form-field-look-after-filling.test.mjs`, `pdf-form-punctuation.spec.ts`.

## Replacement text of untouched lines; larger tag trees (2026-12-26)

`replacement-text-place.patch` (`CPDF_PageContentGenerator`): Poppler places the `/ActualText` of a mark at `EMC`, with the
matrix, font and character spacing valid there. Every object is written in its own `q … Q`, so these were gone, and after one
edit the text of other lines lay in a corner of the page and was copied in another order. Text under such a mark is positioned
with `Tm` alone, and before the `EMC` the state of its last text is set again with an empty string:
`q BT … Tm /F … Tf <> Tj ET EMC Q`. It paints nothing, a parse makes no object of it, and saving again adds none. Text without
`/ActualText` is written byte for byte as before. Test: `replacement-text-place-worker.test.mjs`.

`structure-size-limit.patch` (`fernwork_page_ops.cpp`): the page commands gave up on tag trees of more than 100,000 entries (IRS
publication 17: 102,572). The limit is 1,000,000 now; depth (256) and cycles are refused as before.
