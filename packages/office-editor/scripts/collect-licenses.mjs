#!/usr/bin/env node
/**
 * Licence and notice duties of the committed WASM runtime. For each app shell it lists every Rust crate compiled into
 * the wasm32 build (cargo metadata, normal dependencies only) with version, licence and repository, and copies the
 * upstream NOTICE, licence texts and the licences of the fonts the engines embed into runtime/licenses/.
 * The site build ships runtime/licenses/ next to the runtime (build.mjs), like pdf-tools' licenses.json.
 *
 * Usage: node packages/office-editor/scripts/collect-licenses.mjs   (after fetch-upstream.mjs; uses each shell's Cargo.lock)
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(pkg, 'runtime', 'licenses');
mkdirSync(out, { recursive: true });
const APPS = { word: 'wordcraft', sheets: 'gridcraft', slides: 'deckcraft' };

for (const [app, upstream] of Object.entries(APPS)) {
  const manifest = path.join(pkg, 'rust', app, 'Cargo.toml');
  if (!existsSync(path.join(pkg, 'rust', app, 'Cargo.lock'))) { console.log(`${app}: no Cargo.lock yet, skipped`); continue; }
  const meta = JSON.parse(execFileSync('cargo', ['metadata', '--format-version', '1', '--locked', '--manifest-path', manifest, '--filter-platform', 'wasm32-unknown-unknown'], { encoding: 'utf8', maxBuffer: 1 << 28 }));
  const byId = new Map(meta.packages.map(p => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map(n => [n.id, n]));
  const seen = new Set();
  const stack = [meta.resolve.root];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const d of nodes.get(id)?.deps ?? []) {
      if (d.dep_kinds.some(k => k.kind === null)) stack.push(d.pkg);
    }
  }
  const crates = [...seen].map(id => byId.get(id)).filter(p => p && p.id !== meta.resolve.root)
    .map(p => ({ name: p.name, version: p.version, license: p.license ?? p.license_file ?? 'see source', repository: p.repository ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  writeFileSync(path.join(out, `${app}-crates.json`), JSON.stringify(crates, null, 1) + '\n');
  const src = path.join(pkg, '.upstream', upstream);
  for (const f of ['NOTICE', 'LICENSE-MIT', 'LICENSE-APACHE', 'ATTRIBUTION.md']) {
    if (existsSync(path.join(src, f))) copyFileSync(path.join(src, f), path.join(out, `${upstream}-${f}`));
  }
  const attribution = path.join(out, `${upstream}-ATTRIBUTION.md`);
  if (existsSync(attribution)) {   // its links name the files as they are called upstream, here they carry the prefix
    writeFileSync(attribution, readFileSync(attribution, 'utf8').replace(/\]\((LICENSE-MIT|LICENSE-APACHE|NOTICE)\)/g, `](${upstream}-$1)`));
  }
  const fonts = path.join(src, 'assets', 'fonts');
  if (existsSync(fonts)) for (const f of readdirSync(fonts)) if (/^OFL|LICENSE/i.test(f)) copyFileSync(path.join(fonts, f), path.join(out, `${upstream}-${f}`));
  const licenses = [...new Set(crates.map(c => c.license))].sort();
  console.log(`${app}: ${crates.length} crates; licences: ${licenses.join(' | ')}`);
}
