#!/usr/bin/env node
// berg:work Image agent CLI and MCP server (apps/bergwork-image/cli/README.md).
import { main } from '../lib/cli.mjs';

const code = await main(process.argv.slice(2));
if (code !== null) process.exit(code);
