// Zahl „Einzusortieren“ am Desktop aus dem Datei-Index (Wahrheitsquellen-Plan Schritt 3, Karte #21): je markiertem
// Ordner die Dateien direkt darin laut Index (Rust `index.list`), nicht laut gespiegeltem Zustand – der kennt nur
// gezeigte Ordner, ein nie geöffneter „Scan-Eingang“ zählte 0. Nachgeladen nach dem Start, nur mit Index; ohne Index
// (Web, Handy, Tests) zählt domain/intake.ts weiter aus dem Zustand.
//
// Neu gezählt wird, wenn sich die Einträge oder Ablagen ändern und wenn der Index einer betroffenen Ablage nachführt –
// gedrosselt, nie je Datei. Die Zahlen sind eine Ableitung und werden nirgends gespeichert.

import { getState, refreshDerived, subscribe } from "../store/store";
import { intakeFolderIds, intakeTargets, setIntakeIndexSource, type IntakeTarget } from "../domain/intake";
import type { State } from "../domain/types";
import { fileIndex, onIndexChange } from "./fileindex";
import { hasLocalFiles } from "./filesync";
import type { FileIndexApi } from "./types";

const PAGE = 5000;
const SOON_MS = 400;

const keyOf = (t: Pick<IntakeTarget, "rootId" | "rel">) => `${t.rootId}|${t.rel.toLowerCase()}`;

/** Dateien direkt im Ordner laut Index (ohne versteckte); undefined = Index kennt Ablage bzw. Ordner nicht */
export async function countInIndex(api: FileIndexApi, rootId: string, rel: string): Promise<number | undefined> {
  let n = 0;
  for (let offset = 0; ; offset += PAGE) {
    const page = await api.list(rootId, rel, { offset, limit: PAGE }).catch(() => null);
    if (!page) return offset ? n : undefined;
    for (const it of page.items) if (it.kind === "file" && !it.hidden) n += 1;
    if (page.items.length < PAGE || offset + PAGE >= page.total) return n;
  }
}

let started = false;

export function startIntakeIndex(api: FileIndexApi | undefined = fileIndex()): () => void {
  if (!api || started) return () => undefined;
  started = true;
  const counts = new Map<string, number>();
  let version = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;
  let watched = new Set<string>();
  let lastInputs: unknown[] = [];

  setIntakeIndexSource({ count: (rootId, rel) => counts.get(keyOf({ rootId, rel })), version: () => version });

  const targets = (s: State) => intakeTargets(s, [...intakeFolderIds(s, "personal"), ...intakeFolderIds(s, "company")]);

  const recount = async () => {
    timer = undefined;
    if (stopped) return;
    if (running) return void (again = true);
    running = true;
    try {
      const all = targets(getState());
      // auch Ablagen, die (noch) keinen lokalen Ordner haben: meldet ihr Index sich, wird gezählt
      watched = new Set(all.map((t) => t.rootId));
      const list = all.filter((t) => hasLocalFiles(t.rootId));
      let changed = false;
      const keep = new Set<string>();
      for (const t of list) {
        const key = keyOf(t);
        keep.add(key);
        const n = await countInIndex(api, t.rootId, t.rel);
        if (stopped) return;
        if (n === undefined) {
          if (counts.delete(key)) changed = true;
        } else if (counts.get(key) !== n) {
          counts.set(key, n);
          changed = true;
        }
      }
      for (const key of [...counts.keys()]) if (!keep.has(key) && counts.delete(key)) changed = true;
      if (changed) {
        version += 1;
        refreshDerived();
      }
    } finally {
      running = false;
      if (again && !stopped) {
        again = false;
        soon();
      }
    }
  };
  const soon = () => void (timer ??= setTimeout(() => void recount(), SOON_MS));

  // Einträge bzw. Ablagen geändert (markiert, Ablage verbunden, Einstellungen von einem anderen Gerät)
  const offState = subscribe(() => {
    const s = getState();
    const inputs = [s.setup?.intakeFolders, s.personalSetup?.[s.me]?.intakeFolders, s.fileRoots];
    if (inputs.every((x, i) => x === lastInputs[i])) return;
    lastInputs = inputs;
    soon();
  });
  // Index einer betroffenen Ablage nachgeführt (Scan kommt an, Datei einsortiert)
  const offIndex = onIndexChange((rootId) => watched.has(rootId) && soon());
  soon();
  return () => {
    stopped = true;
    clearTimeout(timer);
    offState();
    offIndex();
    setIntakeIndexSource(null);
    started = false;
  };
}
