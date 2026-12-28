// Projektfenster, Start Schritt 1 (main.tsx, vor dem Laden des gespeicherten Stands): beim Hauptfenster anmelden.
// Das Hauptfenster speichert, hält das Schreiben an und nennt die Nummer des gespeicherten Stands
// (store/fenster-leiter.ts). Nachrichten, die vor dem Umschalten des Stores kommen, werden gesammelt und dann an
// store/fenster-folger.ts weitergereicht. Bewusst ohne Store, Patches und Oberfläche: main.tsx lädt dieses Modul vor
// allem anderen, geteilte Abhängigkeiten würden den Startpfad in mehr Dateien zerlegen (scripts/bundle-budget.mjs).

import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { windowItem, windowProject, windowScope } from "../platform";

export const label = getCurrentWindow().label;
/** nur Ereignisse an dieses Fenster (ohne Ziel hörte es auch die Antworten an andere Projektfenster) */
const mine = { target: label };

export type Kind = "aenderungen" | "neu-anmelden" | "verlauf-ok";
export interface Stand {
  rev: number;
  history: { canUndo: boolean; canRedo: boolean; undoLabel?: string };
}

const early: { kind: Kind; payload: unknown }[] = [];
let sink: ((kind: Kind, payload: unknown) => void) | null = null;
let stand: Stand | null = null;

/** Angesagter Stand (nach `handshake`) */
export const announced = () => stand;

/** Ab jetzt Nachrichten an `fn` (vorher gekommene zuerst, in Reihenfolge) */
export function connect(fn: (kind: Kind, payload: unknown) => void): void {
  sink = fn;
  for (const m of early.splice(0)) fn(m.kind, m.payload);
}

export async function handshake(): Promise<void> {
  let answer: (v: Stand) => void = () => undefined;
  const answered = new Promise<Stand>((resolve) => (answer = resolve));
  const deliver = (kind: Kind) => (e: { payload: unknown }) => (sink ? sink(kind, e.payload) : early.push({ kind, payload: e.payload }));
  // erst hören, dann melden
  await Promise.all([
    listen<Stand>("bw-fenster:stand", (e) => answer(e.payload), mine),
    listen("bw-fenster:aenderungen", deliver("aenderungen"), mine), // i18n-ignore (Ereignisname)
    listen("bw-fenster:neu-anmelden", deliver("neu-anmelden"), mine),
    listen("bw-fenster:verlauf-ok", deliver("verlauf-ok"), mine),
    listen<{ id: number; ok: boolean; value?: unknown; error?: string }>(
      "bw-fenster:antwort",
      (e) => {
        const call = calls.get(e.payload.id);
        calls.delete(e.payload.id);
        if (e.payload.ok) call?.resolve(e.payload.value);
        else call?.reject(new Error(e.payload.error));
      },
      mine,
    ),
  ]);
  // `owner` wie features/mail/draftJournal.ts `journalOwner` (dort nicht importiert: Startpfad ohne Store)
  await emitTo("main", "bw-fenster:hallo", { label, owner: windowProject ?? (windowScope ? `bereich:${windowScope}` : windowItem ? `objekt:${windowItem.kind}:${windowItem.id}` : "main") });
  const reply = await Promise.race([answered, new Promise<null>((resolve) => setTimeout(() => resolve(null), 15_000))]);
  if (!reply) throw new Error("Hauptfenster antwortet nicht"); // i18n-ignore (Protokoll, Fehlerbild zeigt es)
  stand = reply;
}

// ---------------------------------------------------------------- Aufrufe ans Hauptfenster

const calls = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
let callId = 0;

/** Befehl im Hauptfenster ausführen (Microsoft-365-Warteschlange, store/fenster-leiter.ts `calls`) */
export function callLeader<T>(name: string, args?: unknown): Promise<T> {
  callId += 1;
  const id = callId;
  return new Promise<T>((resolve, reject) => {
    calls.set(id, { resolve: resolve as (v: unknown) => void, reject });
    void emitTo("main", "bw-fenster:aufruf", { label, id, name, args: args ?? null }).catch(reject);
    setTimeout(() => {
      if (!calls.delete(id)) return;
      reject(new Error(`Hauptfenster antwortet nicht (${name})`)); // i18n-ignore (Protokoll)
    }, 60_000);
  });
}

/** Ort außerhalb dieses Projekts (anderes Projekt, Bereich) im Hauptfenster zeigen */
export function showInMain(hash: string): void {
  void emitTo("main", "bw-fenster:hauptfenster", { hash });
}

/** „Zurück ins Hauptfenster“: dort wieder als Tab öffnen, dann dieses Fenster schließen */
export async function backToMain(hash: string): Promise<void> {
  await emitTo("main", "bw-fenster:hauptfenster", { hash, tab: true });
  await getCurrentWindow().close();
}
