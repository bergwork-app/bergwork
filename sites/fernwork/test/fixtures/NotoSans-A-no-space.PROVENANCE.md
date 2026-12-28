This test-only font is a deterministic subset of the repository dependency
`@embedpdf/fonts-latin/fonts/NotoSans-Regular.ttf`.

- Source SHA-256: `FE8C022F48D8DD29F17B744D16F9346F4357E16F7D4F7BE58B000AE7C291B614`
- Output SHA-256: `D32929E167F033B64AC6C3C41F8D34C6F5DE1DB4F1E2DA7AD1B186E95608436D`
- Tool: fontTools 4.59.2
- Command: `pyftsubset NotoSans-Regular.ttf --unicodes=U+0041 --no-recommended-glyphs --notdef-glyph --notdef-outline --layout-features=`
- Resulting cmap: U+0041 only; glyph order: `.notdef`, `A`
- License: SIL Open Font License 1.1, retained at
  `tools/vendor/pdf-tools/fallback-fonts/LICENSE-NOTO.txt`.

The missing U+0020 mapping is intentional: it proves that reusable-font shaping
selects a real space glyph from the next covering fallback instead of emitting
the subset font's `.notdef` glyph with a misleading ToUnicode space mapping.
