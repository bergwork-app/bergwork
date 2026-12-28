# berg:work branding

## Marks of the three apps

`logos/werkzeichen/projects.svg`, `pdf.svg` and `image.svg` are the masters of the app icons and of the marks next to the name:
direction A “Tinte”, a light tile with ink lines (Rückmeldung 2026-12-18, confirmed for all three apps on 2026-12-27); `*-bare.svg` is the
drawing without the tile. Nothing else is an app mark; the older low-poly and coloured marks of PDF and Image are gone on purpose.

```bash
node branding/bergwork/scripts/app-icons.mjs   # PDF and Image: every icon size, Android, favicon, checksums
```

Projects' icons are `tauri icon` of `projects.svg`. The small marks in the title bars are drawn in
`packages/ui-bergwork/schliff/brand/Brand.tsx`; tests beside it compare marks and icons with the masters.

## Umbrella brand

The low-poly master in `logos/source/` was approved on 2026-09-25 from `logos/proposals/2026-09-25/` (whose `generator/` rebuilds it);
since 2026-12-26 the website shows logo A (hammer and pick over a red peak, `sites/bergwork/src/assets/icons/bergwork-mark.svg`).

| Master | Role | SHA-256 |
| --- | --- | --- |
| `bergwork.svg` | Brand mark, Schlägel und Eisen | `029f31bf44ae1991f945b76ce4f5e54ed616515f1cac736a73fee68c42e7b727` |
| `bergwork-on-light.svg` | Brand mark for light backgrounds (grey edge strip) | `34cc17a566b0ddec2326395e16f9090400a236e7387f764cc8f1b3ea8f882630` |

`logos/generated/bergwork/` holds its app icon card on the ink plate `#0a0a0a`, rebuilt with
`python3 branding/bergwork/scripts/export-icons.py branding/bergwork/logos/source/bergwork.svg branding/bergwork/logos/generated/bergwork --plate '#0a0a0a'`.
