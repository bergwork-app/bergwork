// Inhaltssuche, nachgeladen beim ersten Tippen (nicht im Startpfad). Drei Quellen, parallel, Ergebnisse je Quelle
// sofort weitergereicht:
//  - lokaler Index (Desktop, src-tauri/src/fulltext.rs): Text, PDF, Office, Mail, DWG, Texterkennung – mit Seite/Zeile
//  - Microsoft 365 (`/search/query`, graph/search.ts): auch Dateien, die nur online liegen, Ausschnitt ohne Seite
//  - Zustand (Web-Vorschau, Handy, Ablagen ohne lokalen Ordner): Textinhalte, die schon in der App stehen
// Zusammengeführt wird je Datei (Rolle + Pfad): der lokale Treffer gewinnt (Seite/Zeile, Sprung), Microsoft 365 ergänzt,
// was lokal fehlt.

import type { FileNode, FileRoot, ID, State } from "../../../domain/types";
import { ancestorsOf, rootById } from "../../../domain/files";
import { rootWebUrl } from "../../../domain/m365";
import type { ContentSpot, FulltextHit } from "../../../platform/types";
import { fileIndex, indexedRoots } from "../../../platform/fileindex";

export type ContentSource = "local" | "m365" | "state";

export interface ContentHit {
  /** Rolle|Pfad (bzw. m365:Adresse, wenn keine Ablage passt) */
  key: string;
  rootId?: ID;
  /** Pfad relativ zur Rolle */
  rel?: string;
  /** Knoten im Zustand (Web-Vorschau, Handy) */
  nodeId?: ID;
  name: string;
  source: ContentSource;
  /** irgendeine Fundstelle aus der Texterkennung */
  ocr: boolean;
  unit: FulltextHit["unit"];
  spots: ContentSpot[];
  more: number;
  /** Microsoft 365: Adresse zum Öffnen im Browser */
  webUrl?: string;
}

export interface ContentResult {
  hits: ContentHit[];
  /** Dateien mit Treffer */
  total: number;
  /** mehr als gezählt */
  capped: boolean;
  /** Microsoft 365 sucht noch */
  loading: boolean;
  /** Microsoft 365: gesucht, nicht verfügbar oder gescheitert */
  m365: "ok" | "off" | "failed" | "pending";
}

export interface ContentScope {
  rootIds: ID[];
  /** nur unterhalb dieses Ordners */
  under?: { rootId: ID; folderId: ID | null; rel: string } | null;
}

const LIMIT = 40;

// ---------------------------------------------------------------- Zustand (ohne Index)

/** Klein, Akzente weg, ß → ss (wie `index::fold` in Rust) */
export const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/ß/g, "ss");

/** Wörter wie in der Inhaltssuche: Zahlen am Stück, Komma = Punkt, gefaltet */
export function words(text: string): { from: number; to: number; folded: string }[] {
  const out: { from: number; to: number; folded: string }[] = [];
  const re = /[\p{L}\p{N}]+(?:[.,]\d+)*/gu;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push({ from: m.index, to: m.index + m[0].length, folded: fold(m[0]).replace(/,/g, ".") });
  return out;
}

export function needlesOf(query: string): string[] {
  return [...new Set(words(query).map((w) => w.folded))];
}

/** Fundstellen je Zeile (wie Rust `tokenize::spots`, ohne Wortstamm): alle Suchwörter müssen in der Datei vorkommen */
export function textSpots(text: string, needles: string[], max = 6): { spots: ContentSpot[]; total: number } | null {
  const ws = words(text);
  const hit = (f: string) => needles.some((n) => f.startsWith(n));
  if (!needles.every((n) => ws.some((w) => w.folded.startsWith(n)))) return null;
  const hits = ws.filter((w) => hit(w.folded));
  const spots: ContentSpot[] = [];
  let total = 0;
  for (let k = 0; k < hits.length; ) {
    const lineStart = text.lastIndexOf("\n", hits[k]!.from - 1) + 1;
    const nl = text.indexOf("\n", hits[k]!.from);
    const lineEnd = nl < 0 ? text.length : nl;
    const onLine: typeof hits = [];
    while (k < hits.length && hits[k]!.from < lineEnd) onLine.push(hits[k++]!);
    total += 1;
    if (spots.length >= max) continue;
    const from = Math.max(lineStart, onLine[0]!.from - 70);
    const to = Math.min(lineEnd, onLine[0]!.from + 140);
    const parts: string[] = [];
    let at = from;
    for (const w of onLine.filter((w) => w.from >= from && w.to <= to)) {
      parts.push(text.slice(at, w.from).replace(/\s+/g, " "), text.slice(w.from, w.to));
      at = w.to;
    }
    parts.push(text.slice(at, to).replace(/\s+/g, " "));
    if (from > lineStart) parts[0] = `…${parts[0]}`;
    if (to < lineEnd) parts[parts.length - 1] += "…";
    parts[0] = parts[0]!.trimStart();
    spots.push({ line: text.slice(0, lineStart).split("\n").length, parts });
  }
  return { spots, total };
}

