import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { linkPrivatePdfs } from '../../../scripts/link-private-pdfs.mjs';

function setup(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'link-private-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const privateDir = path.join(root, 'private');
  const target = path.join(root, 'pdfs');
  mkdirSync(path.join(privateDir, 'test-pdfs'), { recursive: true });
  return { privateDir, target, put: (name, text) => writeFileSync(path.join(privateDir, 'test-pdfs', name), text) };
}

test('without the side repository nothing is linked and nothing fails', () => {
  assert.deepEqual(linkPrivatePdfs({ privateDir: '/nonexistent/side-repo', target: '/nonexistent/pdfs' }), { found: false, linked: 0 });
});

test('PDFs and private-docs.json are linked, other files are not, and a second run renews the links', t => {
  const { privateDir, target, put } = setup(t);
  put('plain.pdf', 'B'); put('private-docs.json', '{}'); put('notes.txt', 'x');
  assert.deepEqual(linkPrivatePdfs({ privateDir, target }), { found: true, linked: 2 });
  assert.equal(readFileSync(path.join(target, 'plain.pdf'), 'utf8'), 'B');
  assert.equal(readFileSync(path.join(target, 'private-docs.json'), 'utf8'), '{}');
  assert.equal(existsSync(path.join(target, 'notes.txt')), false);
  assert.equal(linkPrivatePdfs({ privateDir, target }).linked, 2);
});

test('a file someone put there by hand is never replaced', t => {
  const { privateDir, target, put } = setup(t);
  put('plain.pdf', 'new'); mkdirSync(target); writeFileSync(path.join(target, 'plain.pdf'), 'mine');
  linkPrivatePdfs({ privateDir, target });
  assert.equal(readFileSync(path.join(target, 'plain.pdf'), 'utf8'), 'mine');
});
