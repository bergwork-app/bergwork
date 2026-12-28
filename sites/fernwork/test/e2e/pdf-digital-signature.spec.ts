import { test, expect, type TestInfo } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as PDFLibRuntime from 'pdf-lib';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  LineCapStyle,
  degrees,
  rgb,
} from 'pdf-lib';
import { availableCommand, fixturePath, openPdfTools, pathBar, pathMenuItem, selectDrawerTool, selectPdfTool, uploadPdf, validatePdfWithExternalReaders, selectAllObjects, setSelectableType, clickDocTab } from './util';
import { revision, surfaceOf } from './support/text-over-shape';

const PASSWORD = 'fernwork-e2e-password';
const PDFSIG_AVAILABLE = availableCommand('pdfsig', ['-v']);

async function loadSigningModule() {
  (globalThis as typeof globalThis & { PDFLib: typeof PDFLibRuntime }).PDFLib = PDFLibRuntime;
  return import('../../../../packages/pdf-editor/src/pdf-digital-signature.js');
}

/** `okStatus`: exit codes that are an answer, not a failure (pdfsig ≥ 26.08 exits 1 when a signature is invalid). */
function run(command: string, args: string[], okStatus: number[] = [0]) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.error || !okStatus.includes(result.status ?? -1)) {
    throw new Error(`${command} failed (${result.status}):\n${result.stderr || result.stdout || result.error?.message}`);
  }
  return `${result.stdout || ''}${result.stderr || ''}`;
}

function generateSigningCredential(testInfo: TestInfo, commonName = 'Fernwork E2E Signer') {
  const directory = testInfo.outputPath('credential');
  mkdirSync(directory, { recursive: true });
  const key = join(directory, 'private-key.pem');
  const certificate = join(directory, 'certificate.pem');
  const pkcs12 = join(directory, 'certificate.p12');
  run('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-nodes', '-days', '2',
    '-subj', `/CN=${commonName}/O=Fernwork QA`,
    '-addext', 'keyUsage=critical,digitalSignature',
    '-keyout', key,
    '-out', certificate,
  ]);
  run('openssl', [
    'pkcs12', '-export', '-inkey', key, '-in', certificate,
    '-out', pkcs12, '-passout', `pass:${PASSWORD}`,
  ]);
  return { key, certificate, pkcs12 };
}

function decodeDerLength(bytes: Buffer, offset: number) {
  const marker = bytes[offset];
  if (marker < 0x80) return { length: marker, next: offset + 1 };
  const count = marker & 0x7f;
  if (!count || count > 4) throw new Error('Unsupported DER length in RSA test key.');
  let length = 0;
  for (let index = 0; index < count; index += 1) length = (length * 256) + bytes[offset + 1 + index];
  return { length, next: offset + 1 + count };
}

function createInconsistentRsaPrivateKey(testInfo: TestInfo, privateKeyPath: string) {
  const derPath = testInfo.outputPath('inconsistent-private-key.der');
  const pemPath = testInfo.outputPath('inconsistent-private-key.pem');
  run('openssl', ['rsa', '-in', privateKeyPath, '-traditional', '-outform', 'DER', '-out', derPath]);
  const der = Buffer.from(readFileSync(derPath));
  expect(der[0]).toBe(0x30);
  const sequence = decodeDerLength(der, 1);
  let offset = sequence.next;
  const integers: Array<{ start: number; length: number }> = [];
  for (let index = 0; index < 9; index += 1) {
    if (der[offset] !== 0x02) throw new Error('Malformed RSA test key.');
    const value = decodeDerLength(der, offset + 1);
    integers.push({ start: value.next, length: value.length });
    offset = value.next + value.length;
  }
  const dP = integers[6];
  der[dP.start + dP.length - 1] ^= 0x01;
  const base64 = der.toString('base64').match(/.{1,64}/g)?.join('\n') || '';
  writeFileSync(pemPath, `-----BEGIN RSA PRIVATE KEY-----\n${base64}\n-----END RSA PRIVATE KEY-----\n`);
  return pemPath;
}

function createUnsignedByteRangeTextFixture(testInfo: TestInfo) {
  const source = readFileSync(fixturePath('text-basic.pdf'));
  const startXref = source.lastIndexOf(Buffer.from('startxref', 'ascii'));
  expect(startXref).toBeGreaterThan(0);
  const output = testInfo.outputPath('unsigned-byte-range-text.pdf');
  writeFileSync(output, Buffer.concat([
    source.subarray(0, startXref),
    Buffer.from('% /ByteRange [0 1 2 3] is ordinary unsigned document text\n', 'ascii'),
    source.subarray(startXref),
  ]));
  return output;
}

