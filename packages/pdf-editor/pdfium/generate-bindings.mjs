// Regenerates JS/TS bindings from the exact patched public headers.
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const [source, build] = process.argv.slice(2);
if (!source || !build) throw new Error('Usage: generate-bindings.mjs PDFIUM_SOURCE PACKAGE_BUILD');
const output = join(build, 'wasm');
mkdirSync(output, { recursive: true });
function headers(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    const relative = `${prefix}${entry.name}`;
    if (entry.isDirectory()) return entry.name === 'cpp' ? [] : headers(path, `${relative}/`);
    return entry.name.endsWith('.h') ? [`public/${relative}`] : [];
  });
}
writeFileSync(join(output, 'all.h'), [...headers(join(source, 'public')).sort().map(name => `#include "${name}"`), '#include "../code/cpp/ext_api.h"', ''].join('\n'));
const ast = spawnSync('clang', ['-std=c11', `-I${source}`, '-fsyntax-only', '-Xclang', '-ast-dump=json', join(output, 'all.h')], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
if (ast.status !== 0) throw new Error(`Public API AST failed (${ast.status}): ${ast.stderr}`);
writeFileSync(join(output, 'ast.json'), ast.stdout);
for (const [script, args] of [['generate-functions.mjs', [join(output, 'ast.json'), output]], ['generate-runtime-methods.mjs', [output]]]) {
  const result = spawnSync(process.execPath, [join(build, script), ...args], { stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`${script} failed: ${result.status}`);
}