function relOf(s: State, node: FileNode): string {
  return [...ancestorsOf(s, node), node].map((n) => n.name).join("/");
}

export function stateHits(s: State, query: string, rootIds: ID[], under?: ContentScope["under"]): ContentHit[] {
  const needles = needlesOf(query);
  if (!needles.length) return [];
  const roots = new Set(rootIds);
  const out: ContentHit[] = [];
  for (const f of s.files) {
    if (f.kind !== "file" || f.trashedAt || !roots.has(f.rootId) || f.content?.type !== "text") continue;
    if (under && (f.rootId !== under.rootId || (under.folderId && !ancestorsOf(s, f).some((a) => a.id === under.folderId)))) continue;
    const found = textSpots(f.content.text, needles);
    if (!found) continue;
    const rel = relOf(s, f);
    out.push({ key: `${f.rootId}|${rel}`, rootId: f.rootId, rel, nodeId: f.id, name: f.name, source: "state", ocr: false, unit: "none", spots: found.spots, more: Math.max(0, found.total - found.spots.length) });
    if (out.length >= LIMIT) break;
  }
  return out;
}

// ---------------------------------------------------------------- Microsoft 365

function decoded(url: string): string {
  try {
    return decodeURIComponent(url).replace(/\/+$/, "");
  } catch {
    return url.replace(/\/+$/, "");
  }
}

/** Nur Ablagen mit echtem Ort in Microsoft 365 (nichts geraten, kein Netzlaufwerk) */
function m365Roots(s: State, rootIds: ID[]): { root: FileRoot; url: string }[] {
  return rootIds
    .map((id) => rootById(s, id))
    .filter((r): r is FileRoot => !!r && (!!r.graph?.webUrl || (!!r.storage && r.storage.kind !== "network")))
    .map((root) => ({ root, url: decoded(rootWebUrl(s, root)) }));
}

/** Adressen für den KQL-Filter: innere Ablagen fallen weg, wenn eine äußere schon dabei ist */
export function scopeUrls(urls: string[]): string[] {
  const sorted = [...new Set(urls)].sort((a, b) => a.length - b.length);
  return sorted.filter((u, i) => !sorted.slice(0, i).some((o) => u.toLowerCase().startsWith(`${o.toLowerCase()}/`))).slice(0, 12);
}

/** Treffer-Adresse → innerste passende Ablage und Pfad darin */
export function mapToRoot(roots: { root: FileRoot; url: string }[], webUrl: string): { rootId: ID; rel: string } | null {
  const u = decoded(webUrl);
  let best: { rootId: ID; rel: string; len: number } | null = null;
  for (const r of roots) {
    if (u.toLowerCase().startsWith(`${r.url.toLowerCase()}/`) && (!best || r.url.length > best.len)) best = { rootId: r.root.id, rel: u.slice(r.url.length + 1), len: r.url.length };
  }
  return best && { rootId: best.rootId, rel: best.rel };
}

async function m365Hits(s: State, query: string, scope: ContentScope): Promise<ContentHit[] | null> {
  const { graphSync } = await import("../../../graph/boot");
  const sync = graphSync();
  const status = sync?.status();
  if (!sync || !status?.account) return null;
  const roots = m365Roots(s, scope.rootIds);
  if (!roots.length) return null;
  let urls = roots.map((r) => r.url);
  if (scope.under) {
    const base = roots.find((r) => r.root.id === scope.under!.rootId);
    if (!base) return null;
    urls = [scope.under.rel ? `${base.url}/${scope.under.rel}` : base.url];
  }
  const { searchDrives } = await import("../../../graph/search");
  const found = await searchDrives(sync.transport, query, scopeUrls(urls), { personal: status.capabilities?.account === "personal" });
  return found.hits.map((h) => {
    const at = mapToRoot(roots, h.webUrl);
    return { key: at ? `${at.rootId}|${at.rel}` : `m365:${h.webUrl}`, rootId: at?.rootId, rel: at?.rel, name: h.name, source: "m365", ocr: false, unit: "none", spots: h.spots, more: 0, webUrl: h.webUrl };
  });
}

