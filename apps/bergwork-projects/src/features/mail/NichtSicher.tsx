// „Nicht sicher, ob gesendet“ (Rückmeldung 27.11.2026, vor 0.1.47): nach unklarem Ausgang hat der Abgleich die gesendete
// Kopie nicht gefunden und sendet nie von selbst erneut (graph/exec.ts „mail.send“). Zwei Möglichkeiten, keine Erklärzeile:
// in Outlook unter „Gesendete Elemente“ nachsehen oder mit Rückfrage „Trotzdem senden“. Klassisch (Lesebereich, Composer).

import type { ID, State } from "../../domain/types";
import { outlookSentItems } from "../../domain/m365";
import { confirmAction } from "../../store/ui";
import { Btn } from "../../ui/primitives";
import { openAppLink } from "../m365/OpenIn";
import { t } from "../../i18n";
import "../../i18n/verlauf";
import "../../i18n/ansichten";

export function NichtSicher(props: { s: State; mailboxId: ID; onSendAnyway: () => void }) {
  return (
    <div className="ml-send-error is-unsure" role="alert">
      <strong>{t("verlauf.unsure")}</strong>
      <Btn variant="ghost" onClick={() => openAppLink(outlookSentItems(props.s, props.mailboxId))}>
        {t("verlauf.lookInSent")}
      </Btn>
      <Btn variant="ghost" onClick={() => confirmAction(t("verlauf.sendAnywayAsk"), t("mail.sendAnyway"), props.onSendAnyway, { body: t("verlauf.sendAnywayHint") })}>
        {t("mail.sendAnyway")}
      </Btn>
    </div>
  );
}
