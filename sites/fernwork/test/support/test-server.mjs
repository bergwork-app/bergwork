// The web server of a Playwright run (playwright.config.ts, playwright.smoke.config.ts): always its own, never one that
// already listens. A server left running by another worktree answers on the same port and the run then tests that code
// without a word (2026-12-22). Two guards:
//   - a free port per run; PW_PORT still chooses one, and a port that is taken ends the run with an error
//   - an id made up for this run: Playwright waits for /__server/<id>, which only the serve.py started with it answers
// PW_BASE_URL names a server the caller runs (the live site, scripts that compare two builds): then none is started.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const PYTHON = process.platform === 'win32' ? 'python' : 'python3';

// Synchronous, because the config needs the port while it loads; Python is there anyway, it runs serve.py.
const freePort = () => execFileSync(PYTHON, ['-c',
  'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])'], { encoding: 'utf8' }).trim();

/** `baseURL` and `webServer` for the config. `env` defaults to this process: the workers load the config again and must find the same port. */
export function testServer(env = process.env) {
  if (env.PW_BASE_URL) return { baseURL: env.PW_BASE_URL, webServer: undefined };
  env.PW_PORT ||= freePort();
  const baseURL = `http://127.0.0.1:${env.PW_PORT}`;
  const id = randomUUID();
  return {
    baseURL,
    webServer: {
      command: `${PYTHON} serve.py ${env.PW_PORT}`,
      url: `${baseURL}/__server/${id}`,
      env: { PORT: env.PW_PORT, FW_SERVER_ID: id },
      reuseExistingServer: false,
      stdout: 'ignore',
      stderr: 'pipe',
      timeout: 30_000,
    },
  };
}
