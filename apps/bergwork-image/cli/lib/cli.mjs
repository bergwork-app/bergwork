// Command line: arguments from the command definitions, human or --json output, exit codes (as the PDF CLI).
import { COMMANDS, commandByName, useIo } from './commands.mjs';
import { nodeIo } from './io-node.mjs';

useIo(nodeIo);
import { EngineHost } from './engine-host.mjs';
import { CliError, EXIT, errorPayload, exitCodeFor } from './errors.mjs';

const kebab = (name) => name.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`);

export function parseCommandArgs(def, argv) {
  const args = { json: false, timeout: null };
  const byFlag = new Map();
  for (const param of def.params) {
    if (param.positional) continue;
    byFlag.set(`--${kebab(param.name)}`, param);
    if (param.short) byFlag.set(`-${param.short}`, param);
  }
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    let token = argv[i];
    if (token === '--json') { args.json = true; continue; }
    if (token === '--help' || token === '-h') { args.help = true; continue; }
    let inline = null;
    if (token.startsWith('--') && token.includes('=')) { inline = token.slice(token.indexOf('=') + 1); token = token.slice(0, token.indexOf('=')); }
    if (token === '--timeout') {
      const value = Number(inline ?? argv[(i += 1)]);
      if (!(value > 0)) throw new CliError('bad-argument', '--timeout needs a number of seconds');
      args.timeout = value; continue;
    }
    if (!token.startsWith('-') || token === '-') { rest.push(token); continue; }
    const param = byFlag.get(token);
    if (!param) throw new CliError('bad-argument', `Unknown option ${token} for ${def.name} (see ${def.name} --help)`);
    if (param.type === 'boolean') { args[param.name] = inline == null ? true : !/^(0|false|no)$/i.test(inline); continue; }
    const value = inline ?? argv[(i += 1)];
    if (value == null) throw new CliError('bad-argument', `${token} needs a value`);
    if (param.type === 'number') {
      if (!Number.isFinite(Number(value))) throw new CliError('bad-argument', `${token} needs a number, not "${value}"`);
      args[param.name] = Number(value);
    } else if (param.type === 'enum') {
      if (!param.values.includes(value)) throw new CliError('bad-argument', `${token} must be one of ${param.values.join(', ')}`);
      args[param.name] = value;
    } else args[param.name] = value;
  }
  for (const param of def.params.filter((p) => p.positional)) {
    if (param.type === 'paths') { args[param.name] = rest.splice(0); continue; }
    const value = rest.shift();
    if (value != null) args[param.name] = value;
  }
  if (rest.length) throw new CliError('bad-argument', `Unexpected argument ${rest[0]}`);
  if (!args.help) {
    for (const param of def.params) {
      const missing = param.type === 'paths' ? !args[param.name]?.length : args[param.name] == null;
      if (param.required && missing) throw new CliError('bad-argument', `${def.name} needs ${param.positional ? `<${param.name}>` : `--${kebab(param.name)}`}`);
    }
  }
  return args;
}

function usage() {
  return [
    'bergwork-image-cli <command> [options]   berg:work Image editor engine, headless',
    '',
    ...COMMANDS.map((def) => `  ${def.name.padEnd(13)} ${def.summary}`),
    '  mcp           MCP server over stdio',
    '',
    'Run `bergwork-image-cli <command> --help` for its options. Every command takes --json and --timeout.',
  ].join('\n');
}

function commandHelp(def) {
  const positional = def.params.filter((p) => p.positional).map((p) => (p.type === 'paths' ? `<${p.name}…>` : `<${p.name}>`)).join(' ');
  const lines = [`bergwork-image-cli ${def.name} ${positional} [options]`, '', def.summary, ''];
  for (const p of def.params.filter((x) => !x.positional)) {
    const flag = `${p.short ? `-${p.short}, ` : ''}--${kebab(p.name)}${p.type === 'boolean' ? '' : p.type === 'enum' ? ` <${p.values.join('|')}>` : ' <value>'}`;
    lines.push(`  ${flag.padEnd(34)} ${p.description}${p.required ? ' (required)' : ''}`);
  }
  return lines.join('\n');
}

function human(result) {
  if (result?.output?.path) return `${result.output.path}  ${result.output.width} × ${result.output.height}  ${result.output.bytes} bytes`;
  if (result?.issueUrl) return `${result.body}\n\nOpen to report: ${result.issueUrl}`;
  return JSON.stringify(result, null, 2);
}

export async function main(argv) {
  const [name, ...rest] = argv;
  if (!name || name === 'help' || name === '--help' || name === '-h') {
    const target = name === 'help' && rest[0] ? commandByName.get(rest[0]) : null;
    process.stdout.write(`${target ? commandHelp(target) : usage()}\n`);
    return EXIT.ok;
  }
  if (name === 'mcp') {
    const { runMcpServer } = await import('./mcp.mjs');
    await runMcpServer();
    return null;
  }
  const json = argv.includes('--json');
  const emitError = (error) => {
    const payload = errorPayload(error);
    if (json) process.stdout.write(`${JSON.stringify({ ok: false, command: name, error: payload })}\n`);
    else process.stderr.write(`bergwork-image-cli ${name}: ${payload.message}\n`);
    return exitCodeFor(payload.code);
  };
  const def = commandByName.get(name);
  if (!def) return emitError(new CliError('bad-argument', `Unknown command ${name} (run bergwork-image-cli --help)`));
  let args;
  try { args = parseCommandArgs(def, rest); } catch (error) { return emitError(error); }
  if (args.help) { process.stdout.write(`${commandHelp(def)}\n`); return EXIT.ok; }
  const engine = new EngineHost({ timeoutMs: (args.timeout ?? 300) * 1000 });
  const onSignal = () => { engine.close().finally(() => process.exit(130)); };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    const result = await def.run(engine, args);
    process.stdout.write(json ? `${JSON.stringify({ ok: true, command: name, result })}\n` : `${human(result)}\n`);
    return result?.failed ? EXIT.failed : EXIT.ok;
  } catch (error) {
    return emitError(error);
  } finally {
    await engine.close();
  }
}
