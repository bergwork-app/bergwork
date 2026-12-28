// A page with a Square and a Circle another program wrote (PDF-XChange style): its /NM, /BBox in page coordinates and
// its own appearance (an orange box with a blue diagonal; a green disc with a dashed red cross) that PDFium's generated
// box or ellipse does not reproduce. Moving them must keep that drawing (pdf note undo-foreign-square-circle-appearance).
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';

export const FOREIGN_SHAPE_PAGE = Object.freeze({ width: 600, height: 400 });
export const FOREIGN_SQUARE_RECT = Object.freeze([98, 98, 202, 162]);
export const FOREIGN_CIRCLE_RECT = Object.freeze([348, 198, 482, 302]);
// Operators only the foreign appearances contain (PDFium draws neither the diagonal nor the dashed cross).
export const FOREIGN_SQUARE_MARK = '0 0 1 RG 2 w 100 100 m 200 160 l S';
export const FOREIGN_CIRCLE_MARK = '1 0 0 RG 1.5 w [4 2] 0 d';

// Four Bézier quarters of an ellipse inside the box.
function ellipsePath(left, bottom, right, top) {
  const k = 0.5523;
  const cx = (left + right) / 2;
  const cy = (bottom + top) / 2;
  const rx = (right - left) / 2;
  const ry = (top - bottom) / 2;
  return [
    `${cx + rx} ${cy} m`,
    `${cx + rx} ${cy + ry * k} ${cx + rx * k} ${cy + ry} ${cx} ${cy + ry} c`,
    `${cx - rx * k} ${cy + ry} ${cx - rx} ${cy + ry * k} ${cx - rx} ${cy} c`,
    `${cx - rx} ${cy - ry * k} ${cx - rx * k} ${cy - ry} ${cx} ${cy - ry} c`,
    `${cx + rx * k} ${cy - ry} ${cx + rx} ${cy - ry * k} ${cx + rx} ${cy} c h`,
  ].join(' ');
}

export async function createForeignShapeFixture() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([FOREIGN_SHAPE_PAGE.width, FOREIGN_SHAPE_PAGE.height]);
  const context = pdf.context;
  const squareAppearance = context.register(context.flateStream([
    'q 1 0.5 0 rg 100 100 100 60 re f Q',
    `q ${FOREIGN_SQUARE_MARK} Q`,
  ].join('\n'), { Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [...FOREIGN_SQUARE_RECT], Resources: {} }));
  const square = context.register(context.obj({
    Type: 'Annot', Subtype: 'Square', Rect: [...FOREIGN_SQUARE_RECT], C: [0, 0, 1], IC: [1, 0.5, 0], BS: { W: 2 },
    NM: PDFString.of('{3b9e70d2-pxc-square}'), T: PDFString.of('PDF-XChange user'), Subj: PDFString.of('Rectangle'),
    F: 4, AP: { N: squareAppearance },
  }));
  const circleAppearance = context.register(context.flateStream([
    `q 0.2 0.7 0.3 rg ${ellipsePath(350, 200, 480, 300)} f Q`,
    `q ${FOREIGN_CIRCLE_MARK} 360 250 m 470 250 l 415 205 m 415 295 l S Q`,
  ].join('\n'), { Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [...FOREIGN_CIRCLE_RECT], Resources: {} }));
  const circle = context.register(context.obj({
    Type: 'Annot', Subtype: 'Circle', Rect: [...FOREIGN_CIRCLE_RECT], C: [1, 0, 0], IC: [0.2, 0.7, 0.3],
    BS: { W: 1.5, S: 'D', D: [4, 2] }, NM: PDFString.of('{c41f0a88-pxc-ellipse}'), T: PDFString.of('PDF-XChange user'),
    Subj: PDFString.of('Ellipse'), F: 4, AP: { N: circleAppearance },
  }));
  page.node.set(PDFName.of('Annots'), context.obj([square, circle]));
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}
