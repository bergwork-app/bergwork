// Strg K über den Datei-Index (nachgeladen, nicht im Startpfad): Dateinamen aus allen Ablagen (nicht nur, was gerade
// im Zustand steht) und Treffer in Dateiinhalten (lokaler Index + Microsoft 365, features/files/contents). Liefert nur
// Daten; Symbole und Gruppen setzt Palette.tsx.

import type { ID, State } from "../domain/types";
import { rootById, rootLabel } from "../domain/files";
import { fileIndex, indexedRoots, nodesFor, searchIndex } from "../platform/fileindex";
import { navigate } from "../store/nav";
import { nodeAt, resolveHit, searchContents, type ContentHit, type ContentResult } from "../features/files/contents/engine";
import { getState } from "../store/store";
import { openAppLink } from "../features/m365/OpenIn";
import { t } from "../i18n";
import "../i18n/suche";
import { noteFileOpen, type RecentFile } from "../store/recent";
import { explicitQuery, looksLikeCoordinate, readingLabel, systemLabel } from "../features/files/contents/coords";
import { requestOpenHit } from "../features/files/contents/jump";
import type { CoordFound, CoordHit, CoordReading } from "../platform/types";
import { platform } from "../platform";

/**
 * Nur Entwicklung und Ende-zu-Ende-Test: Treffer des Datei-Index vorgeben (die Web-Vorschau hat keinen Index, die
 * Koordinaten- und PDF-Suche läuft in Rust). `globalThis.__bwTestIndex = { coords, contents }`; im ausgelieferten Bau
 * nur unter Testautomatisierung (`navigator.webdriver`, wie der Testzugang aus #254), sonst fällt das weg.
 */
interface TestIndex {
  coords?: CoordFound;
  contents?: ContentHit[];
}
const testIndex = (): TestIndex | undefined => (import.meta.env.DEV || platform.info?.e2e || navigator.webdriver ? (globalThis as { __bwTestIndex?: TestIndex }).__bwTestIndex : undefined);

export interface PaletteFile {
  /** Rolle|Pfad bzw. Knoten-ID */
  id: string;
  /** Knoten, der schon im Zustand steht (Treffer der normalen Suche nicht doppelt zeigen) */
  nodeId?: ID;
  kind: "file" | "folder" | "content" | "coord";
  title: string;
  hint?: string;
  run: () => void;
  /** eigene Gruppe (Koordinaten: mit geratenem System) */
  group?: string;
  /** statt zu öffnen die Eingabe so umschreiben (andere Deutung einer Koordinate) */
  query?: string;
  /** Ort in der Ablage (Projekt und Pfad in der Zeile, Vorschau) */
  rootId?: ID;
  rel?: string;
  /** Inhaltstreffer: Fundstellen (Ausschnitt, Seite) */
  hit?: ContentHit;
  /** Koordinatentreffer mit gesuchtem Punkt (Abstand, Karte) */
  coord?: { hit: CoordHit; reading: CoordReading };
}

function openNode(s: State, id: ID) {
  const node = s.files.find((f) => f.id === id);
  const root = node && rootById(s, node.rootId);
  if (!node || !root) return;
  noteFileOpen(s, node);
  if (root.kind === "project" && root.projectId) navigate({ projectId: root.projectId, tab: "files", item: id });
  else navigate({ scope: root.kind === "company" ? "company" : "personal", tab: "files", item: id });
}

function hintOf(s: State, rootId: ID | undefined, rel: string | undefined): string {
  const root = rootId ? rootById(s, rootId) : undefined;
  const folder = rel?.split("/").slice(0, -1).join(" › ") ?? "";
  return [root ? rootLabel(s, root) : "", folder].filter(Boolean).join(" › ");
}

/** Namen aus dem Index (Desktop); ohne Index nichts (die normale Suche hat den Zustand schon) */
async function names(s: State, q: string, limit: number): Promise<PaletteFile[]> {
  const api = fileIndex();
  const roots = indexedRoots(s.fileRoots.map((r) => r.id));
  if (!api || !roots.length) return [];
  // still: Index nicht bereit: die Suche zeigt Treffer aus dem Zustand
  const found = await searchIndex(api, q, { roots }, limit).catch(() => null);
  return (found?.items ?? []).map((it) => {
    const known = nodeAt(s, it.rootId, it.rel);
    return {
      id: `${it.rootId}|${it.rel}`,
      nodeId: known?.id,
      kind: it.kind === "folder" ? "folder" : "file",
      title: it.name,
      hint: hintOf(s, it.rootId, it.rel),
      rootId: it.rootId,
      rel: it.rel,
      run: () => void nodesFor([it]).then(([id]) => id && openNode(getState(), id)),
    } satisfies PaletteFile;
  });
}

/** Inhalte: die ersten Treffer, sobald die lokale Suche (bzw. Microsoft 365) antwortet */
function contents(s: State, q: string, limit: number, onUpdate: (hits: ContentHit[]) => void, isStale: () => boolean): Promise<void> {
  const needle = q.trim().toLowerCase();
  const fake = (testIndex()?.contents ?? []).filter((h) => h.spots.some((p) => p.parts.join("").toLowerCase().includes(needle)));
  return searchContents(s, q, { rootIds: s.fileRoots.map((r) => r.id) }, (r: ContentResult) => onUpdate([...fake, ...r.hits].slice(0, limit)), isStale);
}

/**
 * Zuletzt geöffnete Datei (Strg K ohne Eingabe): im Zustand gleich, sonst über den Index wiederfinden (nach einem
 * Neustart stehen nur gezeigte Ordner im Zustand); nicht mehr da: ihren Ort öffnen.
 */
