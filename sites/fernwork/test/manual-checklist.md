# Manual QA checklist — PDF Tools Tier 1 + Tier 2

This complements `test/e2e/*` with things that are hard to automate (mobile
gestures, a11y, real perf, dark-mode contrast, persistence across reloads).
Run once per release on at least one Chromium, Firefox, and Safari/WebKit
target. Fill a copy of this file in the PR description.

Local setup:

```bash
npm install
npm run fixtures
npm run serve   # http://127.0.0.1:8765
```

## 1 · Load & session

- [ ] Landing page → PDF Tools link opens `tools/pdf-tools`.
- [ ] First load shows the empty-state dropzone.
- [ ] Drag a single PDF → workbench opens, thumbnails render within ~2s for a
      20-page file.
- [ ] Refresh the page → the session restores (toast "PDF session restored").
- [ ] Open a second PDF via the "+" tab → both tabs visible, each with its own
      page grid.
- [ ] "Close all" clears every document and shows the empty state again.
- [ ] `localStorage` key survives a browser restart; open in a new profile →
      empty state.

## 2 · Organize

- [ ] Select-all / deselect-all work; shift-click range select.
- [ ] Drag-reorder pages (thumbnail drag) persists across tab switches.
- [ ] Rotate 90° CW — preview updates immediately; downloaded PDF matches.
- [ ] Delete selected — cannot delete the last page (toast warning).
- [ ] Duplicate selected — duplicates appear right after the originals.
- [ ] "Extract by range" rejects malformed ranges with a toast.
- [ ] Split into single pages → ZIP with `page-001.pdf … page-NNN.pdf`.
- [ ] Export pages → PNG/JPG ZIP uses a reasonable DPI (≈150).
- [ ] Images → PDF: drag several images, reorder, build; output has one page
      per image at the native aspect ratio.

## 3 · Pages

- [ ] Search: case-sensitive toggle changes results.
- [ ] Search: next/prev cycles through hits and navigates the preview.
- [ ] Bookmarks: clicking a chapter jumps the preview to the right page.
- [ ] Watermark: text appears at the correct angle and opacity.
- [ ] Watermark: range `2-` starts at page 2 only.
- [ ] Watermark: odd/even mode works.
- [ ] Watermark: image mode with PNG (transparent) overlays correctly.
- [ ] Header/footer: tokens `{page} {total} {date} {time} {filename}` all render.
- [ ] Page numbering: Roman, "Page X of Y", start-at, skip-N all correct.
- [ ] Tables → CSV: preview populates and download succeeds.

## 4 · Edit

- [ ] Modes: text, highlight, underline, strikethrough, draw, shape (rect/oval),
      arrow, stamp (APPROVED/DRAFT/…), sticky note, text box, link.
- [ ] Each mode shows its own options panel and no overlap.
- [ ] Undo (`Ctrl/Cmd+Z`) reverts last annotation.
- [ ] Annotations survive page navigation within the edit tab.
- [ ] Downloaded PDF flattens all annotations at matching coordinates.
- [ ] Hyperlink: click text → ask for URL → downloaded PDF link opens in a
      reader.

## 5 · Forms

- [ ] Fill: detect button lists every field with correct type.
- [ ] Checkboxes + radios render a clickable control.
- [ ] Dropdowns list the defined options.
- [ ] Saving without flattening leaves the form editable in another reader.
- [ ] Flatten-on-save removes widgets; Adobe/Preview show static text only.
- [ ] Designer: adding a text field, checkbox, dropdown, radio group shows a
      marker on the page.
- [ ] Designer: reset clears pending rects; applied fields persist in the
      output PDF.

## 6 · Sign

- [ ] Draw canvas captures strokes smoothly at DPR > 1.
- [ ] Typed signature offers ≥ 3 script fonts.
- [ ] Uploaded PNG/JPEG renders in the preview.
- [ ] Saved signature persists across page reloads.
- [ ] Clicking on the preview places a signature marker; drag to reposition.
- [ ] Date stamp toggle writes today's date next to the signature.
- [ ] Output PDF has the signature at the matching coordinates on the chosen
      page.

## 7 · Security

- [ ] Warning banner is visible and readable in light & dark mode.
- [ ] Restrict permissions: output opens in Adobe with print/edit greyed out.
- [ ] Unlock: encrypted PDF + correct password → rasterised output (images).
- [ ] Unlock: wrong password → toast error, no download.
- [ ] Flatten annotations: interactive widgets become static.

## 8 · Optimize

- [ ] Profile dropdown offers: Max quality, Balanced, Min size, Keep vector.
- [ ] Custom controls sync with profile changes.
- [ ] Progress bar advances during compression.
- [ ] Result panel shows original vs compressed size + % saved.
- [ ] Download button delivers a valid PDF.

## 9 · OCR

- [ ] Language dropdown loads full Tesseract language list.
- [ ] Progress bar reports loading vs recognizing separately.
- [ ] Page range field accepts `1-3, 5`.
- [ ] Copy + download .txt produce identical text.

## 10 · Compare

- [ ] Both selects list every open document.
- [ ] Swapping left/right flips additions/removals.
- [ ] Word/char/line granularity changes the diff output visibly.
- [ ] Large docs (50+ pages) do not freeze the tab for > 10s.

## 11 · Batch

- [ ] Document list reflects every open tab (including names).
- [ ] Select-all / select-none toggles work.
- [ ] Operation dropdown shows: compress, strip metadata, watermark, restrict.
- [ ] Each operation's options panel appears only when that op is selected.
- [ ] Running on 3 documents produces a ZIP with 3 entries named from the doc.
- [ ] Progress bar advances and can be cancelled (or at least not hang).

## 12 · Metadata

- [ ] Loads current title / author / subject / keywords.
- [ ] Save writes new values into the downloaded PDF.
- [ ] Strip clears all fields; output shows empty in any reader.

## 13 · A11y / theme / perf

- [ ] All buttons reachable by keyboard, with a visible focus ring.
- [ ] `Tab` order follows logical top-to-bottom flow on every sub-tab.
- [ ] Dark mode: contrast passes WCAG AA on text, buttons, and toasts.
- [ ] Mobile viewport (360×780):
      - [ ] Sub-tabs wrap instead of overflowing.
      - [ ] Preview pane stacks above the tool column.
      - [ ] No horizontal scroll on the page body.
- [ ] `big.pdf` (50 pages) renders all thumbnails in < 10s on a mid-range laptop.
- [ ] Memory stays under 1 GB during a full batch run across 3 × 50-page PDFs.

## 14 · Persistence

- [ ] Leave a session → close the tab → reopen → workbench + thumbnails
      restore.
- [ ] Session survives `localStorage` corruption (delete a key manually, reload
      → graceful fallback to empty state with a toast).
- [ ] Clearing browser storage fully resets the app.
