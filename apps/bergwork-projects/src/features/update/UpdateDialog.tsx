// Update der Desktop-App: Versionshinweise, „Jetzt neu starten“ / „Später“ (geladen und bereit), Fortschritt beim
// Laden. Mit `notice` nach dem Neustart: was in der neuen Version neu ist.

import type { DialogProps } from "../registry";
import { Btn, Dialog, fmtSize } from "../../ui/primitives";
import { noteLines, notesText, useUpdateState } from "../../platform/update-state";
import { t } from "../../i18n";
import "./update.css";

export default function UpdateDialog({ request, onClose }: DialogProps<{ type: "update"; notice?: boolean }>) {
  const u = useUpdateState();
  if (request.notice && u.notice) {
    return (
      <Dialog title={t("update.newIn", { version: u.notice.to })} onClose={onClose} width={480} footer={<Btn variant="primary" onClick={onClose}>{t("common.close")}</Btn>}>
        <Notes text={notesText(u.notice.notes)} />
      </Dialog>
    );
  }
  const info = u.info;
  const busy = u.phase === "checking" || u.phase === "downloading";
  const installing = u.phase === "installing";
  const total = u.progress?.total ?? 0;
  return (
    <Dialog
      title={info ? t("update.title", { version: info.version }) : t("update.checkForUpdates")}
      onClose={installing ? () => {} : onClose}
      width={480}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose} disabled={installing}>
            {t("update.later")}
          </Btn>
          <Btn variant="primary" disabled={u.phase !== "ready"} onClick={() => import("../../platform/update").then((m) => m.installUpdate())}>
            {installing ? t("update.installing") : t("update.restartNow")}
          </Btn>
        </>
      }
    >
      {busy && (
        <div className="update-progress">
          <span className="update-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={total ? Math.round((u.progress!.downloaded / total) * 100) : undefined}>
            <span style={{ width: total ? `${(u.progress!.downloaded / total) * 100}%` : "30%" }} className={total ? "" : "is-indeterminate"} />
          </span>
          <span className="app-secondary">{total ? t("update.downloading", { done: fmtSize(u.progress!.downloaded), total: fmtSize(total) }) : t("update.checking")}</span>
        </div>
      )}
      {info && <Notes text={notesText(info.notes)} />}
      {u.phase === "error" && u.error && <p className="update-error">{u.error}</p>}
    </Dialog>
  );
}

function Notes({ text }: { text: string }) {
  const lines = noteLines(text);
  if (!lines.length) return null;
  return (
    <div className="update-notes">
      {lines.map((line, i) => (
        <p key={i} className={line.bullet ? "is-bullet" : undefined}>
          {line.text}
        </p>
      ))}
    </div>
  );
}