export async function openRecentFile(f: RecentFile): Promise<void> {
  if (getState().files.some((x) => x.id === f.id)) return openNode(getState(), f.id);
  const api = fileIndex();
  // still: Index nicht bereit: die Suche zeigt Treffer aus dem Zustand
  const item = api && f.rel ? await api.stat(f.rootId, f.rel).catch(() => null) : null;
  const [id] = item ? await nodesFor([item]) : [];
  if (id && getState().files.some((x) => x.id === id)) return openNode(getState(), id);
  navigate(f.projectId ? { projectId: f.projectId, tab: "files" } : { scope: f.scope ?? "personal", tab: "files" });
}

/** `limit`: Namen bzw. Inhalte je Abschnitt (ohne Filter einer mehr als gezeigt – „Alle zeigen“, Palette.tsx) */
/** Koordinate (#181): Dateien an dieser Stelle; Gruppe nennt das geratene System, andere Deutungen schreiben um */
async function coordItems(s: State, q: string, limit: number): Promise<PaletteFile[]> {
  const api = fileIndex();
  const roots = indexedRoots(s.fileRoots.map((r) => r.id));
  const fake = testIndex()?.coords;
  if (!looksLikeCoordinate(q) || (!fake && (!api?.coordSearch || !roots.length))) return [];
  // still: Index nicht bereit: die Suche zeigt die anderen Treffer
  const found = fake ?? (await api!.coordSearch!(q, roots, limit).catch(() => null));
  const reading = found?.readings[found.chosen];
  if (!found || !reading) return [];
  const group = `${t("suche.coords")} · ${readingLabel(reading)}`;
  const hits = found.hits.map(
    (h): PaletteFile => ({
      id: `g:${h.rootId}|${h.rel}`,
      kind: "coord",
      group,
      title: h.name,
      hint: [hintOf(s, h.rootId, h.rel), systemLabel(h.system), h.distance > 0 ? t("suche.coordNear", { m: Math.round(h.distance) }) : ""].filter(Boolean).join(" · "),
      rootId: h.rootId,
      rel: h.rel,
      coord: { hit: h, reading },
      run: () => void resolveHit(getState(), { key: `${h.rootId}|${h.rel}`, rootId: h.rootId, rel: h.rel, name: h.name, source: "local", ocr: false, unit: "none", spots: [], more: 0 }).then((id) => id && openNode(getState(), id)),
    }),
  );
  const others = found.readings.filter((_, i) => i !== found.chosen).map((o): PaletteFile => ({ id: `g:as:${o.system}`, kind: "coord", group, title: t("suche.coordAs", { system: systemLabel(o.system) }), hint: explicitQuery(o), query: explicitQuery(o), run: () => undefined }));
  return [...hits, ...others];
}

export function paletteFiles(q: string, limit: number, onUpdate: (items: PaletteFile[]) => void, isStale: () => boolean): void {
  const s = getState();
  let fromIndex: PaletteFile[] = [];
  let fromContents: PaletteFile[] = [];
  let fromCoords: PaletteFile[] = [];
  const emit = () => !isStale() && onUpdate([...fromIndex, ...fromCoords, ...fromContents]);
  void coordItems(s, q.trim(), limit).then((items) => {
    fromCoords = items;
    if (items.length) emit();
  });
  void names(s, q, limit).then((items) => {
    fromIndex = items;
    emit();
  });
  if (q.trim().length < 2) return;
  void contents(
    s,
    q,
    limit,
    (hits) => {
      fromContents = hits.map((h) => {
        const spot = h.spots[0];
        return {
          id: `c:${h.key}`,
          kind: "content",
          title: h.name,
          hint: spot ? spot.parts.join("").slice(0, 90) : hintOf(s, h.rootId, h.rel),
          rootId: h.rootId,
          rel: h.rel,
          nodeId: h.nodeId,
          hit: h,
          run: () => void openHitAt(h, 0),
        } satisfies PaletteFile;
      });
      emit();
    },
    isStale,
  // still: Index nicht bereit: die Suche zeigt Treffer aus dem Zustand
  ).catch(() => undefined);
}

export const contentsGroup = () => t("suche.paletteContents");

/**
 * Inhaltstreffer an der Fundstelle öffnen (#246): Dateien-Reiter mit der großen Vorschau, Fundstellen-Leiste und – bei
 * PDF – der Seite (features/files/contents/jump.ts `requestOpenHit`). Nur online bei Microsoft 365: im Browser.
 */
export async function openHitAt(h: ContentHit, spot: number): Promise<void> {
  const id = await resolveHit(getState(), h);
  if (!id) return void (h.webUrl && openAppLink(h.webUrl));
  requestOpenHit({ nodeId: id, hit: h, spot });
  openNode(getState(), id);
}

/** Datei aus einem Treffer (Ablage + Pfad bzw. Knoten) öffnen bzw. ihren Knoten holen */
export async function nodeOfHit(rootId: ID | undefined, rel: string | undefined, nodeId?: ID): Promise<ID | undefined> {
  const s = getState();
  if (nodeId && s.files.some((f) => f.id === nodeId)) return nodeId;
  if (!rootId || !rel) return undefined;
  const known = nodeAt(s, rootId, rel);
  if (known) return known.id;
  return (await resolveHit(s, { key: `${rootId}|${rel}`, rootId, rel, name: rel.split("/").pop() ?? rel, source: "local", ocr: false, unit: "none", spots: [], more: 0 })) ?? undefined;
}

export function openFileNode(id: ID): void {
  openNode(getState(), id);
}
