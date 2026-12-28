// Datei-Favoriten übers Konto (Wahrheitsquellen-Plan Schritt 12, Karte #50): ein Favorit am PC fehlte am Laptop –
// OneDrive-Favoriten folgen dem Konto, unsere hingen am Dateiknoten des Geräts (IDs je Gerät verschieden). Jetzt steht
// er als Pfad relativ zu seiner Ablage in der persönlichen Einrichtung (`einstellungen.json`, je Feld zusammengeführt).
// Ablagen, die es nur auf diesem Gerät gibt (Laufwerke, Downloads, eigene Ordner, weitere Projektordner), behalten den
// Favoriten am Knoten wie bisher.

import { ancestorsOf, childrenOf, isInTrash, nodeById, rootById } from "./files";
import { where } from "./draft";
import { personalSetupOf, updatePersonalSetup } from "./personal-setup";
import type { FileNode, ID, State } from "./types";

/** Ablage, die auf jedem Gerät dieselbe ist (`project:<id>`, `company`, `personal`); null = nur dieses Gerät */
export function rootRef(s: State, rootId: ID): string | null {
  const r = rootById(s, rootId);
  if (!r || r.drive || r.extra || r.linked) return null;
  if (r.kind === "project") return r.projectId ? `project:${r.projectId}` : null;
  if (r.kind === "company") return "company";
  return r.ownerId === s.me ? "personal" : null;
}

/** Pfad relativ zur Ablage („Pläne/A.pdf“) */
export const relOf = (s: State, node: FileNode): string => [...ancestorsOf(s, node).map((a) => a.name), node.name].join("/");

/** Schlüssel des Favoriten übers Konto; null = Favorit nur dieses Geräts */
export function favoriteKey(s: State, node: FileNode): string | null {
  const ref = rootRef(s, node.rootId);
  return ref ? `${ref}|${relOf(s, node)}` : null;
}

const accountList = (s: State): string[] => s.personalSetup?.[s.me]?.fileFavorites ?? [];

const NONE: ReadonlySet<ID> = new Set();
const resolved = new WeakMap<object, WeakMap<string[], ReadonlySet<ID>>>();

/** Knoten-IDs der Favoriten übers Konto, soweit dieses Gerät sie kennt (einmal je Stand von Dateien und Liste) */
function accountFavoriteIds(s: State): ReadonlySet<ID> {
  const list = accountList(s);
  if (!list.length) return NONE;
  const inner = resolved.get(s.files) ?? resolved.set(s.files, new WeakMap()).get(s.files)!;
  let ids = inner.get(list);
  if (!ids) {
    const all = s.fileRoots.map((r) => r.id);
    const set = new Set<ID>();
    for (const e of list) {
      const { node } = resolve(s, e, all);
      if (node) set.add(node.id);
    }
    inner.set(list, (ids = set));
  }
  return ids;
}

/** Angeheftet (Schnellzugriff)? */
export const isFavorite = (s: State, node: FileNode): boolean => !!node.favorite || accountFavoriteIds(s).has(node.id);

/** Knoten zu einem Eintrag übers Konto in den genannten Ablagen; fehlt er im Zustand (Ordner nie gezeigt): `missing` */
function resolve(s: State, entry: string, rootIds: ID[]): { node?: FileNode; rootId?: ID; rel: string } {
  const bar = entry.indexOf("|");
  const ref = entry.slice(0, bar);
  const rel = entry.slice(bar + 1);
  const rootId = rootIds.find((id) => rootRef(s, id) === ref);
  if (!rootId || !rel) return { rel };
  let parent: ID | null = null;
  let node: FileNode | undefined;
  for (const name of rel.split("/")) {
    node = childrenOf(s, rootId, parent).find((n) => n.name === name);
    if (!node) return { rootId, rel };
    parent = node.id;
  }
  return { node, rootId, rel };
}

/** Angeheftete Elemente (Schnellzugriff) in diesen Ablagen: übers Konto und die nur dieses Geräts */
export function favoritesOf(s: State, rootIds: ID[]): FileNode[] {
  const set = new Set(rootIds);
  const out = new Map<ID, FileNode>();
  for (const f of where(s.files, (x) => !!x.favorite && set.has(x.rootId) && !isInTrash(s, x))) out.set(f.id, f);
  for (const e of accountList(s)) {
    const { node } = resolve(s, e, rootIds);
    if (node && !isInTrash(s, node)) out.set(node.id, node);
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, "de"));
}

/** Favoriten übers Konto, deren Knoten dieses Gerät noch nicht kennt (zum Nachladen aus dem Datei-Index) */
export function missingFavorites(s: State, rootIds: ID[]): { rootId: ID; rel: string }[] {
  const out: { rootId: ID; rel: string }[] = [];
  for (const e of accountList(s)) {
    const r = resolve(s, e, rootIds);
    if (!r.node && r.rootId) out.push({ rootId: r.rootId, rel: r.rel });
  }
  return out;
}

/** Anheften bzw. lösen: übers Konto, wo die Ablage überall dieselbe ist, sonst am Knoten dieses Geräts */
export function setFavorite(s: State, ids: ID[], favorite: boolean) {
  let list = accountList(s);
  const before = list;
  for (const id of ids) {
    const node = nodeById(s, id);
    if (!node) continue;
    const key = favoriteKey(s, node);
    if (key) {
      list = list.filter((x) => x !== key);
      if (favorite) list = [...list, key];
      delete node.favorite;
    } else node.favorite = favorite || undefined;
  }
  if (list !== before) updatePersonalSetup(s, { fileFavorites: list.length ? list : undefined });
}

/**
 * Favoriten, die dieses Gerät vor 0.1.21 am Knoten gemerkt hat, ins Konto übernehmen (nur ergänzen, nie einen
 * Favoriten eines anderen Geräts entfernen). Liefert die Zahl übernommener; 0 = nichts zu tun.
 */
export function adoptDeviceFavorites(s: State): number {
  const list = personalSetupOf(s).fileFavorites ?? [];
  const add: string[] = [];
  const moved: FileNode[] = [];
  for (const f of where(s.files, (x) => !!x.favorite)) {
    const key = favoriteKey(s, f);
    if (!key) continue;
    moved.push(f);
    if (!list.includes(key) && !add.includes(key)) add.push(key);
  }
  if (!moved.length) return 0;
  if (add.length) updatePersonalSetup(s, { fileFavorites: [...list, ...add] });
  for (const f of moved) {
    const node = nodeById(s, f.id);
    if (node) delete node.favorite;
  }
  return moved.length;
}
