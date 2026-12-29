// Microsoft 365 im Projektfenster (platform/fenster.ts): Der Abgleich läuft nur im Hauptfenster. Das Projektfenster
// liest, was die Ansichten direkt holen (Mailinhalt, Anhänge, ältere Mails, Bilder im Chat, PDF aus Vorlage), über
// eine eigene Verbindung mit derselben Anmeldung (Rust-Schicht, ein Token für alle Fenster). Alles, was die
// Warteschlange des Abgleichs berührt (jetzt abgleichen, Senden zurückhalten), geht ans Hauptfenster. Den Stand der
// Anbindung (Konto, Ausstehendes) zeigt der Zustand selbst (`state.graph`, schreibt das Hauptfenster).

import type { GraphAccountInfo, GraphAuthProvider } from "./types";
import type { GraphSync, GraphSyncStatus } from "./sync";
import { tokenFuer } from "./auth";
import { createGraphHttp } from "./http";
import { createMailboxGate } from "./mailbox-gate";
import { getState } from "../store/store";
import { callLeader } from "../store/fenster-start";

const DEFAULT_BASE = "https://graph.microsoft.com/v1.0";

export function followerGraph(auth: GraphAuthProvider): GraphSync {
  // eigene Outlook-Ampel dieses Fensters (graph/mailbox-gate.ts; Projektfenster liest nur bei Bedarf)
  const gate = createMailboxGate();
  const http = (baseUrl: string) => createGraphHttp({ baseUrl, getToken: (force) => tokenFuer(auth, getState().graph?.account, force), gate, self: () => (getState().graph?.account as GraphAccountInfo | undefined)?.email });
  let transport = http(DEFAULT_BASE);
  // eigene Graph-Adresse (andere Microsoft-Cloud) wie im Hauptfenster aus der Anmeldung
  void auth
    .getConfig()
    .then((cfg) => {
      if (cfg.graphBaseUrl && cfg.graphBaseUrl !== DEFAULT_BASE) transport = http(cfg.graphBaseUrl);
    })
    // still: andere Microsoft-Cloud: ohne Antwort bleibt die Standardadresse wie im Hauptfenster
    .catch(() => undefined);
  const status = (): GraphSyncStatus => {
    const g = getState().graph;
    return {
      account: (g?.account as GraphAccountInfo | undefined) ?? null,
      capabilities: null,
      syncing: false,
      pending: g?.pending ?? 0,
      lastSync: g?.lastSync,
      error: g?.error,
      limited: g?.chatAccess?.limited ?? [],
      paused: g?.paused,
    };
  };
  const inMain = (): never => {
    throw new Error("Nur im Hauptfenster"); // i18n-ignore (Anmeldung gibt es im Projektfenster nicht)
  };
  return {
    login: async () => inMain(),
    cancelLogin: async () => undefined,
    adopt: async () => inMain(),
    refreshAccess: async () => status().account,
    logout: async () => inMain(),
    syncNow: () => callLeader<void>("graph.syncNow"),
    // Projektfenster: einmal beim Öffnen über das Hauptfenster abgleichen (es liest projekt.json frisch)
    refreshProject: async () => (await callLeader<void>("graph.syncNow"), true),
    // Kanalprüfung macht das Hauptfenster beim Abgleich mit; hier nichts Eigenes
    checkProject: async () => undefined,
    flush: async () => (await callLeader<null>("graph.flush"), null),
    rebuild: () => callLeader<"done" | "offline">("graph.rebuild"),
    restoreDoc: (where) => callLeader<{ at?: string } | null>("graph.restoreDoc", where),
    recheckDocs: () => callLeader<void>("graph.recheckDocs"),
    status,
    get transport() {
      return transport;
    },
    // Die Warteschlange liegt im Hauptfenster: „Senden rückgängig“ fragt dort (features/mail/outbox.ts)
    queue: { sendPending: () => false } as unknown as GraphSync["queue"],
    stop: () => undefined,
  };
}
