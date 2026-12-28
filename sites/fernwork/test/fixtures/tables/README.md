# Table fixtures

Synthetic workbooks for the Tables / Sheets viewer specs (`viewers-table-*.spec.ts`).

- `book.fods`: source (flat OpenDocument, written by hand): sheet "Umsatz" with a merged title row (A1:E1), German dates
  (DD.MM.YYYY), numbers with two decimals, formulas (`C3*D3`, `SUM(C3:C5)`) and umlauts; sheet "Kunden" with text,
  a postcode with a leading zero and a long note.
- `book.xlsx`, `book.ods`: the same workbook saved by LibreOffice 26.8 (`soffice --headless --convert-to xlsx|ods book.fods`),
  so the specs read files as an office suite writes them.
