// Image CLI and MCP server against synthetic images; every output is checked by decoding it again in Node (sharp-free:
// the PNG/JPEG headers and pixel sizes through the editor-independent `file`-style parser below). One engine for all.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const bin = fileURLToPath(new URL('../bin/bergwork-image-cli.mjs', import.meta.url));
const editorInstalled = existsSync(fileURLToPath(new URL('../../../../packages/image-editor/node_modules', import.meta.url)));
const skip = editorInstalled ? false : 'packages/image-editor is not installed (npm ci there)';

/** A PNG with a red left half and a blue right half (RGBA). */
function png(width, height) {
  const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type, data) => { const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); out.write(type, 4); data.copy(out, 8); out.writeUInt32BE(crc(Buffer.concat([Buffer.from(type), data])), 8 + data.length); return out; };
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw.set(x < width / 2 ? [255, 0, 0, 255] : [0, 0, 255, 255], y * (width * 4 + 1) + 1 + x * 4);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Pixel size and format from the file header (PNG, JPEG, WebP). */
function sizeOf(file) {
  const b = readFileSync(file);
  if (b[0] === 0x89) return { format: 'png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.toString('ascii', 8, 12) === 'WEBP') {
    const kind = b.toString('ascii', 12, 16);
    if (kind === 'VP8L') { const bits = b.readUInt32LE(21); return { format: 'webp', width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }; }
    if (kind === 'VP8X') return { format: 'webp', width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
    return { format: 'webp', width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  }
  for (let i = 2; i < b.length;) {
    const marker = b[i + 1], len = b.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc2) return { format: 'jpeg', width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
    i += 2 + len;
  }
  return null;
}

const cli = (...args) => {
  try {
    return { code: 0, ...JSON.parse(execFileSync(process.execPath, [bin, ...args, '--json'], { encoding: 'utf8', timeout: 600_000 })) };
  } catch (error) {
    return { code: error.status, ...JSON.parse(error.stdout) };
  }
};

test('CLI: info, convert, resize, crop, rotate, batch, refusals', { skip }, (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bergwork-image-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'in.png');
  writeFileSync(input, png(400, 200));

  assert.deepEqual(cli('info', input).result, { format: 'image/png', bytes: readFileSync(input).length, width: 400, height: 200, resolution: 72, layers: 1, artboards: 0 });
  assert.equal(cli('convert', input, '-o', path.join(dir, 'a.jpg')).ok, true);
  assert.deepEqual(sizeOf(path.join(dir, 'a.jpg')), { format: 'jpeg', width: 400, height: 200 });
  cli('resize', input, '--long-edge', '100', '-o', path.join(dir, 'b.webp'));
  assert.deepEqual(sizeOf(path.join(dir, 'b.webp')), { format: 'webp', width: 100, height: 50 });
  cli('crop', input, '--aspect', '1:1', '-o', path.join(dir, 'c.png'));
  assert.deepEqual(sizeOf(path.join(dir, 'c.png')), { format: 'png', width: 200, height: 200 });
  cli('crop', input, '--rect', '10,20,50,40', '-o', path.join(dir, 'd.png'));
  assert.deepEqual(sizeOf(path.join(dir, 'd.png')), { format: 'png', width: 50, height: 40 });
  cli('rotate', input, '--angle', '90', '-o', path.join(dir, 'e.png'));
  assert.deepEqual(sizeOf(path.join(dir, 'e.png')), { format: 'png', width: 200, height: 400 });
  const batch = cli('batch', input, path.join(dir, 'missing.png'), '--out-dir', path.join(dir, 'out'), '--format', 'png', '--long-edge', '40', '--suffix', '-s');
  assert.equal(batch.result.done, 1);
  assert.equal(batch.result.failed, 1);
  assert.deepEqual(sizeOf(path.join(dir, 'out', 'in-s.png')), { format: 'png', width: 40, height: 20 });

  const exists = cli('convert', input, '-o', path.join(dir, 'a.jpg'));
  assert.equal(exists.code, 2);
  assert.equal(exists.error.code, 'output-exists');
  const notImage = path.join(dir, 'x.png');
  writeFileSync(notImage, 'hello');
  assert.equal(cli('info', notImage).code, 4);
  assert.equal(cli('crop', input, '-o', path.join(dir, 'z.png')).error.code, 'bad-argument');
  // HEIC: a clear „not here yet“ (found by the agent check 2026-12-21), not „not an image“
  const heic = cli('info', fileURLToPath(new URL('../../../../packages/image-editor/tests/e2e/heic-quadrants.heic', import.meta.url)));
  assert.equal(heic.code, 3);
  assert.equal(heic.error.code, 'unsupported');
});

test('MCP: tools, guide, a call, local paths only, bug report without names', { skip }, async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bergwork-image-mcp-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'Kunde Huber.png');
  writeFileSync(input, png(64, 32));
  const client = new Client({ name: 'bergwork-image-cli-test', version: '0.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin, 'mcp'], stderr: 'pipe' }));
  t.after(() => client.close());

  const names = (await client.listTools()).tools.map((tool) => tool.name).sort();
  assert.deepEqual(names, ['image_apply_recipe', 'image_batch', 'image_bug_report', 'image_convert', 'image_crop', 'image_info', 'image_resize', 'image_rotate']);
  for (const named of client.getInstructions().match(/\bimage_[a-z_]+/g)) assert.ok(names.includes(named), named);

  const output = path.join(dir, 'small.png');
  const resized = await client.callTool({ name: 'image_resize', arguments: { file: input, width: 16, output } });
  assert.notEqual(resized.isError, true, resized.content[0].text);
  assert.deepEqual(sizeOf(output), { format: 'png', width: 16, height: 8 });

  const remote = await client.callTool({ name: 'image_info', arguments: { file: 'https://example.com/a.png' } });
  assert.equal(remote.isError, true);

  const report = JSON.parse((await client.callTool({ name: 'image_bug_report', arguments: { summary: 'Resize is blurry', file: input } })).content[0].text).result;
  assert.equal(report.sent, false);
  assert.match(report.body, /"width": 64/);
  assert.doesNotMatch(report.body + report.issueUrl, /Huber|Kunde/);
});
