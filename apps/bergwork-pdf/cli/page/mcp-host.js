// berg:work PDF `--mcp-stdio` (crates/agent-mcp): the engine page of the CLI (entry.js, unchanged) and the command
// layer of the CLI (lib/commands.mjs, the same definitions) inside the app's hidden window. Rust answers
// initialize/tools/list and sends each `tools/call` as the event `mcp-call`; this page runs it and answers with
// `mcp_reply`. Files: inputs are read through `mcp_open` and handed to the engine as blob URLs, the engine's uploads
// (`/__out/…`, see headless/engine.js) are kept in memory and written with `mcp_write`. Paths are resolved by Rust
// against the client's working directory; URLs are refused.
import * as engine from './entry.js';
import { COMMANDS, toolName, useIo } from '../lib/commands.mjs';
import { CliError, errorPayload } from '../lib/errors.mjs';
import { receiveFile, withSentFile } from '../../web/src/blocks.js';
import { basename } from '../../../../packages/ui-bergwork/schliff/agents/paths.mjs';

const tauri = window.__TAURI__;
const invoke = (command, args, options) => tauri.core.invoke(command, args, options);

// The engine POSTs its outputs to /__out/<name>?append=0|1 (chunks); here they stay in memory until placed.
const outputs = new Map();
const realFetch = window.fetch.bind(window);
window.fetch = async (resource, init) => {
  const url = typeof resource === 'string' ? resource : resource?.url ?? '';
  const match = /^\/__out\/([^?]+)(?:\?append=(\d))?/.exec(url);
  if (!match) return realFetch(resource, init);
  const name = decodeURIComponent(match[1]);
  const chunk = new Uint8Array(await new Response(init?.body).arrayBuffer());
  const before = match[2] === '1' ? outputs.get(name) ?? new Uint8Array(0) : new Uint8Array(0);
  const joined = new Uint8Array(before.length + chunk.length);
  joined.set(before);
  joined.set(chunk, before.length);
  outputs.set(name, joined);
  return new Response(null, { status: 200 });
};

// tools.json carries the commit of the build (scripts/build-frontend.mjs)
const buildInfo = await realFetch('./tools.json').then((r) => r.json()).catch(() => ({}));

const writeBytes = (target, bytes) => withSentFile(invoke, new Blob([bytes]), run => run('mcp_write', { 'x-bergwork-path': encodeURIComponent(target) }));

useIo({
  resolve: (p) => p, // every path argument is absolute already (normalize below)
  exists: (p) => invoke('mcp_exists', { path: p }),
  isDir: (p) => invoke('mcp_is_dir', { path: p }),
  writeText: (target, text) => writeBytes(target, new TextEncoder().encode(text)),
  place: (bytes, target) => writeBytes(target, bytes),
  version: async () => (await invoke('mcp_info')).version,
  commit: () => buildInfo.commit ?? '',
  platform: () => { const info = navigator.userAgent; return /Windows/.test(info) ? 'Windows' : /Mac OS X/.test(info) ? 'macOS' : 'Linux'; },
  surface: () => 'app mcp',
  settings: () => ({}),
});

let counter = 0;
/** The engine adapter of lib/commands.mjs: one page operation with its inputs as blob URLs. */
const host = {
  async run(op, params, inputs = []) {
    const prefix = `c${(counter += 1)}-`;
    const linked = [];
    try {
      for (const input of inputs) {
        let blocks;
        try { blocks = await receiveFile(invoke, await invoke('mcp_open', { path: input.path })); } catch (error) { throw new CliError('input-unreadable', String(error)); }
        linked.push({ url: URL.createObjectURL(new Blob(blocks)), name: basename(input.path), password: input.password || '' });
      }
      const response = await engine.run(op, { ...params, prefix, ...(linked.length === 1 && !params.multi ? { input: linked[0] } : { inputs: linked }) });
      if (!response?.ok) throw new CliError(response?.error?.code || 'engine-error', response?.error?.message || 'Unknown engine error', response?.error?.details, response?.error?.engineCode);
      const files = new Map();
      for (const [name, bytes] of outputs) if (name.startsWith(prefix)) { files.set(name, bytes); outputs.delete(name); }
      return { result: response.result, files };
    } finally {
      for (const item of linked) URL.revokeObjectURL(item.url);
    }
  },
};

async function normalize(def, args) {
  const out = { ...args };
  for (const param of def.params) {
    if (out[param.name] == null) continue;
    try {
      if (param.type === 'path') out[param.name] = await invoke('mcp_resolve', { path: String(out[param.name]) });
      if (param.type === 'paths') out[param.name] = await Promise.all(out[param.name].map((p) => invoke('mcp_resolve', { path: String(p) })));
    } catch (error) {
      throw new CliError('bad-argument', `${param.name} ${String(error)}`);
    }
  }
  return out;
}

const text = (value) => ({ type: 'text', text: JSON.stringify(value, null, 2) });
const toBase64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };

async function call({ id, name, arguments: args }) {
  let result;
  try {
    const def = COMMANDS.find((item) => toolName(item) === name);
    if (!def) throw new CliError('bad-argument', `Unknown tool ${name}`);
    const value = await def.run(host, await normalize(def, args ?? {}));
    const content = [text({ ok: true, result: value })];
    if (def.name === 'render' && args?.inline) {
      for (const item of value.outputs.slice(0, 4)) content.push({ type: 'image', mimeType: 'image/png', data: toBase64(new Uint8Array(await invoke('mcp_read', { path: item.path }))) });
    }
    result = { content };
  } catch (error) {
    result = { isError: true, content: [text({ ok: false, error: errorPayload(error) })] };
  }
  await invoke('mcp_reply', { id, result });
}

await engine.init();
await tauri.event.listen('mcp-call', (event) => { void call(event.payload); });
await invoke('mcp_ready');
document.getElementById('status').textContent = 'ready';
