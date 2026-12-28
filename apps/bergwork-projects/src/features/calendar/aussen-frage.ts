// Rückfrage vor Einladung, Aktualisierung oder Absage an Teilnehmer (domain/aussen.ts, graph/sync.ts decideAussen):
// wie Outlook „Absage an 3 Teilnehmer senden?“ mit „Senden“ / „Nicht senden“; Schließen = nicht senden.

import type { AussenEmpfaenger } from "../../domain/aussen";
import { t as tr } from "../../i18n";
import "../../i18n/aussen";
import { confirmAction, toast } from "../../store/ui";

export function askAussen(info: { an: AussenEmpfaenger[]; neu: boolean }, resolve: (choice: "send" | "skip") => void) {
  const arten = new Set(info.an.map((x) => x.art));
  const count = new Set(info.an.map((x) => x.email.toLowerCase())).size;
  const only = arten.size === 1 ? [...arten][0]! : null;
  const title = only === "response" ? tr("aussen.ask.response") : only ? tr(`aussen.ask.${only}` as "aussen.ask.cancel", { count }) : tr("aussen.ask.gemischt", { count });
  const body = only === "assign" ? tr("aussen.ask.bodyAssign") : only === "response" ? tr("aussen.ask.bodyResponse") : info.neu ? tr("aussen.ask.bodyNeu") : tr("aussen.ask.body");
  let done = false;
  const pick = (c: "send" | "skip") => {
    if (done) return;
    done = true;
    if (c === "skip" && !only?.match(/^(assign|response)$/)) toast(info.neu ? tr("aussen.keptDraft") : tr("aussen.reverted"));
    resolve(c);
  };
  const who = (x: AussenEmpfaenger) => (x.art === "response" && !x.email ? tr("aussen.organizer") : x.name && x.name !== x.email ? `${x.name} <${x.email}>` : x.email);
  confirmAction(title, tr("aussen.send"), () => pick("send"), {
    body,
    items: info.an.map((x) => tr(`aussen.art.${x.art}` as "aussen.art.cancel", { name: who(x) })),
    cancel: tr("aussen.dontSend"),
    onCancel: () => pick("skip"),
    onDismiss: () => pick("skip"),
  });
}
