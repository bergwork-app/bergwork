# Viewer runtime assets

Pinned browser distributions used by the Markdown and SVG viewers. They are
kept in-repository so those viewers do not require CDN access at runtime.

| File | Package | Version | Upstream distribution path |
| --- | --- | --- | --- |
| `dompurify-3.4.15.min.js` | `dompurify` | 3.4.15 | `dist/purify.min.js` |
| `marked-16.4.2.umd.js` | `marked` | 16.4.2 | `lib/marked.umd.js` |
| `highlight-11.9.0.min.js` | `@highlightjs/cdn-assets` | 11.9.0 | `highlight.min.js` |
| `highlight-github-11.9.0.min.css` | `@highlightjs/cdn-assets` | 11.9.0 | `styles/github.min.css` |

The accompanying license files are unmodified copies from their packages.
DOMPurify is dual-licensed; Fernwork uses it under Apache-2.0.
