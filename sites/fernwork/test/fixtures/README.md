# Test fixtures

Sample PDFs used by the Playwright E2E suite. Everything in this directory is
generated on the fly by `generate.js` — the files themselves are **not
committed**. Run once before the first test invocation:

```bash
node test/fixtures/generate.js
```

The Playwright global setup (`test/global-setup.ts`) also invokes it automatically
if the fixtures are missing.

Focused PDF true-edit visual audit fixtures are generated separately:

```bash
node test/fixtures/generate-true-edit.js
```

The optional LLM visual audit test skips if these files are missing. This keeps
normal CI fast while giving future agents a repeatable way to create before/after
screenshots for visual PDF edit judgement.

## What's generated

| File                    | Purpose                                                |
| ----------------------- | ------------------------------------------------------ |
| `text-basic.pdf`        | 2-page searchable PDF (used by search, watermark, etc) |
| `scanned.pdf`           | Image-like page (OCR)                                  |
| `form-simple.pdf`       | AcroForm with `name`, `email`, `subscribe`             |
| `bookmarked.pdf`        | 3-page PDF with an outline tree                        |
| `with-links.pdf`        | Has plain-text URLs (not clickable yet) for link tests |
| `tables.pdf`            | 4-row / 3-column text grid for CSV extraction          |
| `big.pdf`               | 50-page fixture for perf / batch tests                 |
| `encrypted.pdf`         | AES-256 fixture, user password `test123`               |
| `images/*.png`          | 1×1 color PNGs for images→PDF                          |
| `true-edit-colored-background.pdf` | Text over colored graphics for no-white-box visual audits |
| `true-edit-vector-logo.pdf` | Path + text logo for object-classification audits |

The encrypted fixture is generated locally with the same qpdf WebAssembly
runtime used by Fernwork; CI does not require a native `qpdf` executable.

## HEIC

`heic/` is committed and synthetic. `python3 test/fixtures/generate-heic.py` rebuilds it (needs ImageMagick and
`heif-enc` with x265). `iphone-gainmap.heic` copies the structure of a current iPhone photo; never commit real photos.

## Smoke

`smoke/` is committed and synthetic. It holds one small real file per format for `test/smoke/matrix.spec.ts`;
`python3 test/fixtures/generate-smoke.py` rebuilds it (needs ImageMagick, cjxl, avifenc, ffmpeg, LibreOffice and qpdf).
