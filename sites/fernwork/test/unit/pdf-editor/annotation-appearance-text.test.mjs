import assert from 'node:assert/strict';
import test from 'node:test';
import { degrees, PDFDocument, PDFName } from 'pdf-lib';
import { encodeVerifiedIdentityCidText, prepareAnnotationAppearanceText, unwrapAnnotationAppearanceText } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/annotation-appearance-text.js';

const verifiedIdentityOptions = {
  provenance: { kind: 'verified-unicode-glyph-map-v1', sourceChecksum: 0x12345678 },
  fontProgramSha256: 'a'.repeat(64),
  mappings: [[0x41, 13], [0x42, 3], [0xe9, 44], [0x1f600, 511]],
};

test('encodes exact verified Identity-H CIDs without an ASCII or length shortcut', () => {
  assert.deepEqual([...encodeVerifiedIdentityCidText('ABé😀', {
    ...verifiedIdentityOptions, glyphIds: [13, 3, 44, 511],
  })], [13, 3, 44, 511]);
  assert.deepEqual([...encodeVerifiedIdentityCidText('A'.repeat(100), {
    ...verifiedIdentityOptions, glyphIds: Array(100).fill(13),
  })], Array(100).fill(13));
  assert.deepEqual([...encodeVerifiedIdentityCidText('', { ...verifiedIdentityOptions, glyphIds: [] })], []);
});

test('rejects unmapped text, layout controls, malformed Unicode and unverified provenance', () => {
  assert.throws(() => encodeVerifiedIdentityCidText('C', { ...verifiedIdentityOptions, glyphIds: [1] }), /U\+43/);
  assert.throws(() => encodeVerifiedIdentityCidText('A\nB', { ...verifiedIdentityOptions, glyphIds: [13, 1, 3] }), /text-layout operation/);
  assert.throws(() => encodeVerifiedIdentityCidText('\ud800', { ...verifiedIdentityOptions, glyphIds: [1] }), /control characters/);
  assert.throws(() => encodeVerifiedIdentityCidText('A', {
    ...verifiedIdentityOptions, glyphIds: [13], provenance: { kind: 'guessed', sourceChecksum: 1 },
  }), /provenance/);
  assert.throws(() => encodeVerifiedIdentityCidText('A', {
    ...verifiedIdentityOptions, glyphIds: [13], fontProgramSha256: 'not-a-hash',
  }), /font program identity/);
  assert.throws(() => encodeVerifiedIdentityCidText('AB', {
    ...verifiedIdentityOptions, glyphIds: [13, 13],
  }), /requires shaping/);
  assert.throws(() => encodeVerifiedIdentityCidText('A'.repeat(262145), {
    ...verifiedIdentityOptions, glyphIds: [],
  }), /allocation exceeds/);
});

test('rejects conflicting Unicode and CID mappings instead of choosing a substitute', () => {
  assert.throws(() => encodeVerifiedIdentityCidText('A', {
    ...verifiedIdentityOptions, glyphIds: [13], mappings: [[0x41, 13], [0x41, 14]],
  }), /ambiguous/);
  assert.throws(() => encodeVerifiedIdentityCidText('A', {
    ...verifiedIdentityOptions, glyphIds: [13], mappings: [[0x41, 13], [0x42, 13]],
  }), /ambiguous/);
  assert.throws(() => encodeVerifiedIdentityCidText('A', {
    ...verifiedIdentityOptions, glyphIds: [13], mappings: [[0x41, 0]],
  }), /invalid scalar or identity CID/);
});

async function fragment() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([240, 60]);
  page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream('0 0 1 RG 4 4 m 236 56 l S')));
  page.node.set(PDFName.of('Resources'), pdf.context.obj({}));
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}
function owned(pdf) {
  const xobjects = pdf.getPage(0).node.Resources().lookup(PDFName.of('XObject'));
  const marker = pdf.context.lookup(xobjects.get(PDFName.of('EPDFWRAP')));
  const originals = marker.dict.lookup(PDFName.of('Resources')).lookup(PDFName.of('XObject'));
  return { marker, original: pdf.context.lookup(originals.get(PDFName.of('FWAppearanceTextOriginal'))) };
}

