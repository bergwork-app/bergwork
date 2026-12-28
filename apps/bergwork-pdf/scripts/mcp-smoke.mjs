#!/usr/bin/env node
// Smoke test of `bergwork-pdf --mcp-stdio` against a BUILT binary (crates/agent-mcp): initialize, tools/list, a read
// call and a writing call on scripts/fixtures/smoke.pdf, the result checked with pdfinfo (pdf-lib where there is no
// pdfinfo, e.g. Windows: `flotte run --auf win --win-npm pdf-lib …`); then the same binary without
// a graphical session must answer a call with a clear error instead of hanging.
//   env -u WAYLAND_DISPLAY xvfb-run -a dbus-run-session -- node apps/bergwork-pdf/scripts/mcp-smoke.mjs <binary>
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const binary = path.resolve(process.argv[2] ?? '');
const smoke = fileURLToPath(new URL('fixtures/smoke.pdf', import.meta.url));

/** Page count and rotation of page 1: Poppler's pdfinfo, else pdf-lib (Windows has no pdfinfo) */
async function pdfFacts(file) {
  try {
    const out = execFileSync('pdfinfo', ['-f', '1', '-l', '1', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { pages: Number(/Pages:\s+(\d+)/.exec(out)[1]), rotation: Number(/Page\s+1 rot:\s+(\d+)/.exec(out)[1]) };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.load(readFileSync(file), { ignoreEncryption: true });
  return { pages: doc.getPageCount(), rotation: doc.getPage(0).getRotation().angle };
}

function server(env) {
  const child = spawn(binary, ['--mcp-stdio'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let buffer = '';
  const waiting = new Map();
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      if (!line.trim()) continue;
      const message = JSON.parse(line);
      waiting.get(message.id)?.(message);
    }
  });
  child.stderr.on('data', (chunk) => process.stderr.write(`[app] ${chunk}`));
  let id = 0;
  return {
    request(method, params = {}, timeout = 180_000) {
      const key = (id += 1);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: key, method, params })}\n`);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${method}: no answer in ${timeout / 1000} s`)), timeout);
        waiting.set(key, (message) => { clearTimeout(timer); resolve(message); });
      });
    },
    close: () => { child.stdin.end(); return new Promise((resolve) => child.on('exit', resolve)); },
  };
}

const started = Date.now();
const dir = mkdtempSync(path.join(os.tmpdir(), 'bergwork-pdf-mcp-smoke-'));
try {
  const app = server(process.env);
  const init = await app.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } });
  assert.equal(init.result.serverInfo.name, 'bergwork-pdf');
  assert.match(init.result.instructions, /pdf_merge/);
  const tools = (await app.request('tools/list')).result.tools.map((t) => t.name);
  assert.ok(tools.includes('pdf_info') && tools.includes('pdf_pages') && tools.includes('pdf_bug_report'), tools.join(','));

  const info = await app.request('tools/call', { name: 'pdf_info', arguments: { file: smoke } });
  assert.notEqual(info.result.isError, true, info.result.content[0].text);
  assert.equal(JSON.parse(info.result.content[0].text).result.pageCount, (await pdfFacts(smoke)).pages);

  const output = path.join(dir, 'rotated.pdf');
  const rotated = await app.request('tools/call', { name: 'pdf_pages', arguments: { action: 'rotate', file: smoke, pages: '1', angle: 90, output } });
  assert.notEqual(rotated.result.isError, true, rotated.result.content[0].text);
  assert.equal((await pdfFacts(output)).rotation, 90);
  const again = await app.request('tools/call', { name: 'pdf_pages', arguments: { action: 'rotate', file: smoke, pages: '1', output } });
  assert.equal(again.result.isError, true, 'never overwrites without force');
  const remote = await app.request('tools/call', { name: 'pdf_info', arguments: { file: 'https://example.com/a.pdf' } });
  assert.equal(remote.result.isError, true);
  await app.close();
  console.log(`mcp-smoke: app ok (${tools.length} tools, ${((Date.now() - started) / 1000).toFixed(1)} s)`);

  // Without a graphical session: a clear error, quickly. Only Linux has a display to take away; an empty DISPLAY means
  // nothing on Windows and macOS.
  if (process.platform === 'linux') {
    const headless = server({ ...process.env, DISPLAY: '', WAYLAND_DISPLAY: '' });
    const t0 = Date.now();
    const call = await headless.request('tools/call', { name: 'pdf_info', arguments: { file: smoke } }, 20_000);
    assert.equal(call.result.isError, true);
    assert.match(call.result.content[0].text, /desktop session/);
    await headless.close();
    console.log(`mcp-smoke: no display → clear error in ${Date.now() - t0} ms`);
  } else console.log(`mcp-smoke: no-display check skipped on ${process.platform}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
