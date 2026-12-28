// „Fehlerbericht erstellen…“ (Kontomenü): das gemeinsame Fenster der Designbasis (packages/ui-bergwork/schliff/agents)
// mit demselben Inhalt wie die Schnittstelle `bug_report` (features/api/ops/diagnose.ts): Übersicht und app.log,
// geschwärzt wie das Protokoll-ZIP (diagzip.rs). Gesendet wird nichts; der Link öffnet das Issue-Formular im Browser.

import { useEffect, useState } from "react";
import type { DialogProps } from "../registry";
import { ReportDialog, type BugReportInput } from "@bergwork/schliff/agents/ReportDialog";
import { getState } from "../../store/store";
import { platform } from "../../platform";
import { openAppLink } from "../../platform/external-link";
import { useLang } from "../../i18n";
import { reportInput, type ReportParts } from "../api/ops/diagnose";
import { tauriAufruf } from "../../platform/seite";

const reportParts = (summary: string, lines: number): Promise<ReportParts> => {
  const api = tauriAufruf();
  return api ? api.invoke<ReportParts>("app_report_parts", { summary, lines }) : Promise.reject(new Error("web"));
};

export default function BugReportDialog({ onClose }: DialogProps<{ type: "bug-report" }>) {
  const lang = useLang();
  const [info, setInfo] = useState<Omit<BugReportInput, "summary"> | null>(null);
  useEffect(() => {
    let live = true;
    void reportInput({ state: getState, now: () => new Date(), version: platform.info.version, reportParts }).then((i) => live && setInfo(i));
    return () => {
      live = false;
    };
  }, []);
  if (!info) return null;
  return (
    <ReportDialog locale={lang} info={info} onClose={onClose}
      openUrl={(url) => { if (!openAppLink(url)) throw new Error("not opened"); }} />
  );
}
