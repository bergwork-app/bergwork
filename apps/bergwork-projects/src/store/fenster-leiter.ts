// Hauptfenster als Führung der Projektfenster (src-tauri/src/fenster.rs, platform/fenster.ts).
//
// Üblicher Weg bei Desktop-Apps aus Web-Technik mit mehreren Fenstern (Slack, Electron + Redux): ein führender Store,
// die anderen Fenster sind Abbilder; Änderungen der Abbilder gehen an die Führung, die Führung verteilt den Stand.
// Das Hauptfenster bleibt so der einzige Ort für Abgleich mit Microsoft 365, Dateiwächter, Index, Speichern,
// Automationen und Rückgängig – nichts läuft doppelt.
//
// Ablauf (Tauri-Ereignisse `bw-fenster:*`):
// 1. Projektfenster → `hallo`. Die Führung schickt Ausstehendes an die schon offenen Fenster, speichert sofort, hält
//    weiteres Schreiben an und antwortet `stand` mit der Nummer des Stands (`rev`). Das Fenster liest den gespeicherten
//    Stand wie beim Start und meldet `geladen` (Schreiben geht weiter).
// 2. Jede Änderung im Hauptfenster: höchstens einmal je Bild ein `aenderungen` an alle mit den Patches seit dem letzten
//    (`diff` nutzt die geteilte Struktur, kostet also so viel wie die Änderung), der neuen Nummer, den übernommenen
//    Änderungen je Fenster (`acks`) und dem Verlauf (Rückgängig möglich?).
// 3. Projektfenster → `aenderung` (Patches einer eigenen Änderung) bzw. `verlauf` (Rückgängig/Wiederholen) bzw.
//    `aufruf` (Microsoft-365-Befehle, die nur hier laufen) bzw. `hauptfenster` (Ort außerhalb des Projekts zeigen).
// 4. Ohne offene Projektfenster rechnet die Führung nichts (kein `diff`, kein Ereignis).

