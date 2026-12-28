// Sitzung der App: Start des Desktop-Teils (Dateiabgleich, Speichern beim Schließen) und Anmeldewege.
// Microsoft 365 (E2) meldet hier seine Anmeldung an: `registerMicrosoftSignIn(async () => { … startReal(state) })`.

import { useSyncExternalStore } from "react";
import { recordEarly } from "../features/automations/early";
import { afterFirstPaint } from "./after-paint";
import { logMark } from "./applog";
import { flush, whenHydrated } from "../store/store";
import { platform } from "./index";
// Dateiabgleich nachgeladen (#253): `startDesktop` läuft nach dem ersten Bild, der Abgleich gehört nicht in den Startpfad
const filesync = () => import("./filesync");
import { followsMainWindow } from "./index";
import { tauriAufruf } from "./seite";

let microsoftSignIn: (() => Promise<void>) | null = null;
const listeners = new Set<() => void>();

/** Anmeldung mit Microsoft (Graph-Anbindung). Ohne Anmeldung zeigt die App nur „Demo starten“. */
export function registerMicrosoftSignIn(handler: (() => Promise<void>) | null) {
  microsoftSignIn = handler;
  for (const l of listeners) l();
}

export function useMicrosoftSignIn(): (() => Promise<void>) | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => microsoftSignIn,
  );
}

/** Rust-Befehl ohne @tauri-apps/api (Anmeldeseite; die Bibliothek bliebe sonst ganz im Startpfad) */
export function nativeCommand<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const internals = tauriAufruf();
  return internals ? internals.invoke(cmd, args) : Promise.reject(new Error("Tauri"));
}

// ---------------------------------------------------------------- Freigabe der IT (zweistufige Anmeldung)

/** Konto nach Stufe 1 der Anmeldung (Name, Adresse, Mandant) */
export interface PendingAccount {
  name: string;
  email: string;
  tenantId: string;
}

/** Was die IT-Seite (onboarding/firstrun/Consent.tsx) von der Anmeldung braucht; graph/boot.ts meldet es an */
export interface MicrosoftConsent {
  pending(): Promise<PendingAccount | null>;
  /** still prüfen; true = angemeldet (Abgleich läuft) */
  check(): Promise<boolean>;
  /** Nebenweg: im Browser selbst zustimmen; danach angemeldet */
  consentSelf(hint?: string): Promise<void>;
  tenantOf(email: string): Promise<string | null>;
  accountHint(): Promise<string | null>;
}

let microsoftConsent: MicrosoftConsent | null = null;

export function registerMicrosoftConsent(api: MicrosoftConsent | null) {
  microsoftConsent = api;
}

export function getMicrosoftConsent(): MicrosoftConsent | null {
  return microsoftConsent;
}

let started = false;

/**
 * Hauptfenster direkt nach dem Rendern (main.tsx, #264): ab jetzt eigene Änderungen aufzeichnen (#258), dann erst nach dem
 * gemalten Bild den Abgleich (`bootGraph`) und den übrigen Start – vorher lief beides vor dem ersten sichtbaren Bild.
 * Was in der Lücke zugeordnet, angelegt … wird, spielt die Engine beim Start nach (session-early.test.ts).
 */
export async function startAfterFirstFrame(bootGraph: () => Promise<unknown>): Promise<void> {
  recordEarly();
  await afterFirstPaint();
  logMark("after first paint");
  await bootGraph();
  await startDesktop();
}

