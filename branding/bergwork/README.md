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

`logos/bergwork.svg` is logo A, hammer and pick over a red peak (Rückmeldung 2026-12-26): the one mark for berg:work as a whole, used on
bergwork.app and never for a single app. The website reads it from here; its PNG and ICO sizes are in `sites/bergwork/src/assets/icons/`.

Earlier marks and wordmark fonts were removed on 2026-12-29.