test('text appearance envelope prepares and unwraps repeatedly without nesting growth', async () => {
  const source = await fragment();
  const first = await prepareAnnotationAppearanceText(source);
  const unwrapped = await unwrapAnnotationAppearanceText(first);
  const second = await prepareAnnotationAppearanceText(unwrapped);
  assert.ok(first.length > source.length);
  assert.ok(Math.abs(second.length - first.length) < 64);
  assert.deepEqual(await unwrapAnnotationAppearanceText(second), unwrapped);
});

test('text appearance envelope rejects an unowned fragment', async () => {
  const source = await fragment();
  await assert.rejects(() => unwrapAnnotationAppearanceText(source), /owned marker missing/);
});

test('scratch appearance envelopes do not generate wall-clock metadata', async () => {
  const source = await fragment();
  const prepared = await prepareAnnotationAppearanceText(source);
  const unwrapped = await unwrapAnnotationAppearanceText(prepared);
  for (const bytes of [prepared, unwrapped]) {
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    assert.equal(pdf.context.trailerInfo.Info, undefined,
      'Generated scratch metadata would change byte identity across clock seconds.');
  }
});

test('text appearance envelope rejects tampered marker content', async () => {
  const prepared = await prepareAnnotationAppearanceText(await fragment());
  const pdf = await PDFDocument.load(prepared);
  const resources = pdf.getPage(0).node.Resources().lookup(PDFName.of('XObject'));
  const marker = pdf.context.lookup(resources.get(PDFName.of('EPDFWRAP')));
  marker.dict.set(PDFName.of('FWAppearanceTextVersion'), pdf.context.obj(2));
  const tampered = new Uint8Array(await pdf.save({ useObjectStreams: false }));
  await assert.rejects(() => unwrapAnnotationAppearanceText(tampered), /invalid owned marker/);
});

for (const [label, content] of [
  ['outer transform', 'q 1 0 0 1 1 0 cm /EPDFWRAP Do Q'],
  ['unbalanced paint path', '/EPDFWRAP Do'],
  ['additional paint content', 'q /EPDFWRAP Do Q 0 0 m 1 1 l S'],
]) test(`text appearance envelope rejects ${label}`, async () => {
  const pdf = await PDFDocument.load(await prepareAnnotationAppearanceText(await fragment()));
  pdf.getPage(0).node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(content)));
  const bytes = new Uint8Array(await pdf.save({ useObjectStreams: false }));
  await assert.rejects(() => unwrapAnnotationAppearanceText(bytes), /non-canonical|marker is not/);
});

test('text appearance envelope rejects an alternative resource pointer', async () => {
  const pdf = await PDFDocument.load(await prepareAnnotationAppearanceText(await fragment()));
  const xobjects = pdf.getPage(0).node.Resources().lookup(PDFName.of('XObject'));
  xobjects.set(PDFName.of('OTHER'), xobjects.get(PDFName.of('EPDFWRAP')));
  const bytes = new Uint8Array(await pdf.save({ useObjectStreams: false }));
  await assert.rejects(() => unwrapAnnotationAppearanceText(bytes), /marker is not|unexpected/);
});

test('text appearance envelope rejects a falsified original form', async () => {
  const pdf = await PDFDocument.load(await prepareAnnotationAppearanceText(await fragment()));
  owned(pdf).original.dict.set(PDFName.of('FWAppearanceTextVersion'), pdf.context.obj(1));
  const bytes = new Uint8Array(await pdf.save({ useObjectStreams: false }));
  await assert.rejects(() => unwrapAnnotationAppearanceText(bytes), /ambiguous ownership/);
});

