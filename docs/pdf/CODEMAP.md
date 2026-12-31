# PDF editor code map

Orientation for people and agents changing the PDF editor. Search by the **names** below (line numbers drift). The
current product state is in STATUS.md; this file only says where things live and what is coupled.

Almost everything sits in two large files:

- `packages/pdf-editor/src/pdf-tools-shell.jsx` (~47k lines): React UI, document model, history, page structure, tiles.
- `packages/pdf-editor/src/pdfium-worker.js` (~29k lines): the PDFium (WASM) worker — sessions, transactions, inspection,
  rendering, fidelity probes.

Smaller modules live in `packages/pdf-editor/src/pdf-editor/{engine,interaction,model,rendering,persistence,text,ocr,ui}/`.
The text path left the shell in Umbau U5 (verbatim moves, nothing imports from the shell): the commit of a live edit
(`model/live-commit-runtime.js`, `source-edit-commands.js`, `live-source-committer.js`, `live-source-coalescer.js`,
`text-edit-commit.js`), the text line and the created text object (`ui/text-item.jsx`: `TextItem`, `MemoTextItem`,
`TextEditObject`, `PositionedTextPaint`) with what draws a line (`interaction/text-item-render-mode.js`) and its move
and resize (`interaction/text-item-drag.js`), and the helpers they share with the shell: `model/text-frame-geometry.js`,
`text/font-preview.js`, `rendering/page-render-scale.js`, `rendering/commit-paint-handoff.js`,
`interaction/{pdf-drag-session,native-drag-composition,atomic-drag-gesture,page-drop-target,inline-text-editor,object-handle-styles,locked-object-hint}.js`,
`ui/{object-rotation-handle,text-overflow-warning,pdf-icon}.jsx`.
Both products build the editor from this package (`node packages/pdf-editor/build.mjs --out <vendor-dir>`); nothing
built is committed. Fernwork: `sites/fernwork/scripts/prepare-shared.mjs` (run by `verify` and the Playwright setup);
berg:work: `apps/bergwork-pdf/scripts/build-frontend.mjs`. Product names, PDF marks and settings keys:
`packages/pdf-editor/src/pdf-editor/brand.js`.

## Runtime shape

- One live PDFium session per open document runs in one dedicated **edit worker**
  (`pdf-editor/engine/worker-transport.js`). Its requests — transactions, inspections, annotation/image/text previews,
  drag compositions — are serialized through `enqueueSessionOperation` (worker); the text edit preview goes first.
- **Render workers** (K8, `pdf-editor/engine/render-workers.js`, `RenderWorkerPool`) draw tiles and page rasters: each
  is a second PDFium with a read-only session (`renderOnly`) on the bytes of the last *confirmed* revision, so a commit
  never delays zooming or scrolling. Every committed transaction returns its revision's bytes
  (`publishCommittedSnapshot` → `result.committedSnapshot`, transferred); the pool opens them next to the previous
  revision and closes that one afterwards. A job only runs on a session of exactly its revision; without one (no
  bytes, failed load, renders that hide objects by Stable ID) the edit worker renders. Parsing a dense page costs more
  than drawing a tile, so routing follows who holds the page parsed (`#editWorkerIsQuicker`): a page no render worker
  has parsed at the revision (`warmFor`) goes to the edit worker while no write or page inspection runs there — all
  tiles if the edit worker holds it parsed (its render page stamp, reported at open and with every commit, survives
  annotation-only commits), else one at a time. Render workers parse such a page 400 ms later (`warm`) and re-parse
  their pages 400 ms after opening a revision (`#warmPage`), then take its tiles; the edit worker parses a page the render workers draw once it is idle (`#scheduleEditWarm`). The
  scheduler runs one job per render worker plus one. Count: `renderWorkerCount`
  (cores, `navigator.deviceMemory`, document size; 0–3); idle 60 s ends the workers, they reopen from
  `recoverySnapshot`. Switch: `?renderWorkers=split|helpers|off` or localStorage `oo-pdf-render-workers` (default
  `split`). Diagnostics with `__fernworkPdfDebug`: `window.__fernworkPdfRenderWorkers` (`rendered`, `fallbacks`,
  `loads`, `lastLoadMs`); in a worker `__fernworkPdfWasmHeapBytes`. Test hook `__fernworkPdfTestTransactionDelayMs`
  (worker scope) holds a transaction like a long native commit (`pdf-render-edit-split.spec.ts`).
- Link outlines use a single `linkOutlines` bit in raster and preview keys. In the worker, `pageLinkBorders`
  inspects unparsed annotations. For pages with only simple links, `linkDisplayView` skips annotation painting
  in both tiles and previews when outlines are off or all borders have width zero. Mixed pages and visible
  borders use an isolated reader to keep generated appearances and temporary flags out of the writable PDF.
  PDF.js fallback and print use `rendering/pdfjs-link-borders.js`.
- Main-thread side: `pdf-editor/engine/session-orchestrator.js` (serializes writes; preview reads wait for the write
  tail), `pdf-editor/model/semantic-kernel.js` (serial kernel tail, journal before/after the engine call),
  `pdf-editor/model/journal-store.js` (IndexedDB + OPFS bindings sidecar; `MemoryCommandJournalStore` for tests and the
  berg:work corpus harness keeps stored resources immutable, so a save does not copy the whole history; a save
  carries the row it wrote last, `load` reads it again).
