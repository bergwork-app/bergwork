#!/usr/bin/env node
// Before Tauri packs a Linux program: does it still export the clipboard guard (../src/clipboard_guard.rs)?
// Without that symbol WebKitGTK calls GTK directly again and pasting with an empty clipboard ends the app.
// `beforeBundleCommand` in tauri.linux.conf.json: node check-clipboard-guard.mjs <program name or path>
import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';

const SYMBOL = 'gtk_clipboard_request_targets';
const name = process.argv[2];
if (!name) { console.error('usage: check-clipboard-guard.mjs <program name or path>'); process.exit(2); }

function built() {
  if (name.includes('/')) return existsSync(name) ? [name] : [];
  const { CARGO_TARGET_DIR, TAURI_ENV_TARGET_TRIPLE, TAURI_ENV_DEBUG } = process.env;
  const profile = TAURI_ENV_DEBUG === 'true' ? 'debug' : 'release';
  return [CARGO_TARGET_DIR, 'src-tauri/target', '../../target'].filter(Boolean)
    .flatMap((dir) => ['', TAURI_ENV_TARGET_TRIPLE].filter((part) => part !== undefined).map((triple) => path.join(dir, triple, profile, name)))
    .filter((file) => existsSync(file));
}

const program = built().sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
if (!program) { console.error(`clipboard guard: no built program "${name}" found`); process.exit(1); }
const nm = spawnSync('nm', ['-D', '--defined-only', program], { encoding: 'utf8', maxBuffer: 1 << 28 });
if (nm.error || nm.status !== 0) { console.error(`clipboard guard: nm failed on ${program}: ${nm.error?.message ?? nm.stderr}`); process.exit(1); }
if (!nm.stdout.split('\n').some((line) => line.endsWith(` T ${SYMBOL}`))) {
  console.error(`clipboard guard: ${program} does not export ${SYMBOL}. Pasting with an empty clipboard would end the app.`);
  process.exit(1);
}
console.log(`clipboard guard: exported by ${program}`);
