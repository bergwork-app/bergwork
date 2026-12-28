// Hineinziehen aus dem Windows-Explorer über echte Pfade (#305). Im `drop` reicht die Seite die gezogenen Einträge
// an WebView2 (`postMessageWithAdditionalObjects`); Rust kennt danach ihre Pfade (src-tauri/src/dropweg.rs), listet sie
// auf und kopiert sie selbst – lange Pfade (über 260 Zeichen) gehen, große Dateien laufen nicht durch den Speicher der
// App, der Fortschritt kommt in Bytes aus Rust. Ohne WebView2 bzw. ohne Ordner auf der Platte bleibt es beim Einlesen
// in der Seite (incoming.ts, upload.ts). Das Weiterreichen im Ereignis selbst steht in incoming.ts (`postDrop`, Startpfad).

import type { Resolution, Target } from "../../domain/files";
import { resolveTarget, rootById, rootLabel } from "../../domain/files";
import type { ID } from "../../domain/types";
import { getState } from "../../store/store";
import { platform } from "../../platform";
import { LOUD_BYTES, LOUD_ITEMS, removeTransfer, startTransfer } from "../../platform/transfers";
import { toast } from "../../store/ui";
import { t } from "../../i18n";
import "../../i18n/laufwerke";
import "../../i18n/auswahl";
import { meldeUnlesbar, unreadableNames, uploadClashes, uploadKey } from "./upload";
import { appLog } from "../../platform/applog";

/** Weg je Eintrag ins Protokoll (Leitstand 05:42), nur Nummer und Grund – nie Namen */
export function logWeg(n: number, weg: (i: number) => [weg: "rust" | "seite", grund: string]): void {
  for (let i = 0; i < n; i += 1) {
    const [w, g] = weg(i);
    appLog("info", "drop", `eintrag ${i + 1}/${n} weg=${w} grund=${g}`);
  }
}

export interface PfadUi {
  /** Rückfrage bei gleichen Namen; null = geschlossen */
  ask(names: string[]): Promise<Resolution | null>;
  /** Angekommenes auswählen (Namen im Zielordner) */
  select(names: string[]): void;
  /** Einträge ohne echten Pfad (Anhang aus Outlook, Datei aus einem ZIP-Fenster, Bild aus dem Browser): die Seite liest
   * sie selbst ein wie in 0.1.67 (Namen der obersten Einträge) */
  bySeite(names: string[]): void;
}

