// Suchbereich: welche Ordner Index, Inhaltssuche und Texterkennung von selbst lesen (Rückmeldung 23.11.2026, Anlass:
// VermCAD-Kartencache `Intern/Programme/VermCad/resource/.maps` in der Firmenbibliothek). Gezeigt wird alles;
// Programm-, Cache- und Systemordner werden nur beim Öffnen gelesen, eine Ebene. Dieselbe Regelliste
// (`search-exclude.json`) liest der Index (src-tauri/src/scope.rs); was die Seite hier entscheidet, gilt dort gleich.
//
// Der eine Baustein für den Schalter „In Suche aufnehmen“, auf zwei Ebenen:
// - ganzes Laufwerk unter „Dieser PC“: nur beim Öffnen gelesen, bis es aufgenommen ist (`DriveRef.search`, Rust: Rolle
//   ohne Ort, `browse`);
// - einzelner Ordner einer Ablage bzw. eines aufgenommenen Laufwerks: aufnehmen bzw. ausnehmen (`FileRoot.search`,
//   Pfade relativ zur Ablage; Rust: `scope.rs`). Ein aufgenommenes Laufwerk folgt darin denselben Regeln
//   (`$Recycle.Bin`, `AppData` bleiben draußen). Abstimmung: interne Notiz search-exclusions.

import rules from "./search-exclude.json";
import type { FileNode, FileRoot, ID, State } from "./types";
// klein und im Startpfad gebraucht (platform/filesync.ts): liegen in domain/files.ts, damit diese Regeln nachgeladen werden
import { browseOnly, searchOverrides } from "./files";
export { browseOnly, searchOverrides };

const FOLDERS = new Set(rules.folders);
const EXECUTABLES = new Set(rules.executables);

/** Ordner nach den Standardregeln ausnehmen (Punkt-Ordner, versteckt/System, Programm-, Cache-, Systemnamen)? */
export function defaultExcluded(name: string, hidden = false): boolean {
  if (rules.dotFolders && name.startsWith(".")) return true;
  if (rules.hiddenFolders && hidden) return true;
  return FOLDERS.has(name.toLowerCase());
}

/** Ausführbare bzw. Programmdatei (nie Inhaltssuche/Texterkennung) */
export function isExecutable(name: string): boolean {
  const dot = name.lastIndexOf(".");
  return dot > 0 && EXECUTABLES.has(name.slice(dot + 1).toLowerCase());
}

const norm = (rel: string) => rel.split("/").filter(Boolean).join("/");
const same = (a: string, b: string) => norm(a).toLowerCase() === norm(b).toLowerCase();


/** Ausdrücklicher Eintrag genau an diesem Ordner: true = aufgenommen, false = ausgenommen */
function explicit(root: FileRoot, rel: string): boolean | undefined {
  if (root.search?.include?.some((x) => same(x, rel))) return true;
  if (root.search?.exclude?.some((x) => same(x, rel))) return false;
  return undefined;
}

/** Ordnerkette von der Wurzel bis `node` (ohne Wurzel) mit Pfad relativ zur Ablage */
function chain(s: State, node: FileNode): { name: string; rel: string; hidden: boolean }[] {
  const out: FileNode[] = [];
  for (let n: FileNode | undefined = node; n; n = n.parentId ? s.files.find((f) => f.id === n!.parentId) : undefined) out.unshift(n);
  let rel = "";
  return out.map((n) => {
    rel = rel ? `${rel}/${n.name}` : n.name;
    return { name: n.name, rel, hidden: !!n.hidden };
  });
}

/**
 * Liegt der Ordner (bzw. die Datei) im Suchbereich? Wie der Index: ein ausdrücklicher Eintrag gilt an seinem Ordner
 * und vererbt sich nach unten; sonst nehmen die Standardregeln einen Ordner samt Inhalt aus.
 */
export function inSearch(s: State, root: FileRoot | undefined, node: FileNode | null): boolean {
  if (!root) return true;
  if (browseOnly(root)) return false;
  if (!node) return explicit(root, "") !== false;
  let excluded = explicit(root, "") === false;
  const parts = chain(s, node);
  for (const [i, p] of parts.entries()) {
    const isFolder = i < parts.length - 1 || node.kind === "folder";
    if (!isFolder) return !excluded && !isExecutable(p.name);
    const own = explicit(root, p.rel);
    excluded = own === undefined ? defaultExcluded(p.name, p.hidden) || excluded : !own;
  }
  return !excluded;
}

/** Würde der Ordner ohne eigenen Eintrag im Suchbereich liegen? */
function inheritedInSearch(s: State, root: FileRoot, node: FileNode, rel: string): boolean {
  const own = { include: root.search?.include?.filter((x) => !same(x, rel)), exclude: root.search?.exclude?.filter((x) => !same(x, rel)) };
  return inSearch(s, { ...root, search: own }, node);
}

/** „In Suche aufnehmen“ ein/aus für einen Ordner (`nodeId` null = die Ablage bzw. das Laufwerk selbst); nur so viele
 * Einträge wie nötig */
export function setInSearch(s: State, rootId: ID, nodeId: ID | null, on: boolean) {
  const root = s.fileRoots.find((r) => r.id === rootId);
  if (!root) return;
  if (nodeId === null) {
    // ganzes Laufwerk: nur beim Öffnen bzw. im Index
    if (root.drive) {
      if (on) root.drive.search = true;
      else delete root.drive.search;
    }
    return;
  }
  const node = s.files.find((f) => f.id === nodeId);
  if (node?.kind !== "folder") return;
  const rel = chain(s, node).at(-1)?.rel ?? "";
  const include = (root.search?.include ?? []).filter((x) => !same(x, rel));
  const exclude = (root.search?.exclude ?? []).filter((x) => !same(x, rel));
  const base = inheritedInSearch(s, root, node, rel);
  if (on && !base) include.push(rel);
  if (!on && base) exclude.push(rel);
  if (include.length || exclude.length) root.search = { ...(include.length ? { include } : {}), ...(exclude.length ? { exclude } : {}) };
  else delete root.search;
}

