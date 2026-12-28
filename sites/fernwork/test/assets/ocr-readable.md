OCR image fixture for native searchable-text tests.

`ocr-readable.png` is an original 1200 × 480 raster, rendered with Poppler at 144 dpi from a 600 × 240 pt PDF created with pdf-lib. It contains Helvetica text, with no embedded PDF text remaining after insertion as an image.

Recreation: create a 600 × 240 page, embed `StandardFonts.Helvetica`, draw `SEARCHABLE PDF` at x=50, y=150, size=36 and `Invoice 12345 - Contract reference` at x=50, y=100, size=22. Save the PDF; run `pdftoppm -singlefile -r 144 -png input.pdf test/assets/ocr-readable`.

The normal fixture generator embeds this checked-in PNG without requiring Poppler or canvas. It creates upright views at page rotations 0, 90 and 270 degrees. Tests require the actual words on every page and byte-identical Poppler page rasters before/after OCR.
