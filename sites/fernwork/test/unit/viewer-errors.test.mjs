import test from 'node:test';
import assert from 'node:assert/strict';
import { ViewerFileError, viewerFileErrorMessage } from '../../tools/js/viewers/viewer-errors.js';

test('viewers name the file and the format instead of library internals (w13 viewer errors)', () => {
  const raw = [
    new RangeError('Invalid typed array length: 35053904385'),
    new RangeError('Offset is outside the bounds of the DataView'),
    new TypeError("Cannot read properties of undefined (reading 'arguments')"),
    new Error("Can't find end of central directory : is this a zip file ? If it is, see https://stuk.github.io/jszip/documentation/howto/read_zip.html"),
    new Error(''),
    undefined,
  ];
  for (const error of raw) {
    assert.equal(viewerFileErrorMessage(error, { fileName: 'part.stl', format: 'STL' }),
      'Could not open “part.stl”: the file is damaged or is not a valid STL file.');
  }
  assert.equal(viewerFileErrorMessage(new ViewerFileError('it contains no drawing.'), { fileName: 'a.dxf', format: 'DXF' }),
    'Could not open “a.dxf”: it contains no drawing.');
  assert.equal(viewerFileErrorMessage(new Error('Unsupported format: .abc'), { fileName: 'x.abc' }), 'Could not open “x.abc”: Unsupported format: .abc.');
  assert.equal(viewerFileErrorMessage(new TypeError('x is undefined')), 'Could not open this file: the file is damaged or is not a valid file of this type.');
});

test('an SVG without viewBox gets one from its width and height (w13 svg viewer)', async () => {
  const { svgLengthToPx, viewBoxFromSize } = await import('../../tools/js/viewers/svg-size.js');
  assert.equal(viewBoxFromSize('320', '240'), '0 0 320 240');
  assert.equal(viewBoxFromSize('320px', ' 240.5px '), '0 0 320 240.5');
  assert.equal(viewBoxFromSize('210mm', '297mm'), '0 0 793.701 1122.52');
  assert.equal(svgLengthToPx('1in'), 96);
  assert.equal(svgLengthToPx('72pt'), 96);
  for (const value of ['100%', '10em', 'auto', '', null, '-5', '0', 'abc']) assert.equal(svgLengthToPx(value), null, String(value));
  assert.equal(viewBoxFromSize('100%', '240'), null);
});
