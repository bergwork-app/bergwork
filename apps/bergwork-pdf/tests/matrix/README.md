# The matrix: every everyday operation on PDFs from many programs

The counterpart of HimmelCAD's parity matrix. Our specs mostly use PDFs we made ourselves; Florian opened his first real
file on 2026-12-22, changed a heading, and it was broken. Here every operation runs on files from Word, LibreOffice,
Chrome, InDesign, Distiller, Quartz, TeX, Ghostscript, iText and more, and the **picture** is judged, not only the text.

```sh
npm run test:matrix -w @bergwork/pdf                      # small set: the office documents and one file per program
npm run test:matrix -w @bergwork/pdf -- --satz gross      # 150 files
npm run test:matrix -w @bergwork/pdf -- --datei office/brief.writer.pdf --bedienung text-verschieben
npm run test:matrix -w @bergwork/pdf -- --rotprobe        # breaks something on purpose: every check has to turn red
```

It drives the engine and the journal directly (no clicks), so a cell takes well under a second. It starts a browser: on
Oracle or the laptop, never on the PC. Text editing goes through the real page in a measurement of its own.

What is checked after each operation (`page.js`): the rest of the page is unchanged, nothing stays at the old place, the
moved object or copied page looks as before, the new thing can be seen, the saved file shows the same picture, Undo brings
the old picture back.

- **Result:** `zellen.jsonl`, one line per cell (`datei, erzeuger, bedienung, ergebnis: ok|rot|nicht-anwendbar|fehler, grund,
  messwerte, bild_vorher, bild_nachher`), and `matrix.md`, operations by program.
- **Known deviations:** `offen.json`, each with its reason and note. The list only shrinks; exit 1 only for a new one.
- **Loosening a check** needs a picture and a reason in [beispiele/](beispiele/README.md).
- **New operation:** one entry in `OPERATIONS` (`page.js`). **New program:** a file in `corpus/office/`, nothing private.

## Every night

The small set runs with every full run (`sites/fernwork/test/e2e/pdf-matrix.spec.ts`), red for a deviation that is not in `offen.json`.
After it `scripts/nightly/fernwork-matrix.sh` runs all files (`pdf-matrix-all.spec.ts`, 25 minutes on Oracle) and compares each cell with
the night before: a message only for a cell that got worse, an operation that is refused now, or a file no longer looked at.
A file that ran out of time counts in the second night in a row. State: `~/Workspace/fw-test-history/matrix/stand.json` on the PC.
On 2026-12-22, 397 of 442 files had no deviation.
