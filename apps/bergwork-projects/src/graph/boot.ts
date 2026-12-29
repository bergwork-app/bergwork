// Verdrahtung in der App (main.tsx): vor dem ersten Bild nur `offerSignIn()` (Anmeldung und Zustimmung sind sofort
// bedienbar), `bootGraph()` erst nach dem gemalten Bild (#264) – der eigentliche Abgleich (graph/sync und alles dahinter,
// gut 80 kB gzip, dazu bis zu 3 s Warten auf die Sync-Ordner) hielt sonst das erste Bild auf. Er wird nur geladen, wenn es
// eine Anmeldung gibt – die reine Demo der Web-Vorschau braucht ihn nicht. Projektfenster: `bootGraph()` vor dem Bild
// (nur Lesen, graph/follower.ts).
// Tauri → Anmeldung über die Rust-Schicht; Web-Vorschau nur mit Mock (`VITE_GRAPH_MOCK=http://127.0.0.1:4545`
// beim Bauen oder `?graphMock=http://127.0.0.1:4545` in der Adresse), sonst bleibt die Vorschau reine Demo.

import { t } from "../i18n";
import { isTauri } from "@tauri-apps/api/core";
import type { ID, State } from "../domain/types";
import { getBlob, putBlob } from "../domain/blobs";
import { plainMailHere } from "../features/mail/sendMode";
import { accountPrefs } from "../domain/account-prefs";
import { followsMainWindow, platform } from "../platform";
import { filesync, onlineHere, plattenAnlage } from "../platform/filesync-here";
import { nativeCommand, registerMicrosoftConsent, registerMicrosoftSignIn } from "../platform/session";
import * as store from "../store/store";
import { openDialog, toast } from "../store/ui";
import { ladenBeginnt, ladenEndet } from "../store/laden";
import { leseFehler } from "../store/lesestand";
import { getNav, onNavContext } from "../store/nav";
import { localStorageKv, mockAuth, tauriAuth } from "./auth";
import { base64ToBytes, bytesToBase64 } from "./http";
import type { GraphSync } from "./sync";
import type { GraphAuthProvider } from "./types";

let current: GraphSync | null = null;
let currentAuth: GraphAuthProvider | null = null;
let booting: Promise<GraphSync | null> | null = null;
let offered = false;

export function graphSync(): GraphSync | null {
  return current;
}

/** Anmeldung (Konfiguration, Admin-Zustimmung) – für „Vollen Umfang freischalten“ */
export function graphAuth(): GraphAuthProvider | null {
  return currentAuth;
}

/** Anmeldung dieser Umgebung, einmal (Tauri → Rust-Schicht, Web-Vorschau nur mit Mock) */
function authHere(): GraphAuthProvider | null {
  if (currentAuth) return currentAuth;
  const mockUrl = (import.meta.env.VITE_GRAPH_MOCK as string | undefined) || (typeof location !== "undefined" ? new URLSearchParams(location.search).get("graphMock") : null);
  // Mock: Konto wählbar (`?graphUser=<adresse>`, Tests mit zwei Personen am selben Mandanten)
  const mockUser = typeof location !== "undefined" ? (new URLSearchParams(location.search).get("graphUser") ?? undefined) : undefined;
  currentAuth = isTauri() ? tauriAuth() : mockUrl ? mockAuth(mockUrl, mockUser) : null;
  return currentAuth;
}

/**
 * Vor dem ersten Bild (Hauptfenster, main.tsx): „Mit Microsoft anmelden“ und die Zustimmung schon anbieten – sie warten
 * selbst auf den Abgleich, der erst nach dem Bild startet (#264). Ohne das zeigte die Anmeldeseite im ersten Bild nur
 * „Demo starten“, und die Zustimmung (firstrun/Consent.tsx liest sie beim Einhängen) fehlte ganz.
 */
export function offerSignIn(): void {
  const auth = authHere();
  if (!auth || followsMainWindow || offered) return;
  offered = true;
  // Die Hülle zeigt den gespeicherten Stand bereits vor dem Start des Abgleichs.
  if (store.getMode() === "real" && store.getState().graph?.account) ladenBeginnt("start");
  registerAccess(auth, async () => {
    const sync = await bootGraph();
    // i18n-ignore (Fehler ohne Abgleich: kommt nur, wenn der Start selbst scheiterte, und hat dort schon einen Hinweis)
    if (!sync) throw new Error("Microsoft 365 nicht gestartet");
    return sync;
  });
}

