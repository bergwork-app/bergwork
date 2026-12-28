// Commit des Builds für „Fehlerbericht erstellen“ (report.ts): als Vite-Konstante `__BERGWORK_COMMIT__` in allen drei
// Apps (define in ihren vite.config). Release-Builds setzen BERGWORK_COMMIT; sonst `git rev-parse`, ohne git leer.
import { execFileSync } from 'node:child_process';

export function buildCommit(cwd = process.cwd()) {
  if (process.env.BERGWORK_COMMIT) return process.env.BERGWORK_COMMIT.slice(0, 12);
  try {
    const sha = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return dirty ? `${sha}+` : sha;
  } catch {
    return '';
  }
}

/** `define` für vite.config: `{ define: commitDefine() }` */
export const commitDefine = (cwd) => ({ __BERGWORK_COMMIT__: JSON.stringify(buildCommit(cwd)) });
