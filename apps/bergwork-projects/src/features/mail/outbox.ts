// Ansichtsübergreifende Mail-Aufträge: „Mail schreiben“ aus Kontakten/Chat öffnet den Composer,
// und in der Demo kommt nach dem Senden an externe Adressen nach einigen Sekunden eine Beispielantwort.

import { followsMainWindow } from "../../platform";
import type { Address, Attachment, ID } from "../../domain/types";
import { simulatedReply, receiveFromOutlook, unsendMail } from "../../domain/mail-actions";
import { getMode, getState, mutate } from "../../store/store";
import { logInfo } from "../../platform/applog";
import { navigate } from "../../store/nav";
import { toast } from "../../store/ui";
import "./shared.css";
import { t } from "../../i18n";

export interface ComposeRequest {
  to?: Address[];
  cc?: Address[];
  bcc?: Address[];
  /** Text aus einem Aufruf (mailto:): eigene Signatur darunter */
  signature?: boolean;
  subject?: string;
  body?: string;
  attachments?: Attachment[];
  projectId?: ID | null;
}

let pending: ComposeRequest | null = null;
/** Offene Mailansicht, die Aufträge sofort übernimmt (sonst bleibt der Auftrag bis zum Öffnen vorgemerkt) */
let listener: ((req: ComposeRequest) => void) | null = null;

/**
 * Composer-Auftrag: ist die Mailansicht schon offen, übernimmt sie ihn sofort, sonst beim Öffnen. Aufträge, die erst
 * nach dem Wechsel fertig werden (Dateien „Per Mail senden“: Anhänge werden vorher geladen), gingen bis 0.1.36 verloren
 * – die Ansicht war schon offen und hatte nichts vorgefunden (Rückmeldung 26.11.2026: die Ansicht wechselt zu Mail,
 * ohne einen Entwurf mit dem Anhang anzulegen).
 */
export function requestCompose(req: ComposeRequest) {
  if (listener) {
    pending = null;
    listener(req);
    return;
  }
  pending = req;
}

/** Mailansicht meldet sich an (beim Öffnen) und ab (beim Schließen) */
export function onCompose(fn: (req: ComposeRequest) => void): () => void {
  listener = fn;
  return () => {
    if (listener === fn) listener = null;
  };
}

export function takeCompose(): ComposeRequest | null {
  const req = pending;
  pending = null;
  return req;
}

/**
 * „Rückgängig“ nach dem Senden: bricht wirklich ab, solange das Senden in Microsoft 365 noch wartet (graph/sync.ts
 * hält es 10 s zurück); die Mail liegt dann wieder in Entwürfe. Ist sie schon unterwegs, sagt es das ehrlich.
 */
export async function cancelSend(id: ID): Promise<boolean> {
  if (getMode() !== "demo") {
    const sync = (await import("../../graph/boot")).graphSync();
    if (sync?.status().account) {
      // eigene Änderungen erst einreihen (das Senden selbst ist noch nicht fällig); im Projektfenster liegt die
      // Warteschlange im Hauptfenster (store/fenster-leiter.ts)
      const stillPending = followsMainWindow
        // still: Rückgängig-Prüfung: im Zweifel „schon unterwegs“ (ehrlich), nichts geht verloren
        ? await (await import("../../store/fenster-start")).callLeader<boolean>("mail.sendPending", id).catch(() => false)
        // still: Rückgängig-Prüfung: im Zweifel „schon unterwegs“ (ehrlich), nichts geht verloren
        : (await sync.flush().catch(() => null), sync.queue.sendPending(id));
      if (!stillPending) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("mail", "Rückgängig nach dem Senden zu spät: schon unterwegs");
        toast(t("mail.alreadySent"));
        return false;
      }
    }
  }
  let changed = false;
  mutate(t("mail.sendCancelled"), (d) => void (changed = unsendMail(d, id)), { undoable: false });
  if (changed) toast(t("mail.sendCancelled"));
  return changed;
}

export const REPLY_DELAY_MS = 15_000;

/**
 * Demo: plant die Antwort des externen Empfängers (Rückrichtung Outlook → Bergwork). Nur im Demo-Modus – im echten
 * Betrieb kommen Antworten ausschließlich aus Microsoft 365 (0.1.8 erfand hier eine Kundenantwort).
 */
export function scheduleReply(sentId: ID, delay = REPLY_DELAY_MS): boolean {
  if (getMode() !== "demo") return false;
  setTimeout(() => {
    // Modus kann inzwischen gewechselt haben (Anmeldung während der Wartezeit); i18n-ignore (Protokoll)
    if (getMode() !== "demo") return void logInfo("mail", "Demo-Antwort verworfen: nicht mehr im Demo-Modus");
    const s = getState();
    const sent = s.mails.find((m) => m.id === sentId);
    if (!sent || sent.isDraft || sent.folderId.endsWith(":trash")) return;
    const reply = simulatedReply(s, sent);
    if (!reply) return;
    mutate(t("mail.newEmail"), (d) => receiveFromOutlook(d, reply), { undoable: false });
    const after = getState();
    const projectId = after.conversations[reply.conversationId];
    const shared = after.mailboxes.find((b) => b.id === reply.mailboxId)?.kind === "shared";
    const project = after.projects.find((p) => p.id === projectId);
    toast(t("mail.newEmailFrom2", { name: reply.from.name, value: project ? ` · ${project.name}` : "" }), {
      label: t("common.open2"),
      run: () => (projectId ? navigate({ projectId, tab: "mail", item: reply.conversationId }) : navigate({ scope: shared ? "company" : "personal", tab: "mail", item: reply.conversationId })),
    });
  }, delay);
  return true;
}