// ---------------------------------------------------------------- zusammen

export function merge(local: ContentHit[], others: ContentHit[]): ContentHit[] {
  const seen = new Set(local.map((h) => h.key.toLowerCase()));
  return [...local, ...others.filter((h) => !seen.has(h.key.toLowerCase()))];
}

/**
 * Sucht in allen Quellen parallel; `onUpdate` bekommt nach jeder Quelle den neuen Stand. `isStale` bricht die
 * Weitergabe ab (neue Eingabe).
 */
export async function searchContents(s: State, query: string, scope: ContentScope, onUpdate: (r: ContentResult) => void, isStale: () => boolean): Promise<void> {
  const api = fileIndex();
  const indexed = indexedRoots(scope.under ? [scope.under.rootId] : scope.rootIds);
  const fromState = (scope.under ? [scope.under.rootId] : scope.rootIds).filter((r) => !indexed.includes(r));
  let local: ContentHit[] = stateHits(s, query, fromState, scope.under);
  /** Dateien mit lokalem Treffer (Index zählt weiter als er liefert) */
  let localTotal = local.length;
  let capped = false;
  let remote: ContentHit[] = [];
  let m365: ContentResult["m365"] = "pending";
  const emit = () => {
    if (isStale()) return;
    const hits = merge(local, remote);
    onUpdate({ hits, total: localTotal + hits.length - local.length, capped, loading: m365 === "pending", m365 });
  };
  const localRun = (async () => {
    if (!api || !indexed.length) return;
    // still: Inhaltssuche nicht verfügbar: es bleiben die Namenstreffer
    const found = await api.fulltext(query, indexed, LIMIT).catch(() => null);
    if (!found) return;
    const prefix = scope.under?.rel ? `${scope.under.rel}/` : "";
    const hits: ContentHit[] = found.hits
      .filter((h) => !scope.under || (h.rootId === scope.under.rootId && h.rel.startsWith(prefix)))
      .map((h) => ({ key: `${h.rootId}|${h.rel}`, rootId: h.rootId, rel: h.rel, name: h.name, source: "local", ocr: h.spots.some((x) => x.ocr), unit: h.unit, spots: h.spots, more: h.more }));
    local = [...hits, ...local];
    localTotal += scope.under ? hits.length : found.total;
    capped = found.capped;
    emit();
  })();
  const remoteRun = (async () => {
    try {
      const hits = await m365Hits(s, query, scope);
      if (hits === null) m365 = "off";
      else {
        remote = hits;
        m365 = "ok";
      }
    } catch {
      m365 = "failed";
    }
  })();
  emit();
  await localRun;
  emit();
  await remoteRun;
  emit();
}

// ---------------------------------------------------------------- Treffer öffnen

/** Knoten im Zustand unter `rel` (Namen ohne Groß-/Kleinschreibung) */
export function nodeAt(s: State, rootId: ID, rel: string): FileNode | undefined {
  let parent: ID | null = null;
  let node: FileNode | undefined;
  for (const name of rel.split("/").filter(Boolean)) {
    const lower = name.toLowerCase();
    node = s.files.find((f) => f.rootId === rootId && f.parentId === parent && !f.trashedAt && f.name.toLowerCase() === lower);
    if (!node) return undefined;
    parent = node.id;
  }
  return node;
}

/** Treffer → Knoten im Zustand (Desktop: aus dem Index geholt); `null`, wenn er zu keiner Ablage gehört */
export async function resolveHit(s: State, hit: ContentHit): Promise<ID | null> {
  if (hit.nodeId) return hit.nodeId;
  if (!hit.rootId || !hit.rel) return null;
  const api = fileIndex();
  if (api && indexedRoots([hit.rootId]).length) {
    // still: Inhaltssuche nicht verfügbar: es bleiben die Namenstreffer
    const item = await api.stat(hit.rootId, hit.rel).catch(() => null);
    if (item) {
      const { nodesFor } = await import("../../../platform/fileindex");
      const [id] = await nodesFor([item]);
      if (id) return id;
    }
  }
  return nodeAt(s, hit.rootId, hit.rel)?.id ?? null;
}
