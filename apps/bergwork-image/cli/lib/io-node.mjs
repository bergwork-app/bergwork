// The command layer's file access for the Image CLI and its Node MCP server (the app's MCP page has its own).
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildCommit } from '../../../../packages/ui-bergwork/schliff/agents/buildInfo.mjs';

export const nodeIo = {
  resolve: (p) => path.resolve(p),
  exists: async (p) => existsSync(p),
  readText: (p) => fs.readFile(p, 'utf8'),
  /** Writes through a sibling temp file: never half a file. */
  async writeBase64(target, base64) {
    await fs.mkdir(path.dirname(target), { recursive: true });
    const staging = `${target}.part-${process.pid}`;
    await fs.writeFile(staging, Buffer.from(base64, 'base64'));
    await fs.rename(staging, target);
  },
  version: async () => JSON.parse(await fs.readFile(new URL('../../package.json', import.meta.url), 'utf8')).version,
  commit: () => buildCommit(path.dirname(new URL(import.meta.url).pathname)),
  platform: () => `${os.type()} ${os.release()} ${os.arch()}`,
  surface: () => (process.env.BERGWORK_MCP ? 'mcp' : 'cli'),
  settings: () => ({ node: process.version }),
};
