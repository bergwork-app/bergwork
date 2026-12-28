# Image editor (shared)

The layered image editor of **berg:work Image** (`apps/bergwork-image`: bergwork.app/app/image/ and the Tauri app) and
of **Fernwork's Image Pro** (`sites/fernwork/image-pro` → fernwork.net/tools/image-pro). Its rendering and editing code
grew from the MIT-licensed macOS editor Compositor; that origin is recorded in the About dialog and `LICENSE.upstream`.
It was developed as "Fernwork Bildeditor" in the fwimg repository, moved into berg:work on 2026-10-24 and became this
package in the monorepo on 2026-10-31.

Products mount it (`mountEditor`, below) in their own window and pass `product` (`'bergwork'`, the default, or
`'fernwork'`): only the names people read change (`src/product.ts`); file formats, extensions and stored keys are the
same in both. The editor's colours, type and radii come from the design base's `--bw-*` tokens
(`packages/ui-bergwork`, aliased in `vite.bergwork.ts`); Fernwork's Image Pro sets them from Fernwork's kit tokens
(`sites/fernwork/image-pro/src/fernwork-skin.css`). Every page that mounts the editor builds with
`imageEditorPageConfig` from `vite.shared.ts` (workers, WebAssembly, oversized ONNX Runtime files, one React copy).

`index.html` and `src/devPage.ts` are the editor's own page for development and the tests (the editor alone, with the
sample image; `?sample` opens it). Feature work and fixes go here, so both products get them; a product's window,
names and desktop code do not.

This directory is a standalone npm project (own `package-lock.json`, Node 22; its tests and configs address its own
`node_modules`): run the commands below inside `packages/image-editor/`. Parity with Compositor is tracked in
`parity.json`.

## Run and build

```sh
npm ci
npm run dev          # the development page
npm run typecheck
npm run build        # the bundle-budget build (dist/)
npm run test:unit
npm run test:e2e:smoke
```

berg:work Image's window and desktop app: `apps/bergwork-image` (`npm run build -w @bergwork/image`, `tauri:dev`,
`tauri:build`). The application has no telemetry and makes no network request without a user action. Optional model
downloads are resolved, verified, and cached by the host's `ModelHost` capability.

## Public API

Import `mountEditor` from `src/index.ts` and pass a DOM element plus a `HostAdapter` from the frozen v1
`contracts.ts`. V2 document/handle types live in `contracts-v2.ts`. Platform integrations should expose optional,
versioned capabilities from `src/platform/hosts/types.ts` through `host.capabilities`:

- `files` for native pickers, recent files, and streaming save targets
- `fonts` for system-font discovery and loading
- `codecs` for host image decoding and the explicit opt-in HEIC decoder
- `compute`, `models`, `color`, `screenColor`, and `scratch` for native acceleration or OS integration

The browser implementation is `createBrowserHost()` in `src/platform/browserHost.ts`; the desktop implementation is
`createTauriHost()` in `apps/bergwork-image/src-tauri/frontend/host.ts`.

## Architecture

- `src/core` contains the document model, tiled immutable rasters, editing engines, selections, history, and
  framework-free commands.
- `src/render` contains the PixiJS/WebGL2 compositor and its software fallback.
- `src/workers` and `src/wasm` contain worker-owned heavy operations and the compiled image kernels/codecs.
- `src/io` reads and writes the V2 `.fwimg` archive, retains the V1 reader, imports PSD/PSB and raster formats, and
  reads/writes Compositor `.comp` packages for interoperability.
- `src/ui` and `src/app` contain the React 19 interface and feature wiring.
- `src/platform` contains browser adapters, recovery storage, and the versioned host capability model.

## Tests

| Command | Coverage |
| --- | --- |
| `npm run typecheck` | Whole-project strict TypeScript |
| `npm run test:unit` | Pixel, document, history, import/export, and engine tests |
| `npm run test:e2e` | Chromium UI workflows and real compositor/document results |
| `E2E_ALL_BROWSERS=1 npx playwright test --project=firefox --project=webkit` | Cross-browser workflow subset |
| `npm run test:perf` | Explicit performance/large-document tests |
| `npm run notices` | Regenerate npm and Rust dependency inventories in `THIRD_PARTY_NOTICES.md` |

Use `PLAYWRIGHT_BROWSERS_PATH` when browsers are installed in a shared cache. Performance measurements record
`uptime` because this repository is commonly tested on a shared machine.

## Platform differences

WebGL2 is preferred and the CPU/Canvas 2D compositor is the fallback. Browser HEIC decode is used when available;
otherwise a host codec may handle it or explicitly enable the separately replaceable LGPL libheif WASM component.
Colour-managed PNG, TIFF, JPEG, WebP, and AVIF paths use the documented Little CMS/native codec components. The
Fast U²-Netp subject model is bundled; the larger BiRefNet model is downloaded only after the user selects it and is
cached by `ModelHost`.

Chromium can overwrite a granted file through File System Access. Other browsers fall back to downloads. The Tauri
shell uses native file targets and streams project archives to disk. Browser-reserved New/Close shortcuts use
Option+Command on macOS; native shells forward Command+N/Command+W.

## Licences

See `THIRD_PARTY_NOTICES.md` for the generated production dependency inventory plus native codecs, fonts, models,
and copied kernels. Model provenance and immutable checksums are in `MODEL_LICENSES.md`.
