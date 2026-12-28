// `bergwork-image-cli mcp`: the CLI's operations as tools of an MCP server over stdio. One headless engine page is
// started on the first call that needs it and kept. Local paths only; nothing is uploaded anywhere.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { COMMANDS, toolName, useIo } from './commands.mjs';
import { nodeIo } from './io-node.mjs';
import { INSTRUCTIONS, READ_ONLY } from './manifest.mjs';

useIo(nodeIo);
import { EngineHost } from './engine-host.mjs';
import { CliError, errorPayload } from './errors.mjs';

const VERSION = JSON.parse(await fs.readFile(new URL('../../package.json', import.meta.url), 'utf8')).version;



function schemaFor(param) {
  let schema;
  switch (param.type) {
    case 'paths': schema = z.array(z.string()).min(1); break;
    case 'number': schema = z.number(); break;
    case 'boolean': schema = z.boolean(); break;
    case 'enum': schema = z.enum(param.values); break;
    default: schema = z.string();
  }
  const local = param.type === 'path' || param.type === 'paths' ? ' Local path; relative paths resolve against the server\'s working directory.' : '';
  schema = schema.describe(`${param.description}${local}`);
  return param.required ? schema : schema.optional();
}

function localPath(value, name) {
  if (typeof value !== 'string' || !value) throw new CliError('bad-argument', `${name} must be a local path`);
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[a-z]:[\\/]/i.test(value)) throw new CliError('bad-argument', `${name} must be a local path, not a URL`);
  return path.resolve(value);
}

function normalize(def, args) {
  const out = { ...args };
  for (const param of def.params) {
    if (out[param.name] == null) continue;
    if (param.type === 'path') out[param.name] = localPath(out[param.name], param.name);
    if (param.type === 'paths') out[param.name] = out[param.name].map((item, i) => localPath(item, `${param.name}[${i}]`));
  }
  return out;
}

const text = (value) => ({ type: 'text', text: JSON.stringify(value, null, 2) });

export function createServer(engine) {
  const server = new McpServer({ name: 'bergwork-image', title: 'berg:work Image', version: VERSION }, { instructions: INSTRUCTIONS });
  for (const def of COMMANDS) {
    const shape = Object.fromEntries(def.params.map((param) => [param.name, schemaFor(param)]));
    server.registerTool(toolName(def), {
      title: `berg:work Image: ${def.name}`,
      description: `${def.summary} Local paths only; outputs are never overwritten unless force is true.`,
      inputSchema: shape,
      annotations: { readOnlyHint: READ_ONLY.has(def.name), destructiveHint: false, idempotentHint: READ_ONLY.has(def.name), openWorldHint: false },
    }, async (args) => {
      try {
        return { content: [text({ ok: true, result: await def.run(engine, normalize(def, args)) })] };
      } catch (error) {
        return { isError: true, content: [text({ ok: false, error: errorPayload(error) })] };
      }
    });
  }
  return server;
}

export async function runMcpServer() {
  process.env.BERGWORK_MCP = '1';
  const engine = new EngineHost({ timeoutMs: Number(process.env.BERGWORK_IMAGE_TIMEOUT_S || 300) * 1000 });
  const server = createServer(engine);
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await engine.close().catch(() => {});
    await server.close().catch(() => {});
    process.exit(0);
  };
  process.stdin.on('end', shutdown);
  process.stdin.on('close', shutdown);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  await server.connect(new StdioServerTransport());
}
