// @ts-check

// The version of a PDF project file (.bwpdf, `version` at its top, `projectVersion` on each document). Version 3
// (Umbau U1d4, 20.11.2026): text edits are keyed by the PDFium line (`<page>:txt:native:<stableId>`); a version 2 file
// holds PDF.js index keys the editor no longer reads, so its changes would not show and could still be exported.
// A project of another version, older or newer, is not opened; the file itself is only read, never changed.
//
// Raise the number when the saved shape changes in a way older files cannot be read with.

export const PDF_PROJECT_FILE_VERSION = 3;

/** '' when `project` (the parsed file) can be opened; otherwise the notice that says why not and what to do. */
export function pdfProjectVersionRefusal(project) {
  const version = project?.version;
  if (version === PDF_PROJECT_FILE_VERSION) return '';
  if (Number.isInteger(version) && version > PDF_PROJECT_FILE_VERSION) {
    return 'This PDF project comes from a newer version of the PDF editor and cannot be opened here. ' +
      'The file was not changed. Open it with that version.';
  }
  return 'This PDF project comes from an older version of the PDF editor and cannot be opened here. ' +
    'The file was not changed. Open the PDF itself again to keep working on it.';
}
