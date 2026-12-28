// The editor serves Fernwork and berg:work. Product names live in pdf-editor/brand.js only; no other source names
// berg:work or uses its design tokens (the berg:work skin maps them onto --pdf-* in apps/bergwork-pdf).
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../packages/pdf-editor/src');

async function sources(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(entry => {
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? sources(full) : [full];
  }));
  return nested.flat().filter(file => /\.(?:js|jsx|css)$/u.test(file));
}

test('no berg:work name or --bw-* token in the editor sources outside brand.js', async () => {
  const brand = path.join(src, 'pdf-editor', 'brand.js');
  const files = [path.join(src, 'pdf-tools-shell.jsx'), path.join(src, 'pdf-tools-theme.css'), ...await sources(path.join(src, 'pdf-editor'))]
    .filter(file => file !== brand);
  const pattern = new RegExp(['berg:work', 'bergwork', '--bw-'].join('|'), 'iu');
  const found = [];
  for (const file of files) {
    const hits = (await readFile(file, 'utf8')).split('\n').filter(line => pattern.test(line));
    if (hits.length) found.push(`${path.relative(src, file)}: ${hits[0].trim().slice(0, 80)}`);
  }
  assert.deepEqual(found, []);
});
