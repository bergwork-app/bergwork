# Writer fixtures

Ordinary office documents as LibreOffice Writer exports them (subset TrueType fonts, a page header, paragraphs wrapped
by Writer), for specs that must see what a user sees on a real letter instead of a pdf-lib drawing. All text is
synthetic. Rebuild after editing the `.fodt`:

    soffice -env:UserInstallation=file:///tmp/lo-fixtures --headless --convert-to pdf --outdir . letter-header.fodt

- `letter-header.pdf`: one A4 letter, Liberation Sans 11 pt, a grey header line, address, bold subject, four
  paragraphs (two of three lines). Used by `pdf-text-selection-visible.spec.ts`.
- `coloured-box.pdf`: the same letter with two note boxes (Writer paragraph background: pale yellow `#fff2a8`, light
  blue `#cfe2f3`), three lines of text on each fill, as tight as the other paragraphs. Used by
  `pdf-text-selection-visible.spec.ts` (tint of a selected line and the edit mark on a coloured fill).
- `frame-grounds.pdf`: a notice with text on four grounds: white paper, a dark fill (`#1f2933`, white text), a photo
  (synthetic landscape as paragraph background, white bold caption) and an orange fill (`#f28c28`); each fill has a
  single line with room (full frame) and a tight paragraph (tint). Used by `pdf-selection-frame-two-tone.spec.ts`.
