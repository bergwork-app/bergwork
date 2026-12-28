// Klingel (#216, Rückmeldung 26.11.2026: im Team kann eine Benachrichtigung auch den Abgleich auslösen): Wer aus berg:work eine Teams-Nachricht schickt, legt in der Hauptablage eine
// winzige Datei ab; der Puls der Kollegen sieht sie im Delta der Hauptablage und liest auf diesen Anlass nach – kein
// Abfragen im Takt (learn.microsoft.com/graph/api/resources/teams-api-overview#polling-requirements), kein eigener Server.
// Gilt nur für Nachrichten aus berg:work (aus der Teams-App kommen sie mit dem Abgleich).
//
// Datenschutz (Wache 26.11. 17:05): die Hauptablage lesen alle mit Zugriff, und SharePoint zeigt zu jeder Datei
// „Geändert von“. Eine Datei je Empfänger hätte damit doch verraten, wer wem schreibt. Darum:
// - Chat: `.bergwork/klingel/von-<Entra-ID des Absenders>.json`, genau eine Datei je Absender, überschrieben, Inhalt nur
//   Format und Zeit. Sichtbar für andere: „Person A hat um T aus berg:work in Teams geschrieben“ – nicht an wen, nicht in
//   welchem Chat, nichts vom Text. Jeder Kollege liest dann einmal seine zuletzt aktiven Chats (`/me/chats` mit
//   lastMessagePreview, eine Anfrage) und nur die Chats nach, deren letzte Nachricht er noch nicht kennt.
// - Standardkanal: `.bergwork/klingel/kanal-<Kanal-ID, nur Buchstaben/Ziffern>.json`, eine Datei je Kanal, überschrieben.
//   Sichtbar: „in Kanal K wurde um T aus berg:work geschrieben“ (sehen Teammitglieder in Teams ohnehin). Wer den Kanal
//   kennt, liest ihn nach.
// - Private und geteilte Kanäle (Wache 17:35): keine Kanal-Datei – sie verriete allen mit Zugriff auf die Ablage, dass in
//   einem Kanal geschrieben wurde, dem nur ein Teil des Teams angehört. Nur die Absender-Datei wie bei Chats; Empfänger
//   lesen dann den gerade offenen Kanal nach, sonst kommt die Nachricht mit dem Abgleich.

import type { ID, State } from "../domain/types";
import type { GraphTransport } from "./types";

export const BELL_DIR = "klingel";

export interface BellDoc {
  format: 1;
  at: string;
}

/** Chat-Klingel eines Absenders (eine Datei je Absender, nennt keinen Empfänger) */
export const senderBellName = (aadId: string) => `von-${aadId.replace(/[^A-Za-z0-9-]/g, "")}.json`; // i18n-ignore (Dateiname)
/** Klingel eines Kanals (Graph-IDs enthalten „:“ und „@“, in SharePoint-Namen nicht erlaubt bzw. heikel) */
export const channelBellName = (channelGraphId: string) => `kanal-${channelGraphId.replace(/[^A-Za-z0-9]/g, "_")}.json`;

/** Pfad einer Klingel-Datei; `anchor` = „driveId/itemId“ des Ordners mit `.bergwork` (Hauptablage) */
export function bellPath(anchor: string, name: string): string {
  const [driveId, itemId] = anchor.split("/");
  return `/drives/${driveId}/items/${itemId}:/.bergwork/${BELL_DIR}/${encodeURIComponent(name)}`;
}

/** Klingeln: Datei überschreiben (nur Format und Zeit). Liefert, ob sie liegt. */
export async function ringBell(t: GraphTransport, anchor: string, name: string, now = Date.now()): Promise<boolean> {
  const doc: BellDoc = { format: 1, at: new Date(now).toISOString() };
  // außenwirkung: Datei in der gemeinsamen Hauptablage (für alle mit Zugriff lesbar, „Geändert von“ = ich; Inhalt nur
  // Format und Zeit – kein Empfänger, keine Chat-ID, kein Text) – ausgelöst durch das eigene Senden aus berg:work
  const res = await t.request({ method: "PUT", path: `${bellPath(anchor, name)}:/content`, bodyText: JSON.stringify(doc), contentType: "application/json", maxWaitMs: 0 });
  return res.status >= 200 && res.status < 300;
}

/** Was die Klingel vom Abgleich braucht (graph/sync.ts; das Modul wird erst beim ersten Klingeln bzw. Hören geladen) */
export interface BellHost {
  t(): GraphTransport;
  state(): State;
  now(): number;
  /** eigene Entra-ID */
  me(): string | undefined;
  /** Hauptablage „driveId/itemId“ */
  anchor(): string | undefined;
  /** Arbeitskonto, keine Beispieldaten */
  ready(): boolean;
  chats(): boolean;
  teamsPaused(): boolean;
  pauseTeams(status: number, retryAfter?: string): void;
  /** einen Chat/Kanal gezielt lesen (sync.ts `readConversation`) */
  read(id: ID): Promise<void>;
  /** gerade offener Chat bzw. Kanal */
  open(): ID | null;
  /** unbekannter Chat: voller Abgleich samt Teams */
  fullTeams(): void;
  note(k: "bellsSent" | "bellsGot" | "teamsReads", n?: number): void;
}

