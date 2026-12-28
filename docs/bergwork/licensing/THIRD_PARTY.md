# Third-Party Licenses

This file tracks third-party components that are **incorporated into a
berg:work build**, including the website. Editors taken over from Fernwork
bring their own entries from Fernwork's `LICENSES/THIRD_PARTY.md`; they are
added here when the apps start to include them.

## berg:work PDF

| Name | Version | License | Location | Upstream | Use |
| --- | --- | --- | --- | --- | --- |
| libheif WebAssembly build (libheif-js, with libheif and libde265) | 1.23.5 | LGPL-3.0 | `apps/pdf/upstream/tools/vendor/libheif-js-1.23.5/` (pinned from Fernwork, not committed; licence text in `LICENSE`), shipped unmodified as `tools/vendor/libheif-js-1.23.5/libheif-bundle.js` | https://github.com/catdad-experiments/libheif-js (tag `v1.23.5`), https://github.com/strukturag/libheif, https://github.com/strukturag/libde265 | Reads HEIC and HEIF photos. Loaded separately by the worker `tools/js/converters/heic-decode-worker.js` on the first HEIC photo and can be replaced by the user. |

## berg:work Projects

Rust crates of the desktop shell are listed with their licences in `apps/bergwork-projects/src-tauri/Cargo.lock`; the
entries below are the ones that need a note (copyleft, or shipped as a separate binary).

| Name | Version | License | Location | Upstream | Use |
| --- | --- | --- | --- | --- | --- |
| PDFium (prebuilt by pdfium-binaries, with FreeType, libjpeg-turbo, OpenJPEG, lcms, ICU, HarfBuzz, zlib, libpng, abseil and others) | `chromium/8125` | BSD-3-Clause / Apache-2.0 (PDFium), MIT (build), component licences all permissive; texts shipped as `pdfium-licenses/` next to the program | fetched by `apps/bergwork-projects/scripts/fetch-pdfium.mjs` (pinned SHA-256) into `src-tauri/pdfium/` (not committed), bundled as a resource | https://github.com/bblanchon/pdfium-binaries | Reads the text layer of PDF pages and renders scanned pages for text recognition (content search). Loaded at runtime through `pdfium-render` (MIT OR Apache-2.0). |
| acadrust | 0.6.8 | MPL-2.0 (file-level copyleft; DWG code ported from ACadSharp, MIT) | crates.io dependency, **unmodified**, used only in `src-tauri/src/dwg.rs` | https://crates.io/crates/acadrust | Reads texts, attributes, block and layer names from DWG drawings for the content search. Approved by Florian on 2026-11-20. Modified acadrust files would have to be published under MPL-2.0. |

## Website

| Name | Version | License | Location | Upstream | Use |
| --- | --- | --- | --- | --- | --- |
| Stalinist One (modified as "Bergschrift") | Google Fonts release, © 2009–2011 Alexey Maslov, Jovanny Lemonad | SIL Open Font License 1.1 | `website/src/assets/fonts/` (licence text in `OFL.txt`) | https://fonts.google.com/specimen/Stalinist+One | Wordmark font with light faux-Cyrillic letters. Renamed because of the Reserved Font Name "Stalinist"; rebuilt by `scripts/build-wordmark-font.py`. |
