import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { Base14EligibilityError, encodeEligibleBase14Range } from '../../../../../packages/pdf-editor/src/pdf-editor/text/base14-range-encoding.js';

const absent = { embedded:false, fontFilePresent:false, fontDescriptorPresent:false,
  widthsPresent:false, firstCharPresent:false, lastCharPresent:false, toUnicodePresent:false };
const base = { ...absent, subtype: 'Type1', baseFont: '/Helvetica', encoding: '/WinAnsiEncoding' };

test('encodes exact WinAnsi and StandardEncoding character codes', () => {
  const win = encodeEligibleBase14Range('Café € —', base);
  assert.equal(win.baseFont, 'Helvetica');
  assert.deepEqual([...win.bytes], [67,97,102,233,32,128,32,151]);
  const standard = encodeEligibleBase14Range('‘A’ `\'', {
    ...absent, subtype: 'Type1', baseFont: 'Times-Italic', encoding: 'StandardEncoding',
  });
  assert.deepEqual([...standard.bytes], [96,65,39,32,193,169]);
});

test('accepts all twelve exact text Base14 faces without family guessing', () => {
  for (const baseFont of [
    'Helvetica','Helvetica-Bold','Helvetica-Oblique','Helvetica-BoldOblique',
    'Times-Roman','Times-Bold','Times-Italic','Times-BoldItalic',
    'Courier','Courier-Bold','Courier-Oblique','Courier-BoldOblique',
  ]) assert.equal(encodeEligibleBase14Range('A', { ...absent, subtype:'Type1', baseFont, encoding:null }).baseFont, baseFont);
  assert.throws(() => encodeEligibleBase14Range('A', { ...absent, subtype:'Type1', baseFont:'NotoSans' }),
    error => error instanceof Base14EligibilityError && error.code === 'not-base14');
  assert.throws(() => encodeEligibleBase14Range('A', { ...absent, subtype:'Type1', baseFont:'ABCDEF+Helvetica' }), /exact Helvetica/);
});

test('rejects ambiguous dictionaries, custom metrics and unsupported text', () => {
  for (const evidence of [
    { ...base, encoding: { BaseEncoding:'WinAnsiEncoding', Differences:[] } },
    { ...base, embedded:true }, { ...base, fontDescriptorPresent:true },
    { ...base, widthsPresent:true }, { ...base, firstCharPresent:true },
    { ...base, toUnicodePresent:true }, { ...base, encoding:'MacRomanEncoding' },
  ]) assert.throws(() => encodeEligibleBase14Range('A', evidence), Base14EligibilityError);
  assert.throws(() => encodeEligibleBase14Range('A', { subtype:'Type1', baseFont:'Helvetica' }),
    error => error.code === 'incomplete-evidence');
  assert.throws(() => encodeEligibleBase14Range('A', { ...absent, subtype:'Type1', baseFont:'Helvetica' }),
    error => error.code === 'incomplete-evidence');
  assert.throws(() => encodeEligibleBase14Range('A\nB', base), error => error.code === 'layout-control');
  assert.throws(() => encodeEligibleBase14Range('😀', base), error => error.code === 'unencodable-character');
  for (const value of ['\u00a0','\u00ad']) {
    assert.throws(() => encodeEligibleBase14Range(value, base), error => error.code === 'unencodable-character');
  }
  assert.throws(() => encodeEligibleBase14Range('\ud800', base), error => error.code === 'layout-control');
});

