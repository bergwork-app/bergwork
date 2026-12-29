import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { insertAddress } from './postal.mjs';

const ADDRESS = 'Beispielweg 1|12345 Musterstadt';
const AUTHORITY = '<p>54321 Amtsstadt</p>';
const LINK = {
  bergwork: 'Anschrift / Address: <a href="https://bergwork.app/legal/">bergwork.app/legal</a>',
  fernwork: 'Anschrift / Address: <a href="https://fernwork.net/legal/imprint">fernwork.net/legal/imprint</a><br>\n\n',
};
const FULL = { bergwork: 'Beispielweg 1<br />12345 Musterstadt', fernwork: 'Beispielweg 1<br>\n        12345 Musterstadt<br>\n' };
const pages = (site, legal, en, de) => Object.fromEntries(['', 'de/'].flatMap((p) => [
  [p + (site === 'fernwork' ? 'legal/imprint.html' : 'legal/index.html'), `<address>A ${legal} Germany</address>`],
  [p + (site === 'fernwork' ? 'legal/privacy.html' : 'privacy/index.html'), `<address>A ${legal}</address>${AUTHORITY}`],
  ...(site === 'fernwork' ? [[p + 'legal/tos.html', p ? `<p>Das bietet A${de} an (Angaben im <a href="imprint">Impressum</a>).` : `<p>By A${en}, Germany (details in the <a href="imprint">imprint</a>).`]] : []),
]));
async function build(site, files, options) {
  const dist = await mkdtemp(path.join(tmpdir(), 'postal-'));
  try {
    for (const [name, html] of Object.entries(files)) { await mkdir(path.dirname(path.join(dist, name)), { recursive: true }); await writeFile(path.join(dist, name), html); }
    await insertAddress(dist, site, options);
    return Object.fromEntries(await Promise.all(Object.keys(files).map(async (n) => [n, await readFile(path.join(dist, n), 'utf8')])));
  } finally { await rm(dist, { recursive: true, force: true }); }
}
for (const site of ['bergwork', 'fernwork']) {
  const without = pages(site, LINK[site], '', '');
  const full = pages(site, FULL[site], ', Beispielweg 1, 12345 Musterstadt', ', Beispielweg 1, 12345 Musterstadt,');

  test(`${site}: a live build puts the address on every page`, async () => {
    assert.deepEqual(await build(site, without, { env: { BERGWORK_POSTAL_ADDRESS: ADDRESS }, live: true }), full);
  });
  test(`${site}: a live build without the address stops`, async () => {
    await assert.rejects(build(site, without, { env: {}, live: true }), /BERGWORK_POSTAL_ADDRESS/);
  });
  test(`${site}: one page without a place for the address stops the build`, async () => {
    for (const name of Object.keys(without)) await assert.rejects(build(site, { ...without, [name]: AUTHORITY }, { env: { BERGWORK_POSTAL_ADDRESS: ADDRESS }, live: true }), new RegExp(name));
  });
  test(`${site}: pages that already name the address stay as they are`, async () => {
    assert.deepEqual(await build(site, full, { env: {}, live: true }), full);
    assert.deepEqual(await build(site, full, { env: { BERGWORK_POSTAL_ADDRESS: ADDRESS }, live: true }), full);
  });
  test(`${site}: a local build works without it`, async () => {
    assert.deepEqual(await build(site, without, { env: {}, live: false }), without);
  });
  test(`${site}: a malformed value stops the build`, async () => {
    await assert.rejects(build(site, without, { env: { BERGWORK_POSTAL_ADDRESS: 'Beispielweg 1' }, live: true }), /street\|postal/);
  });
}
