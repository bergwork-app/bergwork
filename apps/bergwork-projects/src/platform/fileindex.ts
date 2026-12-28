// Datei-Index für die Oberfläche (nur Desktop): Namenssuche über alle Ablagen in Millisekunden, Inhaltssuche an/aus,
// große Ordner seitenweise. Ohne Index (Web, mobil, Tests) liefern die Hooks `null` –
// die Ansicht nimmt dann wie bisher den Zustand.

import { useEffect, useRef, useState } from "react";
import type { ID } from "../domain/types";
import { platform } from "./index";
import { ensureListed, hasLocalFiles, materialize } from "./filesync";
import type { FileIndexApi, FulltextStatus, IndexHits, IndexItem, IndexListOpts, IndexPage, IndexSort, SearchScope } from "./types";

export const fileIndex = (): FileIndexApi | undefined => platform.files?.index;

/** Wurzeln mit lokalem Ordner auf diesem Gerät (nur die kennt der Index) */
export const indexedRoots = (rootIds: ID[]): ID[] => (fileIndex() ? rootIds.filter((r) => hasLocalFiles(r)) : []);

/**
 * Namenssuche im Index mit der Suchform der App (domain/fold.ts). Der Index faltet Akzente und ß selbst, Trennzeichen
 * („4711“ → „47-11“) findet seine unscharfe Suche; „ae/oe/ue“ für Umlaute fragt hier eine zweite Fassung („muehlenhof“
 * → „muhlenhof“), deren Treffer zuerst kommen.
 */
export async function searchIndex(api: FileIndexApi, query: string, scope: SearchScope | undefined, limit: number): Promise<IndexHits> {
  const variant = query.toLowerCase().replace(/([aou])e/g, "$1");
  if (variant === query.toLowerCase()) return api.search(query, scope, limit);
  // still: Index nicht bereit: Rückfall auf den Zustand
  const [a, b] = await Promise.all([api.search(variant, scope, limit), api.search(query, scope, limit).catch(() => null)]);
  if (!b) return a;
  const seen = new Set<string>();
  const items = [...a.items, ...b.items].filter((it) => {
    const key = `${it.rootId}|${it.rel}`;
    return seen.has(key) ? false : (seen.add(key), true);
  });
  return { total: Math.max(a.total, b.total, Math.min(items.length, limit)), items: items.slice(0, limit), micros: a.micros + b.micros };
}

const listeners = new Set<(rootId: string) => void>();
let subscribed = false;