async function createCompoundPathFixture(path: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  page.setRotation(degrees(90));
  page.drawSvgPath(
    'M 0 0 L 72 0 L 72 42 L 0 42 Z M 155 8 C 182 -18 218 68 250 12 L 286 48',
    {
      x: 118,
      y: 620,
      scale: 1.25,
      rotate: degrees(17),
      borderColor: rgb(0.08, 0.3, 0.78),
      borderWidth: 3.5,
      borderDashArray: [9, 4, 2, 4],
      borderDashPhase: 3,
      borderLineCap: LineCapStyle.Round,
    },
  );
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

function signatureByteRange(bytes: Buffer) {
  const source = bytes.toString('latin1');
  const matches = [...source.matchAll(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g)];
  expect(matches).toHaveLength(1);
  return matches[0].slice(1).map(Number);
}

function signatureByteRanges(bytes: Buffer) {
  const source = bytes.toString('latin1');
  return [...source.matchAll(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g)]
    .map(match => match.slice(1).map(Number));
}

function verifySignatureWithOpenSsl(bytes: Buffer, byteRange: number[], testInfo: TestInfo, label: string) {
  const signedContent = Buffer.concat([
    bytes.subarray(byteRange[0], byteRange[0] + byteRange[1]),
    bytes.subarray(byteRange[2], byteRange[2] + byteRange[3]),
  ]);
  const paddedCms = Buffer.from(bytes.subarray(byteRange[1] + 1, byteRange[2] - 1).toString('ascii'), 'hex');
  const cms = paddedCms.subarray(0, cmsDerLength(paddedCms));
  const contentPath = testInfo.outputPath(`${label}-content.bin`);
  const cmsPath = testInfo.outputPath(`${label}-signature.der`);
  writeFileSync(contentPath, signedContent);
  writeFileSync(cmsPath, cms);
  expect(run('openssl', [
    'cms', '-verify', '-binary', '-inform', 'DER', '-in', cmsPath,
    '-content', contentPath, '-noverify', '-out', testInfo.outputPath(`${label}-verified.bin`),
  ])).toContain('CMS Verification successful');
}

function addUnsignedObjectInsideSignatureGap(bytes: Buffer, byteRange: number[]) {
  const output = Buffer.from(bytes);
  const paddedCms = Buffer.from(output.subarray(byteRange[1] + 1, byteRange[2] - 1).toString('ascii'), 'hex');
  const cmsHex = output.subarray(
    byteRange[1] + 1,
    byteRange[1] + 1 + cmsDerLength(paddedCms) * 2,
  ).toString('ascii');
  const gapLength = byteRange[2] - byteRange[1];
  const prefix = `<${cmsHex}> /Unsigned <`;
  const remainingHexLength = gapLength - prefix.length - 1;
  expect(remainingHexLength).toBeGreaterThan(8);
  const replacement = `${prefix}${'0'.repeat(remainingHexLength)}>`;
  expect(replacement.length).toBe(gapLength);
  output.set(Buffer.from(replacement, 'ascii'), byteRange[1]);
  return output;
}

function findSignedOccurrence(bytes: Buffer, needle: Buffer, byteRange: number[]) {
  const signedSegments = [
    [byteRange[0], byteRange[1]],
    [byteRange[2], byteRange[3]],
  ];
  for (const [start, length] of signedSegments) {
    const offset = bytes.indexOf(needle, start);
    if (offset >= start && offset + needle.length <= start + length) return offset;
  }
  return -1;
}

function cmsDerLength(bytes: Buffer) {
  expect(bytes[0]).toBe(0x30);
  const marker = bytes[1];
  if (marker < 0x80) return marker + 2;
  const count = marker & 0x7f;
  expect(count).toBeGreaterThan(0);
  expect(count).toBeLessThanOrEqual(4);
  let bodyLength = 0;
  for (let index = 0; index < count; index += 1) bodyLength = (bodyLength * 256) + bytes[2 + index];
  return 2 + count + bodyLength;
}

async function inspectSignatureField(bytes: Buffer) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const acroForm = document.catalog.lookup(PDFName.of('AcroForm'), PDFDict);
  const fields = acroForm.lookup(PDFName.of('Fields'), PDFArray);
  expect(fields.size()).toBe(1);
  const widgetRef = fields.get(0);
  const widget = fields.lookup(0, PDFDict);
  const signature = widget.lookup(PDFName.of('V'), PDFDict);
  const appearance = widget.lookup(PDFName.of('AP'), PDFDict);
  const pageAnnotations = document.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
  return {
    pages: document.getPageCount(),
    pageRotation: document.getPage(0).getRotation().angle,
    title: document.getTitle(),
    sigFlags: acroForm.lookup(PDFName.of('SigFlags'), PDFNumber).asNumber(),
    fieldType: widget.get(PDFName.of('FT'))?.toString(),
    subtype: widget.get(PDFName.of('Subtype'))?.toString(),
    rectangle: widget.lookup(PDFName.of('Rect'), PDFArray).asRectangle(),
    hasNormalAppearance: appearance.has(PDFName.of('N')),
    widgetIsPageAnnotation: pageAnnotations.asArray().some(annotation => annotation.toString() === widgetRef.toString()),
    signatureType: signature.get(PDFName.of('Type'))?.toString(),
    subFilter: signature.get(PDFName.of('SubFilter'))?.toString(),
  };
}