test('every emitted byte agrees with the bundled PDF.js authoritative encoding tables', () => {
  const source = readFileSync(new URL('../../../tools/vendor/pdf-runtime/pdf.worker.min.mjs', import.meta.url), 'utf8');
  const arrays = source.match(/hi=(\[[^;]+?\]),li=(\[[^;]+?\]),Bi=/u);
  assert.ok(arrays);
  const standard = JSON.parse(arrays[1]);
  const winAnsi = JSON.parse(arrays[2]);
  assert.equal(standard.length, 256);
  assert.equal(winAnsi.length, 256);
  const asciiNames = ['space','exclam','quotedbl','numbersign','dollar','percent','ampersand','quotesingle',
    'parenleft','parenright','asterisk','plus','comma','hyphen','period','slash',
    ...['zero','one','two','three','four','five','six','seven','eight','nine'],
    'colon','semicolon','less','equal','greater','question','at',
    ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'bracketleft','backslash','bracketright','asciicircum','underscore','grave',
    ...'abcdefghijklmnopqrstuvwxyz', 'braceleft','bar','braceright','asciitilde'];
  for (let scalar=0x20; scalar<=0x7e; scalar++) {
    const expected = asciiNames[scalar-0x20];
    assert.equal(winAnsi[encodeEligibleBase14Range(String.fromCodePoint(scalar), base).bytes[0]], expected);
  }
  const specialNames = new Map([
    [0x20ac,'Euro'],[0x201a,'quotesinglbase'],[0x0192,'florin'],[0x201e,'quotedblbase'],[0x2026,'ellipsis'],
    [0x2020,'dagger'],[0x2021,'daggerdbl'],[0x02c6,'circumflex'],[0x2030,'perthousand'],[0x0160,'Scaron'],
    [0x2039,'guilsinglleft'],[0x0152,'OE'],[0x017d,'Zcaron'],[0x2018,'quoteleft'],[0x2019,'quoteright'],
    [0x201c,'quotedblleft'],[0x201d,'quotedblright'],[0x2022,'bullet'],[0x2013,'endash'],[0x2014,'emdash'],[0x02dc,'tilde'],
    [0x2122,'trademark'],[0x0161,'scaron'],[0x203a,'guilsinglright'],[0x0153,'oe'],[0x017e,'zcaron'],[0x0178,'Ydieresis'],
  ]);
  for (const [scalar, expected] of specialNames) {
    const code=encodeEligibleBase14Range(String.fromCodePoint(scalar),base).bytes[0];
    assert.equal(winAnsi[code],expected);
  }
  const winLatinNames=('space exclamdown cent sterling currency yen brokenbar section dieresis copyright ordfeminine guillemotleft logicalnot hyphen registered macron degree plusminus twosuperior threesuperior acute mu paragraph periodcentered cedilla onesuperior ordmasculine guillemotright onequarter onehalf threequarters questiondown Agrave Aacute Acircumflex Atilde Adieresis Aring AE Ccedilla Egrave Eacute Ecircumflex Edieresis Igrave Iacute Icircumflex Idieresis Eth Ntilde Ograve Oacute Ocircumflex Otilde Odieresis multiply Oslash Ugrave Uacute Ucircumflex Udieresis Yacute Thorn germandbls agrave aacute acircumflex atilde adieresis aring ae ccedilla egrave eacute ecircumflex edieresis igrave iacute icircumflex idieresis eth ntilde ograve oacute ocircumflex otilde odieresis divide oslash ugrave uacute ucircumflex udieresis yacute thorn ydieresis').split(' ');
  assert.deepEqual(winAnsi.slice(0xa0),winLatinNames);
  for(let scalar=0xa1;scalar<=0xff;scalar++) {
    if(scalar===0xad) continue;
    assert.equal(encodeEligibleBase14Range(String.fromCodePoint(scalar),base).bytes[0],scalar);
  }
  const standardEvidence={...base,encoding:'StandardEncoding'};
  for (let scalar=0x20;scalar<=0x7e;scalar++) {
    const character=String.fromCodePoint(scalar);
    if ([0x27,0x60].includes(scalar)) continue;
    const code=encodeEligibleBase14Range(character,standardEvidence).bytes[0];
    assert.equal(standard[code],asciiNames[scalar-0x20]);
  }
  assert.equal(standard[encodeEligibleBase14Range('\u2019',standardEvidence).bytes[0]],'quoteright');
  assert.equal(standard[encodeEligibleBase14Range('\u2018',standardEvidence).bytes[0]],'quoteleft');
  assert.equal(standard[encodeEligibleBase14Range("'",standardEvidence).bytes[0]],'quotesingle');
  assert.equal(standard[encodeEligibleBase14Range('`',standardEvidence).bytes[0]],'grave');
  const standardExtended=[
    [0x00a1,161,'exclamdown'],[0x00a2,162,'cent'],[0x00a3,163,'sterling'],[0x2044,164,'fraction'],[0x00a5,165,'yen'],[0x0192,166,'florin'],
    [0x00a7,167,'section'],[0x00a4,168,'currency'],[0x0027,169,'quotesingle'],[0x201c,170,'quotedblleft'],[0x00ab,171,'guillemotleft'],[0x2039,172,'guilsinglleft'],
    [0x203a,173,'guilsinglright'],[0xfb01,174,'fi'],[0xfb02,175,'fl'],[0x2013,177,'endash'],[0x2020,178,'dagger'],[0x2021,179,'daggerdbl'],
    [0x00b7,180,'periodcentered'],[0x00b6,182,'paragraph'],[0x2022,183,'bullet'],[0x201a,184,'quotesinglbase'],[0x201e,185,'quotedblbase'],[0x201d,186,'quotedblright'],
    [0x00bb,187,'guillemotright'],[0x2026,188,'ellipsis'],[0x2030,189,'perthousand'],[0x00bf,191,'questiondown'],[0x0060,193,'grave'],[0x00b4,194,'acute'],
    [0x02c6,195,'circumflex'],[0x02dc,196,'tilde'],[0x00af,197,'macron'],[0x02d8,198,'breve'],[0x02d9,199,'dotaccent'],[0x00a8,200,'dieresis'],
    [0x02da,202,'ring'],[0x00b8,203,'cedilla'],[0x02dd,205,'hungarumlaut'],[0x02db,206,'ogonek'],[0x02c7,207,'caron'],[0x2014,208,'emdash'],
    [0x00c6,225,'AE'],[0x00aa,227,'ordfeminine'],[0x0141,232,'Lslash'],[0x00d8,233,'Oslash'],[0x0152,234,'OE'],[0x00ba,235,'ordmasculine'],
    [0x00e6,241,'ae'],[0x0131,245,'dotlessi'],[0x0142,248,'lslash'],[0x00f8,249,'oslash'],[0x0153,250,'oe'],[0x00df,251,'germandbls'],
  ];
  for(const [scalar,expectedCode,expectedName] of standardExtended) {
    const code=encodeEligibleBase14Range(String.fromCodePoint(scalar),standardEvidence).bytes[0];
    assert.equal(code,expectedCode); assert.equal(standard[code],expectedName);
  }
});

test('bounds input before scalar and output allocation', () => {
  assert.throws(() => encodeEligibleBase14Range('A'.repeat(256 * 1024 + 1), base),
    error => error.code === 'resource-limit');
});
