// Simulierte Platte mit Datei-Index für den großen Prüfmandanten (`?seed=gross`): ~200 000 Dateien in den
// Projektordnern, eigener Thread wie der Rust-Index der Desktop-App (src-tauri/src/index.rs). Spricht dieselben
// Aufrufe wie `FilesApi`/`FileIndexApi` (Antworten per postMessage), Inhalte sind leer.

import type { DiskOp, IndexItem, IndexListOpts, OpResult, ScanEntry, SearchScope } from "../platform/types";
import { fold } from "../domain/fold";

type Req = { id: number; op: string; args: unknown[] };

// ---------------------------------------------------------------- Knoten (Spalten statt Objekte)

const names: string[] = [];
const lower: string[] = [];
const parent: number[] = [];
const isDir: boolean[] = [];
const size: number[] = [];
const mtime: number[] = [];
const alive: boolean[] = [];
const children = new Map<number, number[]>();
const sorted = new Set<number>();
/** voller Pfad → Knoten */
const byPath = new Map<string, number>();
/** Wurzel-ID → Knoten des Wurzelordners */
const roots = new Map<string, number>();
let generation = 1;
let generated = false;

const collator = new Intl.Collator("de", { numeric: true, sensitivity: "base" });

function add(par: number, name: string, dir: boolean, bytes = 0, ms = Date.now()): number {
  const id = names.length;
  names.push(name);
  lower.push(name.toLowerCase());
  parent.push(par);
  isDir.push(dir);
  size.push(bytes);
  mtime.push(ms);
  alive.push(true);
  if (dir) children.set(id, []);
  if (par >= 0) {
    children.get(par)!.push(id);
    sorted.delete(par);
  }
  byPath.set(pathOf(id), id);
  return id;
}

function pathOf(id: number): string {
  const segs: string[] = [];
  for (let n = id; n >= 0; n = parent[n]!) segs.push(names[n]!);
  return segs.reverse().join("/") || "/";
}

function kids(id: number): number[] {
  const list = children.get(id) ?? [];
  if (!sorted.has(id)) {
    list.sort((a, b) => collator.compare(names[a]!, names[b]!));
    sorted.add(id);
  }
  return list;
}

function mkdirp(path: string): number {
  const hit = byPath.get(path);
  if (hit !== undefined) return hit;
  const cut = path.lastIndexOf("/");
  const par = cut <= 0 ? root0() : mkdirp(path.slice(0, cut));
  return add(par, path.slice(cut + 1), true);
}

/** Knoten „/“ (Platte) */
function root0(): number {
  const hit = byPath.get("/");
  if (hit !== undefined) return hit;
  const id = names.length;
  names.push("");
  lower.push("");
  parent.push(-1);
  isDir.push(true);
  size.push(0);
  mtime.push(Date.now());
  alive.push(true);
  children.set(id, []);
  byPath.set("/", id);
  return id;
}

function remove(id: number) {
  alive[id] = false;
  byPath.delete(pathOf(id));
  const par = parent[id]!;
  const list = children.get(par);
  if (list) list.splice(list.indexOf(id), 1);
  for (const c of [...(children.get(id) ?? [])]) remove(c);
}

function relOf(rootNode: number, id: number): string {
  const segs: string[] = [];
  for (let n = id; n !== rootNode && n >= 0; n = parent[n]!) segs.push(names[n]!);
  return segs.reverse().join("/");
}

function nodeAt(rootId: string, rel: string): number | undefined {
  const r = roots.get(rootId);
  if (r === undefined) return undefined;
  return rel ? byPath.get(`${pathOf(r)}/${rel}`) : r;
}

function item(rootId: string, rootNode: number, id: number): IndexItem {
  const out: IndexItem = { rootId, rel: relOf(rootNode, id), name: names[id]!, kind: isDir[id] ? "folder" : "file", size: size[id]!, mtimeMs: mtime[id]! };
  if (isDir[id]) out.count = children.get(id)!.length;
  return out;
}

// ---------------------------------------------------------------- Erzeugen (deterministisch)

const WORDS = ["Grundriss", "Lageplan", "Absteckung", "Bestand", "Höhenplan", "Schnitt", "Ansicht", "Protokoll", "Messung", "Foto", "Punktliste", "Riss", "Kanal", "Angebot", "Rechnung", "Bericht"];
const KINDS = ["Plan", "Entwurf", "Stand", "Export", "Kopie", "Version"];
const EXT: [string, number][] = [["pdf", 900_000], ["dwg", 2_500_000], ["jpg", 3_000_000], ["xlsx", 60_000], ["docx", 80_000], ["txt", 4_000], ["csv", 20_000], ["dxf", 1_200_000]];

