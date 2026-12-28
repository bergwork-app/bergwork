#!/usr/bin/env node
/**
 * explore.mjs: drive the real PDF editor headless, one step per call, for exploratory sessions
 * ("Florian session", interne Notiz SESSION). A small daemon keeps one browser page alive between calls;
 * every step prints what changed (new toasts, console errors, tool, zoom, page) and the path of a screenshot to look at.
 *
 *   node scripts/explore.mjs start [--device desktop|phone] [--port 8772] [--pdf test/pdfs/<file>.pdf]
 *                                  [--out DIR] [--test-settings] [--debug]
 *   node scripts/explore.mjs <command> [args…]            one step, prints the result
 *   node scripts/explore.mjs run steps.txt               one command per line (# comments), stops at the first error
 *   node scripts/explore.mjs stop
 *
 * Commands (TARGET is `x,y`, `text=Label`, `role=button:Name`, `label=Name`, `title=Tooltip`, or a CSS/Playwright
 * selector; the first visible match is used):
 *   open PDF                     open a PDF (adds a document)
 *   click TARGET [--right] [--double] [--force]
 *   tap TARGET                   touch tap (phone device)
 *   hover TARGET
 *   drag FROM TO [--steps 12]    FROM/TO are targets or `x,y`; `+dx,+dy` for TO moves relative to FROM
 *   type TEXT                    types into the focused element
 *   fill TARGET TEXT             replaces the value of a field
 *   key COMBO                    e.g. Escape, Delete, Control+z, Shift+ArrowRight
 *   wheel DX DY [--at x,y] [--ctrl]
 *   zoom in|out|fit|PERCENT      zoom buttons, or Ctrl+wheel until the zoom reaches PERCENT
 *   wait MS|TARGET
 *   shot [NAME] [--full]         screenshot (every other step takes one automatically; --no-shot skips it)
 *   controls [FILTER] [--all]    visible buttons/fields/menu items with name and centre (what can I click?);
 *                                objects on the page are left out unless --all
 *   state                        editor state (document, page, tool, zoom, selection, history)
 *   eval JS                      evaluates JS in the page, prints the JSON result
 *   viewport W H
 *   report bug|idea NOTE         files a report through the app's debug capture (needs `start --debug`): written by
 *                                serve.py to test/reports/<session>/<NN>-<slug>/ (note.md, events.jsonl, state.json)
 *
 * Output per step: screenshot path, toasts and console errors since the previous step, tool/zoom/page. Use
 * `--json` for machine-readable output. Files go to --out (default /tmp/fernwork-explore-<port>), the server
 * (`serve.py`) is started on --port and must be this worktree's own (a taken port is an error), the browser runs headless with the editor's
 * shipped defaults (snapping and mini toolbar on; `--test-settings` switches them off like the Playwright suite).
 * The daemon runs as a systemd user unit with MemoryMax=3G when systemd-run exists (16 GB machine).
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, openSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { dirname, resolve, join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const SITE = resolve(here, '..');

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--') && ['device', 'port', 'pdf', 'out', 'at', 'steps', 'ctl'].includes(key)) {
        flags[key] = next; i += 1;
      } else flags[key] = true;
    } else positional.push(arg);
  }
  return { positional, flags };
}

const { positional, flags } = parseArgs(process.argv.slice(2));
const PORT = Number(flags.port || process.env.PW_PORT || 8772);
const OUT = resolve(flags.out || process.env.EXPLORE_OUT || `/tmp/fernwork-explore-${PORT}`);
const STATE_FILE = join(OUT, 'explore-state.json');

function readState() {
  try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')); } catch { return null; }
}

async function ping(url, timeout = 1500) {
  return new Promise(resolvePing => {
    const req = http.get(url, res => { res.resume(); resolvePing(res.statusCode < 500); });
    req.on('error', () => resolvePing(false));
    req.setTimeout(timeout, () => { req.destroy(); resolvePing(false); });
  });
}

function send(ctl, body, timeout = 180_000) {
  return new Promise((resolveSend, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: ctl, method: 'POST', path: '/',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, res => {
      let text = '';
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => { try { resolveSend(JSON.parse(text)); } catch { resolveSend({ ok: false, error: text }); } });
    });
    req.on('error', reject);
    req.setTimeout(timeout, () => { req.destroy(new Error('timeout')); });
    req.end(data);
  });
}

function print(result) {
  if (flags.json) { console.log(JSON.stringify(result, null, 2)); return; }
  const lines = [];
  lines.push(`${result.ok ? 'ok' : 'FAILED'} #${result.step ?? '-'} ${result.cmd ?? ''}${result.ms != null ? ` (${result.ms} ms)` : ''}`);
  if (result.error) lines.push(`  error: ${result.error}`);
  if (result.value !== undefined) lines.push(`  value: ${typeof result.value === 'string' ? result.value : JSON.stringify(result.value, null, 2)}`);
  if (result.state) {
    const s = result.state;
    lines.push(`  doc: ${s.document ? `${s.document.name} (${s.document.pageCount} p.)` : 'none'} | page ${s.pageIndex != null ? s.pageIndex + 1 : '-'} | tool ${s.tool ?? '-'} | zoom ${s.zoom != null ? Math.round(s.zoom * 100) + ' %' : '-'}${s.selection ? ` | selection ${JSON.stringify(s.selection).slice(0, 120)}` : ''}`);
  }
  for (const toast of result.toasts || []) lines.push(`  toast [${toast.type}]: ${toast.text}`);
  for (const error of result.consoleErrors || []) lines.push(`  console.${error.type}: ${error.text.slice(0, 400)}`);
  for (const error of result.pageErrors || []) lines.push(`  pageerror: ${error.slice(0, 400)}`);
  if (result.banners?.length) lines.push(`  banners: ${result.banners.join(' | ')}`);
  if (result.controls) for (const c of result.controls) lines.push(`  ${c.role.padEnd(9)} ${JSON.stringify(c.name).padEnd(42)} @ ${c.x},${c.y}${c.state ? ` [${c.state}]` : ''}`);
  if (result.screenshot) lines.push(`  screenshot: ${result.screenshot}`);
  console.log(lines.join('\n'));
}

// ---------------------------------------------------------------- client side
async function clientStart() {
  mkdirSync(OUT, { recursive: true });
  const existing = readState();
  if (existing?.ctl && await ping(`http://127.0.0.1:${existing.ctl}/ping`)) {
    console.log(`already running (ctl ${existing.ctl}); use "stop" first to restart`);
    return;
  }
  const base = `http://127.0.0.1:${PORT}`;
  // Always this worktree's server: one that already listens there may serve another worktree (test/support/test-server.mjs).
  const id = randomUUID();
  const own = () => fetch(`${base}/__server/${id}`).then(answer => answer.ok, () => false);
  const serveLog = openSync(join(OUT, 'serve.log'), 'a');
  const server = spawn('python3', ['serve.py', String(PORT)],
    { cwd: SITE, detached: true, stdio: ['ignore', serveLog, serveLog], env: { ...process.env, PORT: String(PORT), FW_SERVER_ID: id } });
  server.unref();
  const startedServer = server.pid;
  for (let i = 0; i < 60 && server.exitCode === null && !await own(); i += 1) await new Promise(r => setTimeout(r, 250));
  if (!await own()) throw new Error(`this worktree's serve.py did not start on ${base}; is the port taken? Try --port (log ${join(OUT, 'serve.log')})`);
  if (!existsSync(join(SITE, 'tools', 'vendor', 'pdf-tools'))) {
    console.log('note: tools/vendor/pdf-tools is missing; run `npm run prepare:shared -w fernwork` first');
  }
  const ctl = Number(flags.ctl || PORT + 1000);
  const daemonArgs = [fileURLToPath(import.meta.url), '__daemon', '--port', String(PORT), '--out', OUT, '--ctl', String(ctl),
    '--device', String(flags.device || 'desktop')];
  if (flags.pdf) daemonArgs.push('--pdf', resolve(process.cwd(), String(flags.pdf)));
  if (flags['test-settings']) daemonArgs.push('--test-settings');
  if (flags.debug) daemonArgs.push('--debug');
  const log = openSync(join(OUT, 'daemon.log'), 'a');
  const unit = `fw-explore-${ctl}`;
  const useSystemd = !flags['no-systemd'] && spawnSync('systemd-run', ['--version'], { stdio: 'ignore' }).status === 0;
  if (useSystemd) {
    const r = spawnSync('systemd-run', ['--user', '--collect', `--unit=${unit}`, '-p', 'MemoryMax=3G',
      `--working-directory=${SITE}`,
      ...['PW_CHANNEL', 'PLAYWRIGHT_BROWSERS_PATH'].flatMap(name => process.env[name] ? ['-E', `${name}=${process.env[name]}`] : []),
      '-p', `StandardOutput=append:${join(OUT, 'daemon.log')}`, '-p', `StandardError=append:${join(OUT, 'daemon.log')}`,
      process.execPath, ...daemonArgs], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`systemd-run failed: ${r.stderr.trim()} (another session uses control port ${ctl}? stop it, or pass --ctl N)`);
  } else {
    const child = spawn(process.execPath, daemonArgs, { cwd: SITE, detached: true, stdio: ['ignore', log, log] });
    child.unref();
  }
  writeFileSync(STATE_FILE, JSON.stringify({ ctl, port: PORT, startedServer, unit: useSystemd ? unit : null, out: OUT }));
  for (let i = 0; i < 240; i += 1) {
    if (await ping(`http://127.0.0.1:${ctl}/ping`)) break;
    await new Promise(r => setTimeout(r, 250));
  }
  if (!await ping(`http://127.0.0.1:${ctl}/ping`)) throw new Error(`daemon did not start, see ${join(OUT, 'daemon.log')}`);
  const result = await send(ctl, { cmd: 'state', args: [], flags: { shot: true } });
  print({ ...result, cmd: `start (${flags.device || 'desktop'}, server ${base}${startedServer ? ', started' : ''})` });
}

async function clientStop() {
  const state = readState();
  if (!state?.ctl) { console.log("not running"); return; }
  await send(state.ctl, { cmd: 'quit', args: [] }, 10_000).catch(() => {});
  if (state.unit) spawnSync('systemctl', ['--user', 'stop', state.unit], { stdio: 'ignore' });
  if (state.startedServer) { try { process.kill(-state.startedServer); } catch { try { process.kill(state.startedServer); } catch {} } }
  writeFileSync(STATE_FILE, JSON.stringify({}));
  console.log('stopped');
}

function splitLine(line) {
  const out = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(line))) out.push(m[1] !== undefined ? m[1].replace(/\\"/g, '"') : m[2] !== undefined ? m[2] : m[3]);
  return out;
}

async function clientCommand(cmd, args, cmdFlags) {
  const state = readState();
  if (!state?.ctl || !await ping(`http://127.0.0.1:${state.ctl}/ping`)) {
    console.error(`no explore session on port ${PORT}; run: node scripts/explore.mjs start`);
    process.exit(2);
  }
  const result = await send(state.ctl, { cmd, args, flags: cmdFlags });
  print(result);
  return result;
}

// ---------------------------------------------------------------- daemon side
async function daemon() {
  const { chromium, devices } = await import('@playwright/test');
  const base = `http://127.0.0.1:${PORT}`;
  const ctl = Number(flags.ctl);
  const phone = flags.device === 'phone';
  const browser = await chromium.launch({ headless: true, channel: process.env.PW_CHANNEL || undefined });
  const localStorageEntries = [{ name: 'oo-cookie-dismissed-v1', value: '1' }];
  if (flags['test-settings']) localStorageEntries.push({ name: 'oo-pdf-snap', value: 'off' }, { name: 'oo-pdf-mini-toolbar', value: 'off' });
  const deviceOptions = phone ? { ...devices['iPhone 13'] } : { viewport: { width: 1440, height: 900 } };
  delete deviceOptions.defaultBrowserType;
  const context = await browser.newContext({ ...deviceOptions, baseURL: base, acceptDownloads: true,
    storageState: { cookies: [], origins: [{ origin: base, localStorage: localStorageEntries }] } });
  const page = await context.newPage();
  const pending = { toasts: [], consoleErrors: [], pageErrors: [] };
  page.on('console', message => {
    if (message.type() === 'error' || message.type() === 'warning') pending.consoleErrors.push({ type: message.type(), text: message.text() });
  });
  page.on('pageerror', error => pending.pageErrors.push(String(error?.stack || error)));
  await page.exposeFunction('__exploreToast', (type, text) => pending.toasts.push({ type, text }));
  await page.addInitScript(() => {
    const seen = new WeakSet();
    const scan = () => {
      for (const node of document.querySelectorAll('.toast')) {
        if (seen.has(node)) continue;
        seen.add(node);
        const type = (node.className.match(/toast-(success|error|info|warning)/) || [])[1] || 'info';
        window.__exploreToast?.(type, (node.textContent || '').trim());
      }
    };
    const start = () => new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
    if (document.body) start(); else document.addEventListener('DOMContentLoaded', start, { once: true });
  });
  await page.goto(flags.debug ? '/tools/pdf-tools?debug=1#organize' : '/tools/pdf-tools#organize');
  await page.waitForFunction(() => !!document.querySelector('.oo-pdf-shell'), undefined, { timeout: 60_000 });
  let step = 0;

  async function openPdf(path) {
    const file = isAbsolute(path) ? path : resolve(SITE, path);
    if (!existsSync(file)) throw new Error(`no such file: ${file}`);
    const input = page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first();
    await input.waitFor({ state: 'attached' });
    await input.setInputFiles(file);
    await page.waitForFunction(() => {
      const canvas = document.querySelector('.oo-pdf-sheet canvas');
      return !!canvas && canvas.width > 0;
    }, undefined, { timeout: 120_000 });
  }
  if (flags.pdf) await openPdf(String(flags.pdf));

  const editorState = () => page.evaluate(() => {
    const snap = globalThis.__fernworkDebugLog?.snapshot?.()?.pdf;
    if (!snap) return null;
    const { document: doc, pageIndex, zoom, tool, selection, history, engine } = snap;
    return { document: doc, pageIndex, zoom, tool, selection, history, engine: engine ? { state: engine.state, revision: engine.revision } : null };
  }).catch(() => null);

  const banners = () => page.evaluate(() => [...document.querySelectorAll('[role="status"], [role="alert"], .oo-pdf-banner, [class*="progress"]')]
    .filter(node => { const r = node.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !node.closest('.toast-container'); })
    .map(node => (node.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 160)).filter(Boolean)).catch(() => []);

  function locate(target) {
    if (/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/.test(target)) return null;
    let locator;
    if (target.startsWith('text=')) locator = page.getByText(target.slice(5), { exact: true });
    else if (target.startsWith('role=')) {
      const [role, ...name] = target.slice(5).split(':');
      locator = name.length ? page.getByRole(role, { name: name.join(':'), exact: true }) : page.getByRole(role);
    } else if (target.startsWith('label=')) locator = page.getByLabel(target.slice(6), { exact: true });
    else if (target.startsWith('title=')) locator = page.locator(`[title=${JSON.stringify(target.slice(6))}]`);
    else locator = page.locator(target);
    return locator.filter({ visible: true }).first();
  }
  async function pointOf(target) {
    if (/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/.test(target)) { const [x, y] = target.split(',').map(Number); return { x, y }; }
    const box = await locate(target).boundingBox({ timeout: 10_000 });
    if (!box) throw new Error(`not visible: ${target}`);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }

  const commands = {
    async open([path]) { await openPdf(path); },
    async click([target], f) {
      const options = { button: f.right ? 'right' : 'left', clickCount: f.double ? 2 : 1, force: !!f.force, timeout: 10_000 };
      const locator = locate(target);
      if (!locator) { const { x, y } = await pointOf(target); await page.mouse.click(x, y, options); return; }
      await locator.click(options);
    },
    async tap([target]) {
      const locator = locate(target);
      if (!locator) { const { x, y } = await pointOf(target); await page.touchscreen.tap(x, y); return; }
      await locator.tap({ timeout: 10_000 });
    },
    async hover([target]) { const { x, y } = await pointOf(target); await page.mouse.move(x, y); },
    async drag([from, to], f) {
      const a = await pointOf(from);
      const relative = /^\+?-?\d/.test(to) && to.includes(',') && to.startsWith('+');
      const b = relative ? (() => { const [dx, dy] = to.slice(1).split(',').map(Number); return { x: a.x + dx, y: a.y + dy }; })() : await pointOf(to);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move(b.x, b.y, { steps: Number(f.steps || 12) });
      await page.mouse.up();
    },
    async type([text]) { await page.keyboard.type(text, { delay: 20 }); },
    async fill([target, text]) { await locate(target).fill(text, { timeout: 10_000 }); },
    async key([combo]) { await page.keyboard.press(combo); },
    async wheel([dx, dy], f) {
      const at = f.at ? await pointOf(String(f.at)) : await pointOf('.oo-pdf-viewport');
      await page.mouse.move(at.x, at.y);
      if (f.ctrl) await page.keyboard.down('Control');
      await page.mouse.wheel(Number(dx), Number(dy));
      if (f.ctrl) await page.keyboard.up('Control');
    },
    async zoom([level]) {
      const zoomButton = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: /^\d+%$/ }).first();
      if (['in', 'out', 'fit'].includes(level)) {
        if (await zoomButton.getAttribute('aria-expanded') !== 'true') await zoomButton.click();
        const name = level === 'in' ? 'Zoom in' : level === 'out' ? 'Zoom out' : 'Fit width';
        await page.getByRole('group', { name: 'Zoom', exact: true }).getByRole('button', { name, exact: true }).click();
        if (await zoomButton.getAttribute('aria-expanded') === 'true') await zoomButton.click();
        return;
      }
      // Zoom in / Zoom out steps (×1.12) until within half a step of PERCENT, as a user would.
      const target = Number(String(level).replace('%', '')) / 100;
      const group = page.getByRole('group', { name: 'Zoom', exact: true });
      for (let i = 0; i < 60; i += 1) {
        const zoom = (await editorState())?.zoom;
        if (!zoom || Math.abs(Math.log(zoom / target)) < Math.log(1.12) / 2) break;
        if (await zoomButton.getAttribute('aria-expanded') !== 'true') await zoomButton.click();
        await group.getByRole('button', { name: zoom < target ? 'Zoom in' : 'Zoom out', exact: true }).click();
        let after = zoom;
        for (let t = 0; t < 30 && after === zoom; t += 1) { await page.waitForTimeout(50); after = (await editorState())?.zoom; }
        if (after === zoom) break;
      }
      if (await zoomButton.getAttribute('aria-expanded') === 'true') await zoomButton.click();
    },
    async wait([what]) {
      if (/^\d+$/.test(what)) await page.waitForTimeout(Number(what));
      else await locate(what).waitFor({ state: 'visible', timeout: 60_000 });
    },
    async viewport([w, h]) { await page.setViewportSize({ width: Number(w), height: Number(h) }); },
    async report([kind, ...note]) {
      if (!flags.debug) throw new Error('reports need the debug capture: start the session with --debug');
      const { readdirSync, statSync } = await import('node:fs');
      const root = join(SITE, 'test', 'reports');
      const newest = () => {
        try {
          return readdirSync(root).flatMap(session => {
            const dir = join(root, session);
            return statSync(dir).isDirectory() ? readdirSync(dir).filter(name => /^\d\d-/.test(name)).map(name => join(dir, name)) : [];
          }).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
        } catch { return undefined; }
      };
      const before = newest();
      await page.keyboard.press('Control+Shift+B');
      const dialog = page.locator('[data-debug-report-dialog="true"]');
      await dialog.waitFor({ state: 'visible', timeout: 5_000 });
      await dialog.getByLabel('Report kind').selectOption(kind === 'idea' ? 'idea' : 'bug');
      await dialog.getByLabel('Report description').fill(note.join(' '));
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
      for (let i = 0; i < 40; i += 1) {
        const latest = newest();
        if (latest && latest !== before) return join(latest, 'note.md');
        await page.waitForTimeout(250);
      }
      throw new Error('no report folder appeared under test/reports (is this worktree\'s serve.py serving?)');
    },
    async eval([js]) {
      return page.evaluate(source => { const value = (0, eval)(source); return value; }, js);
    },
    async state() { return undefined; },
    async controls([filter], f) {
      return page.evaluate(({ filterText, all }) => {
        const nodes = document.querySelectorAll('button, [role="button"], [role="menuitem"], [role="tab"], input, select, textarea, a[href], [role="checkbox"], [role="switch"]');
        const out = [];
        for (const node of nodes) {
          const r = node.getBoundingClientRect();
          if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) continue;
          if (!all && node.closest('.oo-pdf-sheet')) continue;
          if (node.closest('[inert], [aria-hidden="true"]')) continue;
          const style = getComputedStyle(node);
          if (style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
          const name = (node.getAttribute('aria-label') || node.getAttribute('title') || node.textContent || node.getAttribute('placeholder') || node.getAttribute('name') || '').trim().replace(/\s+/g, ' ').slice(0, 60);
          if (filterText && !name.toLowerCase().includes(filterText.toLowerCase())) continue;
          const role = node.getAttribute('role') || (node.tagName === 'INPUT' ? `input:${node.type}` : node.tagName.toLowerCase());
          const state = [node.getAttribute('aria-pressed') === 'true' && 'pressed', node.getAttribute('aria-expanded') === 'true' && 'expanded',
            node.disabled && 'disabled', node.checked && 'checked', node.tagName === 'INPUT' && node.type !== 'checkbox' && node.value !== '' && `value=${node.value}`].filter(Boolean).join(',');
          out.push({ role, name, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), state });
        }
        return out;
      }, { filterText: filter || '', all: !!f.all });
    },
    async shot([name], f) {
      const file = join(OUT, `${String(step).padStart(3, '0')}-${(name || 'shot').replace(/[^\w.-]+/g, '_')}.png`);
      await page.screenshot({ path: file, fullPage: !!f.full });
      return file;
    },
  };

  const server = http.createServer(async (req, res) => {
    if (req.method === 'GET') { res.end('ok'); return; }
    let body = '';
    for await (const chunk of req) body += chunk;
    const { cmd, args = [], flags: f = {} } = JSON.parse(body || '{}');
    if (cmd === 'quit') {
      res.end(JSON.stringify({ ok: true, cmd }));
      await browser.close().catch(() => {});
      process.exit(0);
    }
    step += 1;
    const started = Date.now();
    const result = { ok: true, step, cmd: [cmd, ...args].join(' ') };
    try {
      const fn = commands[cmd];
      if (!fn) throw new Error(`unknown command "${cmd}"`);
      const value = await fn(args, f);
      if (cmd === 'controls') result.controls = value;
      else if (cmd === 'shot') result.screenshot = value;
      else if (value !== undefined) result.value = value;
    } catch (error) {
      result.ok = false;
      result.error = String(error?.message || error).split('\n')[0];
    }
    result.ms = Date.now() - started;
    // Let the UI settle so the screenshot shows the result of the step.
    await page.waitForTimeout(f.settle != null ? Number(f.settle) : 350).catch(() => {});
    if (!result.screenshot && !f['no-shot'] && cmd !== 'controls' && cmd !== 'eval') {
      result.screenshot = await commands.shot([cmd + (args[0] ? '-' + args[0] : '')], f).catch(() => undefined);
    }
    result.state = await editorState();
    result.banners = await banners();
    result.toasts = pending.toasts.splice(0);
    result.consoleErrors = pending.consoleErrors.splice(0).filter(e => e.type === 'error' || /error|fail/i.test(e.text));
    result.pageErrors = pending.pageErrors.splice(0);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(result));
  });
  server.listen(ctl, '127.0.0.1');
}

// ---------------------------------------------------------------- main
const [command, ...rest] = positional;
const commandFlags = Object.fromEntries(Object.entries(flags).filter(([k]) => !['port', 'out', 'json', 'ctl'].includes(k)));
if (positional[0] === '__daemon') delete commandFlags.debug;
if (!command || command === 'help' || flags.help) {
  console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]);
} else if (command === '__daemon') {
  await daemon();
} else if (command === 'start') {
  await clientStart();
} else if (command === 'stop') {
  await clientStop();
} else if (command === 'run') {
  const lines = readFileSync(rest[0], 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  for (const line of lines) {
    const parts = splitLine(line);
    const { positional: p, flags: f } = parseArgs(parts);
    const result = await clientCommand(p[0], p.slice(1), f);
    if (!result.ok) process.exit(1);
  }
} else {
  const result = await clientCommand(command, rest, commandFlags);
  if (!result.ok) process.exitCode = 1;
}