import { emit, emitTo, listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { applyFromWindow, canRedo, canUndo, flush, getMode, getState, onStateChange, redo, undo, undoLabel } from "./store";
import { holdWrites } from "../platform/persist";
import { diff, type Patch } from "./patches";
import type { State } from "../domain/types";
import { appLog } from "../platform/applog";
import { onTransfersChange, sharedTransfers } from "../platform/transfers";
import { allowDelete } from "../domain/delete-guard";

export interface Batch {
  /** Nummer des Stands nach diesem Schub */
  rev: number;
  patches: Patch[];
  /** je Projektfenster: höchste übernommene eigene Änderung */
  acks: Record<string, number>;
  history: { canUndo: boolean; canRedo: boolean; undoLabel?: string };
  /** neuer Stand im Ganzen (Demo zurückgesetzt, abgemeldet): Fenster lädt neu bzw. schließt */
  reset?: "reload" | "close";
}

export interface Hello {
  label: string;
  /** Fenster der Entwurfs-Einträge (features/mail/draftJournal.ts `journalOwner`); fehlt bei „geladen“ */
  owner?: string;
}
export interface Change {
  label: string;
  id: number;
  kind: "mutate" | "external";
  name: string;
  patches: Patch[];
  undoable: boolean;
  /** im Fenster bestätigte Löschungen (domain/delete-guard `allowDelete`) */
  allow?: string[];
  /** davon „Endgültig löschen“ (Laufwerk ohne Papierkorb) */
  permanent?: string[];
}

const followers = new Map<string, { ack: number; release?: () => void; owner?: string }>();
let rev = 0;
/** zuletzt an die Fenster geschickter Stand (null: kein Fenster offen, nichts zu rechnen) */
let sent: State | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let dirty = false;
let resetKind: Batch["reset"];
let started = false;
/** Hauptfenster wurde geschlossen, solange Projektfenster offen waren: nur versteckt */
let closedHidden = false;

/** Gibt es offene Projektfenster? (Schließen des Hauptfensters versteckt es dann nur) */
export const hasProjectWindows = () => followers.size > 0;

/** Hauptfenster schließen, während Projektfenster offen sind: verstecken und später wirklich schließen */
export function noteMainClosed(): void {
  closedHidden = true;
}

/** Hauptfenster wieder da (aus einem Projektfenster, Infobereich, zweiter Start): bleibt offen, wenn das letzte
 * Projektfenster schließt */
function mainShown() {
  closedHidden = false;
}

function schedule(now = false) {
  dirty = true;
  if (now) {
    clearTimeout(timer);
    timer = undefined;
    return send();
  }
  // höchstens einmal je Bild; ohne Bilder (Fenster versteckt) per Zeitgeber
  timer ??= setTimeout(send, 16);
}

function send() {
  clearTimeout(timer);
  timer = undefined;
  if (!followers.size || !dirty) return;
  dirty = false;
  const state = getState();
  const patches = sent && sent !== state && !resetKind ? diff(sent, state) : [];
  sent = state;
  rev += 1;
  const acks: Record<string, number> = {};
  for (const [label, f] of followers) acks[label] = f.ack;
  const batch: Batch = { rev, patches, acks, history: { canUndo: canUndo(), canRedo: canRedo(), undoLabel: undoLabel() } };
  if (resetKind) batch.reset = resetKind;
  resetKind = undefined;
  void emit("bw-fenster:aenderungen", batch).catch((error) => appLog("warn", "fenster", `Stand nicht verteilt: ${String(error)}`)); // i18n-ignore (Ereignisname/Protokoll)
}

// Kopieren/Verschieben auf der Platte (Übertragungsliste): an die eigenen Fenster weitergeben, höchstens alle 150 ms
let transfersTimer: ReturnType<typeof setTimeout> | undefined;
let transfersSent = "";
function sendTransfers(force = false) {
  clearTimeout(transfersTimer);
  transfersTimer = undefined;
  if (!followers.size) return;
  const list = sharedTransfers();
  const key = JSON.stringify(list);
  if (!force && key === transfersSent) return;
  transfersSent = key;
  // still: Fenster-Ereignis bzw. Senden vorher: im Zweifel wartet die Änderung in der Warteschlange
  void emit("bw-fenster:uebertragungen", list).catch(() => undefined); // i18n-ignore (Ereignisname)
}

async function hello(label: string, owner?: string) {
  // Ausstehendes an die schon offenen Fenster, damit die Nummer genau den gleich gespeicherten Stand beschreibt
  if (followers.size) schedule(true);
  followers.get(label)?.release?.();
  const release = holdWrites(`fenster:${label}`);
  followers.set(label, { ack: 0, release, owner });
  sent = getState();
  const at = rev;
  try {
    await flush();
  } catch (error) {
    appLog("warn", "fenster", `Speichern vor dem Projektfenster: ${String(error)}`); // i18n-ignore (Ereignisname/Protokoll)
  }
  await emitTo(label, "bw-fenster:stand", { rev: at, mode: getMode(), history: { canUndo: canUndo(), canRedo: canRedo(), undoLabel: undoLabel() } });
  if (sharedTransfers().length) sendTransfers(true);
}

function bye(label: string) {
  const f = followers.get(label);
  if (!f) return;
  f.release?.();
  followers.delete(label);
  // Mail-Entwurf des Fensters, der hier nicht mehr ankam (Fenster zu mitten in der Tipp-Pause, Absturz): zurückholen –
  // nur seine Einträge, nicht die anderer noch offener Fenster (Hauptfenster, weitere Projekt- bzw. Bereichsfenster)
  const owner = f.owner;
  if (owner !== "main") void import("../features/mail/draftJournal").then((m) => m.recoverDrafts(owner ? { onlyOwner: owner } : { skipOwner: "main" })).catch((error) => void import("../platform/session").then((m) => m.startFailed("entwuerfe", error)));
  if (followers.size) return;
  sent = null;
  clearTimeout(timer);
  timer = undefined;
  // Hauptfenster war nur versteckt (geschlossen, während Projektfenster offen waren): jetzt wirklich schließen –
  // es speichert und bleibt nur bei Automationen im Hintergrund (platform/session.ts)
  if (closedHidden) {
    closedHidden = false;
    void import("@tauri-apps/api/window").then((m) => m.getCurrentWindow().close());
  }
}

/** Befehle, die nur das Hauptfenster ausführen kann (Speichern, Microsoft-365-Warteschlange) */
const calls: Record<string, (args: unknown) => Promise<unknown>> = {
  "update.save": async () => (await import("../platform/update")).saveBeforeUpdate(),
  "graph.syncNow": async () => (await import("../graph/boot")).graphSync()?.syncNow(),
  "graph.flush": async () => void (await (await import("../graph/boot")).graphSync()?.flush()),
  "graph.rebuild": async () => (await (await import("../graph/boot")).graphSync()?.rebuild()) ?? "offline",
  "graph.restoreDoc": async (where) => (await (await import("../graph/boot")).graphSync()?.restoreDoc(where as never)) ?? null,
  "graph.recheckDocs": async () => (await import("../graph/boot")).graphSync()?.recheckDocs(),
  "mail.sendPending": async (id) => {
    const sync = (await import("../graph/boot")).graphSync();
    if (!sync?.status().account) return true;
    // still: Fenster-Ereignis bzw. Senden vorher: im Zweifel wartet die Änderung in der Warteschlange
    await sync.flush().catch(() => null);
    return sync.queue.sendPending(String(id));
  },
};

/** Einmal je Hauptfenster: auf Projektfenster hören (beim Öffnen des ersten bzw. nach dem Start, falls noch welche offen sind) */
export async function listenForWindows(): Promise<void> {
  if (started) return;
  started = true;
  onStateChange((_prev, _next, source) => {
    if (!followers.size) return;
    if (source === "reset") resetKind = getState().signedIn ? "reload" : "close";
    schedule();
  });
  onTransfersChange(() => {
    if (followers.size) transfersTimer ??= setTimeout(sendTransfers, 150);
  });
  // nur Ereignisse an das Hauptfenster (ohne Ziel hörte es auch alles, was an Projektfenster geht)
  const mine = { target: "main" };
  await Promise.all([
    listen<Hello>("bw-fenster:hallo", (e) => void hello(e.payload.label, e.payload.owner), mine),
    listen<Hello>("bw-fenster:geladen", (e) => {
      const f = followers.get(e.payload.label);
      f?.release?.();
      if (f) f.release = undefined;
    }, mine),
    listen<Change>("bw-fenster:aenderung", (e) => { // i18n-ignore (Ereignisname/Protokoll)
      const c = e.payload;
      const f = followers.get(c.label);
      if (!f) return;
      try {
        if (c.allow?.length) allowDelete(c.allow);
        if (c.permanent?.length) allowDelete(c.permanent, true);
        applyFromWindow(c.kind, c.name, c.patches, c.undoable);
      } catch (error) {
        appLog("error", "fenster", `Änderung aus dem Projektfenster nicht übernommen: ${String(error)}`); // i18n-ignore (Ereignisname/Protokoll)
      }
      f.ack = Math.max(f.ack, c.id);
      schedule();
    }, mine),
    listen<{ label: string; op: "undo" | "redo" }>("bw-fenster:verlauf", (e) => {
      const done = e.payload.op === "undo" ? undo() : redo();
      schedule(true);
      void emitTo(e.payload.label, "bw-fenster:verlauf-ok", { op: e.payload.op, label: done ?? null });
    }, mine),
    listen<{ label: string; id: number; name: string; args: unknown }>("bw-fenster:aufruf", async (e) => {
      const { label, id, name, args } = e.payload;
      const fn = calls[name];
      try {
        if (!fn) throw new Error(`unbekannter Aufruf ${name}`);
        await emitTo(label, "bw-fenster:antwort", { id, ok: true, value: (await fn(args)) ?? null });
      } catch (error) {
        await emitTo(label, "bw-fenster:antwort", { id, ok: false, error: String(error) });
      }
    }, mine),
    listen<{ hash: string; tab?: boolean }>("bw-fenster:hauptfenster", (e) => {
      mainShown();
      // „Zurück ins Hauptfenster“: der Ort wird wieder Tab (am Ende, aktiv, gleicher Reiter; store/tabs.ts)
      if (e.payload.tab && e.payload.hash) {
        // über store/nav.ts (Startpfad): nav und tabs hier zu laden machte aus nav einen eigenen Start-Chunk
        window.dispatchEvent(new CustomEvent("bw-fenster-als-tab", { detail: e.payload.hash }));
      } else if (e.payload.hash && location.hash !== e.payload.hash) location.hash = e.payload.hash;
      // still: Fenster-Ereignis bzw. Senden vorher: im Zweifel wartet die Änderung in der Warteschlange
      void invoke("fenster_haupt_zeigen").catch(() => undefined);
    }, mine),
    listen<{ label: string }>("bw-fenster:tschuess", (e) => bye(e.payload.label), mine),
    listen<string>("bw-fenster:zu", (e) => bye(e.payload), mine),
  ]);
  void import("@tauri-apps/api/window").then((m) => m.getCurrentWindow().onFocusChanged((e) => e.payload && mainShown()));
  // Hauptfenster neu geladen, während Projektfenster offen sind: sie melden sich neu an (laden neu)
  const open = await invoke<string[]>("fenster_liste").catch(() => [] as string[]);
  if (open.length) await emit("bw-fenster:neu-anmelden", null);
}
