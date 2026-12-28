#!/usr/bin/env node
// Smoke test of `bergwork-image --mcp-stdio` against a BUILT binary (crates/agent-mcp): initialize, tools/list, info
// and a resize of a synthetic PNG (the output's size read from its header); then without a graphical session a clear
// error instead of hanging.
//   env -u WAYLAND_DISPLAY xvfb-run -a dbus-run-session -- node apps/bergwork-image/scripts/mcp-smoke.mjs <binary>
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';

const binary = path.resolve(process.argv[2] ?? '');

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

/** A PNG, red left half, blue right half. */
function png(width, height) {
  const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type, data) => { const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); out.write(type, 4); data.copy(out, 8); out.writeUInt32BE(crc(Buffer.concat([Buffer.from(type), data])), 8 + data.length); return out; };
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw.set(x < width / 2 ? [255, 0, 0, 255] : [0, 0, 255, 255], y * (width * 4 + 1) + 1 + x * 4);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const started = Date.now();
const dir = mkdtempSync(path.join(os.tmpdir(), 'bergwork-image-mcp-smoke-'));
try {
  const input = path.join(dir, 'in.png');
  writeFileSync(input, png(400, 200));
  const app = server(process.env);
  const init = await app.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } });
  assert.equal(init.result.serverInfo.name, 'bergwork-image');
  assert.match(init.result.instructions, /image_resize/);
  const tools = (await app.request('tools/list')).result.tools.map((t) => t.name);
  assert.ok(tools.includes('image_info') && tools.includes('image_resize'), tools.join(','));
  const info = await app.request('tools/call', { name: 'image_info', arguments: { file: input } });
  assert.notEqual(info.result.isError, true, info.result.content[0].text);
  assert.equal(JSON.parse(info.result.content[0].text).result.width, 400);
  const output = path.join(dir, 'small.png');
  const resized = await app.request('tools/call', { name: 'image_resize', arguments: { file: input, width: 100, output } });
  assert.notEqual(resized.result.isError, true, resized.result.content[0].text);
  const b = readFileSync(output);
  assert.deepEqual([b.readUInt32BE(16), b.readUInt32BE(20)], [100, 50]);
  const again = await app.request('tools/call', { name: 'image_resize', arguments: { file: input, width: 100, output } });
  assert.equal(again.result.isError, true, 'never overwrites without force');
  await app.close();
  console.log(`mcp-smoke: app ok (${tools.length} tools, ${((Date.now() - started) / 1000).toFixed(1)} s)`);

  // Without a graphical session: a clear error, quickly. Only Linux has a display to take away; an empty DISPLAY means
  // nothing on Windows and macOS.
  if (process.platform === 'linux') {
    const headless = server({ ...process.env, DISPLAY: '', WAYLAND_DISPLAY: '' });
    const t0 = Date.now();
    const call = await headless.request('tools/call', { name: 'image_info', arguments: { file: input } }, 20_000);
    assert.equal(call.result.isError, true);
    assert.match(call.result.content[0].text, /desktop session/);
    await headless.close();
    console.log(`mcp-smoke: no display → clear error in ${Date.now() - t0} ms`);
  } else console.log(`mcp-smoke: no-display check skipped on ${process.platform}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
