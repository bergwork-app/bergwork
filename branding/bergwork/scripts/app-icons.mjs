#!/usr/bin/env node
/**
 * App icons of berg:work PDF and Image from their masters (Tinte, light tile): logos/werkzeichen/<id>.svg.
 *
 *   node branding/bergwork/scripts/app-icons.mjs [pdf] [image]
 *
 * `tauri icon` draws every size (Windows, Linux, macOS, iOS, Android), as for Projects. Android's adaptive icon is the
 * mark alone on the tile's colour, small enough for a round mask. The web favicon is the master itself. The checksums in
 * logos/werkzeichen/icons.sha256.json let packages/ui-bergwork/schliff/brand/icons.test.ts notice an icon that does not
 * come from its master.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const masters = path.join(root, 'branding/bergwork/logos/werkzeichen');
const TILE = '#f4f3f0';
const APPS = {
  pdf: { icons: 'apps/bergwork-pdf/src-tauri/icons', favicon: 'apps/bergwork-pdf/web/public/pdf-mark.svg', android: 'apps/bergwork-pdf/src-tauri/gen/android/app/src/main/res' },
  image: { icons: 'apps/bergwork-image/src-tauri/icons', favicon: 'apps/bergwork-image/src/bergwork-image.svg' },
};
const files = (dir) => readdirSync(dir).sort().flatMap((name) => (statSync(path.join(dir, name)).isDirectory() ? files(path.join(dir, name)) : [path.join(dir, name)]));
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

const list = path.join(masters, 'icons.sha256.json');
const sums = existsSync(list) ? JSON.parse(readFileSync(list, 'utf8')) : {};
for (const id of process.argv.length > 2 ? process.argv.slice(2) : Object.keys(APPS)) {
  const app = APPS[id];
  const master = path.join(masters, `${id}.svg`);
  const work = mkdtempSync(path.join(os.tmpdir(), 'app-icons-'));
  // Android: the master without its tile (the two <rect> it starts with), on the tile's colour
  const drawing = readFileSync(master, 'utf8').replace(/<rect x="4" y="4"[^>]*\/><rect x="5\.5"[^>]*\/>/, '');
  if (drawing.includes('width="248"')) throw new Error(`${id}: the tile was not found in the master`);
  // … with room around it: a launcher's round mask shows two thirds of the picture
  writeFileSync(path.join(work, 'mark.svg'), drawing.replace('viewBox="0 0 256 256"', 'viewBox="-64 -64 384 384"'));
  cpSync(master, path.join(work, 'icon.svg'));
  writeFileSync(path.join(work, 'manifest.json'), JSON.stringify({ default: 'icon.svg', bg_color: TILE, android_fg: 'mark.svg', android_fg_scale: 100 }));
  const run = spawnSync('npx', ['tauri', 'icon', path.join(work, 'manifest.json'), '-o', path.join(work, 'out')], { cwd: root, encoding: 'utf8' });
  if (run.status !== 0) throw new Error(run.stderr || run.stdout);
  const icons = path.join(root, app.icons);
  rmSync(icons, { recursive: true });
  cpSync(path.join(work, 'out'), icons, { recursive: true });
  cpSync(master, path.join(icons, 'icon.svg'));
  cpSync(master, path.join(root, app.favicon));
  if (app.android) cpSync(path.join(icons, 'android'), path.join(root, app.android), { recursive: true });
  const made = [...files(icons), path.join(root, app.favicon), ...(app.android ? files(path.join(icons, 'android')).map((file) => path.join(root, app.android, path.relative(path.join(icons, 'android'), file))) : [])];
  sums[id] = { master: sha(master), files: Object.fromEntries(made.map((file) => [path.relative(root, file), sha(file)])) };
  rmSync(work, { recursive: true });
  console.log(`${id}: ${made.length} files`);
}
writeFileSync(list, `${JSON.stringify(sums, null, 1)}\n`);
