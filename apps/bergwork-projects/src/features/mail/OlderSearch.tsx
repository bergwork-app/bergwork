// Mail #7: Die App gleicht nur die letzten 120 Tage ab (Handy 30) – die Suche sagt das und sucht auf Wunsch im ganzen
// Postfach in Microsoft 365 (`$search`). Treffer öffnen in Outlook; in den Zustand kommt nichts.

import { useEffect, useState } from "react";
import { Search } from "../../ui/icons";
import type { State } from "../../domain/types";
import { fmtDate } from "../../domain/dates";
import { Btn } from "../../ui/primitives";
import { openAppLink } from "../m365/OpenIn";
import { appLog, errorText } from "../../platform/applog";
import { t } from "../../i18n";
import { mailWindowDays } from "../../domain/mail";
import { platform } from "../../platform";

/** So viele Tage gleicht der Abgleich ab (graph/sync.ts `mailWindowDays`, Standard je Gerät) */
export const windowDays = () => mailWindowDays(platform.caps.mobile);

type Hit = { id: string; subject: string; from: string; date: string; webLink?: string };

export function OlderSearch({ s, mailboxId, text }: { s: State; mailboxId: string; text: string }) {
  const [state, setState] = useState<{ busy?: boolean; hits?: Hit[]; failed?: boolean }>({});
  // neue Suche → alte Treffer weg
  useEffect(() => setState({}), [text, mailboxId]);
  const box = s.mailboxes.find((b) => b.id === mailboxId);
  if (!box || !text.trim()) return null;
  const run = async () => {
    setState({ busy: true });
    try {
      const sync = (await import("../../graph/boot")).graphSync();
      if (!sync) throw new Error("kein Abgleich"); // i18n-ignore (Protokoll)
      const { searchMailbox } = await import("../../graph/pull");
      const own = box.kind === "personal" && (box.ownerId === s.me || !box.ownerId);
      const found = await searchMailbox(sync.transport, own ? "me" : box.address, text);
      // schon abgeglichene Mails stehen bereits in der Liste
      const known = new Set(s.mails.map((m) => m.graph?.id).filter(Boolean));
      const hits = found.filter((h) => !known.has(h.id));
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "mail", `Suche in Microsoft 365: ${found.length} Treffer, ${hits.length} außerhalb des Abgleichs`);
      setState({ hits });
    } catch (error) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "mail", `Suche in Microsoft 365 gescheitert: ${errorText(error)}`);
      setState({ failed: true });
    }
  };
  return (
    <div className="ml-older" role="note">
      <span className="app-muted">{t("mail.searchWindow", { days: windowDays() })}</span>
      {!state.hits && (
        <Btn variant="ghost" icon={<Search size={14} />} disabled={state.busy} onClick={() => void run()}>
          {state.busy ? t("mail.searchingOutlook") : t("mail.searchOlderInOutlook")}
        </Btn>
      )}
      {state.failed && (
        <Btn variant="ghost" onClick={() => openAppLink("https://outlook.office.com/mail/")}>
          {t("mail.openOutlookToSearch")}
        </Btn>
      )}
      {state.hits && !state.hits.length && <span className="app-muted">{t("mail.noOlderHits")}</span>}
      {state.hits?.map((h) => (
        <button key={h.id} type="button" className="ml-older-hit" disabled={!h.webLink} onClick={() => h.webLink && openAppLink(h.webLink)} data-tip={t("mail.openInOutlook")}>
          <span className="app-ellipsis">{h.subject || t("common.noSubject")}</span>
          <span className="app-muted app-ellipsis">{h.from}</span>
          <span className="app-muted app-num">{h.date ? fmtDate(h.date, { year: true }) : ""}</span>
        </button>
      ))}
    </div>
  );
}