/** Nach dem ersten Rendern: Dateiabgleich starten, beim Schließen des Fensters alles speichern */
export async function startDesktop(): Promise<void> {
  if (started) return;
  started = true;
  if (platform.kind === "tauri") routeLinksToSystem();
  if (platform.info.e2e) await exposeTestApi();
  // Projektfenster: nur das Fenster selbst (Abgleich, Wächter, Speichern, Automationen laufen im Hauptfenster;
  // Zeigen, Titel und Lage: store/fenster-folger.ts `startProjectWindow`, aus main.tsx)
  // Dateien: kein eigener Abgleich, aber Öffnen und „Im Explorer zeigen“ (platform/filesync.ts `startFileViewer`)
  if (followsMainWindow) return (await filesync()).startFileViewer();
  // eigene Änderungen bis zum Start der Automationen merken (features/automations/early.ts)
  recordEarly();
  await platform.window?.onCloseRequested(async () => {
    // offene Mail-Entwürfe: Ungespeichertes der letzten Tipp-Pause jetzt sichern
    await import("../features/mail/draftJournal").then((m) => m.flushOpenDrafts()).catch(() => undefined);
    await flush();
    await (await filesync()).settled();
    await flush();
    // Projektfenster offen: Hauptfenster nur verstecken, die App läuft für sie weiter (store/fenster-leiter.ts);
    // es schließt wirklich, sobald das letzte Projektfenster zu ist
    const windows = await import("../store/fenster-leiter");
    if (windows.hasProjectWindows()) {
      windows.noteMainClosed();
      return true;
    }
    // Automationen laufen weiter: nur verstecken (Symbol im Infobereich, src-tauri/src/background.rs)
    return (await platform.background?.keep().catch(() => false)) ?? false;
  });
  // Projektfenster: Abgleich zwischen den Fenstern bereithalten (auch nach dem Neuladen, falls noch welche offen sind)
  if (platform.kind === "tauri" && !platform.caps.mobile) void import("../store/fenster-leiter").then((m) => m.listenForWindows()).catch((error) => startFailed("fenster", error));
  // Abgleich ändert den Zustand (Immer kopiert ihn ganz): erst, wenn die großen Bereiche im Leerlauf geparst sind
  await whenHydrated();
  // Updates aus der App (docs/RELEASE.md): prüft verzögert im Hintergrund – nicht hinter dem übrigen Start (Abgleich,
  // Automationen): bis dahin hieß „Nach Updates suchen“ sonst „aktualisiert sich nicht selbst“ (Martin, 23.11.2026)
  if (platform.kind === "tauri" && !platform.caps.mobile) void import("./update").then((m) => m.startUpdates()).catch((error) => startFailed("update", error));
  // Mail-Entwürfe, die beim letzten Mal (Absturz, Fenster zu) nicht mehr im Zustand ankamen (features/mail/draftJournal.ts)
  await import("../features/mail/draftJournal").then((m) => m.recoverDrafts()).catch((error) => startFailed("entwuerfe", error));
  await filesync()
    .then((m) => m.startFileSync())
    .catch((error) => startFailed("dateien", error));
  // Downloads-Ordner aus der Systemabfrage (zählt am eigenen Namen, domain/downloads.ts); nachgeladen, nicht im Startpfad
  if (platform.files && !platform.caps.mobile) void import("./downloads-folder").then((m) => m.detectDownloadsFolder()).catch((error) => startFailed("downloads", error));
  // REST + MCP der Desktop-App: Anfragen laufen über dieselben Domänenfunktionen (src/features/api)
  if (platform.kind === "tauri" && !platform.caps.mobile) await import("../features/api/runtime").then((m) => m.startApiBridge()).catch((error) => startFailed("schnittstelle", error));
  // Automationen (docs/AUTOMATIONEN.md): Ereignisse und Zeitpläne auf diesem Gerät; mobil nur Läufe von Hand
  await import("../features/automations/engine").then((m) => m.startAutomations({ background: !(platform.kind === "tauri" && platform.caps.mobile) })).catch((error) => startFailed("automationen", error));
}

/** Teil der App nicht gestartet: sichtbar als Hinweis (platform/hinweis-melden.ts, nachgeladen) */
export function startFailed(teil: import("./hinweis-melden").StartTeil, error: unknown) {
  void import("./hinweis-melden").then((m) => m.meldeStart(teil, error)).catch(() => console.error(teil, error));
}

/**
 * `window.open` (auch aus Bibliotheken) öffnet im Systembrowser bzw. Microsoft-Programm über die eine Stelle
 * (platform/external-link.ts); Tauri öffnet keine neuen Webview-Fenster. Klicks auf Links in Dokumenten führt
 * features/locate/looks.ts `installLinkRouter` (App.tsx, in jedem Fenster) – nicht mehr hier (#297).
 */
function routeLinksToSystem() {
  window.open = ((url?: string | URL) => {
    if (url) void import("./external-link").then((m) => m.openAppLink(String(url)));
    return null;
  }) as typeof window.open;
}

/** Nur im Ende-zu-Ende-Test: Zustand lesen/ändern, ohne native Dialoge (Ordnerwahl) bedienen zu müssen */
async function exposeTestApi() {
  const [store, files, workspace, sync, ui, update, updateState] = await Promise.all([import("../store/store"), import("../domain/files"), import("../domain/workspace"), import("./filesync"), import("../store/ui"), import("./update"), import("./update-state")]);
  (window as unknown as { __bergworkTest: unknown }).__bergworkTest = { store, files, workspace, sync, platform, ui, update, updateState };
}
