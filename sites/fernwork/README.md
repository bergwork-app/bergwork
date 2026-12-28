# Fernwork

The source of [fernwork.net](https://fernwork.net): office tools that run entirely in the browser. Convert files, edit
PDFs and images, view spreadsheets, CAD, 3D and databases, run OCR and more. There is no upload to a server of ours; the
URL shortener is the one tool that sends your input (the address) to an outside service, and says so.

Static HTML, CSS and JavaScript modules; large libraries load on demand. The PDF editor, OCR and Image Pro come from
`../../packages` and are built into `tools/vendor/` once after a checkout:

```bash
npm ci --prefix ../..             # the repository's workspaces
npm run prepare:shared            # PDF editor, OCR, HEIC decoder, Image Pro -> tools/vendor/ (gitignored)
python3 serve.py 8080             # http://localhost:8080
npm run build                     # deployable dist/
```

Tests: `npx playwright test test/e2e/<spec>.spec.ts --project=chromium`; unit tests `npm run test:pdf-architecture`.
Licence: [LICENSING.md](../../LICENSING.md).
