# berg:work architecture

berg:work ships a PDF editor and an image editor, first as web apps on the website and later as native apps
(Tauri 2) for Windows, Linux and Android, the last one aimed at Googlebooks (Android-based laptops, sold in Germany
from 2026-10-05). The image editor is developed in this repository; the PDF editor is still taken over from
Fernwork (see below).

## Layout

berg:work lives in the Fernwork repository since 2026-10-31; the repository-wide map is the root `AGENTS.md`.

| Path | Owns |
| --- | --- |
| `apps/bergwork-pdf/` | berg:work PDF: host page and skin (`web/`), Tauri shell (`src-tauri/`), agent CLI (`cli/`), headless engine page, corpus and UI-matrix tests. `dist/` is assembled from `web/` and the editor built from `packages/pdf-editor` (see its README). |
| `apps/bergwork-image/` | berg:work Image: its window and the Tauri shell around `packages/image-editor`. |
| `packages/pdf-editor/` | The PDF editor of both products (Fernwork's PDF Tools and berg:work PDF). |
| `packages/image-editor/` | The image editor of both products (berg:work Image and Fernwork's Image Pro); grew from the MIT-licensed Compositor (`LICENSE.upstream`, parity in `parity.json`). |
| `packages/ui-bergwork/` | The design base: tokens, fonts and React components after the Himmel:CAD Builder UI lab, with a demo page (`npm run dev --workspace @bergwork/ui`). The image editor's panels use it too. |
| `packages/host-tauri/` | Host implementation shared by both apps: files, models, OCR, fonts, codecs, printing. |
| `packages/hardware-profile/` | Hardware identity, capabilities, budgets and device quirks (TypeScript side). |
| `crates/` | Native Rust code: the hardware profile and native compute (ONNX Runtime, OCR, codecs). |
| `sites/bergwork/` | Marketing site and download page; builds both web apps into `/app/`. |

## Editors

Both editors are shared packages: a feature or fix lands once and both products get it. A product mounts an editor in
its own window and names itself (`shell.product` for PDF, `product` for Image); its look comes from its own skin
(berg:work: `apps/bergwork-pdf/web/src/bergwork-pdf.css` maps the editor's `--pdf-*` tokens onto the design base).

Rules:

1. **Hosts, not forks of behaviour.** An editor receives a host object at mount time. The browser host keeps the
   web behaviour; the Tauri host maps the same capabilities to native code. Features that the native apps have and
   the browser does not are optional capabilities or registered modules, never `if (tauri)` branches inside the
   editor. Desktop-only is only what a browser cannot do: default PDF app, native printing, file system, agent panel.
2. **Each editor owns its contract.** Image editor: `packages/image-editor/src/platform/hosts/types.ts`; PDF editor:
   see `PDF-HOST-CONTRACT.md`. One Tauri host implements both contracts.
3. **berg:work's own code stays in `apps/` and `sites/bergwork/`**: its window, skin, desktop integration, packaging
   and website. Nothing in `packages/` names a product outside its brand module.

## Hardware and platforms

Platform differences are kept out of the editors and out of shared code paths:

- **Capabilities, not vendor checks.** Code asks "can this device do X", never "is this an AMD GPU". Device
  fixes are rules in one quirk file in `packages/hardware-profile`, generated into the Rust table, with a drift
  check (copied from Himmel:CAD ADR 0032 § 3).
- **One adapter per platform behind the same contract.** Browser (upstream), Tauri desktop, Tauri Android.
  The same contract tests run against every adapter, so an Android optimisation cannot change desktop or
  browser behaviour.
- **Truthful status.** The app shows which backend really runs (WebGPU, WebGL2 or software) and recovers from a
  lost GPU device through a persisted fallback.
- **Native where it pays.** Candidates: ONNX Runtime with NPU/GPU execution providers for background removal
  and OCR, native PDFium, codecs through the OS (HEIC through Android `ImageDecoder`, Windows WIC), no 4 GB
  WebAssembly memory limit for very large documents. Each native path keeps the WebAssembly path as fallback.

Known platform risks: WebKitGTK on Linux (slower canvas/WebGL, no WebGPU; if it is not good enough, Electron
with the same Rust core is the desktop fallback), Android WebView memory limits, x86_64 and arm64 builds for
Android, large models versus the Play Store's base-module size (Play Asset Delivery).

## Googlebook desktop quality

Google's desktop app quality guidelines
(https://developer.android.com/docs/quality-guidelines/adaptive-app-quality/experiences/desktop) are the
acceptance list for the Android builds. Most relevant for document editors: File_Handlers, File_Picker,
File_Management_Basics, Printing_Support, Multi-Instance, Drag_Drop_Support, Keyboard_Parity,
Input_Combinations, Custom_Cursors, Scrollbar_Display, Desktop_Menus, Offline_Support.

## Licence

Same Business Source License 1.1 as Fernwork and Himmel:CAD; see `LICENSING.md`. Tauri builds stay internal until
the owner's legal review is done.