function generate(list: { id: string; path: string; folders: string[] }[], total: number, bigRoot: string) {
  let a = 20261112;
  const rnd = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]!;
  const now = Date.now();
  const big = Math.min(30_000, Math.floor(total * 0.15));
  const per = Math.max(1, Math.floor((total - big) / Math.max(1, list.length)));
  let n = 0;
  const file = (dir: number) => {
    n += 1;
    const [ext, avg] = pick(EXT);
    add(dir, `${pick(WORDS)} ${pick(KINDS)} ${String(n).padStart(6, "0")}.${ext}`, false, Math.floor(avg * (0.2 + rnd() * 1.6)), now - Math.floor(rnd() * 3 * 365) * 86_400_000);
  };
  list.forEach((r, i) => {
    const rootNode = mkdirp(r.path);
    const dirs = [rootNode, ...r.folders.map((rel) => mkdirp(`${r.path}/${rel}`))];
    // Tagesordner (Messungen, Fotos) unter einigen Ordnern
    for (let k = 0, m = 2 + Math.floor(rnd() * 6); k < m; k += 1) {
      const d = new Date(now - Math.floor(rnd() * 1000) * 86_400_000).toISOString().slice(0, 10);
      dirs.push(mkdirp(`${pathOf(pick(dirs))}/${d} ${pick(WORDS)}`));
    }
    for (let k = 0; k < per; k += 1) file(pick(dirs));
    // ein sehr großer Ordner (Export einer Punktwolke) im Messprojekt
    if (r.id === bigRoot || (i === list.length - 1 && !list.some((x) => x.id === bigRoot))) {
      const dir = mkdirp(`${r.path}/Punktwolke Export`);
      for (let k = 0; k < big; k += 1) file(dir);
    }
  });
  for (const id of children.keys()) kids(id);
}

// ---------------------------------------------------------------- Suche (Namen)

// dieselbe Suchform wie die App (domain/fold.ts)
const folded: string[] = [];

