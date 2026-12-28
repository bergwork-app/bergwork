# berg:work Image

The image editor of `packages/image-editor` in berg:work's window: the web app at bergwork.app/app/image/ and the
Tauri 2 desktop app. Editor features and fixes go into `packages/image-editor` (Fernwork's Image Pro gets them too);
this folder owns only what is berg:work's.

| Path | Owns |
| --- | --- |
| `index.html`, `src/main.tsx`, `src/standalone.ts`, `src/shell.tsx`, `src/shell.css` | The web window: the design base's title bar (mark, wordmark, product, document, appearance) above the editor, mounted with `product` left at berg:work. |
| `src/homeLink.tsx`, `src/bergwork-image*.svg` | The link back to bergwork.app and the marks. |
| `vite.config.ts` | The web build (`imageEditorPageConfig` from `packages/image-editor/vite.shared.ts`); `BERGWORK_BASE` sets the base, `/app/image/` on bergwork.app (`sites/bergwork/build.mjs`). |
| `src-tauri/` | The desktop app: Rust shell, `frontend/` (its own Vite root with the desktop host `host.ts`), icons, capabilities. |
| `scripts/tauri*.{mjs,sh}` | Tauri CLI entry points; on Linux the rootless WebKitGTK environment. |
| `tests/unit/` | Tests of the desktop host and the Tauri frontend config (`npm run test:unit -w @bergwork/image`). |
| `tests/e2e/` | Desktop update window over the real editor, with a mock Tauri updater. |

```sh
npm ci                                   # repository root; and once in packages/image-editor (own lockfile)
npm run test:e2e --prefix packages/image-editor -- --config ../../apps/bergwork-image/playwright.config.ts --project=chromium
npm run build -w @bergwork/image         # dist/ (web)
npm run tauri:dev -w @bergwork/image
npm run tauri:build -w @bergwork/image
```

The desktop release stays internal until the MPL-2.0 / Unicode-3.0 licence question is settled (see `interne Notiz bw-img-11-legal-mpl-unicode`).
