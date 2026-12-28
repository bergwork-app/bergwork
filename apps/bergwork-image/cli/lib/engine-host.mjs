// The headless engine of the berg:work Image CLI and MCP server: builds the engine page (cli/page/, Vite with the
// image editor's own config) when a source changed, serves it with Vite's preview server on 127.0.0.1 (with the
// cross-origin isolation headers the editor needs) and runs operations in one long-lived headless Chromium page.
// Inputs are offered to the page under a random path for the duration of one call; outputs come back as base64.
// Nothing leaves the machine.
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, statSync, promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CliError } from './errors.mjs';

const cliDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const appDir = path.dirname(cliDir);
const repoDir = path.resolve(appDir, '..', '..');
const editorDir = path.join(repoDir, 'packages', 'image-editor');
const buildDir = path.join(cliDir, '.build');
const require = createRequire(path.join(appDir, 'package.json'));

/** Newest modification time below `dir` (sources of the page). */
function newest(dir, skip = /node_modules|\.build|dist|tests?$/) {
  let latest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (skip.test(entry.name)) continue;
    const full = path.join(dir, entry.name);
    latest = Math.max(latest, entry.isDirectory() ? newest(full, skip) : statSync(full).mtimeMs);
  }
  return latest;
}

/** Builds cli/.build/ unless it is newer than the page and the editor's sources. */
export async function ensureBuild({ force = false } = {}) {
  const stamp = path.join(buildDir, 'index.html');
  const sources = Math.max(newest(path.join(cliDir, 'page')), newest(path.join(editorDir, 'src')), newest(path.join(repoDir, 'packages', 'ui-bergwork', 'src')));
  if (!force && existsSync(stamp) && statSync(stamp).mtimeMs > sources) return { built: false };
  if (!existsSync(path.join(editorDir, 'node_modules'))) throw new CliError('setup-missing', 'The image editor is not installed: run `npm ci` in packages/image-editor.');
  const { build } = await import(require.resolve('vite'));
  await build({ configFile: path.join(cliDir, 'vite.config.ts'), logLevel: 'error' });
  return { built: true };
}

function loadPlaywright() {
  try {
    return require('playwright');
  } catch {
    throw new CliError('setup-missing', 'Playwright is missing: run `npm ci` at the repository root (the CLI uses its headless Chromium).');
  }
}

/** The newest headless Chromium shell in the Playwright cache, for a Playwright whose own browser is not downloaded. */
function cachedHeadlessShell() {
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), '.cache', 'ms-playwright');
  const candidates = (existsSync(cache) ? readdirSync(cache) : [])
    .map((name) => /^chromium_headless_shell-(\d+)$/.exec(name)).filter(Boolean)
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .map((match) => path.join(cache, match[0], 'chrome-headless-shell-linux64', 'chrome-headless-shell'));
  return candidates.find((file) => existsSync(file)) || null;
}

async function launch(playwright) {
  const executablePath = process.env.BERGWORK_IMAGE_CHROMIUM;
  // WebGL through SwiftShader: the editor's compositor renders exports on the GPU path when it can.
  const args = ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'];
  try {
    return await playwright.chromium.launch({ headless: true, args, ...(executablePath ? { executablePath } : {}) });
  } catch (error) {
    const fallback = !executablePath && /Executable doesn't exist/.test(String(error?.message)) ? cachedHeadlessShell() : null;
    if (!fallback) throw new CliError('setup-missing', `Chromium could not start: ${String(error?.message || error).split('\n')[0]}`);
    return playwright.chromium.launch({ headless: true, args, executablePath: fallback });
  }
}

export class EngineHost {
  constructor({ timeoutMs = 300_000 } = {}) {
    this.timeoutMs = timeoutMs;
    this.inputs = new Map();
    this.queue = Promise.resolve();
  }

  async start() {
    if (this.page) return;
    await ensureBuild();
    const { preview } = await import(require.resolve('vite'));
    const inputs = this.inputs;
    this.server = await preview({
      configFile: path.join(cliDir, 'vite.config.ts'), logLevel: 'error',
      preview: { host: '127.0.0.1', port: 0, strictPort: false, open: false },
      plugins: [{
        name: 'bergwork-image-cli-inputs',
        configurePreviewServer(server) {
          server.middlewares.use(async (req, res, next) => {
            const match = /^\/__in\/([a-f0-9]{32})$/.exec(req.url ?? '');
            const file = match && inputs.get(match[1]);
            if (!file) return next();
            res.setHeader('Content-Type', 'application/octet-stream');
            res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
            res.end(await fs.readFile(file));
          });
        },
      }],
    });
    const address = this.server.httpServer.address();
    this.url = `http://127.0.0.1:${address.port}/`;
    this.browser = await launch(loadPlaywright());
    const context = await this.browser.newContext();
    this.page = await context.newPage();
    this.page.__errors = [];
    this.page.on('pageerror', (error) => this.page.__errors.push(String(error.message).slice(0, 300)));
    await this.page.goto(this.url);
    await this.page.waitForFunction(() => window.BW, null, { timeout: 120_000 });
  }

  /** Runs one page operation with `input` (a local path) offered to the page. */
  run(op, params, input) {
    const job = this.queue.then(() => this.#run(op, params, input));
    this.queue = job.catch(() => {});
    return job;
  }

  async #run(op, params, input) {
    const source = path.resolve(input);
    const stat = await fs.stat(source).catch(() => null);
    if (!stat?.isFile()) throw new CliError('input-unreadable', `Not a readable file: ${input}`);
    await this.start();
    const token = randomBytes(16).toString('hex');
    this.inputs.set(token, source);
    let timer;
    try {
      const response = await Promise.race([
        this.page.evaluate(([name, value]) => window.BW.run(name, value), [op, { ...params, input: { url: `/__in/${token}`, name: path.basename(source) } }]),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new CliError('timeout', `The operation took longer than ${Math.round(this.timeoutMs / 1000)} s`)), this.timeoutMs); }),
      ]);
      if (!response?.ok) throw new CliError(response?.error?.code || 'engine-error', response?.error?.message || 'Unknown engine error');
      return response.result;
    } catch (error) {
      if (error instanceof CliError) throw error;
      await this.close();
      throw new CliError('engine-error', String(error?.message || error).slice(0, 600));
    } finally {
      clearTimeout(timer);
      this.inputs.delete(token);
    }
  }

  async close() {
    await this.browser?.close().catch(() => {});
    await new Promise((resolve) => (this.server?.httpServer ? this.server.httpServer.close(() => resolve()) : resolve()));
    this.page = null; this.browser = null; this.server = null;
  }
}
