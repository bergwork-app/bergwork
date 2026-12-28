// Abgleich zwischen Zustand und echtem Dateisystem (Desktop). Reine Funktionen, damit sie ohne Electron testbar sind:
//  - `planOps(prev, next)`: Was hat sich im Zustand geändert → welche Plattenoperationen (anlegen, umbenennen,
//    verschieben, kopieren, Papierkorb, wiederherstellen, Inhalt schreiben), in ausführbarer Reihenfolge.
//  - `mergeScan(draft, …)`: Was liegt auf der Platte → Zustand angleichen (Dreiwegeabgleich über `known`:
//    fehlt ein bekannter Knoten auf der Platte, wurde er außerhalb gelöscht; fehlt ein unbekannter, ist er neu in der App).
// Inhalte lokaler Dateien stehen nie im Zustand, sondern als Schlüssel `local:<Knoten-ID>@<Größe>-<mtime>`
// (siehe domain/blobs: die Desktop-Plattform liest sie bei Bedarf, Nur-online-Dateien nur auf ausdrücklichen Wunsch).
// Der Zustand spiegelt nur die Ordner, die die Oberfläche gerade braucht (`depth`); alles andere kennt der Datei-Index.

import type { Device, FileContent, FileNode, FileRoot, ID, MissingFile, State, StorageLocation } from "../domain/types";
import { mimeFor } from "../domain/files";
import { uid } from "../domain/id";
import type { ScanEntry } from "./types";
import { isDraft } from "immer";
import { rawItems } from "../domain/draft";
import { localPathIn, normScopeUrl } from "../domain/sync-scope";
import { onlineGestellt } from "./ablage-geraet";

// ---------------------------------------------------------------- Schlüssel

export const TEXT_LIMIT = 64 * 1024;

/** Ergebnis einer abgebrochenen Plattenoperation (Rust `fsops::CANCELLED`): kein Fehler, nichts Halbes liegt herum */
export const isCancelError = (error: string | undefined) => !!error && error.includes("bergwork:cancelled");

export const localKey = (id: ID, size: number, mtimeMs: number) => `local:${id}@${size}-${Math.round(mtimeMs)}`;

/** `local:<id>@…` → Knoten-ID */
export function parseLocalKey(key: string): ID | null {
  if (!key.startsWith("local:")) return null;
  const rest = key.slice(6);
  const at = rest.lastIndexOf("@");
  return at < 0 ? rest : rest.slice(0, at);
}

const contentSig = (c: FileContent | undefined) => (c ? JSON.stringify(c) : "");

/** Liegt der Inhalt bereits als diese Datei auf der Platte? */
const isOwnLocal = (node: FileNode) => node.content?.type === "blob" && parseLocalKey(node.content.key) === node.id;

// ---------------------------------------------------------------- Wurzeln → lokale Ordner

export const sepOf = (device: Pick<Device, "platform"> | undefined): "\\" | "/" => (device?.platform === "windows" ? "\\" : "/");

export function joinPath(base: string, segments: string[], sep: string): string {
  const trimmed = base.replace(/[\\/]+$/, "");
  // Wurzel „/“ allein: kein doppelter Trenner. Sonst nichts ersetzen: ein UNC-Pfad beginnt mit zwei „\“ (bis 0.1.16
  // blieb davon einer übrig – Öffnen, Abgleich und „Pfad kopieren“ auf Netzlaufwerken zeigten ins Leere)
  return trimmed ? [trimmed, ...segments].join(sep) : sep + segments.join(sep);
}

/**
 * Lokaler Ordner einer Wurzel auf diesem Gerät: einmal gewählt (`localPaths`) oder aus einer synchronisierten
 * Bibliothek abgeleitet (längste passende Bibliotheks-Adresse, Groß-/Kleinschreibung und %-Kodierung egal).
 */
export function rootLocalPath(root: FileRoot, device: Device | undefined): string | null {
  if (!device) return null;
  const chosen = root.localPaths?.[device.id];
  if (chosen) return chosen;
  if (!root.storage) return null;
  // Unternehmensablage = Bibliothek; ist auf diesem Gerät nur die Hauptablage bzw. ein Unterordner synchronisiert,
  // gilt deren Ordner (domain/company-storage.ts, Rückgriff je PC)
  return storageLocalPath(root.storage, device) ?? (root.storageFallback ? storageLocalPath(root.storageFallback, device) : null);
}

/**
 * Lokaler Ordner eines Orts in Microsoft 365 auf diesem Gerät: über den Sync-Eintrag, der ihn am engsten enthält – die
 * ganze Bibliothek, ein synchronisierter Unterordner oder eine Verknüpfung in „Eigene Dateien“. Welchen Ordner der
 * Bibliothek ein Eintrag abbildet (`scope`), bestimmt jedes Gerät selbst (domain/sync-scope.ts); bis 0.1.20 galt jeder
 * Eintrag als ganze Bibliothek – Projektordner darunter zeigten bei einem Unterordner-Sync ins Leere (Rückmeldung 24.11.2026).
 */
