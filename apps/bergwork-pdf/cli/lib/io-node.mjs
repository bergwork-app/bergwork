// The command layer's file access for the CLI and the Node MCP server (the app's MCP page has its own, over Tauri).
import { existsSync, statSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildCommit } from '../../../../packages/ui-bergwork/schliff/agents/buildInfo.mjs';

export const nodeIo = {
  resolve: (...parts) => path.resolve(...parts),
  exists: async (p) => existsSync(p),
  isDir: async (p) => existsSync(p) && statSync(p).isDirectory(),
  writeText: async (target, text) => { await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, text); },
  /** Moves an engine output (a temporary file) into place through a sibling temp file: never half a file. */
  async place(tempFile, target) {
    await fs.mkdir(path.dirname(target), { recursive: true });
    const staging = `${target}.part-${process.pid}`;
    await fs.copyFile(tempFile, staging);
    await fs.rename(staging, target);
    await fs.rm(tempFile, { force: true });
  },
  readBase64: async (p) => (await fs.readFile(p)).toString('base64'),
  version: async () => JSON.parse(await fs.readFile(new URL('../../package.json', import.meta.url), 'utf8')).version,
  commit: () => buildCommit(path.dirname(new URL(import.meta.url).pathname)),
  platform: () => `${os.type()} ${os.release()} ${os.arch()}`,
  surface: () => (process.env.BERGWORK_MCP ? 'mcp' : 'cli'),
  settings: () => ({ node: process.version, timeoutS: Number(process.env.BERGWORK_PDF_TIMEOUT_S || 300) }),
};
