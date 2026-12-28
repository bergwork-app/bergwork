// Nachgeladen vom Dateiabgleich (platform/filesync.ts), nicht im Startpfad: Orte (Rust, src-tauri/src/places.rs) →
// Einhängepunkte (domain/mounts.ts), frühere Doppelknoten finden, Index-Treffer auf die innere Ablage verteilen.

import type { FileNode, ID, State } from "../domain/types";
import type { IndexItem } from "./types";
import { applyExternal, getKnown, getState, setKnown } from "../store/store";
import { mountTable, mountUnder, type Mount, type RolePlace } from "../domain/mounts";

const lower = (s: string) => s.toLowerCase();

let current: Mount[] = [];
let version = 0;
const listeners = new Set<() => void>();

/** Einhängepunkte setzen (Nachschlagetabelle in domain/mounts.ts); gleiche Liste: nichts zu tun */
export function setMounts(list: Mount[]) {
  const key = (m: Mount[]) => JSON.stringify([...m].sort((a, b) => a.inner.localeCompare(b.inner)));
  if (key(list) === key(current)) return;
  current = list;
  const byOuter = new Map<ID, Map<string, ID>>();
  for (const m of list) {
    let map = byOuter.get(m.outer);
    if (!map) byOuter.set(m.outer, (map = new Map()));
    map.set(lower(m.rel), m.inner);
  }
  mountTable.byOuter = byOuter;
  mountTable.cache = new WeakMap();
  version += 1;
  for (const l of listeners) l();
}

export const allMounts = (): Mount[] => current;
/** Für die Oberfläche (useSyncExternalStore): Einhängepunkte geändert */
export const mountsVersion = () => version;
export function onMountsChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Einhängepunkte aus den Orten: Je Rolle die nächste äußere Rolle desselben Orts (längster echter Präfix; bei gleicher
 * Stelle die erste nach ID). Eine Rolle hängt höchstens an einer Stelle.
 */
export function mountsFrom(places: RolePlace[]): Mount[] {
  const sorted = [...places].sort((a, b) => a.prefix.split("/").filter(Boolean).length - b.prefix.split("/").filter(Boolean).length || a.id.localeCompare(b.id));
  const out: Mount[] = [];
  sorted.forEach((r, i) => {
    let best: RolePlace | undefined;
    for (const o of sorted.slice(0, i)) {
      if (o.place !== r.place) continue;
      const p = lower(o.prefix);
      const q = lower(r.prefix);
      const inside = p === "" ? true : q === p || q.startsWith(`${p}/`);
      if (inside && (!best || o.prefix.length >= best.prefix.length)) best = o;
    }
    if (best) out.push({ outer: best.id, rel: r.prefix.slice(best.prefix ? best.prefix.length + 1 : 0), inner: r.id });
  });
  return out;
}

/**
 * Orte rein lexikalisch (ohne Rust: Tests, ältere Gegenstellen): Rolle in einer anderen = deren Ort mit Unterordner.
 * Auf dem Desktop bestimmt Rust die Orte mit echten Pfaden (Netzlaufwerk ↔ UNC, Verknüpfungen).
 */
export function lexicalPlaces(roots: [ID, string][], caseless = true): RolePlace[] {
  const parts = (p: string) => p.split(/[\\/]+/).filter(Boolean);
  const key = (p: string) => (caseless ? p.toLowerCase() : p);
  const list = roots.map(([id, path]) => ({ id, parts: parts(path) })).sort((a, b) => a.parts.length - b.parts.length || a.id.localeCompare(b.id));
  const places: { key: string; parts: string[] }[] = [];
  const out: RolePlace[] = [];
  for (const r of list) {
    const place = places.find((p) => p.parts.length <= r.parts.length && p.parts.every((x, i) => key(x) === key(r.parts[i]!)));
    if (place) out.push({ id: r.id, place: place.key, prefix: r.parts.slice(place.parts.length).join("/") });
    else {
      const k = r.parts.map(key).join("/");
      places.push({ key: k, parts: r.parts });
      out.push({ id: r.id, place: k, prefix: "" });
    }
  }
  return out;
}

/** Orte der Ablagen dieses Geräts übernehmen (Zusatz-Rollen ohne Ablage im Zustand hängen nirgends ein) */
export function applyPlaces(places: RolePlace[], own: (id: ID) => boolean) {
  setMounts(mountsFrom(places.filter((p) => own(p.id))));
}