/** Abgleich starten (einmal; gleichzeitige Aufrufe warten auf denselben Start, ein gescheiterter darf neu versucht werden) */
export function bootGraph(): Promise<GraphSync | null> {
  if (current) return Promise.resolve(current);
  booting ??= startGraph().catch((error) => {
    booting = null;
    // still: Bei einem erneuten Fehler bleibt die Meldung mit der Aktion sichtbar.
    leseFehler(new Map([["*", { grund: t("loading.failed"), erneut: () => void bootGraph().catch(() => undefined) }]]));
    ladenEndet("start");
    throw error;
  });
  return booting;
}

async function startGraph(): Promise<GraphSync | null> {
  const auth = authHere();
  if (!auth) return null;
  // Projektfenster: kein eigener Abgleich, nur Lesen mit derselben Anmeldung (graph/follower.ts)
  if (followsMainWindow) {
    // Sichtbarkeit ans Hauptfenster melden: dort pulsen Ablage und Planner nur, solange ein Fenster sichtbar ist
    void Promise.all([import("../platform/app-visible"), import("../store/fenster-start")]).then(([v, f]) => v.startVisibilityReporter(f.label)).catch(() => undefined);
    current = (await import("./follower")).followerGraph(auth);
    return current;
  }
  const { startGraphSync, deviceBackups } = await import("./sync");
  const visibility = await import("../platform/app-visible");
  if (!platform.caps.mobile) void visibility.startVisibilityLeader();
  // Bibliotheken, die der OneDrive-Client hier synchronisiert: dort sucht der Abgleich die Firmen-Einrichtung
  // (inkl. nur teilweise synchronisierter Ordner). Vor dem ersten Abgleich abwarten (höchstens 3 s), sonst sucht der erste
  // Abgleich eines neuen Kollegen ohne sie und meldet „keine Einrichtung“ (Rückmeldung 23.11.)
  let libraries: string[] = [];
  const read = platform.files
    ?.syncRoots()
    .then((roots) => void (libraries = roots.filter((r) => r.kind === "sharepoint" && r.url).map((r) => r.url!)))
    // still: Anmeldehilfe (Mandant/Konto vorschlagen): ohne sie fragt die Anmeldung
    .catch(() => undefined);
  if (read) await Promise.race([read, new Promise((r) => setTimeout(r, 3000))]);
  if (current) return current;
  current = startGraphSync(
    {
      getState: store.getState,
      onStateChange: store.onStateChange,
      applyExternal: store.applyExternal,
      startReal: store.startReal,
      getMode: store.getMode,
      mutate: store.mutate,
      // Desktop: Stand je Konto sichern, wieder anbieten, löschen (graph/device-backups.ts, mit dem Abgleich nachgeladen)
      ...(isTauri() ? deviceBackups(store) : {}),
      // Zustand mit Zusage „steht auf der Platte“ (Merker vor `POST …/send`): nur wo die Rust-Seite mit fsync schreibt
      ...(platform.journal?.durable ? { persistDurably: store.persistDurably } : {}),
    },
    {
      auth,
      kv: localStorageKv(),
      blob: async (key, laden) => {
        const b = (await getBlob(key)) ?? (laden && key.startsWith("local:") ? await (await filesync()).ladeLokal(key) : undefined);
        return b ? bytesToBase64(new Uint8Array(await b.arrayBuffer())) : null;
      },
      plainMail: plainMailHere,
      storeBlob: (b64, mime) => putBlob(new Blob([base64ToBytes(b64) as BlobPart], { type: mime })),
      // Mobil gibt es keinen Sync-Ordner: Projektdateien laufen direkt über OneDrive/SharePoint. Desktop: Ablagen ohne
      // lokalen Ordner auf diesem Gerät ebenso (Bibliothek nicht synchronisiert, Sync-Ordner nicht zuzuordnen)
      openProject: () => getNav().projectId,
      onlineRoots: (s: State) => (platform.caps.mobile || !platform.caps.localFiles ? new Set<ID>(s.fileRoots.filter((r) => r.storage).map((r) => r.id)) : onlineHere(s)),
      // Desktop: neue Ordner online zuerst (#346); die Platte legt sie nur an, wo der Sync-Eintrag nicht feststellbar ist
      localSync: (s: State) => (platform.caps.mobile || !platform.caps.localFiles ? new Set<ID>() : plattenAnlage(s)),
      syncedLibraries: () => libraries,
      // `.bergwork/personen.json`: Gerätename und Fassung; Handy/Browser haben keine synchronisierte Hauptablage
      device: () => ({ name: platform.info.hostName || undefined, version: platform.info.version || undefined, localFiles: !platform.caps.mobile && !!platform.caps.localFiles }),
      // Gerätebericht fürs Team (#340): nur Geräte mit lokalen Ablagen (dort kann die Synchronisierung falsch stehen).
      // Geschrieben und gelesen über die Bibliothek „berg:work-Daten“ (#344); ohne sie keine Berichte
      ...(platform.caps.mobile || !platform.caps.localFiles ? {} : { geraeteBericht: (g: string) => import("../features/ablagen/bericht").then((m) => m.eigenerBericht(g)) }),
      // Einstellungen, Ansichten und Chat-Stand folgen dem Konto (OneDrive-App-Ordner)
      prefs: accountPrefs(),
      foregroundOnly: platform.caps.mobile,
      // Desktop: 15-s-Pulse nur, solange ein Fenster der App sichtbar ist (minimiert/Infobereich: Minutentakt reicht)
      ...(platform.caps.mobile ? {} : { visible: visibility.appVisible, onShown: visibility.onAppShown }),
      // Anderes Konto angemeldet: nie still wechseln – Rückfrage (Schließen = beim bisherigen Konto bleiben)
      decideSwitch: (info) => new Promise((resolve) => openDialog({ type: "account-switch", ...info, resolve })),
      // Dasselbe Konto kommt zurück und hat Ausstehendes hinterlassen: wiederherstellen? (Schließen = später wieder fragen)
      restoreWarning: message => toast(message),
      decideRestore: (info) => new Promise((resolve) => openDialog({ type: "account-restore", ...info, resolve })),
      // Außenwirkung (domain/aussen.ts): wie Outlook „Absage/Aktualisierung senden?“ – Schließen nimmt eine Handlung zurück, Getipptes bleibt
      decideAussen: (info) => import("../features/calendar/aussen-frage").then((m) => new Promise((resolve) => m.askAussen(info, resolve, () => resolve("later")))),
    },
  );
  // Projekt geöffnet: frisch lesen (Projektleitung u. a. von Kollegen, Rückmeldung 23.11.2026)
  onNavContext((ctx) => void (ctx.projectId && current?.refreshProject(ctx.projectId)));
  const sync = current;
  if (!offered) registerAccess(auth, async () => sync!);
  return current;
}