- Commit lead-in (w16-leadin): the kernel hands an engine with `supportsDurableIntent` its transaction at once with
  `durable` (the view's pre-edit state, then the pending record); the worker preflights (read-only) and waits in
  `awaitTransactionDurable` (request `transactionDurable`, `signalTransactionDurable`) before it changes anything; a
  record that cannot be saved rejects the transaction unchanged (timing `durableWaitMs`). The pre-edit workspace save
  (`persistLiveUiBaseline`) carries the record this window wrote last and skips a state the record already holds
  (`pdf-editor/persistence/durable-workspace-docs.js`). The editor's `close` frees its private copy behind the next
  transaction (`deferTextEditPreviewCopyRelease`).
- Open text fields: about a second after the last key the shell stores what leaving the field would send
  (`openTextDraft` of the field, `pdf-editor/persistence/open-text.js`, a row beside the journal: `saveOpenText`).
  No step, no render. It goes when the document has the words or they are discarded; `putOpenTextBack` writes it
  once when the session opens after a crash.
- A document is eligible for a live session only if `sourceForLivePdfiumSession` (shell) returns a source: one
  source, same page count, canonical page order, `nativeSessionEligible !== false`.

## Zoom and rendering (shell)

| Concern | Names | Notes |
|---|---|---|
| Zoom gestures | `zoomAt`, `deferZoomInteractionSettle`, `settleZoomInteractionNow`, wheel/pinch/keyboard/button handlers, `bringFormFieldIntoView`, `pdf-editor/interaction/zoom-transaction.js` | During a gesture only the `.oo-pdf-page-stack` transform and the zoom label change; React zoom state commits once at settle (`ZOOM_INTERACTION_SETTLE_MS`). Pointerdown defers that commit across a possible double-click, double-click batches zoom with edit mode, and a pressed pointer move commits before drag geometry. Programmatic mobile form focus commits through `settleZoomInteractionNow` before scrolling the field into the keyboard-safe area. Committed document/zoom changes reconcile the imperatively written label. |
| Render scale | `pageTileRenderScale`, `PAGE_TILE_*` / `PAGE_RENDER_*` constants, `pdf-editor/rendering/render-limits.js` | Scale = zoom × DPR (DPR capped at 2); cache budget is DPR². The maximum zoom and the worker's `maxRenderScale` both come from `render-limits.js` (PDF-F54: a worker limit of 24 under a 6400 % zoom refused every tile above 2400 %); `pdf-zoom-sharpness.spec.ts` measures sharpness against pdftoppm up to the maximum. Editor tiles and the overview pass `displayRotation` (the turn the sheet shows), so a raster rendered between a page turn's commit and the editor's geometry update still fits its sheet (PDF-F39). |
| Tiles | `PdfPageTileLayer`, `PdfPageTile`, `retainedTileCovered`, `requestPdfiumRaster`, `pdf-editor/rendering/render-scheduler.js` | Strict-visible tiles first, centre-out; 192 px ring as `RenderPriority.OVERSCAN`; retired grids are aborted before the new grid is enqueued. A retained canvas is removed only after painted current tiles cover its actual area (not a clipped view estimate); `PAGE_TILE_RETAINED_MAX` bounds memory. Tile canvases expose `data-render-ms`, `data-worker-log`, `data-render-max-slice-ms`, `data-render-yields`. |
| Worker render | `renderSessionPage`, `acquireRenderPage` (worker) | Progressive `FPDF_RenderPageBitmap_Start/Continue/Close` with a pause callback; aborts between slices. Render page handles are revision-stamped and rebuilt after every commit. Reload, snapshot restore and session close explicitly close every cached page before closing its document; PDFium does not close these handles implicitly. |
| Annotation previews | `pdf-editor/engine/annotation-preview.js` (`annotationPreviewVersion`), `LazyImageBitmap` | Preview identity must not contain zoom; `LazyImageBitmap` keeps the old bitmap until the replacement is ready. The image preview shown while resizing does follow the zoom (PDF-F56): `imagePreviewEdgeFor` asks for the image's device pixels as a power of two (512–4096, at most 8 Mi pixels, phones a quarter) and that edge is part of its cache key; `trimImagePreviewCache` bounds the cache by entries and decoded bytes. |
| Dirty tiles after edits (PDF-A15 step 3) | worker: `captureCommitPaintBefore`, `commitPaintBounds`, result `dirtyRegions`; shell: `committedDirtyTileRegions`, `cleanTileRasterForCommit`, `requestPdfiumRaster`; `pdf-editor/rendering/commit-dirty-regions.js`, `pdf-editor/rendering/tile-dirty-patch.js` (`TilePatchBases`); kernel `onCommit(result, { historyMode, historyItem })` | Every object commit reports per page the bounds (widened by the line width) of every top-level object it touched, before and after; null (whole page) for page turns, native envelopes, Form-local edits, cross-page pastes, the first `FPDFPage_GenerateContent` of a page in the session (`session.regeneratedPageIds`, cleared by reload and snapshot restore: rewriting an original stream moved 19 pixels far from the edit on the Musterdorf map), or when an untouched object vanished or changed paint order (native handle comparison). The transform-only writer keeps untouched operators and needs no first rewrite. Annotations report their /Rect. Undo/Redo of a history step reuses its first commit's rectangles (a snapshot inverse reports every page). Tiles outside the rectangles, and every page the commit did not touch, are carried to the new revision; a tile under them keeps its pixels as the base of a patch: only the changed part is rendered, from the tile's own origin (the same device matrix; at most 1/255 off along glyph edges) to 8 px past what it writes, and written over the base (`data-raster-patched`); page rasters likewise. This happens at the worker's answer (`onNativeCommit`, `prepareCommittedTiles`, the last shown tiles patched at once), so the tiles are ready when the view publishes the revision after the journal. A snapshot restore publishes its bytes to the render workers (`session.renderSnapshot`), so they draw the revision instead of the edit worker behind its inspection. Oracle `pdf-dirty-commit-tiles.spec.ts` (every shown tile and page raster against a fresh render, no channel off by more than 4). |
| Page render ownership | `PdfPage`, `PdfPageContent`, `MemoPdfPageContent`, `samePdfPageRenderProps` | `PdfPage` owns sheet/page-number geometry and stable callback forwarding; page-owned canvas, native geometry and overlays live in memoized `PdfPageContent`. `formValues` and `pendingFormValues` must invalidate this memo because the AcroForm controls are rendered inside it. Source-slice tests for render geometry must inspect the latter. |

Zoom anchors also carry the viewport scroll position at which they were computed.
`recordZoomAnchorScroll` and `syncZoomAnchorToViewportScroll` close the gap between
an actual scroll write and its later browser event. All three settle paths check
before copying the anchor, and a continued zoom gesture checks before recalculating
its focus. `ZoomCommitSnapshot.getSnapshotBeforeUpdate` checks once more before
React mutates the page layout. Its rebase callback never sets React state; the
layout effect only consumes the resulting anchor after clearing the transform.
Rebasing in that later effect would confuse layout changes and scroll clamping
with user input. The deterministic `pdf-zoom-scroll-race.spec.ts` exercises event ordering
without relying on a lucky timer race.

## Editing (shell + worker)

| Concern | Names | Notes |
|---|---|---|
| Find and replace | `ReplaceWindow`, `findForReplace` / `applyReplacement` (shell), `model/replace-search.js`, `model/find-replace.js`, `model/replace-transaction.js` | `text/text-query.js` maps folded text back to exact ranges. Use line identities and live glyphs together. A private worker tries the inline editor and annotation commands, checks the result and discards cancelled trials. One pair of document snapshots and a UI transition enter the journal. Tests in `pdf-find-replace.spec.ts`, `pdf-find-replace-volume.spec.ts` and `find-replace*.test.mjs`. |
| Transactions | `applySessionTransaction` (worker), `pdf-editor/model/commands.js` | Allow-list + preflight per command type; top-level dirt uses `FPDFPage_GenerateContent`, while Form-local dirt uses `EPDFFormObj_GenerateContent` on each edited holder, deepest first. Committed snapshot via `saveDocument`. Timing in `window.__fernworkPdfSession.transactionLog[i].diagnostics.timing`. |
| Fidelity probe | `probePageContentRegeneration`, `probePageContentRegenerationPhases`, `scheduleContentProbeWarmup`, `assertPageContentRegenerationSafe` (worker) | Raster comparison proves full-page regeneration safe on transparent pages. The native runtime now retains spot/calibrated/pattern colour definitions; the old colour scanner and rejection paths are removed. Inserts, OCR and style/text edits borrow a bound surrogate (`pageRewriteProbeSentinel`); transforms are probed with their inverse. Idle warmup must establish a page-wide verdict. `compareProbePagesCold` saves every baseline tile in owned JS memory and closes that native page before decoding the regenerated page; overlapping full-resolution image caches can exceed the WASM heap even with tiled output. The finished writer clone is also closed before comparison, and `compareProbePages` evicts idle display-page caches while owning the session queue. Resolution, flags and fidelity tolerances remain unchanged. |
| Inspection / descriptors | `inspectSessionPage`, `descriptorCacheFor`, `refreshSessionBindings`, `acquireInspectionPage`, `withTextObjectTextIndex`, `primeFormSharingInfoBatch`, `withFormSharingInfoCache`, `cachedDescriptorFingerprint` (worker) | Form/text-frame descriptors are page-epoch scoped. Consecutive inspection requests share a loaded page/text page, released before mutation/other request types, document swaps and after 4 s idle through the session queue. Text comes from one text-page pass. `EPDFFormObj_GetSharingInfoBatch` builds reference/invocation counts once per synchronous batch and supplies every inspected Form hint without time budgets. Answers live only on the loaded inspection page; other descriptor reads skip the hint and mutations query exact sharing. `formSharing` remains outside fingerprints. |
| Request liveness | `engineHeartbeat`, `trackEngineRequest` (worker), `PdfEngineWorkerTransport` | The 45 s transport timeout bounds silence: the worker posts `engine-heartbeat` with every in-flight request id (timer when idle, explicit calls in long synchronous loops), and the transport restarts each named request's timer. |
| Stateless worker requests | `pdfiumWorkerRequest` (shell), `optimizeDocumentImages` (worker) | `timeoutMs` bounds silence: a `{ id, progress }` message restarts the timer and reaches `onProgress`. Image optimisation reports every page, skips bilevel (CCITT/JBIG2) images and images whose declared size is already at the target before decoding, and keeps an image whose JPEG would not be smaller. |
| Form-local editing | `locateNestedFormObjectForEdit`, `readFormSharingInfo`, `nestedRunHolder`, `replaceObjectsInContentHolder`, `duplicateNestedFormChild`, `reorderNestedFormChild`, `refreshMutatedObjectBinding`, the post-Form-generation binding handoff (worker); `nativeFormHolderKey`, `nativeLayerPaintStack`, nested branch in `commitLiveObjectEdit`, `formSharing` projection and Properties hint (shell) | Resolve the child and its immediate holder from `formPath`, query sharing before mutation, and pre-generate a shared holder so the Form writer performs copy-on-write before an insertion/reorder detaches its ancestor path. `EPDFFormObj_InsertObjectAtIndex` replaces fragmented runs, fonts and text frames or inserts an exact clone; inserted page-space objects are transformed with the inverse holder-to-page matrix. `EPDFFormObj_MoveObjectToIndex` changes paint order only within that holder. Regenerate dirty holders deepest first, advance the page epoch and rebuild Stable IDs from the fresh page/Form tree rather than retaining stream/resource metadata or container-local geometry. The shell keeps an exact PDF snapshot inverse and the quiet one-of-N placement hint. Moving a child to another holder/out to the page remains specifically refused; nested path-point rebuild remains blocked because it cannot yet preserve the child graphics and clipping state. |
| Binding recovery and readiness queue | `enqueueLiveNativeCommit`, `refreshableBindingError`, `commitLiveDeletion`, `commitLiveMultiMove`, `waitForLivePageStructureIdle` (shell), `sourceCommitEntryState` | A normal edit may refresh inspection/rebind once only while the engine revision is unchanged. Opening waits on `readyPromise`; an input crossing a page-structure busy render waits for that barrier. Never retry an unknown or already advanced transaction outcome. |
| Save/export queue boundary | `waitForLiveRuntimeCommits`, `materializeLiveRuntimePdfBytes`, `scheduleLivePageReinspection`, `DocumentSaveCoordinator` (shell/model) | Save, Save as, Ctrl+S, close-save, range export, print, filled-form, signature and workspace export flush coalesced properties/transforms, drain every native commit, and force edit-owned deferred reinspections before reading bytes. Export uses `rejectOnFailure: true`: a rejected commit prevents a stale download and keeps its concrete error; background progressive page discovery is not an export dependency. Automatic metric-compatible font substitution is part of the original queued text commit, so successors wait for its retry and each user commit remains one Undo item. |
| Redaction export | `exportDocumentWithAppliedRedactions` (worker), `applyPageRedactions` (`pdf-editor/engine/redaction-export.js`), `PdfPageRedactionPreview`, `redactionRemovesAnnotation` (shell) | Marks are applied on an export clone. JS removes affected annotations/popups/replies, grows zero-area marks and edge-glyph marks, verifies no marked text survives, and reports affected annotations/widgets. Native `EPDFAnnot_ApplyRedaction` handles shared Forms/images, nested transformation order, /Matrix output and /Matte. The old JS bitmap isolation, Form rewrite and colour/nested raster fallback are removed; unmarked text stays selectable. |
| User-facing PDF errors | `pdf-editor/model/user-facing-error.js`, `reportLivePdfEditFailure` | Toasts get action-level sentences; raw binding/epoch/matrix/checkpoint/locator/descriptor/handle/transaction details go to console and debug capture. Preserve genuine glyph/font/password/permission reasons. Integrity overlays are separate and must remain fail-closed. |
| Post-commit inspection | `scheduleLivePageReinspection`, `reportCommittedInspectionFailure` | A committed edit is not rolled back for a failed descriptor refresh. Retry silently with bounded backoff; only exhausted retries create a persistent toast with an explicit Retry action. |
| Inspections as differences (PDF-P6) | `inspectionAsDelta` (worker), `PdfEngineSessionOrchestrator.inspectPage`, `historyEffectsPatchLocally` (model/history-page-inspections.js), `expectWrite` (orchestrator) | A whole-page inspection answers a request that names the worker's last token with unchanged objects as positions in the previous answer; the orchestrator rebuilds the list and keeps those objects, so the shell's per-object caches (original layers, scene/display objects, handle candidates, Stable ID index) touch only replaced ones. Undo/Redo of transforms patches the page from confirmed bindings and re-inspects when idle, like a forward move. The debug log's `engine.response` names the worker (`worker`), the inspection's cached/described/resent objects and the transaction's stages. |
| Clip paths | `transformPageObjectWithClip`, `writePageObjectMatrixWithClip` (worker) | Clip paths are in page space; every object move must go through these. |
| Scene identity | `sceneObjectsWithPreservedIdentity`, `useStableCallback` (shell) | Keep object/callback identity stable or memoized page layers re-render. |
| Selection | `afterSelectionOutlinePaint`, `inspectorSelectionScopeKey` (shell) | The outline paints first; the Properties inspector gets the selection after two frames. Its deferred projection identity includes document + page + layer because an object keeps its layer key when moved across pages. |
| Selection frame (PDF-A16) | `interaction/selection-shape.js` (`orientedPathFrame`, `minimumAreaRectangle`, `matrixFrameQuad`, `formatTurn`), `nativeMatrixDisplayQuad`, `quadRotateZoneStyles`, `textRotateZoneStyles`, `ObjectRotationHandle` (`baseAngle`, angle chip) (`ui/object-rotation-handle.jsx`) | A path whose points are turned but whose matrix is upright gets the smallest turned rectangle around its points as frame (`.oo-pdf-shape-frame`, `has-shape-frame`); its corner handles scale uniformly about the opposite corner (the commit scales along the object's own axes, so a free resize on that frame is not possible). Objects without an engine quad (a turned Form XObject) get one from their matrix. Paths show their own outline (`.oo-pdf-native-path-outline`, accent with halo) on hover and selection; the mouse's rotate zones sit at the turned frame's corners. Nested paths are drawn through their `pageMatrix` (`nestedPathOnPage`). Oracle: `pdf-selection-shape.spec.ts` (frame = handle centres vs the object's outline, IoU). |
| Stacked objects (PDF-A17) | `interaction/selection-stack.js` (`rankedStackAt`, `rankStackCandidates`, `clickTarget`, `stackEntries`, `selectStackNode`), `interaction/selection-stack-chip.jsx`, `selectFromPointerLatest` (page), `selectPointRef` / `selectionStack` / `pickSelectionStack` / `altStackAt` (shell) | One hit rule for click, hover (`is-hover-target`/`is-hover-suppressed`), the stack chip and list, the context menu's "Objects here (n)", Alt+click and N / Shift+N: text under the pointer first, then a line within 6 px before the inside of an area (nearest first; a line is a stroked or unfilled path or a filled sliver at most 6 px wide, never the edge of a filled area), then the smallest area (areas within 5 % of each other by paint order, `SAME_SIZE_RATIO`), page-sized objects (`is-full-page-object`) never by a click (with a mouse they take no pointer events; touch keeps the long press). The stack is read at pointerdown (paint order, first hit) and kept while the same objects lie at the point. Alt over the selection where a stack lies previews the next object (and suppresses `alt-distances.js`); Alt+click without movement selects it, Alt+drag still duplicates. `window.__fernworkPdfStackAt(x, y)` returns the ranked stack. Entries name objects from their geometry (`describePathGeometry`: Line, Polyline, Rectangle, Area …, with size or length in paper mm, stroke width, colour swatch and an outline preview, `ObjectPreview`). With the mini toolbar on, "Edit points" and the stack switcher join it (`MiniToolbarHost` `extras`); the separate chip shows only without it. |
| What a click sees | `interaction/what-covers.js` (`hiddenCandidates`, `pictureCovers`, `paintRank`), `rankHiddenLast` (selection-stack), `hiddenAt` in `exposeNativeDataEffect`, `askPictureAlphaEffect`, `nestedPictureHintEffect` (shell), `pageObjectCover` (worker), `model/picture-strips.js` | Objects an opaque picture or filled area hides at the point come after the visible ones in `rankedStackAt`; `clickTarget` never returns them. Text is never hidden. The strips of one photo are selected together (`selectionWithGroup`). |
| Dense pages (audit K3, DOM per object) | `interaction/object-hit-index.js` (`createObjectHitIndex`), `PdfPageContent` (`nativeObjectCandidates`, `nativeHitIndex`, `mountedNativeObjectItems`, the window-capture probe), `DENSE_NATIVE_*` constants (shell) | `NativePathSurface` keeps the hit path mounted and adds outline strokes for hover, stack preview, selection and edits. From 1,500 objects a page mounts a `NativePdfObject` for the objects near the pointer (grid index; the last 4 probed points, at most 96 each, smallest boxes first), the selected and the edited ones. The probe runs on `pointermove`/`pointerdown` in the window's capture phase with `flushSync`, before the stack readers above; a touch press that did not hover is re-dispatched to the object mounted under it. Data users (marquee, snapping, Layers, `pageSelectableItems`) still get every object. `localStorage['oo-pdf-dense-overlay']`: `off` / `always` (checks run the stack fixture with `always`, `pdf-dense-object-overlay.spec.ts`). Measurements and next steps: main-thread-overlay. |
| Phone selection card (PDF-F14) | `interaction/phone-selection-card.jsx` on `ui/context-card.jsx` (shell: `phoneCardShown`, `phoneCardEntry`) | On phones a selection shows one card above the bottom island: name, stack switcher, the mini toolbar's controls (the card's row is the Inspector's portal host, `.oo-pdf-mini-toolbar.is-in-card`); opacity drills in in place; the chevron opens the Properties sheet and the card goes away while it is open (the sheet's lowest step closes it). The docked mini toolbar is never shown on phones. |
| Drag / nudge commits | `pendingObjectEdits`, `queueCoalescedSourceTransform`, `flushPendingLiveObjectEdits`, `nativeCommitTail`, `interactionDraftRuntime.hasActiveSelectionKey`; native object/image/text components | A 75 ms same-object accumulator composes predicted transforms of one burst (held arrow keys, two fingers) into one native command and Undo item; a drop, a handle resize and a step of another kind never join steps of an earlier event (`joinsWaitingSteps`), so a drop and the arrow key after it are two Undo steps. Export, page topology, selection boundaries and history operations force-flush it through the existing durable tail. An acknowledgement waits for an active draft of the same selection and merges authoritative binding/baseline metadata into any newer prediction without replacing its geometry. Native path/image steps always commit their captured delta matrix because their rendered hit box can be larger than the native bounds; a text step rebases only when it follows an in-flight predecessor. The first resize of a source text run is a semantic TextFrame-promotion barrier; its stable binding is pinned before the optimistic frame can render. Text-frame preview promises are advisory and never gate pointer move/release. |
| Drag composition and release | `renderSessionDragComposition` (worker), `PDFiumExt_RenderPageObjectIsolation` (native patch), `pdf-editor/interaction/drag-composition-overlay.js`, `release-outline.js`, `release-handoff.js`, `startNativeDragComposition`, `finishPdfInteractionDraft` (`interaction/native-drag-composition.js`) | Selection preparation resolves the same native target as commit, proves target/upper paint safety, then renders native below/object/above layers in restored, cancellable bands. The page-owned overlay translates only the object bitmap and clips one three-layer stack to source/destination/stale areas; unsafe or unavailable composition uses a visible destination outline. `ReleaseHandoff` tracks commit, rejection, successor and terminal events, while `AtomicGenerationController` owns the final paint dismissal. The interaction draft accepts or restores at the transaction result, independently of the visual hold. `window.__fernworkPdfDragPreview` is an opt-in diagnostic snapshot. Resolution (PDF-F56): the shell asks for zoom × DPR (at most 2) pixels per point, the tiles' scale; the worker fits it into `maxRawBytes` (`fitDragCompositionRaster`: below, the upper layer only when something above the target paints into the crop, else one transparent pixel, and a sprite of the target's own rectangle, falling back to a crop-sized sprite when ink reaches its edge). The overlay still draws a sprite inside the crop into a crop-sized canvas at its pixel offset: three canvases on one origin are what keeps the moved ink pixel-identical to the committed tiles (a separately placed sprite canvas was resampled by up to a pixel at DPR 2); `dragCompositionRetainedBytes` counts those canvases. The desktop budget follows the visible area in device pixels (`dragCompositionMemoryLimit`, 64–192 MB; phones 24 MB). Where that costs more than the old min(4, zoom × min(DPR, 1.5)), the loader prepares that quick raster first and a sharp stage after it (`entry.onSharp`, `stage: 'sharp'` in the payload); the overlay's `upgrade()` swaps the pixels in place, also during a drag or a release hold. Transactions and visible tiles cancel both stages, interactive requests (`PREEMPTS_SHARP_DRAG_STAGE` in the orchestrator) only the sharp one. Oracle `pdf-drag-preview-sharpness.spec.ts`. Annotation appearances and unproven groups conservatively outline. Line members may be interleaved with other objects (Skia writes each space as an empty text object): a gap object stays in the below layer only when it is inactive, an inkless text object or outside the crop, otherwise `interleaved-paint-unproven`. `inertLinkAnnotation` admits Links without a normal appearance and with an explicit zero-width border. Objects move freely past the page. Only a destination's part on the page has to lie in the crop, because the page clips what it paints; a crop that ends before the page edge still outlines. `trackDropPage` marks a box with nothing on the page, or one the drop would give to another page (`drag.destinationOffPage`, outline), and switches the page's clipping off only then. The drop rule is `positionWithinGrabArea` in `drag-page-geometry.js`, used by `snapViewportBoxToPage`, relative moves (`limitMoveToGrabArea`) and the X/Y fields; `bestPageDropTarget` prefers the page under the pointer. A target already hanging over the page gets its own sprite (`spriteBounds`, `spriteWidth`, `spriteHeight`) from `FPDF_RenderPageBitmapWithMatrix`, whose implicit display matrix uses the rounded page size. `text-past-page.js` restores lines PDF.js cuts or drops at the page edge. |
| Atomic page generations | `pdf-editor/interaction/atomic-generation-controller.js`, `attemptAtomicGenerationSwitch` (`interaction/atomic-drag-gesture.js`), `PdfPageTile`, `PdfPageTileLayer`, `PdfPageContent` | A held release or active accurate gesture keeps the shown generation while newer native tile/overview rasters stage in a second canvas. The controller admits only compatible revisions and complete visible coverage; the shell checks each staged raster's actual revision and coverage key, flips linked visible pages and mounted offscreen overviews, then dismisses resolved holds in one task. Offscreen pages require their current overview but not sharp tiles. `atomicWithheldPages` shows a neutral placeholder after render failure until a current raster can paint; `window.__fernworkPdfAtomicFault` and `__fernworkPdfAtomicHoldWait` expose diagnostics. `visibleTileCoverageByPage` describes what was actually shown, not merely prepared. |
| Internal snapshots | `saveDocument(pdfium, handle, { internalSnapshot: true })` (worker), `EPDF_SetSaveCompressionLevel`, `save-stream-encoding-cache.patch` | Committed snapshots, Undo checkpoints, probe and duplicate clones use zlib level 1; exports use the default. `CPDF_Stream` caches one Flate encoding per level until its data changes. |
| Object inspection | `readPackedPageObject`, `pageObjectDescriptor` (worker), `EPDFPageObj_Inspect` | One packed record per object from the same getters; without the API the individual reads remain. Fingerprints: `canonicalSerialize` writes the bytes the former clone produced, journals keep them. |
| Transform-only commit | `writeTransformOnlyPageContent` (worker), `CPDF_PageContentGenerator::GenerateTransformOnlyContent`, parser paint spans (`NotePaintSpanOperator`) | Moved paths and images are wrapped in `q .. cm .. Q`, all other bytes stay. Any failed precondition changes nothing and falls back to `FPDFPage_GenerateContent`; `diagnostics.timing.transformOnlyPagesWritten` shows which ran. |
| Spliced commit and the kept written page (PDF-P1/K7) | worker: `writeSplicedPageContent`, `reparseRewrittenObjects`, `writtenPageAdoptable`, `adoptWrittenPageAsCommitted`, `checkAdoptedWrittenPage`/`adoptedWrittenPageDifference`, `session.canonicalPageIds`; native: `EPDFPage_GenerateSplicedContent`, `EPDFPage_ReparseRewrittenObjects` (`CPDF_PageContentGenerator::WriteCanonicalPage`, `CPDF_PageObject::CanonicalSpan`, `CPDF_PageObjectHolder::CanonicalContent`) | A page handle that wrote its stream with the whole-page writer writes it again by copying every untouched object (and the marked content between unchanged neighbours) from that stream: the whole-page program byte for byte. The written page then serves as the committed page instead of a parse, when its stream was PDFium's before the write and every object written from memory was swapped for the parse of its written bytes; moves and native-envelope candidates read a fresh parse. Switches in the worker's scope: `__fernworkPdfNoSplicedContent`, `__fernworkPdfNoPageAdoption`, `__fernworkPdfSplicedContentCheck` and `__fernworkPdfAdoptedPageCheck` (true or a share of commits: compare with the whole-page writer / a fresh parse; results in `session.splicedContentChecks`, `session.adoptedPageChecks`). Timing: `splicedPagesWritten`, `splicedContentResult`, `writtenPageAdopted`. Test: `written-page-adoption-worker.test.mjs`. |
| Parallel tiles | `RenderWorkerPool` (`pdf-editor/engine/render-workers.js`, default), `RenderHelperPool` (`render-helpers.js`, `?renderWorkers=helpers`), `render()` (orchestrator), `RenderScheduler.setMaxConcurrent` | Render workers follow every confirmed revision (see Runtime shape); the scheduler runs one job per render worker. The former helpers opened after two slow tiles and closed at every revision. `window.__fernworkPdfRenderHelpers` with `__fernworkPdfDebug`. |
| Snapshots / undo | `restoreSessionDocumentSnapshot` (worker), history in the shell, `#putEngineResourceWithinBudget` (kernel: releases resident snapshots the transaction does not need when the 256 MB session budget refuses a put), `pdf-editor/persistence/project-json.js` (project JSON size limit) | Text replacements, first TextFrame promotions, rotated rich-frame resizes and every Form-local mutation use an exact document-snapshot inverse when reconstructing commands cannot preserve embedded resources, local glyph origins or a removed Form child. Unit tests slice these functions out by markers (see Pitfalls). |
| Annotation appearance colour | `annotationAppearanceColorEditable` (shell), `readEffectiveAnnotationColor`, `applySessionAnnotation` (worker) | Generic colour is offered for Text notes and linear annotations only; shapes keep separate fill/stroke controls. Read `/C` through the extended persisted getter when a generated `/AP` makes the public getter refuse it, and preserve opacity across colour-only updates. |
| Annotation quad removal | `applySessionAnnotation` (worker), `EPDFAnnot_RemoveAttachmentPoints` (native) | Shrinking a markup removes surplus quad blocks in descending order on the same annotation; no collapsed dummy quads. The native API can remove the final QuadPoints key. Fully unmarking text continues to remove the annotation through the existing command path. |
| Positioned text runs (WYSIWYG editing) | `pdf-editor/text/positioned-run-layout.js` (`layoutPositionedRun`, `alignRunEdit`, `segmentPositionedRun`), `readPositionedTextRun`, `positionedRunFitsOneObject`, `positionedReplacementObjects`, `positionedTextFrameLine`, `sessionTextRunLayout` (worker, request `textRunLayout`); `pdf-editor/interaction/positioned-text-editor.js`, `PositionedTextPaint` (`ui/text-item.jsx`), `readTextRunLayout` (shell) | A single-line `text.replace` keeps every unchanged glyph at its native origin (TJ gaps, kerning, PDFium's collapsed runs of spaces): edited hunks start where the removed text started and advance naturally, later glyphs shift by the width change, and the first wide gap (≥ 0.75 em) after an edit absorbs it like a tab stop. A shared horizontal baseline is written as one native TJ object with `EPDFText_SetPositionedText`, including word gaps in subsets without a space glyph. Different baselines retain explicit pieces; a run that one object reproduces keeps the in-place/envelope routes. The DOM inline editor (fallback of the PDFium-drawn editor, or `?textEditRenderer=dom`) asks `textRunLayout` for the same origins and widths and, for runs a textarea cannot reproduce (positioned, Tc/Tw, or a preview face whose advances differ), paints the glyphs, caret and selection itself over a transparent textarea at exactly those positions (unrotated runs only). Worker and shell import the same layout module. |
| Inline text editor drawn by PDFium (PDF-F1, default) | `pdf-editor/text/pdfium-text-edit-preview.js` (`createPdfiumTextEditPreview`, `caretOffsetAt`); worker: `sessionTextEditPreview`, `renderTextEditPreview`, `textEditPreviewCommand`, `textFramePreviewCommand`, `writeTextReplacement`, `textEditPreviewCaret` (request `textEditPreview`, `session-orchestrator.js`); shell: `textEditRendererIsPdfium`, `textEditPreview` (page), `pdfiumEligible`/`pdfiumEditing`/`pdfiumFallback`, `positionedPointerDown` (`TextItem`, `ui/text-item.jsx`) | While a single source line is edited, the worker runs the text commit's own writer on a private page and draws the line into OffscreenCanvas overlays over the tiles (typed = committed, 0 pixels); the textarea is transparent and only takes input. Caret, selection and the IME composition underline are an SVG from the writer's caret stops; click, double click (word), triple click (line), drag and Shift+click use the same stops; touch taps set the caret, native long-press/handle selections are drawn on PDFium's glyphs; the field hides while composing. The answer for a draft still on its way when the editor closes (Ctrl+Enter right after a key) is still taken and held as the committed picture (`pendingText`; `onClosedMiss` hands over to the DOM draft when it comes back without a picture). Frames, rich text, a line that gains a paragraph (Enter) and a style change while the editor is open take the frame route (PDF-A15 step 2b): the shell builds the commit's own command (`textFramePreviewCommandFor` with `textCommitSourceTexts` and `textCommandForEdit`, shared with `commitLiveSourceEdit`), the worker runs `preflightSessionTransaction` + `applyPreparedCommand` on a fresh page of the edit's private document copy with a session view whose tables are copies (`writeTextFramePreview`, `textEditPreviewSessionView`; `openTextFrameEditPreview` for frames), moves the overlay's edges to where the picture is steady (`settleTextEditPreviewRect`, the browser mixes an overlay's edge with transparency) and sends caret stops per text offset across lines (`textFramePreviewCaret`, `caret.lines`). Pages with /Rotate are drawn through the page's display matrix (step 2b'). Form-local text takes the frame route too (PDF-A15 step 2d: the commit's `text.replace` inside its Form on the fresh copy page; `openTextFrameEditPreview` maps the line's box through the Form's matrix). After a line's first picture its frame route is prepared (`warmTextFrameRoute`: copy, read-only page with the line's members, write page; pages up to 10,000 objects); a frame write page reuses the preflight's member scan by object index (`textFramePreviewWriteScans`). Falls back to the DOM editor (positioned editor where it applies) on the worker's `supported: false`: complex scripts, a missing font twin, a frame the commit would refuse. `?textEditRenderer=dom` (or localStorage `oo-pdf-text-edit-renderer`=`dom`) turns it off. Oracles: `pdf-text-fidelity-oracles.spec.ts` (@critical), `pdf-text-edit-one-renderer.spec.ts`, `pdf-text-edit-preview-frames.spec.ts`. |
| Shapes and new text drawn by PDFium while they are made (PDF-A15 step 2e) | `pdf-editor/interaction/draw-preview.js` (`createPdfiumDrawPreview`, `warmDrawPreview`, `releaseDrawPreview`, `takeHeldDrawPreview`); shell: `createCommandsPreview`, `startDrawPreview`, `holdDrawPreview`, `warmPageDrawPreview`, `DRAW_PREVIEW_TOOLS` (`PdfPageContent`), `drawHoldRef`/`typedPreviewRef` (`AnnotationObject`), `DraftAnnotation` `pdfiumDrawn`; worker: op `commands` of `textEditPreview` (`renderCommandsPreview`, `openCommandsPreview`, `closeCommandsPreview`, op `commands-close`) | Rectangle, ellipse, arrow/line, freehand and an area highlight while the pointer draws them, and a new text box while it is typed: each move (key) builds the commands its commit sends (`commitLiveAnnotation` with `prepareOnly`), the worker runs them (`preflightSessionTransaction`, `applyPreparedCommand`) on one page of a private copy of the document (one copy per revision, made ahead when a drawing tool is over the page, behind the tiles: `warm`), renders the box like a tile into the text editor's overlays (`settleTextEditPreviewRect` for the edges) and takes the new annotation or page objects off the copy again. The browser's draft is hidden once PDFium's first picture is up (`is-pdfium-drawn`); after release the last picture stays over the new annotation (`is-draw-preview-shown`) until its committed picture is up or its tiles painted (text box: `pageContentPainted`). Measurements, comment shapes (polyline, polygon, cloud) and stamps take the same route from the measure layer (XC-9: `MeasureLayer` `startPreview`/`previewablePoints`, measureStore `actions.prepare` with the commit's own builders `buildMeasurement`/`buildShape`/`buildStamp`; the corner dots, snap mark and readout stay the browser's): the draft (the pointer as the next corner) is drawn while it is drawn, the last picture is held until the tiles show the commit (`whenPagePainted`); a stamp's picture is asked for with its click (`hold('', { waitForPaint: true })`); an image stamp keeps no preview. A FreeText (Text box, Typewriter) is drawn while typed too: the worker keeps the new FreeText visible on its copy (`temporarilyHideSemanticAnnotations` `keep`), and its held picture ends when its committed appearance bitmap has painted (`LazyImageBitmap` `onPainted`). A redaction (snapped after release) and text marks over text still draw in the browser. Oracle `pdf-draw-preview.spec.ts` (drawn = committed 0 px, no frame switch at release, move → picture; distance, area, stamp, Text box, Typewriter). |
| Resize and rotate drawn by PDFium at a pointer rest (PDF-A15 step 2c) | `pdf-editor/interaction/transform-rest-preview.js` (`createTransformRestPreview`, `startTransformRestPreview`, `registerTransformRestPreviewPage`, `TRANSFORM_REST_MS`); shell: `transformPreviewCommandsFor`, `createTransformPreview` (`PdfPageContent`), `rotationRestPreview`, `restPreviewRef` in `NativePdfObject`/`ImageRegion`/`ImageEditObject`; `ObjectRotationHandle` prop `restPreview` (`ui/object-rotation-handle.jsx`); worker: op `transform` of `textEditPreview` (`renderTransformPreview`, `transformPreviewTargets`) | While a corner handle scales or the rotate handle (or two fingers' handle) turns a path, an image, a Form (group) or a text line/frame, the quick preview of F56 follows the pointer; 100 ms after the last move the shell builds the `object.transform` its commit sends (the commit's matrix helpers on the inspected descriptor, no checkpoint or binding; `expectMatrix` = the descriptor's matrix) and the worker writes it on the drawing tools' private document copy (`openCommandsPreview`, one per revision) with the commit's writer (`writeLogicalObjectGroupMatrix`, matrix and clip), renders the rectangle around the object before and after like a tile into the text editor's overlays (own sub-layer `.oo-pdf-transform-rest-preview`, hidden by opacity between rests) and writes the old matrices back; no preflight, it would parse the page again. While that picture stands the object's quick preview hides (`data-transform-rest-preview="shown"`, a text line's cover too). The next move hides the picture; a release where the pointer rested holds it until the page painted the commit (`holdUntilCommitPainted`). A text box made with Insert › Text, once bound to the page's content, is resized the same way (XC-9: `AnnotationObject` `restPreviewRef`, `createTransformPreview` option `created`: the `text-block.replace` of `commitLiveAnnotation` with `prepareOnly`, drawn by the text editor's frame route). Not drawn: Form children, a text frame's reflow (resize of a frame keeps its reflow preview), an object whose earlier step is still being committed (`stale-matrix`). Oracle `pdf-transform-preview.spec.ts` (rest = committed 0 px, no switch at release, rest → picture; a created text box narrowed). |
| Commit hand-off (PDF-F6) | `ReleaseHandoff.untilPainted` (`pdf-editor/interaction/release-handoff.js`), `holdUntilCommitPainted`, `useCommitPaintHandoff`, `pageSurfaceRuntime` (`rendering/commit-paint-handoff.js`); users: `TextItem` (`commitHandoff`, `pdfiumHold`, `domCommitHandoff`, `lookHandoff`), the line-end drag of `NativePdfObject`; test oracle `test/e2e/commit-handoff-sampler.ts` | An optimistic picture shown after a commit (the editor's last PDFium picture, the DOM draft of the fallback editor, a line end's draft) stays until the page has painted the commit's revision (all visible tiles of it, or the page canvas without tiles), not until the model has the commit: in between the page shows the old revision's tiles, which was the jump back. `commitTextEdit` returns the native commit's promise for this; `false` or an error ends the hold at once, Undo/Redo, unmount, a render error or 30 s end it too. The PDFium overlays are children of the `pdfiumHold` layer, so the hold text is set in the render that closes the editor. Drag releases keep their own hold through `AtomicGenerationController`. The oracle compares every screencast frame with the first and last frame of the same stream (`pdf-commit-handoff.spec.ts`, CPU throttled ×4). Style changes (w11-style): a draft that only changes how a committed line looks (`textLookOf`/`textLooksDiffer`: family, weight, style, size, colour, U/S per run; same text and place) draws nothing in the DOM (`styleDraft`); when its commit answers (`fernwork:pdf-committed`, dispatched in the runtime's `onCommit`) or the look lands (also Undo/Redo), the worker draws the rectangle around the old and the new box from the committed page into overlays (`showCommitted`, worker `renderCommittedTextPicture`, op `committed` of `textEditPreview`), held by `lookHandoff` until the revision painted, two frames more. Exception: a face chosen in the font list keeps its DOM draft (the list's hover preview is DOM). Oracle `pdf-style-handoff.spec.ts` (every frame old or new, nothing between). Browser pictures after letting go or closing (PDF-A15 step 1, w12-hold): `PdfCommittedPictureLayer` (shell, one per page, reached through `showCommittedPicture(pageId, answer, boxes, { hide, onShown })`) draws the committed page over the DOM editor's draft (`TextItem.finishEdit`: frames, multi-line, rich, turned and Form-local lines) and over a drawn shape or mark once its commit answers (`AnnotationObject`: its Stable ID among the commit's effects, else when the model has it; before, the shape went with the model and the old tiles showed for a few frames); `ownCommitAnswer` takes the commit's revision and written objects from `fernwork:pdf-committed`, which the kernel's `onNativeCommit` sends as soon as the worker answered, before the journal is persisted. The worker op `committed` adds the bounds of `stableIds` (the commit's effects) and hides Text/FreeText/Popup like the editor's tiles; the main thread draws its pixels (no OffscreenCanvas: a worker-drawn one reaches the screen only when the worker is free again, and after a commit it inspects the page) and drops the browser's picture in the same task (`is-committed-picture-shown`), not in React's next render. Oracle `pdf-hold-handoff.spec.ts`. Checkpoint results carry `timing` (save, hash, bindings, retain, sidecar). |
| Tabs in editable text | `expandTabsForPdfText`, `shapeComplexText` | Expand U+0009 to the next four-column stop before shaping and remap rich-style UTF-16 ranges; PDF text operators never receive a raw tab. |
| Logical native text groups | `bindSessionSemanticText`, `logicalTextGroupFromDescriptors`, `refreshLogicalTextGroupBinding`, `temporarilyHideRequestedPageContent`, `reorderTopLevelSessionObject`, `duplicateBoundTextGroup`, `writeLogicalObjectGroupMatrix` (worker); `bindSemanticTextTarget`, `native-text-opacity.js`, `layerOrderClass`, `commitNativeLayerReorder` (shell/model) | A visual line may bind to many top-level native text objects. Selection and every mutation can establish this binding on demand with the read-only `bindSemanticText` request; it changes neither revision nor history, and failures remain explicit/disabled. Never mutate only `binding.locator`: use the ordered `logicalTextGroup.members`. Opacity uses the maximum member fill alpha as the reference and carries exact per-member fill/stroke channels in both directions. Hide, transform, delete, reorder and same-page duplicate preserve group membership and relative paint order. Only an exact stable binding unlocks layer actions. `locateBoundLogicalTextGroupForEdit` passes one `scanCache` to `locatePageObjectForEdit` for all members: the pinned text check computes descriptors without a text page and therefore misses, and a per-member page rescan made a 57-member line on a 1,066-object page cost 3 s twice per transaction. |

`pdf-editor/interaction/text-drag-preview-status.js` derives TextItem's visible
and accessible status from the actual composition outcome. Pending preparation
and prepared native destination ink are quiet; determined fallback states keep
their reason. `publishTextDragPreview` publishes value changes, and the guarded
composition notifier covers asynchronous preparation and crop re-entry. Clearing
an already published outline when native ink becomes visible is synchronous;
ordinary pointer moves do not force React renders. The status browser spec samples
drag, held-release, fallback and cancellation frames.
`drag-composition-identity.js` resolves page/source identity for both move-shaped
TextItem gestures and edit-shaped owners. `cold-text-destination-mask.js` exports
`createHeldTextDestinationGuard`: each cross-page native text hold owns a
viewport-mounted destination-scoped ink rule and a token in the shared status node, removed by its
overlay destroy callback. This also covers warm compositions and survives source
TextItem unmount/reparenting without moving the source B/U raster owner. Active text status takes precedence over the shared held status. `release-pending-owner.js` tracks the exact image/native releasing drag, so a successor tap or cancel cannot clear a predecessor hold or leave its draft stuck.

Move gestures use `pdf-editor/interaction/drag-page-geometry.js` and the shell's
viewport-reprojection bindings to preserve the actual page-space pointer anchor.
Scroll, wheel, resize and viewport transforms invalidate cached geometry; one
animation-frame callback reprojects an already armed drag. Release reads the
current geometry once. `logicalDragDimension` keeps the 8 CSS-pixel selection
hitbox out of native placement and selection-prewarm geometry.

`prewarm-capacity-retry.js` records a refused selection identity and permits one
retry after an actual capacity-release event. A canceled render keeps its byte
reservation until its original promise settles. The shell defers retry while a
pointer gesture is active; both cancellation and normal release remove that
pointer and publish the idle event. Admitting an unrelated source cannot clear
another selection's refusal. `native-move-baseline.js` selects the confirmed
execution-time geometry for direct MOVE translations; the image/object guard
rejects a baseline inconsistent with fresh native bounds. Coalesced transforms,
resize, rotation and inverse matrices keep their existing paths.

`annotationPaintOwner` controls actual rendering: comments, imported FreeText,
signatures, and unbound created text retain DOM paint; a verified page-content
binding or a committed non-text shape uses canvas paint. The separate
`annotationDraftPaintOwner` conservatively excludes committed unbound created
text from positional drafts without hiding its actual glyphs. Signatures remain
FreeText annotations and cannot acquire a page-content binding. Multi-selection positional drafts
move the former's real DOM and the selection frame without adding a second CSS
translation when React publishes optimistic state. Canvas members retain the
existing outline behavior; moving their hitboxes is not proof of moving ink.

`created-native-paint-handoff.js` keeps created-text DOM paint until the page's
shown revision includes its verified native binding. The per-binding latch is
separate from interaction ownership; it resets with the runtime/page and is
pruned after committed binding changes. The shown-revision observer updates
paint ownership before the browser's next paint.

### Rich text and character decoration

- `pdf-editor/interaction/bundled-font-catalogue.json` is the generated source of truth for the lazy bundled-font
  catalogue: family/category, faces, licence, hashes, embedding flags, aliases and verified `fits`/visual `like`
  rules. `scripts/import-pdf-font-library.py` regenerates its 50 families and 185 full static faces from pinned
  sources; it instances variable fonts without subsetting and gives them stable four-face name records.
  `bundled-font-library.js` owns name normalization and the tiered `resolveLibraryFontSubstitution` decision
  (same family, metric-compatible, visual equivalent); only then does the caller fall through to
  `standard-font-fallback.js`. `bundled-font-programs.js` derives registered program hashes from the catalogue.
  Keep all automatic substitute callers on that resolver so typing, missing-glyph recovery and legacy U/S conversion
  cannot disagree. `font-selector-options.js` is the one option/group builder used by both whole-text and rich-text
  selectors; it groups document faces, Base14 faces, verified Office fits and the alphabetical library.
  Build-time licence output is assembled by `packages/pdf-editor/build.mjs`; integrity/width coverage is in
  `font-library-integrity.test.mjs`, and export/tier coverage is in `pdf-font-library-selection.spec.ts`.

- `pdf-editor/model/rich-text-document.js` owns the canonical v1 document, font resources, run splitting/merging,
  selection formatting and caret typing style. `decoration: { underline, strike }` is a required canonical character
  style field; `richTextDocumentInputMatchesCanonical` is the narrow compatibility gate for older v1 metadata that
  omitted it.
- `pdf-editor/interaction/rich-text-inspector-state.js` derives uniform/mixed toolbar state.
  `rich-text-inspector-editor.jsx` owns local draft history, selection preservation, B/I/U/S controls (a `ToggleGroup` in
  the panel, the old compact markup in the mini toolbar) and keyboard shortcuts. `pdf-editor/interaction/inspector-controls.jsx` owns `PropSection` (the `PanelSection` block plus the remembered open state;
  specs find a section by its `data-section-key`) and the
  generic portal-backed combobox/listbox used by Font and the remaining Properties choices; do not reintroduce native
  selects or standalone font-upload rows inside the inspector. Section keys persist in
  `fernwork.pdf.properties.sections.v1` and default open (PDF-A18, Variant A "Inspector": dense rows, the tag inside the field,
  `geometry-properties.jsx` `GeometrySection`/`GeometryNumber` on the `Input` block, `page-properties.jsx` for the page when nothing is
  selected and the loading skeleton, a locked object shows the Locked chip with Unlock outside its disabled fieldset). The picker clamps/flips on desktop, becomes a phone bottom
  sheet, implements listbox keyboard/focus semantics, and lazily loads visible library previews. Its Font selector
  uses the shared four-group catalogue; `onRequestFontFamily` lazily registers every
  shipped face before applying an unregistered library family, so the family change is still one rich-text commit
  and later B/I selects exact programs. Equivalent parent renders caused by registration do not invalidate the
  pending family request, and the focused native select stays enabled while it loads. Without an active textarea
  range/caret, Font and B/I/U/S target the complete canonical document and commit immediately as one document Undo;
  an active range or caret retains range/typing-style behavior. Ctrl/Cmd+A is captured synchronously and stored before
  a toolbar rerender can collapse the browser selection. Underline and strike use `applyPatch`; unlike
  bold/italic they never select another font face. Its
  Created native Text annotations use the editor's top-level Content/Appearance sections and the same picker rather
  than nesting an editor inside another Appearance card. `createdTextRichDocumentForCommit` projects compatible
  external property patches into canonical rich metadata where the legacy route still requires it.
- `pdf-editor/text/text-decoration.js` reads optional `post`/`head` underline metrics from an SFNT/TTC and projects
  positioned runs to filled rectangles. Missing or invalid optional metrics use stable em fallbacks. The complex
  writer receives decoration on shaped runs through `pdf-editor/text/complex-text.js`; the Base14 writer projects
  it from its exact glyph positions.
- `createTextDecorationPath`, `verifyTextDecorationChildren`, `complexFrameBlockMetadata` and
  `prepareBase14RichFrame`/`createBase14RichTextForm` in the worker keep the rectangles inside the same Form XObject
  as the glyphs. Every rectangle is an `Artifact` with a `FWTextDecorationV1` mark; strict cold-open verification
  checks its kind, geometry, colour, opacity and draw mode before restoring editable metadata.
- `canonicalBase14RichFrameMetadata`, complex-frame block metadata, and
  `richTextDocumentForVerifiedFrame` preserve the decoration state across export/reopen. In the shell,
  `richTextDecorationPreview` supplies CSS editing feedback. Legacy Underline/Strikethrough first use
  `exactLegacyTextRichSeed` when the native line has an exact reusable embedded resource or its current face resolves
  to one of the twelve Base14 resources. `base14RichResourceForTextLike` covers both untouched standard text and an
  explicit Helvetica/Times/Courier Font selection; `bundledLibraryStyleFace` resolves real sibling programs for B/I.
  Before that seed is built, the Inspector overlays the exact live PDFium descriptor's size, fill colour and opacity;
  PDF.js fallback paint and a pre-font-change ink box must not become the new frame's appearance. Single-line legacy
  promotion sets `richTextAutoWidth`; both the Base14 and embedded complex writers measure the current face advance,
  persist `block.autoWidth`, and repeat the expansion after later face changes while keeping explicit/multiline frame widths.
  Explicit width/corner resize clears auto-width. `verifiedRichFrameBase14Evidence` supplies the owned child matrix as
  the first-glyph baseline anchor only while an auto-width line is restyled; ordinary frame resize/Undo uses persisted
  frame geometry exactly. The embedded complex writer also makes a source run without a width (Bold from the mini
  toolbar) a one-line auto-width frame.
- Horizontal scaling (`Tz`) of a shaped frame is `block.horizontalScale` (a factor; absent = 1):
  `complexFrameSourceHorizontalScale` takes it from the frame, a standard frame's `localGlyphMatrix` or the source
  run's text matrix (PDFium folds `Tz` into it); `shapeComplexFramePayload` scales every shaped line
  (`horizontallyScaledShaping`) for writer, layout and the cold verifier alike, glyph objects carry `a = scale`, and
  `block.width` stays the width on the page. `Ts` survives the baseline anchor; `Tc`/`Tw` are not carried yet (Inbox).
  The worker's `verifiedCanonicalBase14TextObjectEvidence` admits a standard-font target on a multi-text-object page
  only after its live Base14 identity, canonical PDFium widths and exact zero-residual character origins agree; custom
  Widths and positioned runs fail closed. `bindSemanticTextTarget` sends a fresh, eligible canvas selection through
  `bindSessionSemanticTextWithCapabilities`, which proves just that exact carrier. Its descriptor is cached only as an
  epoch/revision-bound Inspector capability; it never replaces the canonical page inspection or ordinary edit target.
  Layers-origin selections, existing edits, logical multi-object lines and sub-4pt text retain the legacy route.
  Mutation preflight repeats the proof. The font proofs (`probeImportedStandardTextFrameFont`) and the frame writer
  (`createStandardTextBlockForm`) take the source font from one kept import per font (`acquireFontProofFont`, keyed
  by `fontProofSignature`, owned by the live session, also for a preview's view; per-character verdicts kept with
  it) instead of importing and parsing the whole page each time. For other legacy fonts,
  `legacyTextLibrarySubstitution` chooses the same tiered library face (same family, metric fit, visual equivalent) and requested/inferred
  weight and style as an ordinary text edit. It backs B/I as well as U/S only when no exact Base14 or registered-library
  sibling exists. Before applying the visible substitute, `registerBundledLibrarySiblingFaces` registers its other
  three shipped faces without history; the resulting rich editor can plan B/I immediately. `uploadTextFont`
  materialises the selected replacement face and decoration in one native history transaction, persists auto-width
  for the promoted legacy line, and owns the shared substitution notice. Read-only, nested-Form, busy, locked, or fonts which the
  ordinary edit path cannot convert remain disabled with a specific reason.
- Regression coverage is in `sites/fernwork/test/unit/pdf-editor/{rich-text-document,rich-text-inspector-state,text-decoration}.test.mjs`
  and `sites/fernwork/test/e2e/pdf-text-decoration.spec.ts`. `sites/fernwork/test/helpers/inspect-target-font-provenance.mjs` reports marked
  decoration paths and their page-space quads for geometry assertions.

Inspector sliders share `beginPropertyGesture`, `queuePropertyGestureCommit` and `finishPropertyGesture`. Pointer
gestures end on release. Keyboard steps end on blur, after `PROPERTY_GESTURE_IDLE_MS` without a step, or at a
boundary reachable without blur: `flushPropertyGestures` runs in `waitForLiveRuntimeCommits` (Save) and
`runDocHistoryAction` (Undo). A timer that fires late means the main thread stalled, so it re-arms instead of ending
the gesture. The acknowledgement in `commitLiveSourceEdit` must not replace a newer draft: a draft has no commit
generation yet, so `runtime.uiDraftTargets` is checked next to `isLatestLiveEditCommit`. A text block's opacity lives
in its character colour; the object's graphics state reads 1, so the commit keeps the requested value.
`sites/fernwork/test/unit/pdf-editor/page-edge-engine-interplay.test.mjs` pins objects past the page through writer, snapshot, helper
tile and sprite against the real WASM.

`dependent-drag-policy.js` captures whether a pointer gesture began while PDF
work was still unconfirmed. The rejection funnel sends
`oo-pdf-cancel-dependent-drag` with the exact runtime identity; seven object drag
owners reuse their cancellation cleanup. A cancelled successor never enqueues
its stale projection, and the selection remains available for another drag.
The pending-work predicate is document-wide and conservatively cancels such a
gesture even when the rejected pending edit concerned another object.
Draft rollback captures the initial page zoom and logical rectangle. It restores
only the properties that the draft mode changed, projected at the live page zoom;
the minimum 8 CSS-pixel hitbox never substitutes for the logical size. Rejected
predecessor lineage carries that geometry and, when needed, the responsibility
for restoring a rectangle after a newer draft released ownership first.

### Text markup follows its text

- `pdf-editor/text/line-companions.js` is what goes along with a line whose text changes, for every kind (drawn underline,
  strike and marker, link, wavy underline, push button, foreign mark): `lineChange` from the positioned run and its new
  layout, `followingPaths` and `followingArea` say what belongs to the line and where it goes. In doubt a path stays.
  The worker plans with it (`planLineCompanions`; request `lineCompanions`), the inline preview shows the plan only while
  it draws (`withLineCompanionsShown`; marks PDFium draws anew come from `openMarksPage`), the commit sends it as commands
  (`model/line-companion-commands.js`). Lines inside a Form: `moveFormLineCompanions`, in the text command itself.
- `pdf-editor/model/text-markup-binding.js` is the pure geometry: which marked lines (quads) of a Highlight /
  Underline / StrikeOut lie on a text run (`textMarkupBoundToBox`, split at the run's edges), how they follow a run
  (`planTextMarkupFollowRuns`: move, scale, reflow, rotate, retype, delete; carried to another page as new
  annotations), and the reading-selection operations (`textMarkupSelectionState`, `removeLinesFromMarkup`,
  `unmarkedLinePieces`, `addPiecesToMarkup`). Binding is derived from geometry every time, never stored. Only marks
  with `quads` (made over text, or imported with QuadPoints) take part; a free box highlight stays a shape.
- Shell glue sits before `deletionTargetKind`: `textMarkupRunForEdit` (run + mode for a gesture; a first edit uses the
  run's source rectangle), `textMarkupFollowPlan`, `withTextMarkupPlan` (UI + Layers), `textMarkupTransitionChanges`
  (marks that differ between a UI transition's before/after), `textMarkupChangeCommands` (ANNOTATION_SET update /
  insert via `commitLiveAnnotation(..., { prepareOnly: true })`, delete via `nativeAnnotationDeletionPayloads`),
  `commitLiveTextMarkupTransition`, `rememberCommittedTextMarkup`, `withTextMarkupMoveOperations`.
- Coupling: `updateTextEdit` and `queueCoalescedSourceTransform` add the bound marks to the rollback targets and to
  the projected doc (coalesced steps always plan from `pending.uiBaseline`); `commitLiveSourceEdit` appends the mark
  commands derived from `options.uiTransition` and then uses a document-snapshot inverse. Multi-selection moves add
  the marks as annotation operations (`moveSelectionItemsAtomically`), deletion adds them as targets / updates
  (`deleteSelection`, `commitLiveDeletion` `annotationUpdates`), the reading menu commits through `changeTextMarkup`.
- `quad.points` (four corners, relative) appears once a mark is rotated with its text; `textMarkupQuadCorners` /
  `textMarkupQuadLine` paint it and `semanticPdfAnnotationGeometry` writes it as QuadPoints.
- Worker: PDFium cannot remove attachment points. `applySessionAnnotation` collapses surplus quads to an empty quad
  (all four points equal) instead of refusing; `readAnnotationQuadPoints` skips empty quads.
- `AnnotationObject` `textBound` (`.is-text-bound`): a mark over shown text handles lets presses through to the text.
- Coverage: `sites/fernwork/test/unit/pdf-editor/text-markup-binding.test.mjs`, `sites/fernwork/test/e2e/pdf-text-markup-follows-text.spec.ts`.

## Page structure (shell + worker)

- `enqueuePageStructureChange` serializes page operations and first waits for the document's editing session
  (`waitForDocumentSession`: progress in the load overlay, `PDF_SESSION_WAIT_MS`), because the runtime is published
  only once the engine holds the file. `appendFiles` runs one request at a time (`appendTailRef`), so a later append
  neither overtakes nor cancels an earlier one. `executeNativePageTopology` projects the page list
  optimistically but reserves the native queue before exposing it; a retained snapshot is the exact Undo inverse.
- `applyPageTopologyTransaction` routes `page.move`, `page.delete` and same-document `page.duplicate` through
  `EPDFPageOps_Analyze` / immediate diagnostic read / revision recheck / `EPDFPageOps_Apply`. On success it
  re-enumerates `EPDFDoc_GetPageObjectNumberByIndex`, verifies the stable page-ID permutation and invalidates every
  subordinate PDFium handle and descriptor cache. Surviving page IDs, logical stable bindings and content epochs
  remain stable; the next inspection fingerprint-rebinds those identities to fresh handles and `pageOrderEpoch`
  advances. `refreshSessionBindings` first tries a carried binding (epoch `-1`) at its page-local locator: content is
  unchanged, so the search over every candidate of a kind (quadratic; minutes on a 43,000-object plan) is the
  exception.
- `refreshNativeTopologyDocumentSource` checkpoints the committed native document and rebuilds the PDF.js source,
  page indices, form widgets and outline model without changing `nativeSessionSourceId`. History snapshot restores
  use the same refresh path. Do not reuse a page/object/text/annotation handle across Apply or snapshot restore.
- History replay (`PdfSemanticKernel.undo`/`redo` and journal recovery) sends `rebindStaleTargets` (plus the original
  commit's `targetPageIds`) with its transaction; `rebindStaleTransactionTargets` (worker) then inspects the pages of
  targets whose binding is stale (epoch `-1` after a page change, or a changed index), missing (a snapshot step
  restored the bindings of the state before it) or, for an insert, of a page with no live sentinel for the
  transparency probe. Forward edits never do this; the shell re-inspects and rebuilds (`refreshableBindingError`).
  New Stable IDs are seeded from the page ID and the page-local object locator, never the page's current index.
- A refused or rolled-back page change (`knownOutcomePageTopologyError`) is a `transaction-rejected` /
  `unsupported-operation`, not a `pdfium-failure` (which clients treat as a tainted session); a rollback keeps the
  pre-change page epochs. A page tree listing one page twice refuses page changes.
- After `page.import` the session continues on a document reopened from the committed bytes
  (`reloadSessionDocumentAfterImport`): duplicating an imported page in place corrupted the WASM heap (corpus F2).
- Cross-document `page.import` remains on `FPDF_ImportPagesByIndex` and the compatibility materialization path.
  `executeNativePageTopology` must keep the structure/form fidelity gate for import only; never silently import a
  tagged or AcroForm document through that path. `page.new` also retains its direct PDFium implementation.
- `usePdfiumSessionRuntime` deliberately keys a native-topology document by its stable live source identity. After a
  retiring writer finishes, recovery must compare and refresh with that same identity shape; comparing it to the old
  page-topology identity silently reopens a stale React document.

## Opening, protection and document rewrites (shell)

- Opening speed (PDF-P3, report): the page compiles PDFium once
  (`compilePdfiumModule`, `WebAssembly.compileStreaming`) and `shareCompiledPdfiumModule` posts the module to every
  PDFium worker (engine transports and the stateless helper), which only instantiates it (`instantiateSharedPdfium`
  in the worker; null or 15 s without word: it compiles its own). `mount` starts one spare edit worker
  (`prewarmPdfEngineWorkers` → `prewarmPdfEngineTransports(1)`); a session takes it with `takePdfEngineTransport`,
  render workers start with the document. Diagnostics: `__fernworkPdfiumFromSharedModule` in a worker. A document read by `loadPdfFromBytes` is in
  `unjournaledPdfDocumentIds` until its first session starts: that session skips the journal read and opens the engine
  while the writer lease is taken; `PdfSemanticKernel.recover({ record })` reuses the record the session read. A fresh
  document is ready once its session is open (no forced re-inspection, the first page's inspection runs in the
  background); `deferPressUntilInspected`/`waitForPageObjects` in `PdfPageContent` hold a Select press or Ctrl+A on a
  page whose objects and text rows are not there yet and hand it over afterwards. Phases are User Timing marks
  `pdf-open:*` (`markPdfOpen`); the budget is in `pdf-time-budgets.spec.ts` (`timeOpen`).
- `loadPdfFile` is the one open path (Open, append, the corpus harness). With a password it unlocks through qpdf
  (`toolkit.unlock`); without one, `pdfBytesMayBeEncrypted` (a byte scan for `/Encrypt`, `pdf-permissions.js`) and
  `decryptPdfWithoutPassword` (one `getInfo` and one `unlock` pass) decrypt owner-password ("permissions only") files.
  The document, the PDFium session and every later pdf-lib step then see decrypted bytes; `doc.protectionRemoved`
  (`{ kind: 'permissions' | 'password', permissions }`) drives the calm `is-info` session notice
  (`pdfProtectionRemovedNotice`) and the Security panel hint. Save writes the unprotected copy.
- `decryptedPdfBytesForRewrite` guards the pdf-lib rewrites (`postprocessPdfiumExportBytes`, `pdfBytesWithBookmarks`,
  `repairGeneratedFreeTextAppearances`) against encrypted bytes from elsewhere: owner-only bytes are decrypted, bytes
  that need a password are refused instead of receiving plain strings.
- PDF.js and PDFium must read text alike: the editor matches PDF.js's text rows against PDFium's text objects and
  encodes typed letters through PDFium's font. Where we change one engine's reading, the other gets the same rule:
  `packages/pdf-editor/scripts/pdfjs-worker-patches.mjs` patches PDF.js's minified worker at build time (exact
  anchors, the build fails on another pdfjs-dist version) and names its PDFium twin, e.g.
  `truetype-windows-code-page.patch` (PDF-F43: Ghostscript/PDF24 symbolic TrueType subsets read as WinAnsi, not Mac
  Roman). Fixture: `test/fixtures/generate-symbolic-truetype-fixture.py`.
- When PDF.js refuses a file (`isDamagedPdfStructureError`), `damagedPdfRecoveries` yields a qpdf rewrite, then a page
  tree rebuilt by `salvagePdfPageObjects` (which also turns a page stored as a stream back into a dictionary); the
  first one PDF.js opens wins. `pdfDamageRecoveryWasRepair` picks the quiet "This PDF was repaired" notice for a
  lossless rewrite, the "damaged" warning for a salvage. A page tree that lists one page object twice
  (`loadPdfPageDescriptors` → `sharedPageObjects`) is rebuilt with `qpdf --pages .` so each page has its own object.
- Metadata: `readPdfLibMetadata` reads fields one by one (a malformed date does not blank the others);
  `applyMetadata(pdf, metadata, original)` writes only edited fields when `original` is given (exports of an existing
  document), every field without it (a newly created document).

## UI building blocks (`pdf-editor/ui/`)

Every button, field, bar, popover, dialog and progress banner of the editor comes from here (AGENTS.md "PDF editor
UI"). Import from `pdf-editor/ui/index.js`.

| Piece | Where |
| --- | --- |
| Buttons | `ui/button.jsx`: `Button` (primary, secondary, quiet, danger; sm/md/lg; `busy`), `IconButton` (`label` required), `ToggleButton` (second click switches off; `sticky="<reason>"` opts out), `SplitButton` (main action + `Menu`) |
| Fields | `ui/fields.jsx`: `Field` (label top/start/hidden, error line), `Checkbox`, `Switch`, `NumberField` (decimal comma and point, unit, range, Enter/blur commit, Escape reverts, arrows step), `Select` (native list, own look), `Segmented`, `ColorWell` |
| Toggles vs settings | An icon switch in a group (B I U S, alignment, lock, hide) is a `ToggleButton` or `ToggleGroup` (`aria-pressed`); a labelled yes/no setting is a `Checkbox` or `Switch`. Where a spec reads a style toggle as a checkbox (`setting`) that stays accepted (PDF-A18 review). |
| Panels | `ui/panel.jsx`: `PanelSection` (title, actions, collapsible, `flush` in popovers), `ObjectHeader`, `Note` (wrapping hint/warning in panels), `ValueRow`, `FieldRow`, `Skeleton`; `PanelSection` also has `summary` (a value line while folded); `ui/fields.jsx` also `ToggleGroup` (several on at once; options may be `mixed`, carry their own `title`, or be a `setting` = checkbox for assistive technology), `Slider` (`valueScale`) and, for values a caller reads itself, `Input` (frame with `prefix`/`unit`/error line) and `TextArea`; `NumberField` has `prefix` (X, Y, W, H, °), `onSubmit`, `onDraft` |
| Bars | `ui/tool-options-bar.jsx`: `ToolOptionsBar` (groups with dividers, Close always, optional Confirm, Escape closes), `ToolOptionsGroup`, `ToolOptionsStatus` (state chip instead of loose text; `step` number, `onDismiss` ✕, `open` for a chip that opens a popover); `Button` has `open` too (calm fill) |
| Layers | `ui/popover.jsx`: `PopoverPanel` (head with Close, body, foot with actions; a flat bottom sheet up to 600 px), `AnchoredPopover` (element, point or function anchor; `sheet`; follows it every frame; `placePopover` in `ui/placement.js` keeps it in the window and out of `.oo-pdf-island, [data-ui-avoid]`), `Menu`, `MenuList`, `PopoverSurface`; `ui/dialog.jsx`: `Dialog` (native modal `<dialog>`, top layer), `DialogSurface` |
| Notices on the document | `ui/session-notice.jsx`: `SessionNotice` (title, one sentence, action; `row` puts the action beside the text), `editedElsewhereText` |
| Jobs | `ui/progress-banner.jsx`: `ProgressBanner` (Cancel always; cancels with reason `unmount` when its owner goes away before `done`), `useOwnedAbortController` |
| Contracts | `ui/contracts.js`: `reportContract` (console.error + `globalThis.__pdfUiContractViolations`), toggle, cancel-once, decimal parsing; unit tests `test/unit/pdf-editor/ui-building-blocks.test.mjs` |
| Look | `ui/ui.css` (appended to `oo-pdf-tools.css` by `build.mjs`): `--pdf-ui-*` sizes (controls 32 px in panels and dialogs, 36 px in bars and banners next to the islands with the island inset of 5 px, 44 px on `pointer: coarse`; spacing 4/8/12/16/24; radii 4/8/12) on the `--pdf-*` colours. Decimal separator: `UiLocale` (`ui/locale.jsx`), one setting for the editor, a point until there is a translation. Base rules use `!important` against the old container rules; states change private `--_*` properties. A skin (berg:work) changes tokens only |
| Selection chrome | `ui/stack-switcher.jsx`: `StackSwitcher` (↑ name n / m ↓, list with paint position and first hit, no wrap), `StackList`; `ui/pointer-chip.jsx`: `PointerChip` (HUD at the pointer, stays in the window); `ui/context-card.jsx`: `ContextCard` (phone card with detents peek/half/full, drill-in row, keyboard dock); gallery `ui/gallery/selection.gallery.jsx` |
| Gallery | `ui/gallery/`: `registry.js` (`defineGalleryEntry`), `blocks.gallery.jsx`, `surfaces.gallery.jsx` (real bars, panels, dialogs with sample data; today the Guides & rulers panel), `gallery.jsx` (page and `?playground`). Host page `sites/fernwork/test/ui-gallery/index.html`; spec `test/e2e/pdf-ui-gallery.spec.ts` with baselines in `pdf-ui-gallery.spec.ts-snapshots/`; look yourself: `node sites/fernwork/scripts/build-ui-gallery.mjs`, then `/test/ui-gallery/?theme=light` on `serve.py` |
| Lock | `scripts/check-ui-controls.mjs` (`npm run check:ui`, verify, pre-push) with `packages/pdf-editor/ui-legacy-controls.json` (may only shrink: `--shrink`; `--report` lists every finding); tests `test/unit/pdf-editor/ui-controls-lock.test.mjs` |

The gallery shows each surface with fixed data; the UI inventory of the e2e suite (`test/e2e/support/ui-surfaces*`,
PDF-T8) opens the same surfaces in the running editor. When a surface moves onto the blocks, give it a gallery entry
under the same name as its inventory entry, so the baseline image and the live check point at one surface.

## Page tools, measuring, comments, OCR, archive (shell + modules)

| Area | Where |
| --- | --- |
| Pages panel | `interaction/page-selection.js` (selection, block moves), `interaction/thumb-touch-drag.js`, `model/page-tools.js` (crop, resize, split, insert position), `interaction/page-box-preview.jsx`, `commitPageBoxes` (shell) |
| Measuring | `model/pdf-measure.js`, `engine/measure-annotations.js` (appearance, pdf-lib reader at open), `interaction/measure-layer.jsx`, `doc.pageMarkup`, `measureStore`. Writes are native (PDF-C1): `engine/native-annotation-writes.js` builds `annotation.set` payloads (direct entries as PDF syntax via `engine/pdf-syntax.js`, own appearance as a one-page fragment), `commitNativeAnnotationChange` (shell) runs one transaction with its inverse (insert ↔ detach/reattach the same object, edit ↔ previous payload, move ↔ opposite move); the measure layer shows the change at once (`showOptimisticPageMarkup`) and keeps its pending drawing until the page tiles show the revision (`whenPagePainted`). Set scale writes `/VP` with `page.set-entry` (`engine/native-page-markup.js` `pageScaleEntry`; the viewport that wins at `pageScalePoint`, a CAD file's own one), its Undo the `/VP` read just before; Calibrate keeps `doc.measureCalibrations[pageId]` (`calibrationFromMeasurement`, `calibratedScale`), editor-only, saved with the workspace, never in the PDF. Writes address pages through `withCommittedPageIndexes` (the worker's page order) |
| Comment tools | `interaction/comment-tools.jsx`, `engine/markup-annotations.js` (appearances, pdf-lib reader), `engine/comment-index.js` (pdf-lib reader), `engine/native-page-markup.js` (`commentsFromNative`, `pageMarkupDataFromNative`: the same lists from the worker's `readAnnotations`), `engine/xfdf.js` (export; `xfdfAnnotationWrites` for import), `interaction/comment-list.jsx`. Callouts are FreeText with `/IT /FreeTextCallout /CL /RD` drawn by PDFium's generator (line and frame in `/DA`, text in `/TextColor`), so their text stays editable |
| Native annotation writes (worker) | `applySessionAnnotation` (`entries`, `appearance`/`resourceHash`, `inReplyTo`, `translate`, `removeObjectNumbers`, `reattach`), `readSessionAnnotations`, `applySessionPageEntry`; patch `pdfium/patches/annotation-dictionary-entries.patch` (`EPDFAnnot_/EPDFPage_Set/GetEntrySyntax`, `EPDFPage_InsertAnnotObject`, `EPDFPage_LoadForAnnotations`). Annotation-only transactions load the page unparsed (`annotationNeedsNoPageContent`), keep descriptors and the render page cache (`annotationOnlyCommits` in `renderPageCacheStamp`) and report `dirtyBounds`, so only tiles under the annotation repaint (`committedDirtyTileRegions`); their Undo/Redo re-inspects nothing |
| Watermark, page numbers | `model/page-stamps.js` (`stampPdfPages`: appended stream; watermark `angle`/`scale`), `watermarkStampFor` (shell: the stamp for a panel input), `interaction/stamp-preview.jsx` (the panel preview draws the writer's own one-page PDF with PDF.js over the page) |
| Optimize, PDF to images | `compressEditedPdf` (shell), `interaction/compress-estimate.js` (expected size; one cache with the export, keyed by document state and session revision), `interaction/page-image-export.jsx` (`exportPageImages` in the shell renders with a PDFium of its own, `drawPdfiumRasterFallbackPage`) |
| Landing deep links | `interaction/landing-intents.js`: `#merge` merges the files handed over next (`mergeForLanding` before `openFiles`), `#redact` starts with the Redact tool; `#to-jpg`/`#to-png` open Export images |
| OCR | `ocr/ocr-languages.js` (more languages from jsDelivr, pinned by size and SHA-256), `ocr/deskew.js`, `runOcr({ region })` |
| PDF/A | `persistence/pdfa.js` (`convertPdfBytesToPdfA`), `savePdfAsPdfA` |
| Text | `model/paragraph-merge.js` (Edit as paragraph), `model/underline-companion.js`, `model/text-controls.js` (values the controls offer) |
| Pointer | `interaction/alt-distances.js`, `interaction/image-drop-replace.js`, `interaction/two-finger-transform.js`, `interaction/shared-fields.jsx`, `move-snap-runtime.js` (`freeMoveKey`: Ctrl/⌘; equal spacing) |

## Tests and measurement

- Specs: `sites/fernwork/test/e2e/*.spec.ts`; helpers in `sites/fernwork/test/e2e/util.ts`: `openPdfTools`, `uploadPdf`, `switchTab`,
  `clickAndDownload`, `activateSelectTool(page, filter)` (the Select tool is the "Edit PDF" split button: its main
  part turns editing on with every object type, the chevron opens "Editable objects"), `selectPdfTool`,
  `selectAllObjects`, `openPagesPanel`, `selectDrawerTool` (Pages, or a tool from the top bar's "Document tools" menu),
  `saveWorkspaceFromSettings`.
- Chrome (shell, `islandTopbar` / `islandStatusbar`, CSS `.oo-pdf-island`): from 761 px the top row splits into a left
  island (`documentMenu`, `toolButtons`) and a right island (`saveControl`, `historyButtons`, `printButton`, `toolsMenu`,
  `layersButton`), the bottom row into zoom and page, `pageButtons`, `viewToggles` + `fullscreenButton`. The rows are
  transparent and let the pointer through to the page. Tool menus open downwards (`toolMenuPlacement`), tool options
  sit under the top row. Phones keep the single bars (`canvasToolbar`, `<header className="oo-pdf-topbar">`):
  `toolsMenu`, `documentMenu`, `saveControl`; Undo in the top bar, Redo in "More". A host picks another layout with
  `shell.chrome` / `shell.inspector`; without a host the editor uses `'islands'` and `'manual'`.
- Properties (`manualInspector`) opens only on request (Properties button, *Show properties*); a selection keeps it
  closed. `MiniToolbarHost` shows the selection's formatting at the object; the Inspector renders the same controls into
  it from a hidden copy (`.oo-pdf-inspector.is-headless`), so both commit through one path.
- Help text: `PanelHint` goes through `PanelInfoTargetContext` into the (i) next to the panel title (`InfoTip`); a
  hint with `role` or `visible` stays in the panel. Warnings stay visible.
- Command palette (`CommandPalette`, `paletteCommands`, Ctrl/⌘+Shift+K; Ctrl/⌘+K stays with the site's command bar),
  shortcut overview (`ShortcutsDialog`, ?).
- Pages and Document tools share the left drawer (`drawerPanel === 'document'` is Pages). Save is a split button: the main part (`exportPdf`, label "Save
  PDF") asks for a file the first time (`nativeSaveHandlesRef`, suggested name = document name) and overwrites it
  afterwards; the document then takes the saved file's name. Its menu holds Save as… (`savePdfAs`, forgets the
  handle). "Save PDF workspace" lives in the site settings (`assets/nav.js`), which dispatches
  `oo-save-pdf-workspace`; the shell runs `performWorkspaceExport` (every open PDF in one `.bwpdf`). The close dialog
  offers only Save PDF & close (`saveAndCloseDocument` → `exportPdf`).
- Unit tests: `sites/fernwork/test/unit/**` (`node --test`); the mandatory corpus needs
  `node sites/fernwork/test/fixtures/fetch-mandatory-pdf-corpus.mjs` first. Private fixtures live in gitignored `test/pdfs/`
  (e.g. `sichtlinien.pdf`, the CAD plan used for performance work).
- Before merging to `main`: `npm run verify`, the critical set and `npm run test:affected -w fernwork` (Oracle; see AGENTS.md). The full suite runs every night on Oracle. There is no GitHub CI.
- Measure in-page (rAF loop, `PerformanceObserver` long tasks, worker request logs on tile canvases). A Playwright
  `expect.poll(page.evaluate)` costs 50–90 ms of main-thread time per call on the plan page. CDP
  `Emulation.setCPUThrottlingRate` slows the page, not the PDFium worker at the same factor. Headless runs use
  software compositing, so frame timings are pessimistic.
- Release latency as the user sees it: `test/perf/drag-release-latency/measure.mjs` drags with the real mouse (press,
  300 ms hold, 1 s move), records CDP screencast frames and an in-page state log, and can CPU-profile the PDFium
  worker through the DevTools port (`--profile 1`, build with `FERNWORK_BUNDLE_MINIFY=0` for names). `analyse.py`
  scores source/destination crops against the settled frame. Headless GPU: `--enable-gpu --use-angle=gl-egl`
  reaches the Intel GPU, plus `__EGL_VENDOR_LIBRARY_FILENAMES=…/10_nvidia.json` the NVIDIA one; `--use-angle=vulkan`
  gives no WebGL and `--use-gl=egl`/`--use-angle=gl` stay on SwiftShader. The worker dominates, so GPU and software
  timings were alike. Gate: `sites/fernwork/test/e2e/pdf-drag-release-latency.spec.ts`.

## Pitfalls

- Drag and resize patches work in PDF points (pointer delta divided by the zoom). A limit meant as screen pixels must
  be divided by the zoom: `resizeMinimumLength(zoom)` is the handles' minimum size (8 pt up to 100 %, 8 px above).
  A fixed 8 pt floor was 512 px at 6400 % and made every small object jump at the first touch of a handle (PDF-F55,
  `pdf-transform-history` › resize at every zoom).
- Unit tests slice worker/shell functions out of the source by markers and inject dependencies by name
  (`committed-frame-validation-snapshot`, `annotation-binding-snapshots`, …). A new free helper used inside a sliced
  function fails there with "X is not defined": stub it in the test or inline it.
- Several lanes touching `pdf-tools-shell.jsx` in parallel merge fine textually but can break each other through
  shared state (for example the zoom settle state used by the tile grid). Grep shared identifiers before splitting
  work, and run the combined specs after merging.
- Wall-clock asserts in unit tests (for example "cancelled within 25 ms") fail on loaded machines; assert behaviour,
  measure latency with the probes.
- Worker task yields: nested `setTimeout(0)` chains are clamped to ≥ 4 ms, which made a drag preparation with about
  a hundred yields wait 0.4–0.9 s. Use `yieldProgressiveRender` (a MessageChannel task in browser workers, where a
  queued `cancelRender` and timers still run in between; Node keeps `setTimeout`, because it drains a port chain before
  its timers and an open port keeps the test process alive). Not `scheduler.yield()`: its continuation may run ahead
  of an already queued `cancelRender` message.
- HarfBuzz returns the glyphs of a horizontal buffer in visual order, RTL runs included (their clusters descend).
  `shapeComplexText` places every run left to right in that order; placing RTL runs from their right edge mirrors
  every Hebrew/Arabic word (fixed 2026-10-26, `corpus-r2-text-worker.test.mjs`). Check RTL output with `pdftotext`
  (poppler reads RLE-wrapped logical text) or PDFium, not by joining PDF.js items: the complex writer emits one text
  object per glyph, and PDF.js applies Bidi only inside one item.

### Picture replacement and cropping

- `pictureActions`, `currentPicture` and `commitPicture` in the shell bind the menu, Properties and mini toolbar to a single
  inspected picture. `replaceImageFromFile` also handles a file dropped on it. `replacementPlacement` in
  `model/picture-frame.js` accounts for the page and Form transforms and the user's `pictureTurn`. It records the
  axis permutation on the replacement command. `replacementMatrix` applies it to the local frame in the worker.
- `interaction/picture-crop.jsx` puts a full isolated picture above the page while hiding its native draw.
  `interaction/picture-crop.js` handles pointer motion in local axes. Fractions start at the top left. The worker's
  image matrix maps the unit square from its bottom left. `image.crop` and `image.replace` take a single journal step
  through `model/source-edit-commands.js` or `commitLiveAnnotation` for a placed image. Their inverse is the exact PDF snapshot.
- `engine/picture-clip.js` reads aligned rectangular clips and installs a resource-free clip with the shipped PDFium.
  `pageObjectDescriptor` keeps the full matrix for identity and sets `pageBounds` and `pageQuad` to the visible frame.
  `discardPictureMargins` trims colour and alpha at native resolution. `model/trimmed-pictures.js` removes unused
  resources and page previews on export. Other painted uses of the same stream remain intact.
- Tests live in `image-drop-replace.test.mjs`, `picture-worker.test.mjs` and `pdf-picture-edit.spec.ts`.


### Moved image affine paint

`ImageRegion` and the cross-page `ImageEditObject` both derive `imageAffineFrame`
from local quad points and the source corner indices before calling
`affineImageStyle`. That style function accepts an origin/inline/block frame,
not the point array. Use the non-identity frame predicate for paint, independently
of the polygon hit-shape predicate, so axis-aligned quarter turns retain their
orientation. `image-edit-affine-frame.test.mjs` covers the call contract and a
quarter-turn matrix.

- Native text reconstruction copies paint with `PDFiumExt_CopyObjectPaintState` before removing the source in the exact same resource holder. It preserves Pattern/Separation, clip and alpha without copying font/TJ state or stale content marks; explicit color overrides are applied afterwards. Regression: `native-paint-text-replacement.test.mjs`, `native-todo-paint-copy.test.mjs`.
