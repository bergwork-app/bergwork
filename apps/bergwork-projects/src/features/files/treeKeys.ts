// Aufgeklappte Ordner im Baum links (#252, Rückmeldung 27.11.2026: zugeklappte Ordner links werden nicht gemerkt und
// klappen wieder auf). Gemerkt je Gerät über stabile Schlüssel – Ablage und
// Pfad im Ort (`p|<ablage>|Ordner/Unterordner`) –, nicht über Knoten-IDs: lokale Ordner bekommen beim Einlesen eine
// zufällige ID (platform/localfs.ts), nach neuem Einlesen, „Neu laden“ oder auf einem anderen Fenster wäre der Stand weg.
// Feste Einträge (`quick`, `projects`, `thispc`, `root|<ablage>`) bleiben, wie sie sind.

import type { FileNode, ID, State } from "../../domain/types";
import { ancestorsOf, childrenOf, nodeById } from "../../domain/files";

const PREFIX = "p|";
/** Höchstens so viele gemerkte Ordner je Baum (älteste fallen zuerst heraus) */
export const MAX_KEYS = 400;

/** Stabiler Schlüssel eines Ordners: Ablage und Pfad */
export function folderKey(s: State, n: FileNode): string {
  return `${PREFIX}${n.rootId}|${[...ancestorsOf(s, n).map((a) => a.name), n.name].join("/")}`;
}

/** Schlüssel → Ablage und Namen der Ordner; null bei anderen Einträgen */
export function parseFolderKey(key: string): { rootId: ID; names: string[] } | null {
  if (!key.startsWith(PREFIX)) return null;
  const at = key.indexOf("|", PREFIX.length);
  if (at < 0) return null;
  return { rootId: key.slice(PREFIX.length, at), names: key.slice(at + 1).split("/").filter(Boolean) };
}

/** Ordner zu einem Schlüssel, soweit er eingelesen ist (Namen ohne Groß-/Kleinschreibung wie unter Windows) */
export function folderOfKey(s: State, key: string): FileNode | undefined {
  const k = parseFolderKey(key);
  if (!k || !k.names.length) return undefined;
  let parent: ID | null = null;
  let node: FileNode | undefined;
  for (const name of k.names) {
    const lower = name.toLowerCase();
    node = childrenOf(s, k.rootId, parent).find((f) => f.kind === "folder" && f.name.toLowerCase() === lower);
    if (!node) return undefined;
    parent = node.id;
  }
  return node;
}

/**
 * Gemerkter Stand → Schlüssel. Ältere Stände (bis 0.1.44) trugen Knoten-IDs: wo der Ordner da ist, wird daraus der
 * Pfad; sonst fällt der Eintrag weg (`dropped`, fürs Protokoll). Über `MAX_KEYS` fallen die ältesten weg.
 */
export function stableKeys(s: State, keys: readonly string[]): { keys: string[]; dropped: number } {
  const fixed = new Set(["quick", "projects", "thispc", "thispc:seen"]);
  const out: string[] = [];
  let dropped = 0;
  for (const k of keys) {
    if (fixed.has(k) || k.startsWith("root|") || k.startsWith(PREFIX)) out.push(k);
    else {
      const n = nodeById(s, k);
      if (n?.kind === "folder") out.push(folderKey(s, n));
      else dropped += 1;
    }
  }
  const unique = [...new Set(out)];
  const over = Math.max(0, unique.length - MAX_KEYS);
  return { keys: unique.slice(over), dropped: dropped + over };
}
