# berg:work Image agent CLI and MCP server

`bergwork-image-cli` runs the berg:work Image editor without its window, for scripts and AI agents. The engine page
(`page/entry.ts`) mounts the same `EditorController` the app mounts, in headless Chromium, so every operation goes
through the editor's own code: opening through the batch decoders (`openBatchFile`: PNG, JPEG, WebP, AVIF, TIFF, GIF,
camera RAW, PSD, `.fwimg`; not HEIC), the canvas commands of the Image menu (`cropDocument`, `rotateCanvasDocument`,
`resizeImage`), recipes (`applyRecipeToLayers`, `cropToAspect`) and the one export entry point of Export As
(`controller.exportFiles`). `bergwork-image-cli mcp` offers the same operations as MCP tools over stdio.

## Setup

```sh
npm ci                                   # repository root (Playwright, Vite, MCP SDK)
npm ci --prefix packages/image-editor    # the editor's own dependencies
npm run cli -w @bergwork/image -- info photo.jpg
```

The engine page is built into `cli/.build/` (gitignored) on the first call and again whenever a source of the editor,
the design base or the page changed (about 1 min). Chromium is Playwright's, or the newest headless shell in
`~/.cache/ms-playwright`, or `BERGWORK_IMAGE_CHROMIUM`.

## Commands

All commands accept `--json` and `--timeout <seconds>` (default 300). `-o` names the output; its extension picks the
format unless `--format` is given. An existing output is only replaced with `--force`; the input is never changed.

| Command | What it does |
| --- | --- |
| `info <file>` | Format, bytes, width, height, resolution, layers |
| `convert <file> -o out.webp [--quality 0-100] [--lossless] [--strip-metadata] [--matte #ffffff]` | Export As to PNG, JPEG, WebP, AVIF or TIFF |
| `resize <file> (--long-edge N \| --width N \| --height N \| --scale F) -o` | Image › Image Size (high-quality resampling, aspect kept) |
| `crop <file> (--rect x,y,w,h \| --aspect 16:9) -o` | Crop to a rectangle, or centred to an aspect ratio |
| `rotate <file> --angle 90\|180\|270 -o` | Image › Rotate (clockwise) |
| `apply-recipe <file> --recipe look.fwrecipe -o` | A recipe saved in the editor: filters, adjustments, crop, size |
| `batch <files…> --out-dir D --format webp [--aspect 1:1] [--long-edge N] [--recipe R] [--suffix -web]` | The same steps for many files; one failing file does not stop the rest |
| `bug-report [--summary …] [--steps …] [--file img]` | Issue text and link to the issue form; with a file only its format and size. Sends nothing. |
| `mcp` | MCP server over stdio (tools `image_info`, `image_convert`, `image_resize`, `image_crop`, `image_rotate`, `image_apply_recipe`, `image_batch`, `image_bug_report`) |

Exit codes as in the PDF CLI: 0 done, 1 failed, 2 usage (`bad-argument`, `output-exists`), 3 not applied
(`refused`, `unsupported`), 4 input (`input-unreadable`, `not-image`), 5 setup (`setup-missing`).

```json
{ "mcpServers": { "bergwork-image": { "command": "node", "args": ["/path/to/repo/apps/bergwork-image/cli/bin/bergwork-image-cli.mjs", "mcp"] } } }
```

## In the app

The installed app offers the same tools: `bergwork-image --mcp-stdio` (crates/agent-mcp; Help › Connect AI assistant
writes that entry). The command layer (`lib/commands.mjs`, I/O through `useIo`) and the engine page run in a hidden
window (`src-tauri/frontend/mcp.html` + `mcp-host.ts`, second entry of the desktop Vite build, tool list `mcp/tools.json`
from `lib/manifest.mjs`). Smoke test against a built binary: `scripts/mcp-smoke.mjs`.

## Limits

- **HEIC** does not open headless: Chromium has no HEIC decoder and the CLI has no desktop codec host (`unsupported`, exit 3).
- No flipping, background removal, retouching, text or single filters yet; filters and adjustments come only through
  a recipe saved in the editor.
- Each CLI call starts Chromium and mounts the editor (about 10–30 s); the MCP server keeps one page.

## Tests

`npm run test:cli -w @bergwork/image`: every command and the MCP server against synthetic PNGs; outputs are checked
by reading their headers in Node, not with the editor.