/** Index einer Wurzel geändert (eine Rust-Ereignisquelle, beliebig viele Hörer) */
export function onIndexChange(listener: (rootId: string) => void): () => void {
  const api = fileIndex();
  if (api && !subscribed) {
    subscribed = true;
    void api.onChange((rootId) => {
      for (const l of listeners) l(rootId);
    });
  }
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function groupByRoot(items: IndexItem[]): Map<string, IndexItem[]> {
  const out = new Map<string, IndexItem[]>();
  for (const it of items) {
    const list = out.get(it.rootId);
    if (list) list.push(it);
    else out.set(it.rootId, [it]);
  }
  return out;
}

/** Alle direkten Einträge eines Ordners aus dem Index als Knoten (Strg A in sehr großen Ordnern), in Seiten geholt */
export async function allNodesIn(rootId: ID, rel: string): Promise<ID[]> {
  const api = fileIndex();
  if (!api) return [];
  const items: IndexItem[] = [];
  for (let offset = 0; ; offset += 5000) {
    const page = await api.list(rootId, rel, { offset, limit: 5000 }).catch(() => null);
    if (!page) break;
    items.push(...page.items);
    if (page.items.length < 5000 || items.length >= page.total) break;
  }
  return (await nodesFor(items)).filter((x): x is ID => !!x);
}

/**
 * Index-Einträge als Knoten im Zustand (samt Elternordnern). IDs an derselben Stelle wie ihr Eintrag, `undefined`
 * für einen, der sich nicht anlegen ließ – nicht aufgerückt: sonst bekäme ein Bereich die ID des nächsten (#413).
 */
export async function nodesFor(items: IndexItem[]): Promise<(ID | undefined)[]> {
  const ids = new Map<string, ID>();
  for (const [rootId, list] of groupByRoot(items)) {
    for (const [rel, id] of await materialize(rootId, list)) ids.set(`${rootId}|${rel}`, id);
  }
  return items.map((it) => ids.get(`${it.rootId}|${it.rel}`));
}

export interface IndexSearchResult {
  /** Namenstreffer als Knoten im Zustand */
  ids: ID[];
  /** Treffer insgesamt (Namen) */
  total: number;
  /** Dauer der Namenssuche im Index */
  micros: number;
  /** In diesen Wurzeln hat der Index gesucht (die übrigen sucht die Ansicht im Zustand) */
  roots: ID[];
  /** Antwort auf die jetzige Eingabe steht noch aus (gezeigt werden die vorigen Treffer) */
  pending?: boolean;
}

/**
 * Suche über den Index in den gegebenen Wurzeln (optional nur unterhalb eines Ordners). `null`, wenn keine der
 * Wurzeln einen lokalen Ordner hat. Treffer werden als Knoten in den Zustand geholt, damit alle Aktionen gehen.
 * Nur Namen: sie kommen sofort; Inhalte sucht `features/files/contents` parallel in einem eigenen Abschnitt.
 */
export function useIndexSearch(query: string, rootIds: ID[], under?: { rootId: ID; rel: string } | null, limit = 60): IndexSearchResult | null {
  const roots = indexedRoots(rootIds);
  const key = `${query.trim()}|${roots.join(",")}|${under ? `${under.rootId}:${under.rel}` : ""}`;
  const [result, setResult] = useState<{ key: string; value: IndexSearchResult } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => onIndexChange((rootId) => roots.includes(rootId) && setTick((t) => t + 1)), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const api = fileIndex();
    const q = query.trim();
    if (!api || !q || !roots.length) {
      setResult(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      const scope: SearchScope = under ? { rootId: under.rootId, rel: under.rel } : { roots };
      // still: Index nicht bereit: Rückfall auf den Zustand
      const names = await searchIndex(api, q, scope, limit).catch(() => null);
      if (cancelled || !names) return;
      const ids = (await nodesFor(names.items)).filter((x): x is ID => !!x);
      if (cancelled) return;
      setResult({ key, value: { ids, total: names.total, micros: names.micros, roots } });
      // Inhalte stehen in einem eigenen Abschnitt (features/files/contents), nicht in dieser Liste
      // ohne Verzögerung: die Suche im Index dauert Millisekunden, veraltete Antworten verwirft `cancelled`
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!roots.length || !query.trim()) return null;
  // bis die neuen Treffer da sind, die letzten zeigen (kein Flackern beim Tippen)
  return result ? (result.key === key ? result.value : { ...result.value, pending: true }) : { ids: [], total: 0, micros: 0, roots, pending: true };
}

/** Zuletzt bekannte Größe je Ordner: beim nächsten Öffnen sofort die richtige Ansicht */
const bigFolders = new Map<string, { big: boolean; total: number | null; denied?: boolean }>();

/**
 * Ordner wird gezeigt: direkte Einträge in den Zustand holen (`ensureListed`). Sehr große Ordner bleiben im Index
 * (`big`), die Ansicht zeigt sie dann seitenweise (IndexList).
 */
export function useShownFolder(rootId: ID | null, folderId: ID | null): { big: boolean; total: number | null; pending?: boolean; denied?: boolean } {
  const key = `${rootId}|${folderId}`;
  const [info, setInfo] = useState<{ key: string; big: boolean; total: number | null; denied?: boolean }>({ key: "", big: false, total: null });
  const [tick, setTick] = useState(0);
  useEffect(() => (rootId ? onIndexChange((r) => r === rootId && setTick((t) => t + 1)) : undefined), [rootId]);
  useEffect(() => {
    if (!rootId) return;
    let cancelled = false;
    void ensureListed(rootId, folderId).then((r) => {
      bigFolders.set(key, r);
      if (!cancelled) setInfo({ key, ...r });
    });
    return () => {
      cancelled = true;
    };
  }, [key, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  // pending: Ordner zum ersten Mal gezeigt, sein Inhalt wird noch gelesen (Ladeanzeige statt „Ordner ist leer“)
  return info.key === key ? info : bigFolders.get(key) ?? { big: false, total: null, pending: !!rootId };
}

/** Im Baum aufgeklappte Ordner ebenfalls (eine Ebene) zeigen */
export function useShownFolders(folders: { rootId: ID; folderId: ID | null }[]): void {
  const key = folders.map((f) => `${f.rootId}|${f.folderId}`).sort().join(",");
  useEffect(() => {
    for (const f of folders) void ensureListed(f.rootId, f.folderId);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}

const PAGE = 200;

/**
 * Seiten eines großen Ordners aus dem Index (nur die sichtbaren werden geladen). `item(i)` liefert den Eintrag oder
 * undefined (wird geladen). `order`: Ordner gemischt bzw. nach Datum gruppiert (`groups` = Einträge je Gruppe).
 */
export function useIndexPages(rootId: ID, rel: string, sort: IndexSort, desc: boolean, visible: [number, number], order: Pick<IndexListOpts, "mixed" | "groups"> = {}) {
  const pages = useRef(new Map<number, IndexItem[]>());
  const loading = useRef(new Set<number>());
  const [state, setState] = useState<{ total: number; version: number; key: string; groups?: number[] }>({ total: 0, version: 0, key: "" });
  const key = `${rootId}|${rel}|${sort}|${desc}|${order.mixed ? 1 : 0}|${order.groups?.join(",") ?? ""}`;
  const opts = { sort, desc, mixed: order.mixed, groups: order.groups };
  if (state.key !== key) {
    pages.current.clear();
    loading.current.clear();
  }
  const load = (page: number, reset = false) => {
    const api = fileIndex();
    if (!api || loading.current.has(page)) return;
    loading.current.add(page);
    void api.list(rootId, rel, { ...opts, offset: page * PAGE, limit: PAGE }).then((res: IndexPage | null) => {
      loading.current.delete(page);
      if (reset) pages.current.clear();
      if (res) pages.current.set(page, res.items);
      setState((s) => ({ total: res?.total ?? 0, version: s.version + 1, key, groups: res?.groups }));
    });
  };
  useEffect(() => {
    pages.current.clear();
    loading.current.clear();
    load(0, true);
    return onIndexChange((r) => {
      if (r !== rootId) return;
      // geändert: sichtbare Seiten neu holen
      const keep = [...pages.current.keys()];
      loading.current.clear();
      for (const p of keep) load(p);
    });
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const [from, to] = visible;
    for (let p = Math.floor(from / PAGE); p <= Math.floor(Math.max(from, to - 1) / PAGE); p += 1) if (!pages.current.has(p)) load(p);
  }); // eslint-disable-line react-hooks/exhaustive-deps
  return {
    total: state.key === key ? state.total : 0,
    /** Einträge je Datumsgruppe (nur gruppiert) */
    groups: state.key === key ? state.groups : undefined,
    item: (i: number): IndexItem | undefined => pages.current.get(Math.floor(i / PAGE))?.[i % PAGE],
    /** Einträge `from`..`to` (einschließlich) in Anzeigereihenfolge, auch nicht geladene (Umschalt-Bereich) */
    range: async (from: number, to: number): Promise<IndexItem[]> => {
      const api = fileIndex();
      if (!api || to < from) return [];
      // still: Index nicht bereit: Rückfall auf den Zustand
      const res = await api.list(rootId, rel, { ...opts, offset: from, limit: to - from + 1 }).catch(() => null);
      return res?.items ?? [];
    },
  };
}

// ---------------------------------------------------------------- Volltext an/aus

export async function fulltextStatus(): Promise<FulltextStatus | null> {
  // still: Index nicht bereit: Rückfall auf den Zustand
  return (await fileIndex()?.fulltextStatus().catch(() => null)) ?? null;
}

export async function setFulltext(enabled: boolean): Promise<FulltextStatus | null> {
  // still: Index nicht bereit: Rückfall auf den Zustand
  return (await fileIndex()?.setFulltext(enabled).catch(() => null)) ?? null;
}

/** Volltext ein/aus (null = kein Index auf diesem Gerät) */
export function useFulltext(): [boolean | null, (on: boolean) => void] {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    void fulltextStatus().then((st) => setOn(st ? st.enabled : null));
  }, []);
  return [on, (next) => void setFulltext(next).then((st) => setOn(st ? st.enabled : null))];
}