test.describe('Cryptographic PDF signatures', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
  });

  test('P12 signs the fully materialized export with exact ByteRange, CMS and visible AcroForm widget', async ({ page }, testInfo) => {
    const credential = generateSigningCredential(testInfo);
    await openPdfTools(page, 'certificate-signature');
    await uploadPdf(page, 'text-basic.pdf');

    const drawer = page.locator('.oo-pdf-drawer');
    await selectDrawerTool(page, 'Sign');
    await expect(drawer).toHaveClass(/is-open/);
    await selectDrawerTool(page, 'Metadata');
    await drawer.getByLabel('Title').fill('Materialized before certificate signing');
    await selectDrawerTool(page, 'Sign');
    await expect(drawer.getByRole('button', { name: 'Sign', exact: true })).toHaveClass(/is-active/);
    await page.locator('#certificate-signature-pkcs12').setInputFiles(credential.pkcs12);
    await page.locator('#certificate-signature-password').fill(PASSWORD);
    await page.locator('.oo-pdf-drawer').getByText('Reason, location, contact').click();
    await page.locator('#certificate-signature-reason').fill('Fernwork E2E integrity test');
    await page.locator('#certificate-signature-location').fill('Local browser');

    const beforeResources = await page.evaluate(() => performance.getEntriesByType('resource').map(entry => entry.name));
    expect(beforeResources.some(url => /pdf-digital-signature/i.test(url))).toBe(false);
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#certificate-signature-run').click();
    const download = await downloadPromise;
    const signedPath = testInfo.outputPath('p12-signed.pdf');
    await download.saveAs(signedPath);
    const bytes = readFileSync(signedPath);
    await expect(page.locator('#certificate-signature-status')).toContainText('Cryptographic integrity is embedded');
    await expect.poll(async () => {
      const status = await page.locator('#certificate-signature-status').boundingBox();
      const panel = await page.locator('.oo-pdf-drawer-panel').boundingBox();
      return Boolean(status && panel && status.y >= panel.y && status.y + status.height <= panel.y + panel.height + 1);
    }).toBe(true);
    await expect(page.locator('#certificate-signature-password')).toHaveValue('');
    await expect.poll(() => page.evaluate(() => performance.getEntriesByType('resource').map(entry => entry.name).some(url => /pdf-digital-signature/i.test(url)))).toBe(true);

    const range = signatureByteRange(bytes);
    expect(range[0]).toBe(0);
    expect(range[1]).toBeGreaterThan(0);
    expect(range[2]).toBeGreaterThan(range[1]);
    expect(range[2] + range[3]).toBe(bytes.length);
    expect(bytes[range[1]]).toBe(0x3c);
    expect(bytes[range[2] - 1]).toBe(0x3e);
    const signedContent = Buffer.concat([
      bytes.subarray(range[0], range[0] + range[1]),
      bytes.subarray(range[2], range[2] + range[3]),
    ]);
    const contentsHex = bytes.subarray(range[1] + 1, range[2] - 1).toString('ascii');
    const paddedCms = Buffer.from(contentsHex, 'hex');
    const cms = paddedCms.subarray(0, cmsDerLength(paddedCms));
    const contentPath = testInfo.outputPath('signed-content.bin');
    const cmsPath = testInfo.outputPath('signature.der');
    writeFileSync(contentPath, signedContent);
    writeFileSync(cmsPath, cms);
    const openssl = run('openssl', ['cms', '-verify', '-binary', '-inform', 'DER', '-in', cmsPath, '-content', contentPath, '-noverify', '-out', testInfo.outputPath('verified-content.bin')]);
    expect(openssl).toContain('CMS Verification successful');

    if (PDFSIG_AVAILABLE) {
      const pdfsig = run('pdfsig', [signedPath]);
      expect(pdfsig).toContain('Signing Hash Algorithm: SHA-256');
      expect(pdfsig).toContain('Signature Type: adbe.pkcs7.detached');
      expect(pdfsig).toContain('Total document signed');
      expect(pdfsig).toContain('Signature Validation: Signature is Valid.');
      expect(pdfsig).toMatch(/Certificate Validation: Certificate issuer (?:is unknown|isn't Trusted)\./);
    }

    const tampered = Buffer.from(bytes);
    const coveredReasonHex = Buffer.from('004600650072006E0077006F0072006B', 'ascii');
    const tamperOffset = findSignedOccurrence(tampered, coveredReasonHex, range);
    expect(tamperOffset).toBeGreaterThanOrEqual(0);
    expect([
      [range[0], range[1]],
      [range[2], range[3]],
    ].some(([start, length]) => tamperOffset >= start && tamperOffset < start + length)).toBe(true);
    tampered[tamperOffset] = tampered[tamperOffset] === 0x30 ? 0x31 : 0x30;
    const tamperedPath = testInfo.outputPath('p12-signed-tampered.pdf');
    writeFileSync(tamperedPath, tampered);
    if (PDFSIG_AVAILABLE) {
      expect(run('pdfsig', [tamperedPath], [0, 1])).toContain('Signature Validation: Digest Mismatch.');
    }

    expect(validatePdfWithExternalReaders(signedPath).length).toBeGreaterThan(0);

    const field = await inspectSignatureField(bytes);
    expect(field).toMatchObject({
      pages: 2,
      title: 'Materialized before certificate signing',
      sigFlags: 3,
      fieldType: '/Sig',
      subtype: '/Widget',
      hasNormalAppearance: true,
      widgetIsPageAnnotation: true,
      signatureType: '/Sig',
      subFilter: '/adbe.pkcs7.detached',
    });
    expect(field.rectangle.width).toBeGreaterThan(100);
    expect(field.rectangle.height).toBeGreaterThan(40);

    const renderPrefix = testInfo.outputPath('signed-render');
    run('pdftoppm', ['-f', '1', '-singlefile', '-png', '-r', '96', signedPath, renderPrefix]);
    expect(statSync(`${renderPrefix}.png`).size).toBeGreaterThan(1000);
    await uploadPdf(page, signedPath);
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
      { timeout: 30_000 },
    );
    await expect(page.locator('#certificate-signature-inspection')).toContainText('1 existing certificate signature');
    await expect(page.locator('#certificate-signature-inspection')).toContainText('Fernwork E2E Signer');
    await page.locator('#certificate-signature-pkcs12').setInputFiles(credential.pkcs12);
    await page.locator('#certificate-signature-password').fill(PASSWORD);
    const secondDownloadPromise = page.waitForEvent('download');
    await page.locator('#certificate-signature-run').click();
    const secondPath = testInfo.outputPath('p12-signed-twice.pdf');
    await (await secondDownloadPromise).saveAs(secondPath);
    const twiceSigned = readFileSync(secondPath);
    expect(twiceSigned.subarray(0, bytes.length)).toEqual(bytes);
    const ranges = signatureByteRanges(twiceSigned);
    expect(ranges).toHaveLength(2);
    ranges.forEach((signatureRange, index) => verifySignatureWithOpenSsl(
      twiceSigned,
      signatureRange,
      testInfo,
      `twice-signed-${index + 1}`,
    ));
    expect(ranges[0][2] + ranges[0][3]).toBe(bytes.length);
    expect(ranges[1][2] + ranges[1][3]).toBe(twiceSigned.length);
    if (PDFSIG_AVAILABLE) {
      const pdfsig = run('pdfsig', [secondPath]);
      expect(pdfsig.match(/Signature Validation: Signature is Valid\./g)).toHaveLength(2);
    }
    await selectDrawerTool(page, 'Metadata');
    await drawer.getByLabel('Title').fill('Edited after the first signature');
    await selectDrawerTool(page, 'Sign');
    await expect(page.locator('#certificate-signature-inspection')).toContainText('This document has Fernwork edits');
    await expect(page.locator('#certificate-signature-run')).toBeDisabled();

    await uploadPdf(page, signedPath);
    await selectDrawerTool(page, 'Pages');
    const pageCountBeforeDuplicate = await page.locator('.oo-pdf-sheet').count();
    await drawer.getByRole('button', { name: 'Duplicate', exact: true }).click();
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(pageCountBeforeDuplicate + 1, { timeout: 30_000 });
    await selectDrawerTool(page, 'Sign');
    await expect(page.locator('#certificate-signature-inspection')).toContainText('This document has Fernwork edits');
    await page.locator('#certificate-signature-pkcs12').setInputFiles(credential.pkcs12);
    await page.locator('#certificate-signature-password').fill(PASSWORD);
    await expect(page.locator('#certificate-signature-run')).toBeDisabled();
  });

  for (const protectedFile of [false, true]) test('P12 without a visible stamp on ' +
    (protectedFile ? 'a PDF opened by password' : 'a plain PDF'), async ({ page }, testInfo) => {
    const credential = generateSigningCredential(testInfo);
    await openPdfTools(page, 'certificate-signature');
    if (protectedFile) {
      await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(fixturePath('encrypted.pdf'));
      const dialog = page.getByRole('dialog', { name: 'Password required' });
      await dialog.getByLabel('Password').fill('test123');
      await dialog.getByRole('button', { name: 'Open PDF' }).click();
      await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    } else await uploadPdf(page, 'text-basic.pdf');
    await selectDrawerTool(page, 'Sign');
    await page.locator('#certificate-signature-pkcs12').setInputFiles(credential.pkcs12);
    await page.locator('#certificate-signature-password').fill(PASSWORD);
    await page.locator('#certificate-signature-visible').uncheck();
    const sign = page.locator('#certificate-signature-run');
    if (protectedFile) expect.soft(await sign.textContent()).toContain('without PDF password');
    const download = page.waitForEvent('download');
    await sign.click();
    const path = testInfo.outputPath('signed-copy.pdf');
    await (await download).saveAs(path);
    const bytes = readFileSync(path);
    verifySignatureWithOpenSsl(bytes, signatureByteRange(bytes), testInfo, 'invisible');
    expect((await inspectSignatureField(bytes)).rectangle).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    if (protectedFile) {
      // Exporting this signed copy does not give consent for ordinary Save.
      await page.keyboard.press('Control+s');
      const choice = page.getByRole('dialog', { name: 'Save protected PDF' });
      await expect(choice).toBeVisible();
      await choice.getByRole('button', { name: 'Cancel' }).click();
    }
    await uploadPdf(page, path);
    await page.screenshot({ path: testInfo.outputPath('signed-reopened.png') });
    await expect(page.locator('#certificate-signature-inspection')).toContainText('1 existing certificate signature');
    await expect(page.locator('#certificate-signature-password')).toHaveValue('');
    await expect(sign).toBeDisabled();
  });

  test('PEM key and certificate create a valid signature while the visible stamp is optional', async ({ page }, testInfo) => {
    const credential = generateSigningCredential(testInfo);
    await openPdfTools(page, 'certificate-signature');
    await uploadPdf(page, 'text-basic.pdf');
    await selectDrawerTool(page, 'Sign');
    await expect(page.locator('.oo-pdf-drawer')).toHaveClass(/is-open/);
    await page.locator('#certificate-signature-format').selectOption('pem');
    await page.locator('#certificate-signature-pem-key').setInputFiles(credential.key);
    await page.locator('#certificate-signature-pem-cert').setInputFiles(credential.certificate);
    await page.locator('#certificate-signature-visible').uncheck();

    const downloadPromise = page.waitForEvent('download');
    await page.locator('#certificate-signature-run').click();
    const download = await downloadPromise;
    const signedPath = testInfo.outputPath('pem-signed.pdf');
    await download.saveAs(signedPath);
    const bytes = readFileSync(signedPath);
    if (PDFSIG_AVAILABLE) expect(run('pdfsig', [signedPath])).toContain('Signature Validation: Signature is Valid.');
    const field = await inspectSignatureField(bytes);
    expect(field.hasNormalAppearance).toBe(true);
    expect(field.rectangle).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });

  test('wrong P12 password aborts without presenting a successful signature', async ({ page }, testInfo) => {
    const credential = generateSigningCredential(testInfo);
    await openPdfTools(page, 'certificate-signature');
    await uploadPdf(page, 'text-basic.pdf');
    await selectDrawerTool(page, 'Sign');
    await expect(page.locator('.oo-pdf-drawer')).toHaveClass(/is-open/);
    await page.locator('#certificate-signature-pkcs12').setInputFiles(credential.pkcs12);
    await page.locator('#certificate-signature-password').fill('wrong-password');
    await page.locator('#certificate-signature-run').click();
    await expect(page.locator('#certificate-signature-status')).toContainText('PKCS#12 file or its password is invalid');
    await expect(page.locator('#certificate-signature-password')).toHaveValue('wrong-password');

    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(async () => (await page.locator('.oo-pdf-drawer-panel').boundingBox())?.height || 0)
      .toBeGreaterThan(80);
    await page.locator('#certificate-signature-run').scrollIntoViewIfNeeded();
    await expect(page.locator('#certificate-signature-run')).toBeVisible();

    const drawer = page.locator('.oo-pdf-drawer');
    await drawer.getByRole('button', { name: 'Close' }).click();
    await expect(drawer).not.toHaveClass(/is-open/);
    await expect(page.locator('#certificate-signature-password')).toHaveValue('');
    await expect.poll(() => page.locator('#certificate-signature-pkcs12').evaluate(
      (input: HTMLInputElement) => input.files?.length || 0,
    )).toBe(0);
    await selectDrawerTool(page, 'Sign');
    await expect(drawer).toHaveClass(/is-open/);
    await expect(page.locator('#certificate-signature-run')).toBeDisabled();
  });

  test('inconsistent RSA private-key parameters are rejected before export', async ({ page }, testInfo) => {
    const credential = generateSigningCredential(testInfo);
    const inconsistentKey = createInconsistentRsaPrivateKey(testInfo, credential.key);
    await openPdfTools(page, 'certificate-signature');
    await uploadPdf(page, 'text-basic.pdf');
    await selectDrawerTool(page, 'Sign');
    await expect(page.locator('.oo-pdf-drawer')).toHaveClass(/is-open/);
    await page.locator('#certificate-signature-format').selectOption('pem');
    await page.locator('#certificate-signature-pem-key').setInputFiles(inconsistentKey);
    await page.locator('#certificate-signature-pem-cert').setInputFiles(credential.certificate);

    let downloads = 0;
    page.on('download', () => { downloads += 1; });
    await page.locator('#certificate-signature-run').click();
    await expect(page.locator('#certificate-signature-status')).toContainText(
      'RSA private key is internally inconsistent',
    );
    await expect.poll(() => downloads).toBe(0);
  });

  // signed-pdf-edit-no-warning: saving an edit rewrites the file, so its signature no longer holds; the editor says so once.
  test('the first change of a signed PDF says once that saving ends the signature, an unsigned one says nothing', async ({ page }, testInfo) => {
    const credential = generateSigningCredential(testInfo);
    const document = await PDFDocument.create();
    document.addPage([612, 792]).drawText('Signed contract', { x: 48, y: 720 });
    const unsigned = Buffer.from(await document.save({ useObjectStreams: false }));
    const signed = await (await loadSigningModule()).signPdfWithCertificate(unsigned,
      { kind: 'pkcs12', data: readFileSync(credential.pkcs12), password: PASSWORD }, { visible: false, signingTime: new Date() });
    const notice = page.getByText('This PDF is digitally signed. Once you save your changes, the signature is no longer valid.');
    const addShape = async () => {
      const before = await revision(page), box = (await surfaceOf(page).boundingBox())!;
      await selectPdfTool(page, 'Rect');
      await page.mouse.move(box.x + 120, box.y + 260); await page.mouse.down();
      await page.mouse.move(box.x + 220, box.y + 330, { steps: 6 }); await page.mouse.up();
      await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
    };
    await openPdfTools(page, 'document');
    for (const [name, bytes, expected] of [['unsigned.pdf', unsigned, 0], ['signed.pdf', Buffer.from(signed.bytes), 1]] as const) {
      const file = testInfo.outputPath(name);
      writeFileSync(file, bytes);
      await uploadPdf(page, file);
      await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
      await page.waitForTimeout(2_500);
      await expect(notice, `${name}: nothing on opening`).toHaveCount(0);
      await addShape();
      if (expected) await expect(notice).toHaveCount(1); else { await page.waitForTimeout(2_500); await expect(notice).toHaveCount(0); }
    }
    await testInfo.attach('notice.png', { body: await page.screenshot(), contentType: 'image/png' });
    await expect(notice).toHaveCount(0, { timeout: 15_000 });
    await addShape();
    await page.waitForTimeout(2_500);
    await expect(notice, 'once per document').toHaveCount(0);
  });

  test('ordinary raw ByteRange text is not mistaken for an existing signature', async ({}, testInfo) => {
    const credential = generateSigningCredential(testInfo);
    const unsignedFixture = createUnsignedByteRangeTextFixture(testInfo);
    const { signPdfWithCertificate } = await loadSigningModule();
    const signed = await signPdfWithCertificate(
      readFileSync(unsignedFixture),
      { kind: 'pkcs12', data: readFileSync(credential.pkcs12), password: PASSWORD },
      { visible: false, signingTime: new Date() },
    );
    const output = testInfo.outputPath('raw-byte-range-text-signed.pdf');
    writeFileSync(output, signed.bytes);
    if (PDFSIG_AVAILABLE) expect(run('pdfsig', [output])).toContain('Signature Validation: Signature is Valid.');
  });

  test('incremental signing preserves prior revisions, forms and three independently valid signatures', async ({}, testInfo) => {
    const credential = generateSigningCredential(testInfo);
    const signing = await loadSigningModule();
    const document = await PDFDocument.create();
    const page = document.addPage([612, 792]);
    page.drawText('Incremental certificate signature fixture', { x: 48, y: 720 });
    const textField = document.getForm().createTextField('account.reference');
    textField.setText('FW-1701');
    textField.addToPage(page, { x: 48, y: 650, width: 180, height: 24 });
    const unsigned = Buffer.from(await document.save({ useObjectStreams: false }));
    const credentialInput = {
      kind: 'pkcs12' as const,
      data: readFileSync(credential.pkcs12),
      password: PASSWORD,
    };
    const first = await signing.signPdfWithCertificate(unsigned, credentialInput, {
      visible: true,
      signingTime: new Date(),
      reason: 'First signature integrity',
    });
    const second = await signing.signPdfWithCertificate(first.bytes, credentialInput, {
      visible: false,
      signingTime: new Date(),
      reason: 'Second signature integrity',
    });
    const third = await signing.signPdfWithCertificate(second.bytes, credentialInput, {
      visible: false,
      signingTime: new Date(),
      reason: 'Third signature integrity',
    });
    const firstBytes = Buffer.from(first.bytes);
    const secondBytes = Buffer.from(second.bytes);
    const thirdBytes = Buffer.from(third.bytes);
    expect(secondBytes.subarray(0, firstBytes.length)).toEqual(firstBytes);
    expect(thirdBytes.subarray(0, secondBytes.length)).toEqual(secondBytes);
    const output = testInfo.outputPath('three-signatures.pdf');
    writeFileSync(output, thirdBytes);
    const ranges = signatureByteRanges(thirdBytes);
    expect(ranges).toHaveLength(3);
    ranges.forEach((range, index) => verifySignatureWithOpenSsl(thirdBytes, range, testInfo, `third-${index + 1}`));
    const inspection = await signing.inspectPdfSignatures(thirdBytes);
    expect(inspection.allIntegrityValid).toBe(true);
    expect(inspection.signatures.map((item: { coverage: string }) => item.coverage)).toEqual([
      'signed-revision', 'signed-revision', 'entire-file',
    ]);
    const reopened = await PDFDocument.load(thirdBytes, { updateMetadata: false });
    expect(reopened.getForm().getTextField('account.reference').getText()).toBe('FW-1701');
    expect(reopened.getForm().getFields().map(field => field.getName())).toEqual([
      'account.reference', 'FernworkSignature', 'FernworkSignature2', 'FernworkSignature3',
    ]);
    if (PDFSIG_AVAILABLE) {
      expect(run('pdfsig', [output]).match(/Signature Validation: Signature is Valid\./g)).toHaveLength(3);
    }

    const tampered = Buffer.from(thirdBytes);
    const coveredReasonHex = Buffer.from('004600690072007300740020007300690067006E0061007400750072006500200069006E0074006500670072006900740079', 'ascii');
    const tamperOffset = findSignedOccurrence(tampered, coveredReasonHex, ranges[0]);
    expect(tamperOffset).toBeGreaterThanOrEqual(0);
    tampered[tamperOffset] = tampered[tamperOffset] === 0x30 ? 0x31 : 0x30;
    const tamperedInspection = await signing.inspectPdfSignatures(tampered);
    expect(tamperedInspection.allIntegrityValid).toBe(false);
    expect(tamperedInspection.signatures[0].integrity).toBe('invalid');
    await expect(signing.signPdfWithCertificate(tampered, credentialInput, { visible: false }))
      .rejects.toThrow(/failed integrity verification/);

    const malformedRange = Buffer.from(firstBytes);
    const firstRangeText = `/ByteRange [ 0 ${ranges[0][1]}`;
    const malformedOffset = malformedRange.indexOf(Buffer.from(firstRangeText, 'ascii'));
    expect(malformedOffset).toBeGreaterThanOrEqual(0);
    const valueOffset = malformedOffset + firstRangeText.length - String(ranges[0][1]).length;
    malformedRange[valueOffset] = malformedRange[valueOffset] === 0x31 ? 0x32 : 0x31;
    const malformedInspection = await signing.inspectPdfSignatures(malformedRange);
    expect(malformedInspection.signatures[0].integrity).toBe('invalid');
    await expect(signing.signPdfWithCertificate(malformedRange, credentialInput, { visible: false }))
      .rejects.toThrow(/failed integrity verification/);

    const unsignedGapObject = addUnsignedObjectInsideSignatureGap(firstBytes, ranges[0]);
    const gapInspection = await signing.inspectPdfSignatures(unsignedGapObject);
    expect(gapInspection.signatures[0].integrity).toBe('invalid');
    expect(gapInspection.signatures[0].message).toMatch(/outside its hexadecimal Contents token/);
    await expect(signing.signPdfWithCertificate(unsignedGapObject, credentialInput, { visible: false }))
      .rejects.toThrow(/failed integrity verification/);

    const certifiedDocument = await PDFDocument.create();
    certifiedDocument.addPage([300, 300]);
    const permissionDictionary = PDFDict.withContext(certifiedDocument.context);
    permissionDictionary.set(PDFName.of('DocMDP'), PDFName.of('CertifiedRevision'));
    certifiedDocument.catalog.set(PDFName.of('Perms'), permissionDictionary);
    const certifiedFirst = await signing.signPdfWithCertificate(
      await certifiedDocument.save({ useObjectStreams: false }),
      credentialInput,
      { visible: false },
    );
    await expect(signing.signPdfWithCertificate(certifiedFirst.bytes, credentialInput, { visible: false }))
      .rejects.toThrow(/certified with document permissions/);

    const fieldMdpPdf = await PDFDocument.load(firstBytes, { updateMetadata: false });
    const signatureDictionary = fieldMdpPdf.context.enumerateIndirectObjects()
      .map(([, object]) => object)
      .find(object => object instanceof PDFDict && object.has(PDFName.of('ByteRange'))) as PDFDict;
    expect(signatureDictionary).toBeTruthy();
    const transform = PDFDict.withContext(fieldMdpPdf.context);
    transform.set(PDFName.of('TransformMethod'), PDFName.of('FieldMDP'));
    const transformRef = fieldMdpPdf.context.register(transform);
    signatureDictionary.set(PDFName.of('Reference'), fieldMdpPdf.context.obj([transformRef]));
    const fieldMdpBytes = await fieldMdpPdf.save({ useObjectStreams: false, updateFieldAppearances: false });
    await expect(signing.signPdfWithCertificate(fieldMdpBytes, credentialInput, { visible: false }))
      .rejects.toThrow(/DocMDP or FieldMDP signature restrictions/);
  });

  test('existing-signature status wraps long certificate names on narrow mobile drawers', async ({ page }, testInfo) => {
    const commonName = 'Fernwork Signer With A Long Certificate Display Name 0123456789';
    const credential = generateSigningCredential(testInfo, commonName);
    const signing = await loadSigningModule();
    const source = readFileSync(fixturePath('text-basic.pdf'));
    const credentialInput = {
      kind: 'pkcs12' as const,
      data: readFileSync(credential.pkcs12),
      password: PASSWORD,
    };
    const first = await signing.signPdfWithCertificate(source, credentialInput, { visible: false });
    const second = await signing.signPdfWithCertificate(first.bytes, credentialInput, { visible: false });
    const output = testInfo.outputPath('long-certificate-name-twice-signed.pdf');
    writeFileSync(output, second.bytes);

    await page.setViewportSize({ width: 320, height: 568 });
    await openPdfTools(page, 'certificate-signature');
    await uploadPdf(page, output);
    await selectDrawerTool(page, 'Sign');
    const inspection = page.locator('#certificate-signature-inspection');
    await expect(inspection).toContainText(commonName);
    expect(await inspection.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    expect(await inspection.locator('summary').first().evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  });

  test('detached and independently edited rotated subpaths survive certificate signing and reopen', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const credential = generateSigningCredential(testInfo);
    const fixture = testInfo.outputPath('compound-path-before-signing.pdf');
    await createCompoundPathFixture(fixture);
    await openPdfTools(page, 'certificate-signature');
    await uploadPdf(page, fixture);

    await selectAllObjects(page);
    await setSelectableType(page, 'Paths', true);
    const sourcePath = page.locator('.oo-pdf-native-object[data-object-type="path"]').first();
    await expect(sourcePath).toBeVisible({ timeout: 30_000 });
    await sourcePath.focus();
    await page.getByRole('button', { name: 'Edit path points' }).click();
    let editor = page.getByRole('dialog', { name: 'Path isolation editor' });
    const secondSubpath = editor.getByRole('button', { name: /^Subpath start/ }).nth(1);
    await secondSubpath.focus();
    await (await pathMenuItem(page, 'Detach subpath 2')).click();

    const detachedPaths = page.locator('.oo-pdf-native-object[data-object-type="path"]');
    await expect(detachedPaths).toHaveCount(2, { timeout: 30_000 });
    const detachedId = await detachedPaths.nth(1).getAttribute('data-source-id');
    expect(detachedId).toBeTruthy();
    const detached = page.locator(
      `.oo-pdf-native-object[data-object-type="path"][data-source-id=${JSON.stringify(detachedId)}]`,
    );
    await detached.focus();
    await page.getByRole('button', { name: 'Edit path points' }).click();
    editor = page.getByRole('dialog', { name: 'Path isolation editor' });
    const anchor = editor.locator('.oo-pdf-path-point.is-anchor').first();
    const pointBefore = await anchor.getAttribute('style');
    await anchor.focus();
    await anchor.press('ArrowRight');
    await expect.poll(() => anchor.getAttribute('style')).not.toBe(pointBefore);
    await pathBar(page).getByRole('button', { name: 'Apply path' }).click();
    await expect(editor).toHaveCount(0);
    await expect(detachedPaths).toHaveCount(2);

    await selectDrawerTool(page, 'Sign');
    const drawer = page.locator('.oo-pdf-drawer');
    await expect(drawer).toHaveClass(/is-open/);
    await selectDrawerTool(page, 'Sign');
    await page.locator('#certificate-signature-pkcs12').setInputFiles(credential.pkcs12);
    await page.locator('#certificate-signature-password').fill(PASSWORD);
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#certificate-signature-run').click();
    const download = await downloadPromise;
    const signedPath = testInfo.outputPath('detached-edited-and-signed.pdf');
    await download.saveAs(signedPath);
    if (PDFSIG_AVAILABLE) expect(run('pdfsig', [signedPath])).toContain('Signature Validation: Signature is Valid.');
    expect(validatePdfWithExternalReaders(signedPath).length).toBeGreaterThan(0);
    const signedField = await inspectSignatureField(readFileSync(signedPath));
    expect(signedField.pageRotation).toBe(90);
    expect(signedField.rectangle.height).toBeGreaterThan(signedField.rectangle.width);
    expect(signedField.rectangle.x).toBeCloseTo(518, 0);
    expect(signedField.rectangle.y).toBeCloseTo(36, 0);

    await uploadPdf(page, signedPath);
    // The open Document tools drawer covers the top bar's document menu.
    await drawer.getByRole('button', { name: 'Close' }).click();
    await expect(drawer).not.toHaveClass(/is-open/);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    await setSelectableType(page, 'Paths', true);
    await expect(page.locator('.oo-pdf-native-object[data-object-type="path"]')).toHaveCount(2, {
      timeout: 30_000,
    });
  });

  test('visible certificate appearances stay upright and lower-left at every page rotation', async ({}, testInfo) => {
    const { signPdfWithCertificate } = await loadSigningModule();
    const credential = generateSigningCredential(testInfo);
    const expectedRectangles = new Map([
      [0, { x: 36, y: 36, width: 220, height: 58 }],
      [90, { x: 518, y: 36, width: 58, height: 220 }],
      [180, { x: 356, y: 698, width: 220, height: 58 }],
      [270, { x: 36, y: 536, width: 58, height: 220 }],
    ]);
    for (const angle of [0, 90, 180, 270]) {
      const document = await PDFDocument.create();
      const sourcePage = document.addPage([612, 792]);
      sourcePage.setRotation(degrees(angle));
      sourcePage.drawRectangle({ x: 260, y: 370, width: 92, height: 52, color: rgb(0.1, 0.3, 0.8) });
      const signed = await signPdfWithCertificate(
        await document.save({ useObjectStreams: false }),
        { kind: 'pkcs12', data: readFileSync(credential.pkcs12), password: PASSWORD },
        { visible: true, signingTime: new Date() },
      );
      const output = testInfo.outputPath(`visible-rotation-${angle}.pdf`);
      writeFileSync(output, signed.bytes);
      if (PDFSIG_AVAILABLE) expect(run('pdfsig', [output])).toContain('Signature Validation: Signature is Valid.');
      const field = await inspectSignatureField(Buffer.from(signed.bytes));
      expect(field.pageRotation).toBe(angle);
      expect(field.rectangle).toEqual(expectedRectangles.get(angle));
      const renderPrefix = testInfo.outputPath(`visible-rotation-${angle}`);
      run('pdftoppm', ['-f', '1', '-singlefile', '-png', '-r', '72', output, renderPrefix]);
      expect(statSync(`${renderPrefix}.png`).size).toBeGreaterThan(1000);
    }
  });
});


