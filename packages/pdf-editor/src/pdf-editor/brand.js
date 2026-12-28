// The product the editor runs in. One editor serves Fernwork's PDF Tools (fernwork.net) and berg:work PDF
// (bergwork.app and the desktop app); the host names its product at mount (`shell.product`, see mount() in
// pdf-tools-shell.jsx). Everything that differs between the two lives here: the names users read, the marks the
// editor writes into PDFs and the keys of its settings. Without a product the editor is Fernwork's.

const PRODUCTS = Object.freeze({
  fernwork: Object.freeze({
    id: 'fernwork',
    // "Fernwork edits a decrypted copy", "set in Fernwork".
    name: 'Fernwork',
    // Where berg:work says "berg:work PDF" ("Close other … tabs", "open it locally in …").
    appName: 'Fernwork',
    // Project files and their description ("Fernwork PDF project").
    pdfName: 'Fernwork PDF',
    windowTitle: label => `${label || 'PDF Tools'} - PDF Tools | Fernwork`,
    // Prefix of the /NM names of the annotations this product creates (measures, markups, replies, XFDF imports).
    mark: 'fernwork',
    settings: Object.freeze({ measure: 'oo-pdf-measure-settings', commentTools: 'oo-pdf-comment-tools', shapeTools: 'oo-pdf-shape-tools' }),
  }),
  bergwork: Object.freeze({
    id: 'bergwork',
    name: 'berg:work',
    appName: 'berg:work PDF',
    pdfName: 'berg:work PDF',
    windowTitle: label => `${label || 'PDF Tools'} - berg:work PDF`,
    mark: 'bergwork',
    settings: Object.freeze({ measure: 'bergwork.pdf.measure', commentTools: 'bergwork.pdf.comment-tools', shapeTools: 'bergwork.pdf.shape-tools' }),
  }),
});

// The desktop app must also find the markers left by an earlier launch.
export const CLOSED_JOURNAL = 'bergwork:pdf:closed-journal:';

let current = PRODUCTS.fernwork;

/** Sets the product for this page; unknown ids keep Fernwork. */
export function setProduct(id) {
  current = PRODUCTS[id] || PRODUCTS.fernwork;
  return current;
}

/** The product this page runs as. */
export function product() {
  return current;
}

/** /NM prefix for a new annotation of `kind` ('measure', 'markup', 'reply', 'xfdf'). */
export function annotationName(kind) {
  return `${current.mark}-${kind}-`;
}

/**
 * Whether an /NM name was written by either product: files saved by Fernwork and by berg:work stay editable in both,
 * so readers accept every product's prefix, while writers use their own (annotationName).
 */
export function isOwnAnnotationName(nm, kind) {
  return typeof nm === 'string' && Object.values(PRODUCTS).some(entry => nm.startsWith(`${entry.mark}-${kind}-`));
}

/** The viewport name a product writes for a scale set in the editor ("Fernwork scale"). */
export function scaleViewportName() {
  return `${current.name} scale`;
}

export function isOwnScaleViewportName(name) {
  return Object.values(PRODUCTS).some(entry => name === `${entry.name} scale`);
}
