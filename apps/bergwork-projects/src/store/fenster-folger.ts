// Projektfenster: Abbild des Stands im Hauptfenster (Gegenstück zu store/fenster-leiter.ts, Ablauf dort).
//
// Start (main.tsx): `fenster-start.ts` meldet sich vor dem Laden des gespeicherten Stands an (das Hauptfenster
// speichert und hält das Schreiben an), dann lädt der Store den Stand wie beim normalen Start, `attach()` übernimmt die
// inzwischen gekommenen Schübe und schaltet den Store auf Abbild (`setReplica`), `startProjectWindow()` zeigt das
// Fenster. Speichern, Abgleich, Wächter, Automationen und Erinnerungen laufen hier nicht (platform/session.ts, App.tsx).
// Nachgeladen aus App.tsx (`loadProjectWindow`): Store, Patches und Oberfläche sind dort schon geladen.

import { emit, emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { adoptLeaderState, getState, onStateChange, setReplica } from "./store";
import { addPending, applyBatch, mirrorOf, type Mirror } from "./fenster-abbild";
import type { Batch } from "./fenster-leiter";
import { flushOpenDrafts } from "../features/mail/draftJournal";
import { forwardConfirmations } from "../domain/delete-guard";
import { announced, connect, label, type Kind } from "./fenster-start";
import { toast } from "./ui";
import { t } from "../i18n";
import { appLog } from "../platform/applog";
import { placeKey, saveGeometry, savedGeometry, thisWindowPlace } from "../platform/fenster";
import { markTransfersSeen, setMirrored, type Transfer } from "../platform/transfers";
import { scopeTitle } from "../domain/selectors";

let mirror: Mirror | null = null;
let history: Batch["history"] = { canUndo: false, canRedo: false };
let nextId = 0;
let reloading = false;

function reload() {
  if (reloading) return;
  reloading = true;
  location.reload();
}

function onBatch(batch: Batch) {
  if (!mirror) return;
  if (batch.reset === "close") return void getCurrentWindow().close();
  if (batch.reset === "reload") return reload();
  const shown = applyBatch(mirror, { rev: batch.rev, patches: batch.patches, ack: batch.acks[label] ?? 0 });
  if (shown === "gap") {
    appLog("warn", "fenster", `Schub fehlt (${mirror.rev} → ${batch.rev}), Projektfenster lädt neu`); // i18n-ignore (Protokoll)
    return reload();
  }
  if (shown === null) return;
  history = batch.history;
  adoptLeaderState(shown);
}

function onMessage(kind: Kind, payload: unknown) {
  if (kind === "aenderungen") return onBatch(payload as Batch);
  if (kind === "neu-anmelden") return reload();
  const p = payload as { op: string; label: string | null };
  if (p.label) toast(t(p.op === "undo" ? "shell.undone" : "shell.redone", { l: p.label }));
}

/** Nach dem Laden des Stands: inzwischen gekommene Schübe übernehmen, Store auf Abbild schalten */
export function attach(): void {
  const stand = announced();
  history = stand?.history ?? history;
  mirror = mirrorOf(getState(), stand?.rev ?? 0);
  const confirmations = forwardConfirmations();
  setReplica({
    forward(kind, name, patches, undoable) {
      nextId += 1;
      addPending(mirror!, { id: nextId, patches });
      const { allow, permanent } = confirmations();
      void emitTo("main", "bw-fenster:aenderung", { label, id: nextId, kind, name, patches, undoable, ...(allow.length ? { allow } : {}), ...(permanent.length ? { permanent } : {}) }).catch((error) => { // i18n-ignore (Ereignisname)
        appLog("error", "fenster", `Änderung nicht ans Hauptfenster: ${String(error)}`); // i18n-ignore (Protokoll)
        reload();
      });
    },
    undo: () => void emitTo("main", "bw-fenster:verlauf", { label, op: "undo" }),
    redo: () => void emitTo("main", "bw-fenster:verlauf", { label, op: "redo" }),
    history: () => history,
  });
  connect(onMessage);
  // Kopieren/Verschieben läuft im Hauptfenster: dessen Übertragungen hier zeigen
  // gespiegelte Übertragungen: was vor dem Öffnen dieses Fensters fertig war, ist hier nicht „neu fertig“ (#304)
  markTransfersSeen();
  void listen<Transfer[]>("bw-fenster:uebertragungen", (e) => setMirrored(e.payload), { target: label }); // i18n-ignore (Ereignisname)
  void emitTo("main", "bw-fenster:geladen", { label });
}

// ---------------------------------------------------------------- Fenster

/** Lage erst nach dem Ziehen/Ändern der Größe merken, nicht bei jedem Bild */
const GEOMETRY_DELAY = 400;

/** Nach dem ersten Bild: zeigen, Titel = Projekt bzw. Bereich, Größe/Lage merken, beim Schließen abmelden */
export async function startProjectWindow(): Promise<void> {
  const win = getCurrentWindow();
  const place = thisWindowPlace()!;
  const key = placeKey(place);
  // Titel in Taskleiste und Alt+Tab: Projektname bzw. eigener Name/Firmenname (folgt dem Umbenennen)
  let title = "";
  const retitle = () => {
    const s = getState();
    const name =
      place.kind === "project" ? s.projects.find((p) => p.id === place.id)?.name ?? ""
      : place.kind === "scope" ? scopeTitle(s, place.scope)
      : place.item === "task" ? s.tasks.find((t) => t.id === place.id)?.title ?? ""
      : s.events.find((e) => e.id === place.id)?.title ?? "";
    const next = name ? `${name} – berg:work Projects` : "berg:work Projects";
    if (next === title) return;
    title = next;
    document.title = next;
    // still: Projektfenster: Titel/Zeigen/Abmelden – das Hauptfenster merkt das Schließen selbst
    void win.setTitle(next).catch(() => undefined);
  };
  retitle();
  onStateChange((prev, next) => {
    if (prev.projects !== next.projects || prev.company !== next.company || prev.people !== next.people || prev.tasks !== next.tasks || prev.events !== next.events) retitle();
  });
  // Seite steht: zeigen (das Fenster ist unsichtbar angelegt, src-tauri/src/fenster.rs)
  await invoke("fenster_zeigen").catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const remember = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        const [pos, size, maximized, minimized] = await Promise.all([win.outerPosition(), win.innerSize(), win.isMaximized(), win.isMinimized()]);
        if (minimized) return;
        // maximiert: die Lage davor behalten (nur das Kennzeichen merken)
        const before = maximized ? savedGeometry(key) : null;
        saveGeometry(key, before ? { ...before, maximized: true } : { x: pos.x, y: pos.y, width: size.width, height: size.height, maximized });
      } catch {
        /* Fenster schon zu */
      }
    }, GEOMETRY_DELAY);
  };
  await Promise.all([win.onMoved(remember), win.onResized(remember)]);
  remember();
  await win.onCloseRequested(async () => {
    clearTimeout(timer);
    // offener Mail-Entwurf: Ungespeichertes jetzt an das Hauptfenster (vor dem Abmelden, Reihenfolge bleibt)
    flushOpenDrafts();
    // abmelden (das Hauptfenster hört auch auf das Schließen selbst)
    await emit("bw-fenster:tschuess", { label }).catch(() => undefined);
  });
}
