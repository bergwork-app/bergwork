# Third-party components

Fernwork's own code is licensed under the Business Source License 1.1 (see
`LICENSE`). The components below keep their own licences. Full licence texts
are shipped next to each vendored file under `tools/vendor/` and
`vendor/pdfium/`.

Runtime dependency licences for npm packages are checked by
`npm run check:licenses`. Libraries loaded from a CDN at runtime are listed
here by hand; the standalone desktop apps must bundle them locally together
with their licence texts. Vendored site-font licences live under `assets/fonts/`.

## Vendored in this repository

| Component | Version | Licence | Location | Used for |
| --- | --- | --- | --- | --- |
| MapLibre GL JS | 5.15.0 | BSD-3-Clause and bundled notices | `tools/vendor/maplibre-gl-5.15.0/` | Optional background map renderer |
| [OpenFreeMap styles](https://github.com/hyperknot/openfreemap-styles/blob/main/LICENSE.md) | 2026-12-28 | MIT, BSD-3-Clause, CC-BY-4.0, CC-BY-3.0 | `tools/vendor/openfreemap/LICENSE.txt` | Bright and adapted Positron, including the night palette |
| Apache Arrow JS, FlatBuffers, tslib | 13.0.0, 23.5.26, 2.6.2 | Apache-2.0, Apache-2.0, 0BSD | `tools/vendor/apache-arrow/` | Arrow / Parquet viewer |
| JSXGraph | 1.12.2 | MIT (chosen from LGPL-3.0 OR MIT) | `tools/vendor/calculator/` | Calculator plots |
| math.js | 15.2.0 | Apache-2.0 | `tools/vendor/calculator/` | Calculator |
| VS Code Codicons | 0.0.45 | CC-BY-4.0 (icons), MIT (code) | `tools/vendor/codicons/` | UI icons |
| JSZip | 3.10.1 | MIT (chosen from MIT OR GPL-3.0-or-later) | `tools/vendor/jszip-3.10.1/` | ZIP containers |
| DOMPurify | 3.4.15 | MPL-2.0 OR Apache-2.0 (Apache-2.0 chosen) | `tools/vendor/viewers/` | Markdown and SVG sanitising |
| highlight.js | 11.9.0 | BSD-3-Clause | `tools/vendor/viewers/` | Markdown syntax highlighting |
| marked | 16.4.2 | MIT | `tools/vendor/viewers/` | Markdown rendering |
| libE57Format (WASM build) | see README | BSL-1.0 | `tools/vendor/e57-js/` | E57 point clouds |
| e57 (Rust, WASM build) | see README | MIT | `tools/vendor/web-e57/` | E57 point clouds |
| Excalidraw | 0.18.1 | MIT | `tools/vendor/excalidraw/` (its bundle contains Excalidraw's own public Firebase web key, see `SECURITY.md`) | Canvas / whiteboard |
| three.js (+ BufferGeometryUtils, RoundedBoxGeometry) | 0.170.0 | MIT | `tools/vendor/three-0.170.0/` | Games (3D rendering) |
| meshoptimizer (simplifier) | see LICENSE | MIT | `scripts/games-sculpt/vendor/` | Games: baking the 3D cast (build only, not shipped) |
| Geist | v5 (Fontsource 5.3.0) | OFL-1.1 | `assets/fonts/geist/` | Site UI font |
| Geist Mono | Fontsource 5.x | OFL-1.1 | `assets/fonts/geist-mono/` | Values, code and hashes in the UI |
| hash-wasm | see LICENSE | MIT | `tools/vendor/hash-wasm/` | Hashing tools |
| Image tools bundle | — | see `vendor/build/package.json` | `tools/vendor/image-tools/` | Image editor |
| Inter | v20 (Fontsource 5.3.0) | OFL-1.1 | `assets/fonts/inter/` | Site UI fallback font |
| Inter (bergwork.app) | v20 (Fontsource 5.3.0, latin 400–700) | OFL-1.1 | `sites/bergwork/src/assets/fonts/inter/` | Text font of the bergwork.app home page |
| League Spartan (800, subset) | 2.002 | OFL-1.1 | `packages/ui-bergwork/schliff/fonts/LeagueSpartan-800.woff2`, licence `LeagueSpartan-OFL.txt` | berg:work wordmark in Projects, PDF and Image |
| Metadannye | 1.0 (Haley Wakamatsu, UkiyoMoji Fonts, 2021; converted to WOFF2) | OFL-1.1 | `sites/bergwork/src/assets/fonts/Metadannye-Regular.woff2`, licence `OFL-Metadannye.txt` | berg:work headings and wordmark |
| Bergschrift (derived from Stalinist One, © Alexey Maslov, Jovanny Lemonad) | 3.004, modified 2026-09-25 | OFL-1.1 | `sites/bergwork/src/assets/fonts/Bergschrift-Regular.*`, licence `OFL.txt`; built by `branding/bergwork/scripts/build-wordmark-font.py` | Earlier berg:work wordmark |
| JetBrains Mono (latin subset) | see licence | OFL-1.1 | `sites/bergwork/src/assets/fonts/JetBrainsMono-latin.woff2`, licence `OFL-JetBrainsMono.txt` | bergwork.app: code and file names |
| OpenMoji (emoji subset) | Iconify openmoji 1.2.36 | CC-BY-SA-4.0 | `packages/ui-bergwork/emoji/openmoji/` (licence `LICENSE.txt`; `*.dark.svg` with a light outline) | berg:work PDF and Image: emoji of the document and tool areas; berg:work Projects uses the npm package `@iconify-json/openmoji` (listed in its `public/third-party-licenses.json`) for tabs, areas and project emoji |
| Lucide icons (subset) | lucide-static 0.460.0 | ISC | `assets/kit/icons.js` (licence: `assets/kit/LICENSE-lucide.txt`) | Shell and kit icons |
| DuckDB-WASM (with Apache Arrow) | 1.28.0 | MIT, Apache-2.0 | `tools/vendor/duckdb-1.28.0/` | SQL on data files |
| sql.js | 1.10.2 | MIT | `tools/vendor/sql.js-1.10.2/` | SQLite viewer |
| three.js | 0.160.0 | MIT | `tools/vendor/three-0.160.0/` | 3D viewers |
| web-ifc | 0.0.68 | MPL-2.0 | `tools/vendor/web-ifc-0.0.68/` | IFC viewer |
| dxf (with lodash, vecks) | 5.3.1 | MIT | `tools/vendor/dxf-5.3.1/` | DXF viewer |
| proj4 (with mgrs, wkt-parser) | 2.11.0 | MIT | `tools/vendor/proj4-2.11.0/` | Coordinate systems |
| shpjs (with but-unzip, parsedbf, proj4) | 6.1.0 | MIT, Apache-2.0 | `tools/vendor/shpjs-6.1.0/` | Shapefiles |
| UTIF.js (utif2, with pako) | 4.1.0 | MIT, Zlib | `tools/vendor/utif2-4.1.0/` | TIFF |
| jsQR | 1.4.0 | Apache-2.0 | `tools/vendor/jsqr/` | QR scanning |
| jSquash AVIF (libavif, libaom) | 2.1.1 | Apache-2.0, BSD-2-Clause | `tools/vendor/jsquash-avif-2.1.1/` | AVIF encoding |
| jSquash JXL (libjxl) | 1.3.0 | Apache-2.0 | `tools/vendor/jsquash-jxl-1.3.0/` | JPEG XL decoding and encoding |
| markmap | see LICENSE | MIT | `tools/vendor/markmap/` | Mind maps |
| Mermaid (incl. elkjs EPL-2.0, DOMPurify MPL-2.0 OR Apache-2.0) | see LICENSE | MIT | `tools/vendor/mermaid/` | Diagrams |
| PDF.js | see LICENSE | Apache-2.0 | `tools/vendor/pdf-runtime/` | PDF rendering |
| pdf-lib, @pdf-lib/fontkit | 1.17.1, 1.1.1 | MIT | `tools/vendor/pdf-runtime/`, `tools/vendor/pdf-tools/` | PDF writing |
| PDFium | see LICENSE | BSD-3-Clause / Apache-2.0 (bundles FreeType under the FreeType License, libjpeg-turbo, OpenJPEG, Little CMS, zlib, libpng) | `vendor/pdfium/`, `tools/vendor/pdf-tools/` | PDF editor engine |
| EmbedPDF PDFium build | 2.15.0 | MIT | `vendor/pdfium/`, `tools/vendor/pdf-tools/` | PDF editor engine |
| qpdf (WASM build) | see LICENSE | Apache-2.0 | `tools/vendor/pdf-tools/` | PDF repair / linearize |
| node-forge | 1.x | BSD-3-Clause (chosen from BSD-3-Clause OR GPL-2.0) | `tools/vendor/pdf-tools/` | PDF signing |
| HarfBuzz (harfbuzzjs) | 1.x | MIT | `tools/vendor/pdf-tools/harfbuzz/` | Text shaping |
| ONNX Runtime Web (WASM build includes third-party code listed in its `ThirdPartyNotices.txt`, e.g. Eigen MPL-2.0, unmodified) | 1.30.0 | MIT | `tools/vendor/onnxruntime-web/` | Background removal inference |
| Noto Sans (Latin, CJK, Devanagari) | — | OFL-1.1 | `tools/vendor/pdf-tools/fallback-fonts/`, `vendor/build/assets/fallback-fonts/` | PDF fallback fonts |
| Noto Naskh Arabic, Noto Sans Hebrew (© 2014, 2012 Google Inc.; the font files name this licence, their npm packages say OFL-1.1) | 1.00, 1.02 | Apache-2.0 | `tools/vendor/pdf-tools/fallback-fonts/`, `vendor/build/assets/fallback-fonts/` | PDF fallback fonts |
| Font library of the PDF font picker, 53 families (`packages/pdf-editor/src/pdf-editor/interaction/bundled-font-catalogue.json` names family, licence and source of each) | see the catalogue | OFL-1.1 for 45 families; Apache-2.0: Open Sans, Roboto, Roboto Slab; GPL-2.0-with-font-exception: Liberation Sans Narrow 1.07.4 (© Red Hat, Oracle; source of this version in `packages/pdf-editor/assets/fallback-fonts/source/` and at https://updates.bergwork.app/quellen/liberation-fonts-1.07.4.tar.gz, licence, exception and GPL text in `LICENSE-LIBERATION-SANS-NARROW.txt`); GUST-Font-License-1.0: TeX Gyre Adventor, TeX Gyre Bonum, TeX Gyre Pagella; LicenseRef-DejaVu: DejaVu Sans | `packages/pdf-editor/assets/fallback-fonts/latin/`, `tools/vendor/pdf-tools/fallback-fonts/latin/`, each licence as `LICENSE-*.txt` beside the fonts | Fonts for editing PDF text |
| QRCode | 1.5.3 | MIT | `tools/vendor/qrcode/` | QR generation |
| Tesseract.js, tesseract.js-core, tessdata | 5.0.4 | Apache-2.0 | `tools/vendor/tesseract-5.0.4/` | OCR |

FreeType notice (required by the FreeType License): Portions of this software
are copyright © The FreeType Project (www.freetype.org). All rights reserved.

## berg:work Projects – file preview (npm and Rust dependencies)

The file preview of `apps/bergwork-projects` (from 0.1.17) bundles npm packages (SheetJS 0.20.3 Apache-2.0,
docx-preview Apache-2.0, msgreader Apache-2.0, postal-mime MIT-0, dxf MIT, shpjs/proj4 MIT, togeojson BSD-2-Clause,
geotiff MIT, utif2 MIT, highlight.js BSD-3-Clause, marked MIT, DOMPurify Apache-2.0 chosen) and Rust crates (acadrust
**MPL-2.0, unmodified, behind the app's own interface**; las MIT, laz Apache-2.0, e57 MIT). Versions, sources and
the full MPL-2.0 text: `apps/bergwork-projects/THIRD_PARTY_NOTICES.md` (shipped next to the installed app).

## Modified and compiled parts of the apps

- wry 0.55.1 (Tauri Programme within The Commons Conservancy, MIT chosen from Apache-2.0 OR MIT), with a change to
  `src/android/main_pipe.rs`: `apps/bergwork-projects/vendor/`, licence texts in the folder, the change as a patch beside it.
- WebAssembly codecs of the image editor in `packages/image-editor/src/wasm/`: Little CMS (MIT), libwebp (BSD-3-Clause), libavif and
  libaom (BSD-2-Clause). Versions and licence texts: `packages/image-editor/THIRD_PARTY_NOTICES.md`.

## Loaded from a CDN at runtime

| Component | Version | Licence | Used for |
| --- | --- | --- | --- |
| diff | 5.2.0 | BSD-3-Clause | Text diff |
| exifr | 7.1.3 | MIT | EXIF metadata |
| fast-xml-parser | 4.5.0 | MIT | XML conversion |
| figlet | 1.7.0 | MIT | ASCII art |
| html2pdf.js | 0.10.2 | MIT | HTML to PDF |
| JSON5, js-yaml, smol-toml | 2.2.3, 4.1.0, 1.3.1 | MIT, MIT, BSD-3-Clause | Data conversion |
| mammoth | 1.7.2 / 1.8.0 | BSD-2-Clause | DOCX conversion |
| Tesseract.js | 6.0.1 | Apache-2.0 | OCR |
| turndown | 7.2.0 | MIT | HTML to Markdown |
| SheetJS Community Edition (xlsx) | 0.18.5 | Apache-2.0 | Spreadsheets |
| @ffmpeg/ffmpeg, @ffmpeg/util | 0.12.10, 0.12.1 | MIT | FFmpeg loader |

## Media

### libheif WebAssembly build (HEIC decoding)

- Version: libheif-js 1.23.5 (libheif 1.23 with libde265), the unmodified
  `libheif-wasm/libheif-bundle.js` from the npm package
- Used for: reading HEIC and HEIF photos in the converters, Image Tools and PDF Tools
- Licence: LGPL-3.0 (`tools/vendor/libheif-js-1.23.5/LICENSE`)
- Files: `tools/vendor/libheif-js-1.23.5/`
- Corresponding source: https://github.com/catdad-experiments/libheif-js
  (tag `v1.23.5`), https://github.com/strukturag/libheif and
  https://github.com/strukturag/libde265. The file is loaded separately by
  `tools/js/converters/heic-decode-worker.js` and can be replaced by the user.

### FFmpeg WebAssembly core (LGPL build)

- Version: FFmpeg 5.1.6, built from ffmpeg.wasm `v0.12.10` build scripts
- Used for: audio conversion and the video converter's fallback path
  (GIF, AVI, OGV, remux, audio extraction, and H.264/VP9 when WebCodecs is
  unavailable)
- Licence: LGPL-2.1-or-later. Built without `--enable-gpl` and without
  `--enable-nonfree`; no x264, x265 or other GPL components. Statically
  linked: OpenH264 (BSD-2-Clause), libvpx, libogg, libvorbis, libtheora,
  Opus (BSD-3-Clause), LAME (LGPL-2.0-or-later), zlib (Zlib), Emscripten
  runtime (MIT / NCSA, musl MIT, libc++ Apache-2.0 WITH LLVM-exception)
- Files: `vendor/ffmpeg-lgpl/` (`ffmpeg-core.js`, `ffmpeg-core.wasm`,
  `LICENSE`, `third-party-licenses/`, `BUILD.md`, `SHA256SUMS`)
- Corresponding source and rebuild: `scripts/build-ffmpeg-lgpl.sh` with the
  pinned upstream sources listed in `vendor/ffmpeg-lgpl/BUILD.md`. The core is
  loaded as a separate file and can be replaced by the user.
- Patent note: the self-compiled OpenH264 is not covered by Cisco's H.264
  patent licence, which only applies to Cisco-distributed binaries.

### Mediabunny

- Version: 1.59.1
- Used for: in-browser video conversion with WebCodecs (MP4, MOV, M4V, MKV,
  WebM output) in the video converter
- Licence: Mozilla Public License 2.0 (MPL-2.0)
- Copyright: Vanilagy and contributors
- Files: `tools/vendor/mediabunny/mediabunny.js` (bundle),
  `tools/vendor/mediabunny/LICENSE` (full licence text)
- Modifications: none. The file is a minified esbuild bundle of the
  unmodified npm package `mediabunny@1.59.1`, built by
  `vendor/build/build.mjs mediabunny` from `vendor/build/src/mediabunny-entry.js`.
  The entry only re-exports part of the library's API.
- Source Code Form: https://github.com/Vanilagy/mediabunny/tree/v1.59.1
  (also https://registry.npmjs.org/mediabunny/-/mediabunny-1.59.1.tgz)
- Project: https://mediabunny.dev

## Game assets

Files in `sites/fernwork/tools/games-assets/`. The game shows the same credits (`fernworld/credits.html`).

| Source | Licence | Used for |
| --- | --- | --- |
| [Ellie](https://studio.blender.org/characters/ellie/v1/), Blender Studio / Blender Foundation | CC-BY-4.0 | Face, eyes and brows of Momo (`fernworld/rigged/MOMO_NOVICE*`), changed. Attribution and licence text beside the model |
| [Rain Rig](https://studio.blender.org/characters/rain/v3/), Blender Foundation, studio.blender.org | CC-BY-4.0 | Head of Morwen (`fernworld/rigged/MORWEN*`), changed. Attribution and licence text beside the model |
| Blender Studio Human Base Meshes 1.4.1 | CC0-1.0 | Body shapes of some characters, changed |
| [KayKit](https://kaylousberg.itch.io/), Kay Lousberg | CC0-1.0 | Bases of characters and scenery, changed |
| [Quaternius](https://quaternius.com/) | CC0-1.0 | Bases of machines, animals and monsters, changed |
| [Kenney](https://kenney.nl/), Nature Kit and Fantasy Town Kit 2.0 | CC0-1.0 | `kenney/`, unmodified |

The other models are Fernwork's own work. Textures, backdrops and key art were generated for Fernwork with OpenAI's image model from
our own prompts (`README.md` in that folder).

## Machine-learning models

### U²-Netp and BiRefNet_lite (background removal)

- Used for: background removal in Image Tools
  (`vendor/build/src/background-removal*.js`), the same two models as in the
  image editor. Both run locally with ONNX Runtime Web; images never leave the
  device.
- U²-Netp (Apache-2.0) is the default. The file is served with its licence text
  next to Image Pro (`tools/vendor/image-pro/models/`).
- BiRefNet_lite (MIT) runs on request ("Best quality"). It is downloaded on
  first use from updates.bergwork.app, with a pinned Hugging Face commit as a
  fallback, checked by size and SHA-256 and kept in the browser's cache.
- Sources, checksums, the authors' statements on the weights and notes on the
  training data: `packages/image-editor/MODEL_LICENSES.md`.

### Online map resources (optional)

OpenFreeMap provides OpenMapTiles vector tiles with OpenStreetMap data
(ODbL), Noto Sans Regular, Bold and Italic (SIL OFL 1.1), and the Maki
icons (CC0 1.0). See `tools/vendor/openfreemap/LICENSE.txt`. The two
satellite views and terrain relief use [VersaTiles sources](https://versatiles.org/sources/)
including [Mapterhorn elevation data](https://mapterhorn.com/attribution/).
