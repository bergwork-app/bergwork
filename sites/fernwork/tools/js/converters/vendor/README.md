# Converter runtime dependencies

These browser bundles keep the non-image converters offline at runtime. They
were built with esbuild from the exact npm releases below; no converter fetches
code from a CDN.

- `data-formats.js`: `js-yaml@4.1.0`, `smol-toml@1.3.1`,
  `fast-xml-parser@4.5.0`, `json5@2.2.3`
- `document-formats.js`: `marked@12.0.1`, `turndown@7.2.0`,
  `mammoth@1.8.0`
- `dompurify.js`: `dompurify@3.1.7`
- `html2pdf.bundle.min.js`: the upstream browser distribution from
  `html2pdf.js@0.10.2`
- `table-formats.js`: `xlsx@0.18.5`
- `ffmpeg-wrapper.js` and `worker.js`: `@ffmpeg/ffmpeg@0.12.10` and
  `@ffmpeg/util@0.12.1`; their unused default core URL was changed to the
  repository's LGPL-only `/vendor/ffmpeg-lgpl/ffmpeg-core.js`. The configured
  runtime always supplies that local core URL explicitly.

The bundles retain upstream legal comments. Full top-level and principal
transitive license texts are in `licenses/`; html2pdf's generated third-party
notice remains next to its bundle. Source packages are available from the npm
registry under their package name and version, and FFmpeg.wasm source is at
https://github.com/ffmpegwasm/ffmpeg.wasm/tree/v0.12.10.