/** Anmeldung und Zustimmung anbieten; `sync` liefert den (ggf. noch startenden) Abgleich */
function registerAccess(auth: GraphAuthProvider, sync: () => Promise<GraphSync>) {
  registerMicrosoftSignIn(async () => {
    await (await sync()).login();
  });
  registerMicrosoftConsent({
    pending: async () => (await auth.pending?.()) ?? null,
    check: async () => {
      const account = await auth.checkConsent?.();
      if (!account) return false;
      await (await sync()).adopt(account);
      return true;
    },
    consentSelf: async (hint) => {
      // ohne wartende Anmeldung ist es die normale Anmeldung (Admins stimmen dort gleich für die Firma zu)
      if (!auth.consentSelf || !(await auth.pending?.().catch(() => null))) return void (await (await sync()).login());
      await (await sync()).adopt(await auth.consentSelf(hint));
    },
    // still: Anmeldehilfe (Mandant/Konto vorschlagen): ohne sie fragt die Anmeldung
    tenantOf: async (email) => (await auth.tenantOf?.(email).catch(() => null)) ?? null,
    // still: Anmeldehilfe (Mandant/Konto vorschlagen): ohne sie fragt die Anmeldung
    accountHint: async () => (await auth.accountHint?.().catch(() => null)) ?? null,
  });
}
