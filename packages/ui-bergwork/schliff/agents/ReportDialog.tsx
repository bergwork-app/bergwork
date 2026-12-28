// „Fehlerbericht erstellen…“ in allen drei berg:work-Apps: ein Feld „Was ist passiert?“, darunter aufklappbar genau der
// Text, der hinausgeht (report.ts), und zwei Wege: „Auf GitHub melden“ öffnet das Issue-Formular des öffentlichen Repos
// vorausgefüllt im Browser (gesendet wird nichts, der Mensch schickt ab), „Text kopieren“ für Mail oder Forum.
// Die App reicht Produkt, Version, Commit, Plattform, Einstellungen ohne Inhalte und ihre Protokollzeilen herein.

import { useEffect, useMemo, useState } from "react";
import { Modal, copyText, openWith } from "../dialog/Modal";
import { REPORT_TEXT, bugReport, type BugReportInput, type ReportLocale } from "./report";
import "./agents.css";

export { REPORT_TEXT, bugReport, editorLogLines, platformFrom, redactText, repoUrl, issuesUrl, REPOSITORY } from "./report";
export type { AgentProduct, BugReport, BugReportInput, ReportLocale } from "./report";

export function ReportDialog(props: {
  locale: ReportLocale;
  /** Alles außer der Beschreibung; `logs` darf nachgeladen werden (loadLogs) */
  info: Omit<BugReportInput, "summary">;
  /** Protokollzeilen erst beim Öffnen holen (Datei lesen), schon geschwärzt oder roh – report.ts schwärzt noch einmal */
  loadLogs?: (() => Promise<readonly string[]>) | undefined;
  onClose: () => void;
  /** Öffnet https: im System (Tauri-Opener); ohne: Browser */
  openUrl?: ((url: string) => void | Promise<void>) | undefined;
  /** Beschreibung vorbelegen (z. B. die Fehlermeldung, die gerade kam) */
  summary?: string | undefined;
}) {
  const t = REPORT_TEXT[props.locale];
  const [summary, setSummary] = useState(props.summary ?? "");
  const [logs, setLogs] = useState<readonly string[] | undefined>(props.info.logs);
  const [copied, setCopied] = useState<"" | "ok" | "failed">("");
  const { loadLogs } = props;
  useEffect(() => {
    if (!loadLogs) return;
    let live = true;
    void loadLogs().then((lines) => live && setLogs(lines), () => undefined);
    return () => {
      live = false;
    };
  }, [loadLogs]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(""), 1800);
    return () => clearTimeout(timer);
  }, [copied]);

  const report = useMemo(() => bugReport({ ...props.info, logs, summary }), [props.info, logs, summary]);
  const copy = () => void copyText(report.body).then((ok) => setCopied(ok ? "ok" : "failed"));
  const report_ = () => {
    // Trägt die Adresse nur einen Teil, liegt der ganze Text in der Zwischenablage zum Einfügen
    if (report.truncated) copy();
    openWith(props.openUrl, report.issueUrl);
  };

  return (
    <Modal title={t.title} closeLabel={t.close} onClose={props.onClose} className="bw-agents-window" wide>
      <div className="bw-agents">
        <label className="bw-agents-label">
          <span>{t.what}</span>
          <textarea className="bw-modal-field" rows={3} value={summary} placeholder={t.whatPlaceholder} onChange={(event) => setSummary(event.target.value)} />
        </label>
        <details className="bw-agents-details">
          <summary>{t.contents}</summary>
          <pre className="bw-modal-preview" aria-label={t.contents}>{report.body}</pre>
        </details>
        <p className="bw-agents-note">{report.truncated ? t.truncated : t.private}</p>
        <div className="bw-modal-row">
          <button type="button" className="bw-modal-btn" onClick={copy}>
            {copied === "ok" ? t.copied : copied === "failed" ? t.copyFailed : t.copy}
          </button>
          <button type="button" className="bw-modal-btn is-primary" onClick={report_}>
            {t.open}
          </button>
        </div>
        <span className="bw-modal-live" aria-live="polite">
          {copied === "ok" ? t.copied : copied === "failed" ? t.copyFailed : ""}
        </span>
      </div>
    </Modal>
  );
}
