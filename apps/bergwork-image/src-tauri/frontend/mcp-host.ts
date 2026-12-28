// berg:work Image `--mcp-stdio` (crates/agent-mcp): the CLI's engine page (cli/page/entry.ts: the real
// EditorController mounted in this hidden window) and the CLI's command layer (cli/lib/commands.mjs, the same
// definitions). Rust answers initialize/tools/list and sends each `tools/call` as the event `mcp-call`; this page runs
// it and answers with `mcp_reply`. Inputs are read through `mcp_read` and handed to the engine as blob URLs, outputs
// are written with `mcp_write`. Paths are resolved by Rust against the client's working directory.
import { run as engineRun } from '../../cli/page/entry';
// @ts-expect-error plain ES module without types
import { COMMANDS, toolName, useIo } from '../../cli/lib/commands.mjs';
// @ts-expect-error plain ES module without types
import { CliError, errorPayload } from '../../cli/lib/errors.mjs';
// @ts-expect-error plain ES module without types
import { basename } from '../../../../packages/ui-bergwork/schliff/agents/paths.mjs';

interface Param { name: string; type: string }
interface Command { name: string; params: Param[]; run(engine: unknown, args: Record<string, unknown>): Promise<unknown> }

const tauri = (window as unknown as { __TAURI__: { core: { invoke<T>(c: string, a?: unknown, o?: unknown): Promise<T> }; event: { listen(e: string, f: (event: { payload: unknown }) => void): Promise<unknown> } } }).__TAURI__;
const invoke = <T>(command: string, args?: unknown, options?: unknown) => tauri.core.invoke<T>(command, args, options);
const writeBytes = (target: string, bytes: Uint8Array) => invoke<void>('mcp_write', bytes, { headers: { 'x-bergwork-path': encodeURIComponent(target) } });
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

useIo({
  resolve: (p: string) => p, // every path argument is absolute already (normalize below)
  exists: (p: string) => invoke<boolean>('mcp_exists', { path: p }),
  readText: async (p: string) => new TextDecoder().decode(new Uint8Array(await invoke<ArrayBuffer>('mcp_read', { path: p }))),
  writeBase64: (target: string, base64: string) => writeBytes(target, fromBase64(base64)),
  version: async () => (await invoke<{ version: string }>('mcp_info')).version,
  commit: () => __BERGWORK_COMMIT__,
  platform: () => (/Windows/.test(navigator.userAgent) ? 'Windows' : /Mac OS X/.test(navigator.userAgent) ? 'macOS' : 'Linux'),
  surface: () => 'app mcp',
  settings: () => ({}),
});

/** The engine adapter of the command layer: one page operation on one input file. */
const host = {
  async run(op: string, params: Record<string, unknown>, input: string) {
    let bytes: ArrayBuffer;
    try { bytes = await invoke<ArrayBuffer>('mcp_read', { path: input }); } catch (error) { throw new CliError('input-unreadable', String(error)); }
    const url = URL.createObjectURL(new Blob([bytes]));
    try {
      const response = await engineRun(op as never, { ...params, input: { url, name: basename(input) } } as never) as { ok: boolean; result?: unknown; error?: { code: string; message: string } };
      if (!response.ok) throw new CliError(response.error?.code ?? 'engine-error', response.error?.message ?? 'Unknown engine error');
      return response.result;
    } finally {
      URL.revokeObjectURL(url);
    }
  },
};

async function normalize(def: Command, args: Record<string, unknown>) {
  const out = { ...args };
  for (const param of def.params) {
    const value = out[param.name];
    if (value == null) continue;
    try {
      if (param.type === 'path') out[param.name] = await invoke<string>('mcp_resolve', { path: String(value) });
      if (param.type === 'paths') out[param.name] = await Promise.all((value as unknown[]).map((p) => invoke<string>('mcp_resolve', { path: String(p) })));
    } catch (error) {
      throw new CliError('bad-argument', `${param.name} ${String(error)}`);
    }
  }
  return out;
}

const text = (value: unknown) => ({ type: 'text', text: JSON.stringify(value, null, 2) });

async function call({ id, name, arguments: args }: { id: number; name: string; arguments?: Record<string, unknown> }) {
  let result;
  try {
    const def = (COMMANDS as Command[]).find((item) => toolName(item) === name);
    if (!def) throw new CliError('bad-argument', `Unknown tool ${name}`);
    result = { content: [text({ ok: true, result: await def.run(host, await normalize(def, args ?? {})) })] };
  } catch (error) {
    result = { isError: true, content: [text({ ok: false, error: errorPayload(error) })] };
  }
  await invoke('mcp_reply', { id, result });
}

await tauri.event.listen('mcp-call', (event) => { void call(event.payload as never); });
await invoke('mcp_ready');
document.getElementById('status')!.textContent = 'ready';
