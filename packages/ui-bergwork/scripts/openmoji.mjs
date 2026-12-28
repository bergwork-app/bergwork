// Writes the OpenMoji emoji berg:work uses as single SVG files into emoji/openmoji/ (Studie 8, Rückmeldung 2026-12-18:
// colour only in the emoji, OpenMoji, unchanged). Source: the Iconify set @iconify-json/openmoji (OpenMoji, CC BY-SA 4.0),
// read from a local icons.json so the package needs no dependency for a handful of files.
//   node scripts/openmoji.mjs <path/to/@iconify-json/openmoji/icons.json>
// Per emoji two files: <name>.svg as published, and <name>.dark.svg where only the black outline is the light grey
// #d6d5d2, so the outline stays visible on dark bars (the one change; the dark files are CC BY-SA 4.0 as well).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Emoji name → where berg:work shows it. */
export const OPENMOJI = {
  'page-facing-up': 'PDF: document menu',
  'raised-hand': 'PDF: Pan',
  pencil: 'PDF: Edit PDF',
  'framed-picture': 'PDF: Insert; Image: document tab',
  crayon: 'PDF: Markup',
  'triangular-ruler': 'PDF: Guides',
  toolbox: 'PDF: Document tools',
  'bookmark-tabs': 'PDF: Pages',
};

const source = process.argv[2];
if (!source) throw new Error('Aufruf: node scripts/openmoji.mjs <icons.json von @iconify-json/openmoji>');
const set = JSON.parse(readFileSync(source, 'utf8'));
const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../emoji/openmoji');
mkdirSync(out, { recursive: true });
const size = set.width ?? 72;
for (const name of Object.keys(OPENMOJI)) {
  const icon = set.icons[name];
  if (!icon) throw new Error(`OpenMoji ${name} fehlt in ${source}`);
  const w = icon.width ?? size;
  const h = icon.height ?? size;
  const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">${body}</svg>\n`;
  writeFileSync(path.join(out, `${name}.svg`), svg(icon.body));
  writeFileSync(path.join(out, `${name}.dark.svg`), svg(icon.body.replaceAll('stroke="#000"', 'stroke="#d6d5d2"').replaceAll('fill="#000"', 'fill="#d6d5d2"')));
}
console.log(`${Object.keys(OPENMOJI).length} OpenMoji in ${out} (Iconify openmoji ${set.info?.version ?? '?'})`);