export function storageLocalPath(storage: StorageLocation, device: Device): string | null {
  // Netzlaufwerk/lokaler Ordner als Hauptablage: der Pfad steht im Speicherort selbst (Basis + Unterpfad, wie
  // domain/storage-pick.ts localPathOfStorage). Bis 0.1.14 fehlte das – Projektordner blieben „leer“, neue Projekte
  // bekamen keinen Ordner (Windows-Kurzcheck 0.1.15).
  if (storage.kind === "network") {
    const base = storage.url.replace(/[\\/]+$/, "");
    return base ? [base, ...storage.path.split("/").filter(Boolean)].join(base.includes("\\") ? "\\" : "/") : null;
  }
  return localPathIn(device.syncs, storage, sepOf(device));
}

// ---------------------------------------------------------------- Bäume

interface Index {
  byId: Map<ID, FileNode>;
  kids: Map<ID, FileNode[]>;
}

function indexOf(s: Pick<State, "files">): Index {
  const byId = new Map<ID, FileNode>();
  const kids = new Map<ID, FileNode[]>();
  for (const f of s.files) {
    byId.set(f.id, f);
    if (f.parentId) {
      const list = kids.get(f.parentId);
      if (list) list.push(f);
      else kids.set(f.parentId, [f]);
    }
  }
  return { byId, kids };
}

/** Nicht gelöschte Knoten in Wurzeln mit lokalem Ordner (ID → Tiefe) */
function liveIn(s: Pick<State, "files">, ix: Index, roots: Map<ID, string>): Map<ID, number> {
  const out = new Map<ID, number>();
  const depth = (f: FileNode): number => {
    if (out.has(f.id)) return out.get(f.id)!;
    if (f.trashedAt || !roots.has(f.rootId)) return -1;
    if (!f.parentId) return 0;
    const parent = ix.byId.get(f.parentId);
    if (!parent || parent.rootId !== f.rootId) return -1;
    const d = depth(parent);
    return d < 0 ? -1 : d + 1;
  };
  for (const f of s.files) {
    const d = depth(f);
    if (d >= 0) out.set(f.id, d);
  }
  return out;
}

function descendants(ix: Index, id: ID): FileNode[] {
  const out: FileNode[] = [];
  const stack = [id];
  while (stack.length) for (const k of ix.kids.get(stack.pop()!) ?? []) {
    out.push(k);
    stack.push(k.id);
  }
  return out;
}

/** Relativer Pfad (Segmente) eines lebenden Knotens */
export function relSegments(s: State, node: FileNode): string[] {
  const byId = new Map(s.files.map((f) => [f.id, f] as const));
  const out = [node.name];
  let cur = node.parentId ? byId.get(node.parentId) : undefined;
  const seen = new Set<ID>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    out.unshift(cur.name);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return out;
}

// ---------------------------------------------------------------- Zustand → Platte

export type PlannedOp =
  | { op: "mkdir"; id: ID; path: string }
  /** Datei neu schreiben; Inhalt liefert die Laufzeit aus `node.content` (Text, IndexedDB, generiert) */
  | { op: "create"; id: ID; path: string; node: FileNode }
  | { op: "write"; id: ID; path: string; node: FileNode }
  | { op: "copy"; id: ID; from: string; to: string }
  | { op: "move"; id: ID; from: string; to: string }
  | { op: "trash"; id: ID; path: string; members: ID[] }
  | { op: "restore"; id: ID; to: string }
  | { op: "purge"; id: ID };

export interface PlanContext {
  /** Wurzel-ID → lokaler Ordner (gilt für vorher und nachher) */
  roots: Map<ID, string>;
  sep: string;
  /** Von der App in den Papierkorb des Systems gelegt: ID → mitgelöschte Knoten */
  trashed: Map<ID, ID[]>;
  /** Woher die Änderung kommt; bei Rückgängig/Wiederholen werden fremde (von der Platte gelesene) Knoten nie gelöscht */
  source: "mutate" | "undo" | "redo";
  /** In dieser Sitzung von der App angelegte Knoten */
  appCreated?: Set<ID>;
  /**
   * Ordner von Ablagen (auch neue, noch nicht stabile Wurzeln): nie in den Papierkorb, auch nichts, das eine enthält
   * („Als Projekt“ machte den Ordner zur Wurzel und legte ihn in den Papierkorb, 23.11.2026)
   */
  protect?: Iterable<string>;
}

