// „Datei dazu“ aus dem Explorer (Etappe 4): Dateien, die nicht über Bergwork entstehen (Explorer, Scanner, anderes
// Programm, OneDrive von Kollegen), lösen Automationen mit `trigger: { event: "file.created" }` aus. Kein eigener
// Wächter: das Ort-Register (src-tauri/src/places.rs) meldet über `files-changed` die geänderten Ordner je Rolle;
// hier wird je Ordner der vorhandene Index gelesen und mit dem zuletzt Gesehenen verglichen.
//
// - Dieselbe Datei kommt für mehrere Rollen (Projektordner liegt in der Unternehmensablage): nach physischem Pfad
//   entdoppelt, die tiefste Rolle (das Projekt) gewinnt.
// - `materialize` (platform/filesync.ts) gibt der Datei ihre Zustands-ID – dieselbe wie bei einer in der App angelegten
//   Datei, also derselbe Ereignis-Schlüssel: nie doppelt.
// - Mehrere Geräte (OneDrive bringt die Datei auf jeden Rechner): Sperre in Microsoft 365 je Datei und Automation
//   (`lock` am Ereignis, engine.ts), das erste Gerät gewinnt.
// - Erster Blick auf einen Ordner: als neu gilt nur, was in den letzten 2 Minuten geändert wurde (ältere Dateien sind
//   Bestand). Danach zählt der Vergleich mit dem Gesehenen.
// - „Alles neu“ (`rel: null` nach Überlauf, Wächterfehler, neu aufgetauchtem Ordner): nicht überspringen, sondern
//   jeden schon gesehenen Ordner dieser Wurzel (und die Wurzel selbst) gegen den zuletzt gesehenen Stand vergleichen –
//   was dabei entstand, löst trotzdem aus (Florian: Auslöser müssen robust nachholen).

import type { ID, State } from "../../domain/types";
import type { IndexItem } from "../../platform/types";
import type { QueuedEvent } from "../../domain/automation-backlog";
import { eventKey } from "../../domain/automation-backlog";
import type { AutomationScope } from "../../domain/automations";

export const FRESH_MS = 2 * 60_000;

export interface ExplorerDeps {
  state(): State;
  /** lokaler Pfad einer Rolle auf diesem Gerät */
  rootPath(rootId: ID): string | null;
  list(rootId: ID, rel: string): Promise<IndexItem[]>;
  materialize(rootId: ID, items: IndexItem[]): Promise<Map<string, ID>>;
  /** Index-Einträge zu Pfaden (Rolle) */
  stats(rootId: ID, rels: string[]): Promise<(IndexItem | null)[]>;
  /** eingeschaltete Automationen auf „Datei dazu“ */
  automations(): { id: ID; scope: AutomationScope }[];
  now(): number;
}

/** Zuletzt gesehene Dateien je physischem Ordner (klein geschrieben), mit Rolle und Pfad zum erneuten Lesen */
const seen = new Map<string, { files: Map<string, number>; rootId: ID; rel: string }>();
export const __resetExplorer = () => seen.clear();

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** Ereignisse aus einem `files-changed`-Bündel (rein bis auf die Abfragen in `deps`) */
export async function explorerEvents(deps: ExplorerDeps, changes: { rootId: string; rel: string | null }[]): Promise<QueuedEvent[]> {
  const autos = deps.automations();
  if (!autos.length) return [];
  // je physischem Ordner die tiefste Rolle
  const byPlace = new Map<string, { rootId: ID; rel: string; depth: number }>();
  const add = (key: string, rootId: ID, rel: string, depth: number) => {
    const cur = byPlace.get(key);
    if (!cur || depth > cur.depth) byPlace.set(key, { rootId, rel, depth });
  };
  for (const c of changes) {
    const base = deps.rootPath(c.rootId);
    if (!base) continue;
    const root = norm(base);
    if (c.rel === null) {
      // alles neu: die Wurzel und jeder schon gesehene Ordner darunter, verglichen mit dem zuletzt Gesehenen
      add(root, c.rootId, "", root.length);
      for (const [place, rec] of seen) if (place.startsWith(`${root}/`)) add(place, rec.rootId, rec.rel, norm(deps.rootPath(rec.rootId) ?? "").length);
      continue;
    }
    add(norm(`${base}/${c.rel}`), c.rootId, c.rel, root.length);
  }
  const now = deps.now();
  const out: QueuedEvent[] = [];
  for (const [place, { rootId, rel }] of byPlace) {
    const items = (await deps.list(rootId, rel)).filter((i) => i.kind === "file");
    const before = seen.get(place)?.files;
    const fresh = items.filter((i) => (before ? !before.has(i.name.toLowerCase()) : now - i.mtimeMs < FRESH_MS));
    seen.set(place, { files: new Map(items.map((i) => [i.name.toLowerCase(), i.mtimeMs])), rootId, rel });
    if (!fresh.length) continue;
    const ids = await deps.materialize(rootId, fresh);
    const s = deps.state();
    const root = s.fileRoots.find((r) => r.id === rootId);
    for (const it of fresh) {
      const id = ids.get(it.rel);
      if (!id) continue;
      // Ort für die Sperre: in Microsoft 365 (gleich auf allen Geräten), sonst der Pfad auf diesem Gerät
      const where = root?.storage ? `${root.storage.url}|${root.storage.path}/${it.rel}` : `${place}/${it.name}`;
      for (const a of autos) out.push({ key: eventKey(a.id, "file.created", id), automationId: a.id, trigger: "file.created", target: { kind: "file", id }, at: new Date(now).toISOString(), depth: 0, lock: `${where}|${it.size}|${Math.round(it.mtimeMs)}` });
    }
  }
  return out;
}

/**
 * Seit dem gespeicherten Stand hinzugekommene Dateien (Ort-Register/Index: `files-added` nach Neustart bzw. „alles
 * neu“) als Ereignisse – dieselbe Kennung wie im laufenden Betrieb (materialize), also nie doppelt. Ob viele davon
 * erst nach Rückfrage laufen, entscheidet die Engine (Lawinenschutz).
 */
export async function addedEvents(deps: ExplorerDeps, rootId: ID, rels: string[]): Promise<QueuedEvent[]> {
  const autos = deps.automations();
  const base = deps.rootPath(rootId);
  if (!autos.length || !base || !rels.length) return [];
  const items = (await deps.stats(rootId, rels)).filter((i): i is IndexItem => !!i && i.kind === "file");
  if (!items.length) return [];
  // auch im laufenden Vergleich als gesehen merken (spätere Ordnermeldungen melden sie nicht noch einmal)
  for (const it of items) {
    const dir = it.rel.includes("/") ? it.rel.slice(0, it.rel.lastIndexOf("/")) : "";
    const rec = seen.get(norm(dir ? `${base}/${dir}` : base));
    rec?.files.set(it.name.toLowerCase(), it.mtimeMs);
  }
  const ids = await deps.materialize(rootId, items);
  const root = deps.state().fileRoots.find((r) => r.id === rootId);
  const at = new Date(deps.now()).toISOString();
  const out: QueuedEvent[] = [];
  for (const it of items) {
    const id = ids.get(it.rel);
    if (!id) continue;
    const where = root?.storage ? `${root.storage.url}|${root.storage.path}/${it.rel}` : `${norm(base)}/${it.rel.toLowerCase()}`;
    for (const a of autos) out.push({ key: eventKey(a.id, "file.created", id), automationId: a.id, trigger: "file.created", target: { kind: "file", id }, at, depth: 0, lock: `${where}|${it.size}|${Math.round(it.mtimeMs)}` });
  }
  return out;
}
