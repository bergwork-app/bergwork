// Inhaltssuche (Volltext/OCR) und Datei-Index als sichtbare Arbeit (platform/activity.ts). Die Rust-Seite meldet nur
// „neuer Stand“ (files-fulltext, files-index); der Stand wird gedrosselt gelesen und, solange etwas läuft, alle 3 s
// nachgesehen – nie je Datei. Dazu einmal beim Start ins Protokoll, was beim letzten Beenden noch lief.
// Nachgeladen nach dem Start (nicht im Startpfad), nur im Hauptfenster der Desktop-App.

import { startActivity, interruptedLastTime, type ActivityHandle } from "./activity";
import { fileIndex } from "./fileindex";
import { appLog } from "./applog";
import type { FileIndexApi, FulltextStatus, IndexRootStatus } from "./types";
import { t } from "../i18n";

const POLL_MS = 3000;

let started = false;

export function startActivityWatch(api: FileIndexApi | undefined = fileIndex()): () => void {
  const open = interruptedLastTime();
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (open.length) appLog("info", "aktivitaet", `beim letzten Beenden unterbrochen: ${open.map((a) => a.key).join(", ")}`);
  if (!api || started) return () => undefined;
  started = true;
  let fulltext: ActivityHandle | null = null;
  let peak = 0;
  const roots = new Map<string, ActivityHandle>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const applyFulltext = (st: FulltextStatus | null) => {
    const left = st?.enabled ? (st.pending ?? 0) + (st.ocrPending ?? 0) : 0;
    if (st?.enabled && st.error && !left) {
      fulltext?.fail(st.error);
      fulltext = null;
      return;
    }
    if (left > 0 && (st!.running || st!.paused)) {
      // Lesen im Leerlauf braucht Zeit: erst nach 5 s zeigen, hängt erst nach 10 min ohne Fortschritt
      fulltext ??= startActivity({ key: "fulltext", kind: "fulltext", showAfter: 5000, stallMs: 10 * 60_000, logArea: "volltext" });
      peak = Math.max(peak, left);
      fulltext.progress(peak - left, peak);
      fulltext.wait(st!.paused ? t(`activity.paused.${st!.paused}` as "activity.paused.busy") : undefined);
    } else if (fulltext) {
      fulltext.done();
      fulltext = null;
      peak = 0;
    }
  };

  const applyRoots = (all: IndexRootStatus[]) => {
    // ein Ort, eine Zeile: Projektordner in der Unternehmensablage (Bibliothek) werden mit ihr eingelesen – nur die
    // äußerste Ablage zeigen, nicht jedes Projekt darin
    const norm = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();
    const within = (r: IndexRootStatus, o: IndexRootStatus) => o !== r && [`${norm(o.path)}/`, `${norm(o.path)}\\`].some((x) => norm(r.path).startsWith(x));
    const building = all.filter((r) => r.building);
    const list = all.filter((r) => !r.building || !building.some((o) => within(r, o)));
    for (const r of list) {
      const job = roots.get(r.rootId);
      if (r.building) {
        const h = job ?? startActivity({ key: `index:${r.rootId}`, kind: "index", scope: r.path.split(/[\\/]/).filter(Boolean).pop(), showAfter: 3000, stallMs: 5 * 60_000, logArea: "index" });
        roots.set(r.rootId, h);
        h.progress(r.files);
        h.note(t("common.files2", { count: r.files }));
      } else if (job) {
        job.done();
        roots.delete(r.rootId);
      }
    }
    for (const [id, job] of roots) if (!list.some((r) => r.rootId === id)) (job.done(), roots.delete(id));
  };

  const check = async () => {
    timer = undefined;
    if (stopped) return;
    // still: Status des Index: nächster Takt
    applyFulltext(await api.fulltextStatus().catch(() => null));
    // still: Status des Index: nächster Takt
    applyRoots(await api.status().catch(() => []));
    if (fulltext || roots.size) timer = setTimeout(() => void check(), POLL_MS);
  };
  const soon = () => void (timer ??= setTimeout(() => void check(), 1500));
  const offs: Promise<() => void>[] = [api.onChange(soon)];
  if (api.onFulltext) offs.push(api.onFulltext(soon));
  soon();
  return () => {
    stopped = true;
    clearTimeout(timer);
    for (const o of offs) void o.then((f) => f());
    fulltext?.cancelled();
    for (const j of roots.values()) j.cancelled();
    roots.clear();
    started = false;
  };
}