/** Liegt `root` in `path` oder ist es derselbe Ordner? (Windows ohne Groß-/Kleinschreibung) */
export function containsRoot(path: string, root: string, sep: string): boolean {
  const norm = (x: string) => {
    const t = x.replace(/[\\/]+$/, "");
    return sep === "\\" ? t.toLowerCase().replace(/\//g, "\\") : t;
  };
  const a = norm(path);
  const b = norm(root);
  return !!a && (a === b || b.startsWith(a + sep));
}

export interface Plan {
  ops: PlannedOp[];
  /** Knoten, deren Inhaltsschlüssel nach dem Ausführen auf `local:<eigene ID>` gesetzt wird */
  adopt: ID[];
  /** Nicht umsetzbar (Inhalt fehlt) – beim nächsten Einlesen bereinigt */
  skipped: ID[];
}

/**
 * Umbenennen im Ring (Mehrfach-Umbenennen: A bekommt Bs alten Namen, B einen anderen): ein Ziel, das noch Quelle
 * einer späteren Verschiebung ist, wäre belegt – die Platte überschreibt nie, das Umbenennen bliebe halb. Solche
 * Verschiebungen gehen erst unter einen versteckten Zwischennamen (vom Abgleich ausgeblendet) und am Ende ans Ziel.
 */
export function untangleMoves(ops: PlannedOp[]): PlannedOp[] {
  const key = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();
  const pendingFrom = new Map<string, number>();
  ops.forEach((o, i) => o.op === "move" && pendingFrom.set(key(o.from), i));
  const out: PlannedOp[] = [];
  const finals: PlannedOp[] = [];
  ops.forEach((o, i) => {
    const later = o.op === "move" ? pendingFrom.get(key(o.to)) : undefined;
    if (o.op === "move" && later !== undefined && later > i) {
      const cut = Math.max(o.to.lastIndexOf("/"), o.to.lastIndexOf("\\"));
      const temp = `${o.to.slice(0, cut + 1)}.${o.id}.bergwork-part`;
      out.push({ ...o, to: temp });
      finals.push({ ...o, from: temp });
    } else out.push(o);
  });
  return finals.length ? [...out, ...finals] : ops;
}

export function planOps(prev: State, next: State, ctx: PlanContext): Plan {
  const pix = indexOf(prev);
  const nix = indexOf(next);
  const P = liveIn(prev, pix, ctx.roots);
  const N = liveIn(next, nix, ctx.roots);
  const ops: PlannedOp[] = [];
  const adopt: ID[] = [];
  const skipped: ID[] = [];
  const protect = [...(ctx.protect ?? [])];

  // Arbeitsmodell: wo liegt was gerade auf der Platte (wird mit jeder Operation fortgeschrieben)
  const model = new Map<ID, { rootId: ID; parentId: ID | null; name: string }>();
  for (const f of prev.files) model.set(f.id, { rootId: f.rootId, parentId: f.parentId, name: f.name });
  const pathOf = (id: ID): string | null => {
    const segs: string[] = [];
    let cur = model.get(id);
    let rootId = cur?.rootId;
    const seen = new Set<ID>();
    let curId: ID | null = id;
    while (cur && curId && !seen.has(curId)) {
      seen.add(curId);
      segs.unshift(cur.name);
      rootId = cur.rootId;
      curId = cur.parentId;
      cur = curId ? model.get(curId) : undefined;
    }
    const base = rootId ? ctx.roots.get(rootId) : undefined;
    return base ? joinPath(base, segs, ctx.sep) : null;
  };
  const fields = (f: FileNode) => ({ rootId: f.rootId, parentId: f.parentId, name: f.name });

  // 1) Weggefallene Knoten: oberste zuerst; Ordner, aus denen noch etwas herausbewegt wird, erst am Ende
  const dead = new Set([...P.keys()].filter((id) => !N.has(id)));
  const top = [...dead].filter((id) => {
    const parent = pix.byId.get(id)!.parentId;
    return !parent || !dead.has(parent);
  });
  const movesOut = (id: ID) => descendants(pix, id).some((d) => N.has(d.id));
  /** zuerst in Microsoft 365 und (noch) nicht auf der Platte (#308): weder anlegen noch löschen */
  const cloudOnly = (f: FileNode | undefined) => !!f?.cloudFirst && !f.cloudFailed;
  const remove = (id: ID) => {
    if (cloudOnly(pix.byId.get(id))) return;
    const present = nix.byId.has(id);
    // lebt in einer Ablage weiter, die dieses Gerät nicht auf der Platte führt (online): nie löschen – das Ziel hat die Bytes
    // nicht. Regelfall ist die Sperre davor (platform/ablage-wechsel.ts); das Einlesen zeigt die Datei wieder am alten Ort
    const danach = nix.byId.get(id);
    if (danach && !danach.trashedAt && !ctx.roots.has(danach.rootId)) {
      skipped.push(id);
      return;
    }
    if (!present && ctx.source !== "mutate" && !ctx.appCreated?.has(id)) {
      skipped.push(id);
      return;
    }
    const path = pathOf(id);
    if (!path) return;
    // eine Ablage (oder ein Ordner, der eine enthält) verschwindet nur aus der Liste, nie von der Platte
    if ([...ctx.roots.values(), ...protect].some((r) => containsRoot(path, r, ctx.sep))) return;
    const members = descendants(pix, id).filter((d) => P.has(d.id) && !N.has(d.id)).map((d) => d.id);
    ops.push({ op: "trash", id, path, members });
  };
  for (const id of top.filter((x) => !movesOut(x))) remove(id);

  // 2) Neue und verschobene Knoten, Eltern vor Kindern
  const restored = new Set<ID>();
  const order = [...N.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
  // Ordner, die zuerst in Microsoft 365 entstehen (Eingangsordner eines eingefügten Bilds, #308), legt die Platte erst
  // an, wenn hier etwas hinein muss (gezogener Ordner, gescheiterter Upload) – OneDrive gleicht denselben Pfad ab
  const made = new Set<ID>();
  const ensureDirs = (parentId: ID | null) => {
    const chain: ID[] = [];
    for (let cur = parentId; cur; cur = nix.byId.get(cur)?.parentId ?? null) {
      const f = nix.byId.get(cur);
      if (cloudOnly(f) && f!.kind === "folder" && !made.has(cur)) chain.unshift(cur);
    }
    for (const dir of chain) {
      const path = pathOf(dir);
      if (!path) continue;
      made.add(dir);
      ops.push({ op: "mkdir", id: dir, path });
    }
  };
  for (const id of order) {
    const n = nix.byId.get(id)!;
    // Upload in Microsoft 365 endgültig gescheitert (#308): die Datei kommt jetzt doch auf die Platte (Eingangsordner)
    if (P.has(id) && n.kind === "file" && n.cloudFailed && cloudOnly(pix.byId.get(id))) {
      model.set(id, fields(n));
      const to = pathOf(id);
      if (!to) continue;
      ensureDirs(n.parentId);
      const materialized = materialize(n, to, id);
      if (materialized) ops.push(materialized);
      continue;
    }
    if (P.has(id)) {
      const m = model.get(id)!;
      if (m.rootId === n.rootId && m.parentId === n.parentId && m.name === n.name) continue;
      // zuerst in Microsoft 365, noch nicht über OneDrive gebracht: umbenannt bzw. verschoben wird online (graph/ops.ts,
      // `file.patch`), OneDrive bringt es unter dem neuen Namen – auf der Platte gibt es nichts zu verschieben (#370)
      if (cloudOnly(pix.byId.get(id)) && cloudOnly(n) && m.rootId === n.rootId) {
        model.set(id, fields(n));
        continue;
      }
      const from = pathOf(id);
      model.set(id, fields(n));
      const to = pathOf(id);
      if (from && to && from !== to) ops.push({ op: "move", id, from, to });
      continue;
    }
    model.set(id, fields(n));
    if (restored.has(id)) continue;
    const to = pathOf(id);
    if (!to) continue;
    // zuerst in Microsoft 365 (#308): die Platte bekommt es vom OneDrive-Client, nie doppelt von hier
    if (cloudOnly(n)) continue;
    ensureDirs(n.parentId);
    const members = ctx.trashed.get(id);
    if (members) {
      ops.push({ op: "restore", id, to });
      for (const m of members) restored.add(m);
      continue;
    }
    if (n.kind === "folder") {
      ops.push({ op: "mkdir", id, path: to });
      continue;
    }
    const materialized = materialize(n, to, id);
    if (materialized) ops.push(materialized);
  }

  function materialize(n: FileNode, to: string, id: ID, overwrite = false): PlannedOp | null {
    const c = n.content;
    // Mailanhang, dessen Inhalt noch aus Outlook kommt (graph/sync `fillAttachments`): nicht leer schreiben – die Datei
    // entsteht, sobald der Inhalt da ist (Schritt 3 unten)
    if (!c && n.sourceMailId) return null;
    const key = c?.type === "blob" ? c.key : "";
    const source = parseLocalKey(key);
    if (source) {
      if (source === id) {
        if (overwrite) return null;
        skipped.push(id);
        return null;
      }
      const from = model.has(source) && (P.has(source) || N.has(source)) ? pathOf(source) : null;
      if (!from) {
        skipped.push(id);
        return null;
      }
      adopt.push(id);
      return { op: "copy", id, from, to };
    }
    adopt.push(id);
    return overwrite ? { op: "write", id, path: to, node: n } : { op: "create", id, path: to, node: n };
  }

  // 3) Geänderte Inhalte (Text gespeichert, neue Version hochgeladen, Version wiederhergestellt)
  for (const id of order) {
    if (!P.has(id)) continue;
    const n = nix.byId.get(id)!;
    const p = pix.byId.get(id)!;
    if (n.kind !== "file" || contentSig(n.content) === contentSig(p.content) || isOwnLocal(n)) continue;
    const to = pathOf(id);
    if (!to) continue;
    const op = materialize(n, to, id, true);
    if (op) ops.push(op.op === "copy" ? op : { ...op, op: "write" } as PlannedOp);
  }

  // 4) Aufgeschobene Ordner (nachdem ihr Inhalt herausbewegt wurde)
  for (const id of top.filter((x) => movesOut(x))) remove(id);

  // 5) Endgültig gelöscht (aus dem Papierkorb der App entfernt)
  for (const id of ctx.trashed.keys()) if (pix.byId.has(id) && !nix.byId.has(id) && !P.has(id)) ops.push({ op: "purge", id });

  return { ops: untangleMoves(ops), adopt, skipped };
}

/** Zustand ohne die genannten Knoten (und ihre Nachfahren) – Grundlage, um sie auf die Platte zu schreiben */
export function without(s: State, ids: ID[]): State {
  const ix = indexOf(s);
  const drop = new Set<ID>();
  for (const id of ids) {
    drop.add(id);
    for (const d of descendants(ix, id)) drop.add(d.id);
  }
  return { ...s, files: s.files.filter((f) => !drop.has(f.id)) };
}

// ---------------------------------------------------------------- Platte → Zustand

export interface MergeOptions {
  /** Nur dieser Unterordner wurde eingelesen ("" = ganze Wurzel) */
  rel?: string;
  /** Eingelesene Tiefe unter `rel` (1 = nur direkte Einträge); tiefere Knoten im Zustand bleiben unberührt */
  depth?: number;
  /** Beim letzten Abgleich auf der Platte vorhandene Knoten */
  known: Set<ID>;
  /** Wer als Bearbeiter neuer Knoten eingetragen wird */
  by: ID;
  /** Knoten mit noch laufenden Plattenoperationen: werden zugeordnet, aber weder gelöscht noch neu angelegt */
  busy?: Set<ID>;
  /** Uhr (Tests); Standard jetzt */
  now?: number;
}

/** So lange behält ein fehlender Eintrag seine ID für die Rückkehr am selben Pfad (#333) */
export const MISSING_KEEP_MS = 24 * 60 * 60_000;
/** Höchstens so viele fehlende Einträge merken (älteste fallen zuerst weg) */
export const MISSING_MAX = 20_000;

export interface MergeResult {
  changed: boolean;
  /** Im Zustand neu, auf der Platte noch nicht vorhanden → anlegen */
  toCreate: ID[];
  /** Unterordner `rel` fehlt im Zustand – stattdessen die ganze Wurzel einlesen */
  needsFull?: boolean;
  /** Eingelesener Bereich: diese Knoten lagen vorher im Zustand … */
  scope: ID[];
  /** … und diese liegen jetzt nachweislich auf der Platte */
  present: ID[];
  /** auf der Platte verschwunden, mit ID gemerkt (`filesMissing`) */
  held?: number;
  /** wieder auf der Platte, frühere ID übernommen */
  restored?: number;
}

const lower = (x: string) => x.toLowerCase();
const iso = (ms: number) => new Date(ms || Date.now()).toISOString();

export function mergeScan(s: State, rootId: ID, entries: ScanEntry[], opts: MergeOptions): MergeResult {
  // Lesen an den Rohwerten (in `applyExternal` ein Immer-Entwurf: über alle Knoten zu laufen würde für jeden einen
  // Proxy anlegen); geschrieben wird nur über die tatsächlich geänderten Knoten des Entwurfs
  const files = rawItems(s.files);
  // nur die Knoten dieser Ablage indizieren (Eltern liegen immer in derselben Wurzel)
  const base = { files: [] as FileNode[] };
  const at = new Map<ID, number>();
  files.forEach((f, i) => {
    if (f.rootId !== rootId) return;
    at.set(f.id, i);
    base.files.push(f);
  });
  const touched = new Map<ID, FileNode>();
  const writable = (id: ID): FileNode => {
    let n = touched.get(id);
    if (!n) {
      const i = at.get(id)!;
      n = s.files[i]!;
      // im Entwurf, Liste aber schon ersetzt (vorheriger Abgleich im selben Schub): Eintrag ist mit früheren Ständen
      // geteilt – vor dem Schreiben kopieren
      if (isDraft(s) && !isDraft(s.files) && !isDraft(n)) s.files[i] = n = { ...n };
      touched.set(id, n);
    }
    return n;
  };
  const ix = indexOf(base);
  const rootMap = new Map([[rootId, "x"]]);
  const live = liveIn(base, ix, rootMap);
  const relOf = new Map<ID, string>();
  const rel = (id: ID): string => {
    if (relOf.has(id)) return relOf.get(id)!;
    const n = ix.byId.get(id)!;
    const r = n.parentId ? `${rel(n.parentId)}/${n.name}` : n.name;
    relOf.set(id, r);
    return r;
  };
  const prefix = opts.rel ? `${opts.rel}/` : "";
  let subtreeId: ID | null = null;
  if (opts.rel) {
    const hit = [...live.keys()].find((id) => ix.byId.get(id)!.kind === "folder" && (rel(id) === opts.rel || lower(rel(id)) === lower(opts.rel!)));
    if (!hit) return { changed: false, toCreate: [], needsFull: true, scope: [], present: [] };
    subtreeId = hit;
  }

  const diskExact = new Map(entries.map((e) => [e.rel, e] as const));
  const diskLower = new Map<string, ScanEntry>();
  for (const e of entries) if (!diskLower.has(lower(e.rel))) diskLower.set(lower(e.rel), e);
  const matched = new Set<string>();
  const nodeAt = new Map<string, ID>();
  const removeIds = new Set<ID>();
  const toCreate: ID[] = [];
  /** nicht auf der Platte und (noch) nicht anzulegen: Kinder werden mit dem Elternordner geschrieben */
  const pending = new Set<ID>();
  const present: ID[] = [];
  let changed = false;

  // Bekannte Knoten mit der Platte vergleichen (Eltern vor Kindern)
  const baseDepth = opts.rel ? opts.rel.split("/").length : 0;
  const within = (r: string) => opts.depth === undefined || r.split("/").length - baseDepth <= opts.depth;
  const inScope = [...live.entries()].filter(([id]) => id !== subtreeId && rel(id).startsWith(prefix) && within(rel(id))).sort((a, b) => a[1] - b[1]);
  for (const [id] of inScope) {
    const node = ix.byId.get(id)!;
    if (node.parentId && removeIds.has(node.parentId)) {
      removeIds.add(id);
      continue;
    }
    if (node.parentId && pending.has(node.parentId)) {
      pending.add(id);
      continue;
    }
    const r = rel(id);
    let entry = diskExact.get(r);
    if (!entry || matched.has(entry.rel)) {
      const alt = diskLower.get(lower(r));
      entry = alt && !matched.has(alt.rel) ? alt : undefined;
    }
    const busy = opts.busy?.has(id);
    if (entry && entry.kind === node.kind) {
      matched.add(entry.rel);
      nodeAt.set(entry.rel, id);
      present.push(id);
      if (!busy && differsFromDisk(node, entry)) {
        updateFromDisk(writable(id), entry);
        changed = true;
      }
      // auf der Platte (selbst angelegt oder von OneDrive gebracht): ab jetzt ein gewöhnlicher Ordner
      if (node.viaCloud) {
        delete writable(id).viaCloud;
        changed = true;
      }
      // `cloudFailed` bleibt bis zur Adresse aus Microsoft 365 (graph/exec-dateien.ts sieht dann nach, ob OneDrive hochlud)
      if (node.cloudFirst) {
        delete writable(id).cloudFirst;
        changed = true;
      }
      continue;
    }
    pending.add(id);
    if (busy) continue;
    // zuerst in Microsoft 365, OneDrive hat es noch nicht gebracht (#308): weder anlegen noch als gelöscht werten
    if (node.cloudFirst && !node.cloudFailed) continue;
    if (opts.known.has(id)) {
      removeIds.add(id);
      changed = true;
    } else toCreate.push(id);
  }
  // Gemerkte fehlende Einträge dieser Ablage (#333): abgelaufene fallen weg, die übrigen warten auf ihren Pfad
  const now = opts.now ?? Date.now();
  const before = s.filesMissing ? rawItems(s.filesMissing) : [];
  const mine = new Map<string, MissingFile>();
  let expired = false;
  for (const m of before) {
    if (m.node.rootId !== rootId) continue;
    if (now - Date.parse(m.since) > MISSING_KEEP_MS) {
      expired = true;
      continue;
    }
    // Graph-ID bekannt: gilt vor dem Pfad – derselbe Pfad mehrfach, dann der Eintrag mit ID
    const k = lower(m.rel);
    const had = mine.get(k);
    if (!had || (!had.node.graph?.id && m.node.graph?.id)) mine.set(k, m);
  }
  let held = 0;
  let restored = 0;
  const used = new Set<MissingFile>();
  const vanished: MissingFile[] = [];
  const all = new Set(removeIds);
  if (removeIds.size) {
    for (const id of removeIds) for (const d of descendants(ix, id)) all.add(d.id);
    const since = new Date(now).toISOString();
    for (const id of all) {
      const node = ix.byId.get(id);
      if (!node || node.trashedAt) continue;
      vanished.push({ node: { ...node }, rel: rel(id), since });
    }
    held = vanished.length;
    s.files = files.filter((f) => !all.has(f.id)).map((f) => touched.get(f.id) ?? f);
  }

  // Neues von der Platte übernehmen (Eltern vor Kindern)
  const fresh = entries.filter((e) => !matched.has(e.rel) && e.rel.startsWith(prefix)).sort((a, b) => a.rel.split("/").length - b.rel.split("/").length);
  for (const e of fresh) {
    const cut = e.rel.lastIndexOf("/");
    const parentRel = cut < 0 ? "" : e.rel.slice(0, cut);
    const parentId = parentRel ? nodeAt.get(parentRel) ?? (parentRel === opts.rel ? subtreeId : undefined) : null;
    if (parentId === undefined) continue;
    const name = e.rel.slice(cut + 1);
    // am selben Pfad gerade erst verschwunden (OneDrive hatte den Ordner kurz geleert): derselbe Knoten mit seiner ID
    const back = mine.get(lower(e.rel));
    // (nie zweimal dieselbe ID: steht der Knoten inzwischen wieder im Zustand, gilt er)
    if (back && !used.has(back) && back.node.kind === e.kind && (!at.has(back.node.id) || all.has(back.node.id))) {
      used.add(back);
      const node: FileNode = { ...back.node, rootId, parentId, name };
      delete node.trashedAt;
      updateFromDisk(node, e);
      s.files.push(node);
      nodeAt.set(e.rel, node.id);
      present.push(node.id);
      restored += 1;
      changed = true;
      continue;
    }
    const id = uid("f");
    const node: FileNode = { id, rootId, parentId, name, kind: e.kind, createdAt: iso(e.birthtimeMs || e.mtimeMs), modifiedAt: iso(e.mtimeMs), modifiedBy: opts.by };
    if (e.kind === "file") {
      node.mime = mimeFor(name);
      node.size = e.size;
      node.content = { type: "blob", key: localKey(id, e.size, e.mtimeMs) };
    }
    if (e.cloud) node.cloud = e.cloud;
    if (e.hidden) node.hidden = true;
    s.files.push(node);
    nodeAt.set(e.rel, id);
    present.push(id);
    changed = true;
  }
  if (expired || used.size || vanished.length) {
    const kept = before.filter((m) => !used.has(m) && (m.node.rootId !== rootId || now - Date.parse(m.since) <= MISSING_KEEP_MS));
    // derselbe Pfad neu verschwunden: der neue Eintrag gilt
    const again = new Set(vanished.map((m) => `${m.node.rootId}\n${lower(m.rel)}`));
    const next = [...kept.filter((m) => !again.has(`${m.node.rootId}\n${lower(m.rel)}`)), ...vanished];
    if (next.length) s.filesMissing = next.slice(-MISSING_MAX);
    else delete s.filesMissing;
  }
  return { changed, toCreate, scope: inScope.map(([id]) => id), present, ...(held ? { held } : {}), ...(restored ? { restored } : {}) };
}


/** Weicht der Knoten von der Platte ab? (dieselben Felder wie `updateFromDisk`, ohne zu schreiben) */
function differsFromDisk(node: FileNode, e: ScanEntry): boolean {
  if (node.name !== e.rel.slice(e.rel.lastIndexOf("/") + 1) || node.cloud !== e.cloud || !!node.hidden !== !!e.hidden) return true;
  return node.kind === "file" && (node.content?.type !== "blob" || node.content.key !== localKey(node.id, e.size, e.mtimeMs));
}

function updateFromDisk(node: FileNode, e: ScanEntry): boolean {
  let changed = false;
  const name = e.rel.slice(e.rel.lastIndexOf("/") + 1);
  if (node.name !== name) {
    node.name = name;
    changed = true;
  }
  if (node.cloud !== e.cloud) {
    if (e.cloud) node.cloud = e.cloud;
    else delete node.cloud;
    changed = true;
  }
  if (!!node.hidden !== !!e.hidden) {
    if (e.hidden) node.hidden = true;
    else delete node.hidden;
    changed = true;
  }
  if (node.kind !== "file") return changed;
  const stamp = iso(e.mtimeMs);
  const key = localKey(node.id, e.size, e.mtimeMs);
  if (node.content?.type !== "blob" || node.content.key !== key) {
    node.content = { type: "blob", key };
    node.size = e.size;
    node.modifiedAt = stamp;
    changed = true;
  }
  return changed;
}

/** Lebende Knoten einer Wurzel (für `known`) */
export function liveIds(s: State, rootId: ID): ID[] {
  const ix = indexOf(s);
  return [...liveIn(s, ix, new Map([[rootId, "x"]])).keys()];
}

/** Nach dem Schreiben: Inhalt zeigt auf die eigene Datei (auch Text – Inhalte bleiben nicht im Zustand) */
export function adoptLocal(s: State, ids: ID[], stamps: Map<ID, { size: number; mtimeMs: number }>) {
  const set = new Set(ids);
  for (const f of s.files) {
    if (!set.has(f.id) || f.kind !== "file") continue;
    const st = stamps.get(f.id);
    f.content = { type: "blob", key: localKey(f.id, st?.size ?? f.size ?? 0, st?.mtimeMs ?? Date.now()) };
    if (st) f.size = st.size;
    delete f.kopieVon;
  }
}

/** Pfad eines lebenden Knotens auf der Platte */
export function nodePath(s: State, node: FileNode, roots: Map<ID, string>, sep: string): string | null {
  const base = roots.get(node.rootId);
  return base ? joinPath(base, relSegments(s, node), sep) : null;
}

// ---------------------------------------------------------------- Dieses Gerät

const DEVICE_PLATFORM: Record<string, Device["platform"]> = { win32: "windows", darwin: "mac", linux: "linux", ios: "ios", android: "android" };

/**
 * Dieses Gerät im Zustand eintragen bzw. aktualisieren (zuletzt gesehen, vom OneDrive-Client synchronisierte
 * Bibliotheken). Damit gilt es als `currentDevice`, und `localPaths` je Gerät greifen. Liefert, ob sich etwas änderte.
 */
export function ensureDevice(s: State, info: { deviceId: string; hostName: string; platform: string }, syncs: { url?: string; path: string; scope?: string | null }[], now = new Date()): boolean {
  if (!info.deviceId) return false;
  s.devices ??= [];
  const wanted = syncs.filter((x) => x.url).map((x) => ({ url: x.url!, localPath: x.path, ...(x.scope !== undefined ? { scope: x.scope } : {}) }));
  let device = s.devices.find((d) => d.id === info.deviceId);
  const before = JSON.stringify(device ?? null);
  if (!device) {
    device = { id: info.deviceId, userId: s.me, name: info.hostName || "Computer", platform: DEVICE_PLATFORM[info.platform] ?? "windows", syncs: [], lastSeen: now.toISOString() };
    s.devices.push(device);
  }
  device.userId = s.me;
  device.platform = DEVICE_PLATFORM[info.platform] ?? device.platform;
  // Vom Client erkannte Einträge ersetzen alle bisherigen derselben Bibliothek (auch falsche alte: bis 0.1.20 überschrieb
  // ein zweiter Eintrag derselben Adresse den ersten, die Einrichtung schrieb den Ordner der Hauptablage als
  // Bibliotheksordner ein). Selbst gewählte (`manual`) und Einträge anderer Bibliotheken bleiben.
  const urls = new Set(wanted.map((w) => normScopeUrl(w.url)));
  const kept = device.syncs.filter((x) => x.manual || !urls.has(normScopeUrl(x.url)));
  // gleicher Eintrag, nur anders geschrieben (%20, „/“ am Ende): den gespeicherten behalten
  const same = (a: (typeof device.syncs)[number], b: (typeof wanted)[number]) => !a.manual && normScopeUrl(a.url) === normScopeUrl(b.url) && a.localPath === b.localPath && a.scope === (b as { scope?: string | null }).scope;
  const next = [...kept, ...wanted.map((w) => device!.syncs.find((x) => same(x, w)) ?? w)];
  if (JSON.stringify(next) !== JSON.stringify(device.syncs)) device.syncs = next;
  const fresh = Date.parse(device.lastSeen) > now.getTime() - 60 * 60 * 1000;
  if (!fresh) device.lastSeen = now.toISOString();
  return JSON.stringify(device) !== before;
}

/**
 * Desktop: Ablagen mit Ort in Microsoft 365, für die dieses Gerät keinen lokalen Ordner hat – die liest der Abgleich
 * direkt aus Microsoft 365 (wie mobil; platform/filesync.ts `onlineHere`, graph/boot.ts `onlineRoots`).
 */
export function onlineRootIds(s: State, device: Device): Set<ID> {
  const out = new Set<ID>();
  const archived = new Set(s.projects.filter((p) => p.archived).map((p) => p.id));
  for (const r of s.fileRoots) {
    if (!r.storage || r.storage.kind === "network" || !r.storage.url || r.drive || r.extra) continue;
    if (r.kind === "personal" && r.ownerId && r.ownerId !== s.me) continue;
    if (r.kind === "project" && r.projectId && archived.has(r.projectId)) continue;
    // auf diesem Gerät auf „online lesen“ gestellt (#334, platform/ablage-geraet.ts)
    if (!rootLocalPath(r, device) || onlineGestellt(r.id)) out.add(r.id);
  }
  return out;
}

/** Ablage-Wurzeln mit lokalem Ordner auf diesem Gerät */
/** Ordner aller Ablagen dieses Geräts, auch archivierter Projekte und anderer Personen (nie löschen) */
export function allRootPaths(s: State, deviceId: string): string[] {
  const device = s.devices?.find((d) => d.id === deviceId);
  return device ? s.fileRoots.map((r) => rootLocalPath(r, device)).filter((p): p is string => !!p) : [];
}

export function localRoots(s: State, deviceId: string): Map<ID, string> {
  const device = s.devices?.find((d) => d.id === deviceId);
  const out = new Map<ID, string>();
  if (!device) return out;
  const archived = new Set(s.projects.filter((p) => p.archived).map((p) => p.id));
  for (const root of s.fileRoots) {
    if (root.kind === "project" && root.projectId && archived.has(root.projectId)) continue;
    if (root.kind === "personal" && root.ownerId && root.ownerId !== s.me) continue;
    // „online lesen“ (#334): nur Ablagen mit Ort in Microsoft 365, sonst gäbe es gar keinen Weg
    if (root.storage && root.storage.kind !== "network" && root.storage.url && !root.drive && !root.extra && onlineGestellt(root.id)) continue;
    const path = rootLocalPath(root, device);
    if (path) out.set(root.id, path);
  }
  return out;
}
