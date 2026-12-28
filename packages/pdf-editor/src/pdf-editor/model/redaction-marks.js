// Redaction marks in a file that no editing session writes: the original handed back unchanged, or a PDF put together from
// several files. A mark (/Redact) only says what is to go; what it covers stays readable until the mark is applied
// (interne Notiz redacted-content-left-in-the-file).

const letters = text => Uint8Array.from(text, letter => letter.charCodeAt(0));
const REDACT = letters('Redact'), PACKED = letters('ObjStm');
// What ends a name: white space or a delimiter.
const ENDS = new Set([...letters('()<>[]{}/%'), 0, 9, 10, 12, 13, 32]);

function names(view, name) {
  for (let slash = view.indexOf(0x2f); slash >= 0; slash = view.indexOf(0x2f, slash + 1)) {
    let at = slash + 1, same = 0;
    // A letter may be written as #xx.
    for (; same < name.length; same += 1) {
      if (view[at] === name[same]) at += 1;
      else if (view[at] === 0x23 && parseInt(String.fromCharCode(view[at + 1], view[at + 2]), 16) === name[same]) at += 3;
      else break;
    }
    if (same === name.length && (at >= view.length || ENDS.has(view[at]))) return true;
  }
  return false;
}

/** Cheap look at the bytes: false when no mark can be in them; else only a full read tells ("named" or "packed"). */
export function bytesMayHoldRedactionMarks(bytes) {
  if (names(bytes, REDACT)) return 'named';
  return names(bytes, PACKED) ? 'packed' : false;
}

/** How many marks each page has. */
export function redactionMarksByPage(PDFLib, pdf) {
  const name = key => PDFLib.PDFName.of(key);
  return pdf.getPages().map(page => {
    const annotations = pdf.context.lookup(page.node.get(name('Annots')));
    if (!(annotations instanceof PDFLib.PDFArray)) return 0;
    return annotations.asArray().filter(entry => {
      const annotation = pdf.context.lookup(entry);
      return annotation instanceof PDFLib.PDFDict && String(pdf.context.lookup(annotation.get(name('Subtype')))) === '/Redact';
    }).length;
  });
}

export const countMarks = byPage => byPage.reduce((sum, count) => sum + count, 0);

/** `mark` in the page as shown before turning, from its top left corner; `width` and `height`: that page's size. */
export function addRedactionMark(PDFLib, pdf, page, mark, { width, height, color = [0, 0, 0] }) {
  // The page shows its crop box, which need not start at 0/0, in its own unit.
  const media = page.getMediaBox(), crop = page.getCropBox();
  const left = Math.max(media.x, crop.x), bottom = Math.max(media.y, crop.y);
  const right = Math.min(media.x + media.width, crop.x + crop.width), top = Math.min(media.y + media.height, crop.y + crop.height);
  const across = (right - left) / width, down = (top - bottom) / height;
  const unit = Math.abs(across - down) < 0.001 ? across : 1;
  const box = [left + mark.x * unit, top - (mark.y + mark.h) * unit, left + (mark.x + mark.w) * unit, top - mark.y * unit];
  page.node.addAnnot(pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'Redact', F: 4, Rect: box, IC: color, C: color,
    QuadPoints: [box[0], box[3], box[2], box[3], box[0], box[1], box[2], box[1]],
  })));
}
