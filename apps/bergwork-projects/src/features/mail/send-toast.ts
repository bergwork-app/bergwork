// „Wird gesendet an …“ mit Rückgängig, bis das Senden durch ist. #319 (Windows-Abnahme U, 0.1.72): Scheiterte das Senden
// endgültig (Mail mit Grund zurück in Entwürfe), stand der Hinweis weiter da – ohne sichtbare Meldung. Jetzt verschwindet
// er dann, und ein Hinweis nennt „… ließ sich nicht senden“ mit dem Grund; die Mail ist markiert (Entwürfe).
import type { ID } from "../../domain/types";
import { getState, subscribe } from "../../store/store";
import { dismissToast, showToast } from "../../store/ui";
import { meldeLaut } from "../../platform/hinweis-melden";
import { t } from "../../i18n";
import "../../i18n/ansichten";
import { kurz } from "../../platform/applog";

/** so lange höchstens auf das Ergebnis achten (Senden wartet 10 s, danach Warteschlange) */
const WATCH_MS = 60 * 60_000;

export function toastSending(id: ID, join: string, undo?: () => void): void {
  const shown = showToast(t("mail.sending", { join }), undo ? { label: t("common.undo"), run: undo } : undefined);
  let off: (() => void) | undefined;
  const stop = () => {
    off?.();
    off = undefined;
    clearTimeout(timer);
  };
  const check = () => {
    const m = getState().mails.find((x) => x.id === id);
    // weg bzw. zurückgenommen (Rückgängig): nichts mehr zu melden
    if (!m || (m.isDraft && !m.sendError)) return stop();
    if (!m.sendError) return;
    stop();
    dismissToast(shown);
    meldeLaut({ key: `mail:senden:${id}`, bereich: "mail", was: t("mail.notSentSubject", { subject: m.subject || t("common.noSubject") }), protokoll: t("mail.notSentSubject", { subject: kurz(id) }), warum: m.sendError.text, refs: [id] });
  };
  off = subscribe(check);
  const timer = setTimeout(stop, WATCH_MS);
  check();
}