function search(query: string, scope: SearchScope | undefined, limit: number) {
  const started = performance.now();
  for (let i = folded.length; i < lower.length; i += 1) folded.push(fold(lower[i]!));
  const terms = fold(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return { total: 0, items: [], micros: 0 };
  const rootIds = scope?.rootId ? [scope.rootId] : scope?.roots?.length ? scope.roots : [...roots.keys()];
  const hits: [string, number, number][] = [];
  const subseq = (name: string, term: string) => {
    let i = 0;
    for (const ch of name) if (ch === term[i]) i += 1;
    return i === term.length;
  };
  for (const pass of [0, 1]) {
    for (const rootId of rootIds) {
      const r = roots.get(rootId);
      if (r === undefined) continue;
      const start = scope?.rootId && scope.rel ? nodeAt(rootId, scope.rel) : r;
      if (start === undefined) continue;
      const stack = [...kids(start)];
      while (stack.length) {
        const id = stack.pop()!;
        if (!alive[id]) continue;
        if (isDir[id]) stack.push(...children.get(id)!);
        if (scope?.kind && (scope.kind === "folder") !== isDir[id]) continue;
        const name = folded[id]!;
        const ok = pass === 0 ? terms.every((t) => name.includes(t)) : terms.every((t) => subseq(name, t));
        if (ok) hits.push([rootId, r, id]);
      }
    }
    if (hits.length) break;
  }
  hits.sort((x, y) => collator.compare(names[x[2]]!, names[y[2]]!));
  return { total: hits.length, items: hits.slice(0, limit).map(([rootId, r, id]) => item(rootId, r, id)), micros: Math.round((performance.now() - started) * 1000) };
}

function list(rootId: string, rel: string, opts: IndexListOpts) {
  const r = roots.get(rootId);
  const dir = r === undefined ? undefined : nodeAt(rootId, rel);
  if (r === undefined || dir === undefined || !isDir[dir]) return null;
  let ids = kids(dir);
  const sort = opts.sort ?? "name";
  if (sort !== "name" || opts.desc) {
    const key = sort === "size" ? (i: number) => size[i]! : sort === "modified" ? (i: number) => mtime[i]! : null;
    ids = [...ids];
    if (key) ids.sort((x, y) => key(x) - key(y));
    else if (sort === "type") ids.sort((x, y) => collator.compare(names[x]!.split(".").pop()!, names[y]!.split(".").pop()!));
    if (opts.desc) ids.reverse();
  }
  // wie Rust `index.list_ordered`: Ordner zuerst, außer gemischt oder nach Datum gruppiert (neueste Gruppe zuerst)
  const bounds = opts.groups ?? [];
  const bucket = (i: number) => {
    const at = bounds.findIndex((b) => mtime[i]! >= b);
    return at < 0 ? bounds.length : at;
  };
  let groups: number[] | undefined;
  if (bounds.length) {
    ids = [...ids].sort((x, y) => bucket(x) - bucket(y));
    const counts = bounds.map(() => 0).concat(0);
    for (const i of ids) counts[bucket(i)] = (counts[bucket(i)] ?? 0) + 1;
    groups = counts;
  } else if (!opts.mixed) ids = [...ids.filter((i) => isDir[i]), ...ids.filter((i) => !isDir[i])];
  const offset = opts.offset ?? 0;
  const limit = opts.limit ?? 200;
  return { total: ids.length, offset, generation, items: ids.slice(offset, offset + limit).map((id) => item(rootId, r, id)), groups };
}

// ---------------------------------------------------------------- Platte

function scan(path: string, rel: string | null, maxDepth?: number): ScanEntry[] | null {
  const r = byPath.get(path);
  if (r === undefined || !isDir[r]) return null;
  const start = rel ? byPath.get(`${path}/${rel}`) : r;
  if (start === undefined) return [];
  const out: ScanEntry[] = [];
  const walk = (dir: number, depth: number) => {
    for (const id of kids(dir)) {
      out.push({ rel: relOf(r, id), kind: isDir[id] ? "folder" : "file", size: size[id]!, mtimeMs: mtime[id]!, birthtimeMs: mtime[id]! });
      if (isDir[id] && (maxDepth === undefined || depth < maxDepth)) walk(id, depth + 1);
    }
  };
  walk(start, 1);
  return out;
}

function copyTree(from: number, toParent: number, name: string) {
  const id = add(toParent, name, isDir[from]!, size[from], Date.now());
  for (const c of kids(from)) copyTree(c, id, names[c]!);
}

const trash = new Map<string, { node: number; path: string }>();

function apply(ops: DiskOp[]): OpResult[] {
  return ops.map((op): OpResult => {
    if (op.op === "mkdir") mkdirp(op.path);
    else if (op.op === "copy" || op.op === "move") {
      const from = byPath.get(op.from);
      if (from === undefined) return { ok: false, error: "fehlt" };
      if (byPath.has(op.to)) return { ok: false, error: "existiert" };
      const cut = op.to.lastIndexOf("/");
      copyTree(from, mkdirp(op.to.slice(0, cut)), op.to.slice(cut + 1));
      if (op.op === "move") remove(from);
    } else if (op.op === "trash") {
      const node = byPath.get(op.path);
      if (node !== undefined) {
        trash.set(op.id, { node, path: op.path });
        remove(node);
      }
    } else if (op.op === "restore") {
      const t = trash.get(op.id);
      if (t) {
        const cut = op.to.lastIndexOf("/");
        copyTree(t.node, mkdirp(op.to.slice(0, cut)), op.to.slice(cut + 1));
        trash.delete(op.id);
      }
    } else if (op.op === "purge") trash.delete(op.id);
    return { ok: true };
  });
}

function changedRoots(): string[] {
  generation += 1;
  return [...roots.keys()];
}

// ---------------------------------------------------------------- Nachrichten

const handlers: Record<string, (...args: never[]) => unknown> = {
  setRoots(list: { id: string; path: string; folders: string[] }[], total: number, bigRoot: string) {
    if (!generated) {
      generated = true;
      generate(list, total, bigRoot);
    }
    for (const r of list) roots.set(r.id, mkdirp(r.path));
    return null;
  },
  scan,
  apply(ops: DiskOp[]) {
    const out = apply(ops);
    return { result: out, changed: changedRoots() };
  },
  write(path: string, bytes: number) {
    const cut = path.lastIndexOf("/");
    const old = byPath.get(path);
    if (old !== undefined) remove(old);
    add(mkdirp(path.slice(0, cut)), path.slice(cut + 1), false, bytes, Date.now());
    changedRoots();
    return { size: bytes, mtimeMs: Date.now() };
  },
  mkdirp(path: string) {
    mkdirp(path);
    return null;
  },
  list,
  search,
  stat(rootId: string, rel: string) {
    const r = roots.get(rootId);
    const id = nodeAt(rootId, rel);
    return r === undefined || id === undefined ? null : item(rootId, r, id);
  },
  stats(rootId: string, rels: string[]) {
    const r = roots.get(rootId);
    return rels.map((rel) => {
      const id = nodeAt(rootId, rel);
      return r === undefined || id === undefined ? null : item(rootId, r, id);
    });
  },
  status() {
    return [...roots].map(([rootId, r]) => ({ rootId, path: pathOf(r), ready: true, building: false, files: 0, folders: 0, generation }));
  },
};

self.onmessage = (e: MessageEvent<Req>) => {
  const { id, op, args } = e.data;
  try {
    const value = (handlers[op] as (...a: unknown[]) => unknown)(...args);
    (self as unknown as Worker).postMessage({ id, value });
  } catch (error) {
    (self as unknown as Worker).postMessage({ id, error: String(error) });
  }
};