const norm = (p: string) => p.replace(/[\\/]+$/, "").replace(/\//g, "\\").toLowerCase();
const parentOf = (p: string) => norm(p).replace(/\\[^\\]*$/, "");
const baseOf = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? p;
/** Liegt `inner` in `outer` (oder ist es)? Windows-Pfade, ohne Rücksicht auf Groß-/Kleinschreibung */
const insidePath = (inner: string, outer: string) => norm(inner) === norm(outer) || norm(inner).startsWith(`${norm(outer)}\\`);

/** So lange wartet die Seite höchstens auf die Pfade (Leitstand 06:42; Rust `dropweg::WAIT` ebenso) */
export const PFAD_FRIST_MS = 3000;

/**
 * Über Pfade kopieren. Liefert false, wenn der Weg nicht geht (keine Pfade, kein Ordner auf der Platte) – dann übernimmt
 * das Einlesen in der Seite.
 */
export async function importDropped(id: string, names: string[], target0: Target, ui: PfadUi): Promise<boolean> {
  const files = platform.files;
  if (!files?.dropPaths || !files.dropList || !files.importPaths) return false;
  const { dropPaths, dropList, importPaths, copyProgress, copyCancel } = files;
  const target = resolveTarget(getState(), target0);
  const sync = await import("../../platform/filesync");
  const dest = sync.targetDirPath(target.rootId, target.parentId);
  if (!dest) return logWeg(names.length, () => ["seite", "kein-ordner-auf-der-platte"]), false;
  const s0 = getState();
  const zielName = (target.parentId ? s0.files.find((f) => f.id === target.parentId)?.name : undefined) ?? rootLabel(s0, rootById(s0, target.rootId));
  // keine stille Wartezeit (Leitstand 06:42): ab dem Loslassen steht der Eintrag in den Aktivitäten; er weicht dem
  // eigentlichen Kopieren bzw. dem Einlesen in der Seite
  const warten = startTransfer({ name: t("drives.copyingTo", { target: zielName }), kind: "copy", total: names.length, unit: "items" });
  let gewartet = false;
  const wartenEnde = () => {
    if (gewartet) return;
    gewartet = true;
    warten.done();
    removeTransfer(warten.id);
  };
  const mitPfaden = async (): Promise<boolean> => {
    let frist: ReturnType<typeof setTimeout> | undefined;
    const got = await Promise.race([dropPaths(id).catch(() => null), new Promise<null>((r) => (frist = setTimeout(() => r(null), PFAD_FRIST_MS)))]);
    clearTimeout(frist);
    if (!got?.length) return logWeg(names.length, () => ["seite", "keine-pfade-zeitablauf"]), false;
    // je Eintrag (Leitstand 04:47): mit echtem Pfad über Rust, ohne liest die Seite – ein gemischtes Ablegen geht.
    // Weicht der Name des Pfads vom Namen im Ablegen ab (WebView2 legt für ZIP/Outlook eine Zwischendatei an), liest
    // ebenfalls die Seite – sonst käme die Datei unter dem Namen der Zwischendatei an (Leitstand 05:12)
    const echt = got.map((p, i) => (p && names[i] !== undefined && baseOf(p) === names[i] ? p : null));
    const paths = echt.filter((p): p is string => !!p);
    const ohne = echt.map((p, i) => (p ? null : names[i])).filter((n): n is string => !!n);
    const inSich = paths.filter((p) => insidePath(dest, p));
    logWeg(names.length, (i) => (echt[i] ? (inSich.includes(echt[i]) ? ["rust", "ziel-in-quelle-abgelehnt"] : ["rust", "pfad"]) : [ "seite", got[i] ? "name-weicht-ab" : "kein-pfad"]));
    // die Seite erst nach der Rückfrage dieses Wegs (nie zwei Rückfragen zugleich, Leitstand 05:12)
    let seiteGestartet = false;
    const seite = () => {
      if (seiteGestartet || !ohne.length) return;
      seiteGestartet = true;
      ui.bySeite(ohne);
    };
    if (!paths.length) return seite(), true;
    // Ziel im Quellordner (A auf A/Unter): ablehnen wie der Explorer, nichts kopieren
    if (inSich.length) {
      // normale Meldung wie im Explorer: kein „unerwarteter Fehler“, kein Fehlerbericht (Windows-Abnahme 07:10, f8)
      toast(t("files.intoItself", { name: baseOf(inSich[0]!) }));
      paths.splice(0, paths.length, ...paths.filter((p) => !inSich.includes(p)));
      if (!paths.length) return seite(), true;
    }
    let list: Awaited<ReturnType<typeof dropList>>;
    let rels: string[];
    let resolution: Resolution | null;
    try {
      list = await dropList(paths);
      rels = list.filter((e) => !e.error).map((e) => e.rel);
      // Ordner hineingezogen, Ablage vom OneDrive-Client geführt: neue Ordner online zuerst (#346) – die Seite liest ein,
      // der Abgleich legt Ordner und Dateien darin in Microsoft 365 an, OneDrive bringt sie herunter
      if (rels.some((r) => r.includes("/")) && sync.ordnerOnlineZuerst(target.rootId)) {
        // i18n-ignore (Protokoll)
        appLog("info", "drop", `ordner online zuerst: ${paths.length} Einträge über die Seite`);
        wartenEnde();
        ui.bySeite(names);
        return true;
      }
      await sync.listForUpload(target, rels);
      // auf den eigenen Elternordner: Rust legt „A (2)“ an wie der Explorer – keine Rückfrage zu gleichen Namen
      const zweite = new Set(paths.filter((p) => parentOf(p) === norm(dest)).map((p) => baseOf(p).toLowerCase()));
      const clashes = uploadClashes(getState(), rels.filter((r) => !zweite.has(r.split("/")[0]!.toLowerCase())), target);
      resolution = clashes.length ? await ui.ask(clashes) : "keep-both";
    } catch (error) {
      // was ohne Pfad kam, geht trotzdem über die Seite (Leitstand 05:42)
      seite();
      throw error;
    }
    // Rückfrage geschlossen: der ganze Vorgang endet wie im Explorer, auch die Seite liest nichts (Leitstand 05:42)
    // i18n-ignore (Protokoll)
    if (!resolution) return appLog("info", "drop", "rückfrage geschlossen, nichts kopiert"), true;
    seite();
    const unreadable = list.filter((e) => e.error).map((e) => ({ path: e.rel, error: new Error(e.error) }));
    const total = list.reduce((n, e) => n + e.size, 0);
    const count = rels.filter((r) => !r.endsWith("/")).length;
    const cancel = copyCancel;
    wartenEnde();
    const handle = startTransfer({
      name: t("drives.copyingTo", { target: zielName }),
      kind: "copy",
      ...(total ? { total } : { total: Math.max(1, count), unit: "items" as const }),
      quiet: total < LOUD_BYTES && count < LOUD_ITEMS,
      cancel: cancel ? () => void cancel().catch(() => undefined) : undefined,
    });
    // Bytes zählt Rust mit (fsops `COPIED`); still: ohne Grundwert ab 0
    const base = (await copyProgress?.().catch(() => 0)) ?? 0;
    const timer = setInterval(() => {
      void copyProgress?.().then((n) => handle.progress(Math.min(total, n - base), total || undefined), () => undefined);
    }, 250);
    let res: Awaited<ReturnType<typeof importPaths>>;
    try {
      res = await importPaths(paths, dest, resolution);
    } catch (error) {
      clearInterval(timer);
      handle.fail(error);
      return true;
    }
    clearInterval(timer);
    await sync.rescanFolder(target.rootId, target.parentId);
    const failed = [...unreadable, ...res.failed.map(([path, error]) => ({ path, error: new Error(error) }))];
    if (res.canceled) toast(t("auswahl.copyCanceled"));
    // genau eine Meldung (wie #303): nichts angekommen → nur der Fehler in den Aktivitäten, sonst nur der Hinweis
    else if (!res.tops.length && failed.length) handle.fail(new Error(t("files.notReadable", { names: unreadableNames(failed) })));
    else {
      handle.done();
      if (failed.length) await meldeUnlesbar(failed);
    }
    if (res.tops.length) ui.select(res.tops);
    return true;
  };
  try {
    return await mitPfaden();
  } finally {
    wartenEnde();
  }
}

/** Knoten der angekommenen Namen im Zielordner */
export function nodesNamed(target0: Target, names: string[]): ID[] {
  const s = getState();
  const target = resolveTarget(s, target0);
  const want = new Set(names.map((n) => n.toLowerCase()));
  return s.files.filter((f) => f.rootId === target.rootId && f.parentId === target.parentId && !f.trashedAt && want.has(f.name.toLowerCase())).map((f) => f.id);
}
