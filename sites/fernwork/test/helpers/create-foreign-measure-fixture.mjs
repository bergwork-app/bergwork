// A plan page with a distance measurement and a polygon another program wrote (PDF-XChange style): /NM of that
// program, /BBox in page coordinates, its own appearance (a dashed magenta line with a green caption box; an orange
// polygon with a blue diagonal) that looks nothing like Fernwork's. Undo of an edit must bring that picture back.
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';

export const FOREIGN_PLAN = Object.freeze({ width: 841.89, height: 595.28 });
// 141.732 pt = 50 mm on paper = 25.00 m at 1:500.
export const FOREIGN_LINE = Object.freeze({ from: Object.freeze({ x: 150, y: 300 }), to: Object.freeze({ x: 291.732, y: 300 }) });
export const FOREIGN_LINE_RECT = Object.freeze([140, 280, 302, 330]);
export const FOREIGN_POLYGON = Object.freeze([450, 300, 550, 300, 550, 380, 450, 380]);
export const FOREIGN_POLYGON_RECT = Object.freeze([445, 295, 555, 385]);
// Operators only the foreign appearances contain (Fernwork never draws magenta dashes or orange fills).
export const FOREIGN_LINE_MARK = '1 0 1 RG 3 w [6 3] 0 d';
export const FOREIGN_POLYGON_MARK = '1 0.5 0 rg';

const MEASURE_1_500 = {
  Type: 'Measure', Subtype: 'RL', R: PDFString.of('1 mm = 500 mm'),
  X: [{ Type: 'NumberFormat', U: PDFString.of('m'), C: 0.17638888888888887, D: 100, F: 'D' }],
  D: [{ Type: 'NumberFormat', U: PDFString.of('m'), C: 1, D: 100, F: 'D' }],
  A: [{ Type: 'NumberFormat', U: PDFString.of('sq m'), C: 1, D: 100, F: 'D' }],
};

export async function createForeignMeasureFixture() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([FOREIGN_PLAN.width, FOREIGN_PLAN.height]);
  page.drawLine({ start: FOREIGN_LINE.from, end: FOREIGN_LINE.to, thickness: 0.5 });
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const context = pdf.context;
  const { from, to } = FOREIGN_LINE;
  const lineAppearance = context.register(context.flateStream([
    `q ${FOREIGN_LINE_MARK} ${from.x} ${from.y} m ${to.x} ${to.y} l S Q`,
    `q 0.2 0.8 0.3 rg 180 308 82 16 re f Q`,
    'q BT /PXCHelv 11 Tf 0 0 0 rg 192 312 Td (25.00 m) Tj ET Q',
  ].join('\n'), {
    Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [...FOREIGN_LINE_RECT],
    Resources: { Font: { PXCHelv: font.ref } },
  }));
  const line = context.register(context.obj({
    Type: 'Annot', Subtype: 'Line', Rect: [...FOREIGN_LINE_RECT], L: [from.x, from.y, to.x, to.y],
    IT: 'LineDimension', Measure: MEASURE_1_500, C: [1, 0, 1], BS: { W: 3, S: 'D', D: [6, 3] },
    NM: PDFString.of('{6f1c2b9e-pxc-distance}'), T: PDFString.of('PDF-XChange user'),
    Subj: PDFString.of('Distance Measurement'), Contents: PDFString.of('25.00 m'), F: 4,
    AP: { N: lineAppearance },
  }));
  const [x1, y1, x2, , , y3] = FOREIGN_POLYGON;
  const polygonAppearance = context.register(context.flateStream([
    `q ${FOREIGN_POLYGON_MARK} ${x1} ${y1} m ${x2} ${y1} l ${x2} ${y3} l ${x1} ${y3} l h f Q`,
    `q 0 0 1 RG 2 w ${x1} ${y1} m ${x2} ${y3} l S Q`,
  ].join('\n'), {
    Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [...FOREIGN_POLYGON_RECT], Resources: {},
  }));
  const polygon = context.register(context.obj({
    Type: 'Annot', Subtype: 'Polygon', Rect: [...FOREIGN_POLYGON_RECT], Vertices: [...FOREIGN_POLYGON],
    C: [0, 0, 1], IC: [1, 0.5, 0], BS: { W: 2 }, NM: PDFString.of('{0a7d33c1-pxc-polygon}'),
    T: PDFString.of('PDF-XChange user'), Subj: PDFString.of('Polygon'), F: 4, AP: { N: polygonAppearance },
  }));
  page.node.set(PDFName.of('Annots'), context.obj([line, polygon]));
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}