/** höchstens so viele Chats bzw. Kanäle je Klingel nachlesen */
const BELL_READS = 5;

export function createBell(h: BellHost) {
  /** eben selbst geklingelte Kanäle (eigene Klingel im Delta nicht als Anlass nehmen) */
  const rang = new Map<string, number>();
  let chatBellAt = 0;

  /** nach dem eigenen Senden: Chat → eigene Absender-Datei, Kanal → Datei des Kanals */
  async function ring(channelIds: ID[]) {
    const s = h.state();
    const me = h.me();
    const anchor = h.anchor();
    if (!anchor || !me || !h.ready()) return;
    const names = new Set<string>();
    for (const id of channelIds) {
      const ch = s.channels.find((c) => c.id === id);
      if (!ch?.graph?.id) continue;
      if (ch.kind === "channel" && !ch.graph.extra?.membership) {
        if (!ch.graph.extra?.teamId) continue;
        names.add(channelBellName(ch.graph.id));
        rang.set(channelBellName(ch.graph.id), h.now());
        continue;
      }
      // Chat bzw. privater/geteilter Kanal: eine Datei je Absender (nennt keinen Empfänger – SharePoint zeigt „Geändert
      // von“, eine Datei je Empfänger verriete, wer wem schreibt); die Kollegen prüfen selbst, wo Neues ist
      names.add(senderBellName(me));
    }
    let sent = 0;
    // nacheinander (SharePoint je App und Mandant)
    for (const name of names) if (await ringBell(h.t(), anchor, name, h.now()).catch(() => false)) sent += 1;
    h.note("bellsSent", sent);
  }

  /** Klingel-Dateien im Delta der Hauptablage (Namen): fremde Absender-Datei → Chatvorschau; Kanal-Datei → Kanal */
  async function heard(names: string[], myAad: string) {
    if (names.some((n) => n.startsWith("von-") && n !== senderBellName(myAad))) await chatBell(myAad);
    const channels = names.filter((n) => n.startsWith("kanal-"));
    if (channels.length) await channelBells(channels);
  }

  /** zuletzt aktive Chats einmal lesen (Vorschau der letzten Nachricht), die geänderten nachlesen */
  async function chatBell(myAad: string) {
    if (h.now() - chatBellAt < 2_000 || h.teamsPaused() || !h.chats()) return;
    chatBellAt = h.now();
    h.note("bellsGot");
    const res = await h
      .t()
      .request<{ value?: { id: string; lastMessagePreview?: { id: string; isDeleted?: boolean; from?: { user?: { id?: string } | null } | null } | null }[] }>({ method: "GET", path: "/me/chats?$expand=lastMessagePreview&$orderby=lastMessagePreview/createdDateTime desc&$top=10", maxWaitMs: 0 })
      .catch(() => null);
    if (!res) return;
    if (res.status === 429 || res.status === 503) return h.pauseTeams(res.status, res.headers?.["retry-after"]);
    h.note("teamsReads");
    if (res.status !== 200) return;
    const s = h.state();
    let reads = 0;
    let unknown = false;
    for (const c of res.body?.value ?? []) {
      const p = c.lastMessagePreview;
      if (!p?.id || p.isDeleted || p.from?.user?.id === myAad) continue;
      const ch = s.channels.find((x) => x.graph?.id === c.id);
      if (!ch) {
        unknown = true;
        continue;
      }
      if (s.chat.some((m) => m.channelId === ch.id && m.graph?.id === p.id)) continue;
      if (reads++ >= BELL_READS) break;
      await h.read(ch.id);
    }
    // offener privater/geteilter Kanal (dafür gibt es keine eigene Klingel): mitlesen
    const open = h.open();
    const och = open ? h.state().channels.find((c) => c.id === open) : undefined;
    if (och?.kind === "channel" && och.graph?.extra?.membership) await h.read(och.id);
    if (unknown) h.fullTeams();
  }

  /** Kanäle, die ich kenne, nachlesen (eigene eben gesendete nicht) */
  async function channelBells(names: string[]) {
    let reads = 0;
    for (const ch of h.state().channels) {
      if (ch.kind !== "channel" || !ch.graph?.id) continue;
      const name = channelBellName(ch.graph.id);
      if (!names.includes(name) || h.now() - (rang.get(name) ?? -Infinity) < 10_000) continue;
      if (reads++ >= BELL_READS) break;
      h.note("bellsGot");
      await h.read(ch.id);
    }
  }

  return { ring, heard };
}

export type Bell = ReturnType<typeof createBell>;
