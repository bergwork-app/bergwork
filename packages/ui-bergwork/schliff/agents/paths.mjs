// Path helpers without node:path for the agent CLIs and the apps' MCP pages (POSIX and Windows paths).
const sepOf = (p) => (/^[A-Za-z]:\\|^\\\\/.test(p) || (p.includes('\\') && !p.includes('/')) ? '\\' : '/');
const trimEnd = (p) => p.replace(/[\\/]+$/, '') || p;

export const basename = (p) => trimEnd(p).split(/[\\/]/).pop() ?? '';
export function dirname(p) {
  const t = trimEnd(p);
  const at = Math.max(t.lastIndexOf('/'), t.lastIndexOf('\\'));
  if (at < 0) return '.';
  if (at === 0) return t[0];
  if (/^[A-Za-z]:$/.test(t.slice(0, at))) return t.slice(0, at + 1);
  return t.slice(0, at);
}
export const extname = (p) => { const b = basename(p); const dot = b.lastIndexOf('.'); return dot > 0 ? b.slice(dot) : ''; };
export const join = (dir, name) => `${trimEnd(dir)}${sepOf(dir)}${name}`;
export const endsWithSep = (p) => p.endsWith('/') || p.endsWith('\\');
