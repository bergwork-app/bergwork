// „Ältere Mails laden“ am Handy (#409): Abgleich nur 30 Tage (domain/mail.ts mailWindowDays), ältere auf Abruf. Eine
// Stelle entscheidet (`zeigtAeltere`) für die klassische Liste und den Verlauf (#411), auch in Projektmails und bei leerer
// Liste – ein Projekt kann in 30 Tagen keine Mail haben, aber viele ältere.

import { useState } from "react";
import type { ID } from "../../domain/types";
import { hasOlderCombined, hasOlderOnDemand, loadOlderCombined, loadOlderPage, type OlderPage } from "./olderFolder";
import { platform } from "../../platform";
import { appLog, errorText } from "../../platform/applog";
import { fmtDate } from "../../domain/dates";
import { toast } from "../../store/ui";
import { Btn } from "../../ui/primitives";
import { t as tr } from "../../i18n";
import "../../i18n/mobil";

/** Steht der Knopf am Ende der Liste? Handy, keine Suche, und es gibt (vielleicht) ältere Mails auf Abruf */
export function zeigtAeltere(o: { mobile: boolean; searching: boolean; folder: ID; projectId: ID | null }): boolean {
  return (o.mobile || platform.caps.mobile) && !o.searching && (hasOlderOnDemand(o.folder) || hasOlderCombined(o.folder, o.projectId));
}

/** „Ältere Mails laden“ am Ende der Liste (Handy): nächste Seite aus Microsoft 365, bis keine älteren mehr kommen */
export function AeltereLaden({ folder, projectId }: { folder: ID; projectId: ID | null }) {
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState<OlderPage | null>(null);
  const run = () => {
    setBusy(true);
    const load = hasOlderCombined(folder, projectId) ? loadOlderCombined(folder, projectId) : loadOlderPage(folder);
    void load.then(setPage, (error: unknown) => {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "mail", `ältere Mails nicht geladen: ${errorText(error)}`);
      toast(tr("mobil.loadOlderFailed"));
    }).finally(() => setBusy(false));
  };
  const notes = [
    ...(page?.denied ?? []).map((name) => tr("mobil.olderDenied", { name })),
    ...(page?.failed ?? []).map((name) => tr("mobil.olderFailedBox", { name })),
    ...(page?.searchedTo && !page.added ? [tr("mobil.olderSearchedTo", { date: fmtDate(page.searchedTo, { year: true }) })] : []),
  ];
  if (page?.end && !notes.length) return null;
  return (
    <div className="ml-older-more">
      {notes.map((x) => (
        <span key={x} className="app-muted" role="status">{x}</span>
      ))}
      {!page?.end && (
        <Btn variant="ghost" disabled={busy} onClick={run}>
          {busy ? tr("mobil.loadingOlder") : tr("mobil.loadOlder")}
        </Btn>
      )}
    </div>
  );
}