test('a certificate created in Fernwork signs the export and its .p12 download reopens', async ({ page }, testInfo) => {
  test.skip(!availableCommand('openssl', ['version']), 'openssl is required to verify the CMS signature.');
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await selectDrawerTool(page, 'Sign');
  await selectDrawerTool(page, 'Sign');
  await page.locator('.oo-pdf-drawer').getByRole('radio', { name: 'Certificate' }).check();
  await page.locator('#certificate-signature-format').selectOption('generate');
  await page.locator('#certificate-generate-name').fill('Fernwork E2E Signer');
  await page.locator('#certificate-generate-email').fill('e2e@example.test');
  await page.locator('#certificate-generate-password').fill('e2e-secret');
  await page.locator('#certificate-generate-run').click();
  await expect(page.locator('#certificate-signature-status')).toContainText('Certificate created for Fernwork E2E Signer', { timeout: 90_000 });

  const pfxDownload = page.waitForEvent('download');
  await page.locator('#certificate-generate-download').click();
  const pfxPath = testInfo.outputPath('generated-fernwork.p12');
  await (await pfxDownload).saveAs(pfxPath);
  const signing = await loadSigningModule();
  const reopened = signing.parsePdfSigningCredential({
    kind: 'pkcs12',
    data: new Uint8Array(readFileSync(pfxPath)),
    password: 'e2e-secret',
  });
  expect(reopened.certificate.subject.getField('CN').value).toBe('Fernwork E2E Signer');
  expect(reopened.privateKey.n.bitLength()).toBeGreaterThanOrEqual(2048);

  await page.locator('.oo-pdf-drawer').getByText('Reason, location, contact').click();
  await page.locator('#certificate-signature-reason').fill('Generated certificate E2E');
  const signedDownload = page.waitForEvent('download');
  await page.locator('#certificate-signature-run').click();
  const signedPath = testInfo.outputPath('generated-signed.pdf');
  await (await signedDownload).saveAs(signedPath);
  await expect(page.locator('#certificate-signature-status')).toContainText('Signed by Fernwork E2E Signer');
  // The generated certificate stays downloadable after signing.
  await expect(page.locator('#certificate-generate-download')).toBeVisible();

  const bytes = readFileSync(signedPath);
  const range = signatureByteRange(bytes);
  expect(range[2] + range[3]).toBe(bytes.length);
  const signedContent = Buffer.concat([
    bytes.subarray(range[0], range[0] + range[1]),
    bytes.subarray(range[2], range[2] + range[3]),
  ]);
  const paddedCms = Buffer.from(bytes.subarray(range[1] + 1, range[2] - 1).toString('ascii'), 'hex');
  const cms = paddedCms.subarray(0, cmsDerLength(paddedCms));
  const contentPath = testInfo.outputPath('generated-content.bin');
  const cmsPath = testInfo.outputPath('generated-signature.der');
  writeFileSync(contentPath, signedContent);
  writeFileSync(cmsPath, cms);
  const openssl = run('openssl', ['cms', '-verify', '-binary', '-inform', 'DER', '-in', cmsPath, '-content', contentPath, '-noverify', '-out', testInfo.outputPath('generated-verified.bin')]);
  expect(openssl).toContain('CMS Verification successful');
});