/**
 * Knoten äußerer Ablagen unterhalb eines Einhängepunkts (frühere Doppel: derselbe Ordner als Unternehmens- und als
 * Projektknoten). Gelöschte (Papierkorb) bleiben, damit Wiederherstellen weiter geht. Liefert auch die Ordner der
 * Einhängepunkte selbst.
 */
export function shadowed(s: State): { drop: Set<ID>; points: ID[] } {
  const drop = new Set<ID>();
  const points: ID[] = [];
  const mounts = allMounts();
  if (!mounts.length) return { drop, points };
  const kids = new Map<string, FileNode[]>();
  for (const f of s.files) {
    if (f.trashedAt) continue;
    const k = `${f.rootId}|${f.parentId ?? ""}`;
    const list = kids.get(k);
    if (list) list.push(f);
    else kids.set(k, [f]);
  }
  for (const m of mounts) {
    let at: ID | null = null;
    let found = true;
    for (const seg of m.rel.split("/").filter(Boolean)) {
      const hit: FileNode | undefined = kids.get(`${m.outer}|${at ?? ""}`)?.find((f) => f.kind === "folder" && lower(f.name) === lower(seg));
      if (!hit) {
        found = false;
        break;
      }
      at = hit.id;
    }
    if (!found) continue;
    if (at) points.push(at);
    const stack: (ID | null)[] = [at];
    while (stack.length) {
      const id = stack.pop()!;
      for (const f of kids.get(`${m.outer}|${id ?? ""}`) ?? []) {
        drop.add(f.id);
        if (f.kind === "folder") stack.push(f.id);
      }
    }
  }
  return { drop, points };
}

/** Index-Treffer einer äußeren Ablage: eigene und solche unter einem Einhängepunkt (mit Pfad in der inneren) */
export function splitByMount(rootId: ID, items: IndexItem[], known: (id: ID) => boolean) {
  const own: IndexItem[] = [];
  const moved = new Map<ID, { orig: string; item: IndexItem }[]>();
  for (const it of items) {
    const m = mountUnder(rootId, it.rel);
    if (!m || !m.rest || !known(m.inner)) own.push(it);
    else {
      const list = moved.get(m.inner) ?? [];
      list.push({ orig: it.rel, item: { ...it, rootId: m.inner, rel: m.rest } });
      moved.set(m.inner, list);
    }
  }
  return { own, moved };
}

/**
 * Nach dem Anmelden der Wurzeln: Orte übernehmen, frühere Doppelknoten (äußere Ablage unterhalb eines
 * Einhängepunkts) aus dem Zustand und aus den gezeigten Ordnern des Abgleichs nehmen
 */
export function afterSetRoots(places: RolePlace[] | void, own: Map<ID, string>, ctx: { listed: Map<ID, Set<ID | "">>; sep: string }) {
  applyPlaces(places || lexicalPlaces([...own], ctx.sep === "\\"), (id) => own.has(id));
  const { drop, points } = shadowed(getState());
  for (const at of points) for (const set of ctx.listed.values()) set.delete(at);
  if (!drop.size) return;
  for (const set of ctx.listed.values()) for (const id of drop) set.delete(id);
  const known = getKnown();
  for (const id of drop) known.delete(id);
  setKnown(known);
  applyExternal((d) => {
    d.files = d.files.filter((f) => !drop.has(f.id));
    return true;
  });
}

/** Treffer unter Einhängepunkten in der inneren Ablage anlegen (rekursiv über `materialize`); null = keine solchen */
export async function materializeSplit(rootId: ID, items: IndexItem[], materialize: (rootId: ID, items: IndexItem[]) => Promise<Map<string, ID>>, known: (id: ID) => boolean): Promise<Map<string, ID> | null> {
  const { own, moved } = splitByMount(rootId, items, known);
  if (!moved.size) return null;
  const out = new Map<string, ID>();
  for (const [inner, list] of moved) {
    const got = await materialize(inner, list.map((x) => x.item));
    for (const x of list) {
      const id = got.get(x.item.rel);
      if (id) out.set(x.orig, id);
    }
  }
  for (const [rel, id] of await materialize(rootId, own)) out.set(rel, id);
  return out;
}