test('text appearance envelope rejects extra native ExtGState keys', async () => {
  const pdf = await PDFDocument.load(await prepareAnnotationAppearanceText(await fragment()));
  const page = pdf.getPage(0), markerRef = page.node.Resources().lookup(PDFName.of('XObject')).get(PDFName.of('EPDFWRAP'));
  page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream('q 1 w 0 J 0 j /GS gs q /FXX Do Q Q')));
  page.node.set(PDFName.of('Resources'), pdf.context.obj({
    XObject: { FXX: markerRef }, ExtGState: { GS: { BM: 'Normal', CA: 1, ca: 1, SMask: 'None' } },
  }));
  const bytes = new Uint8Array(await pdf.save({ useObjectStreams: false }));
  await assert.rejects(() => unwrapAnnotationAppearanceText(bytes), /non-canonical native envelope/);
});

test('text appearance envelope accepts only the explicit default native miter operator', async () => {
  const prepared = await prepareAnnotationAppearanceText(await fragment());
  const pdf = await PDFDocument.load(prepared);
  const page = pdf.getPage(0);
  const markerRef = page.node.Resources().lookup(PDFName.of('XObject')).get(PDFName.of('EPDFWRAP'));
  page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(
    'q 1 w 0 J 0 j 10 M /GS gs q /FXX Do Q Q',
  )));
  page.node.set(PDFName.of('Resources'), pdf.context.obj({
    XObject: { FXX: markerRef }, ExtGState: { GS: { BM: 'Normal', CA: 1, ca: 1 } },
  }));
  const accepted = new Uint8Array(await pdf.save({ useObjectStreams: false }));
  await unwrapAnnotationAppearanceText(accepted);
  const altered = await PDFDocument.load(accepted);
  altered.getPage(0).node.set(PDFName.of('Contents'), altered.context.register(
    altered.context.flateStream('q 1 w 0 J 0 j 9 M /GS gs q /FXX Do Q Q'),
  ));
  const alteredBytes = new Uint8Array(await altered.save({ useObjectStreams: false }));
  await assert.rejects(
    () => unwrapAnnotationAppearanceText(alteredBytes),
    /non-canonical native envelope/,
  );
});

for (const [label, mutate] of [
  ['marker bounds', (pdf, marker) => marker.dict.set(PDFName.of('BBox'), pdf.context.obj([0,0,239,60]))],
  ['original bounds', (pdf, _marker, original) => original.dict.set(PDFName.of('BBox'), pdf.context.obj([1,0,240,60]))],
  ['original matrix', (pdf, _marker, original) => original.dict.set(PDFName.of('Matrix'), pdf.context.obj([1,0,0,1,1,0]))],
  ['original group', (pdf, _marker, original) => original.dict.set(PDFName.of('Group'), pdf.context.obj({S:'Transparency'}))],
  ['wrong subtype', (_pdf, marker) => marker.dict.set(PDFName.of('Subtype'), PDFName.of('Image'))],
  ['wrong form type', (pdf, marker) => marker.dict.set(PDFName.of('FormType'), pdf.context.obj(2))],
]) test(`text appearance envelope rejects ${label}`, async () => {
  const pdf = await PDFDocument.load(await prepareAnnotationAppearanceText(await fragment()));
  const { marker, original } = owned(pdf); mutate(pdf, marker, original);
  const bytes = new Uint8Array(await pdf.save({ useObjectStreams: false }));
  await assert.rejects(() => unwrapAnnotationAppearanceText(bytes));
});

for (const [label, mutate] of [
  ['page rotation', page => page.setRotation(degrees(90))],
  ['separate crop', page => page.setCropBox(1, 0, 239, 60)],
  ['user unit', (page, pdf) => page.node.set(PDFName.of('UserUnit'), pdf.context.obj(2))],
]) test(`text appearance preparation rejects ${label}`, async () => {
  const pdf = await PDFDocument.load(await fragment()); mutate(pdf.getPage(0), pdf);
  const bytes = new Uint8Array(await pdf.save({ useObjectStreams: false }));
  await assert.rejects(() => prepareAnnotationAppearanceText(bytes));
});
