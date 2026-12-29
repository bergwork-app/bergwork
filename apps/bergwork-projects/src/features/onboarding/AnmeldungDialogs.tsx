// Rückfragen rund ums Konto (Prüfung An-/Abmeldung 20.11.2026, Befund 5):
// - Abmelden: behalten (Stand + Ausstehendes als Sicherung, beim nächsten Anmelden wieder angeboten) oder Daten dieses
//   Kontos auf dem PC löschen. Schließen = nicht abmelden.
// - Wiederherstellen: dasselbe Konto ist zurück und hat nicht übertragene Änderungen hinterlassen. Schließen
//   verwirft nichts, die Frage kommt bei der nächsten Anmeldung wieder.

import { LogOut, RotateCcw } from "../../ui/icons";
import type { DialogProps } from "../registry";
import { Btn, Dialog } from "../../ui/primitives";
import { fmtDate } from "../../domain/dates";
import { t } from "../../i18n";
import "../../i18n/anmeldung";

/** Knopf im Fuß an Stelle `order` (DOM-Reihenfolge = Startfokus und Tab-Reihenfolge, sicherer Weg zuerst) */
const FOOT = (order: number) => ({ order, display: "flex" }) as const;

type SignOutRequest = { type: "sign-out"; email: string; pending: number; resolve: (choice: "keep" | "wipe" | null) => void };

export function SignOutDialog({ request, onClose }: DialogProps<SignOutRequest>) {
  const done = (choice: "keep" | "wipe" | null) => {
    request.resolve(choice);
    onClose();
  };
  return (
    <Dialog
      title={t("anm.signout.title")}
      icon={<LogOut size={18} />}
      onClose={() => done(null)}
      width={520}
      footer={
        <>
          {/* Startfokus (Dialog: erster Knopf) auf dem sicheren Weg – Enter löscht nie; optisch bleibt Löschen links */}
          <span style={FOOT(3)}>
            <Btn variant="primary" onClick={() => done("keep")}>
              {t("anm.signout.keep")}
            </Btn>
          </span>
          <span style={FOOT(2)}>
            <Btn onClick={() => done(null)}>{t("common.cancel")}</Btn>
          </span>
          <span style={{ flex: 1, order: 1 }} />
          <span style={FOOT(0)}>
            <Btn variant="danger" onClick={() => done("wipe")}>
              {t("anm.signout.wipe")}
            </Btn>
          </span>
        </>
      }
    >
      <p>{t("anm.signout.lead", { email: request.email })}</p>
      {request.pending > 0 && (
        <p>
          <strong>{t("anm.signout.pending", { count: request.pending, email: request.email })}</strong>
        </p>
      )}
      <p className="app-muted">{t("anm.signout.keepHint")}</p>
      <p className="app-muted">
        {t("anm.signout.wipeHint")}
        {request.pending > 0 && ` ${t("anm.signout.wipePending", { count: request.pending })}`}
      </p>
    </Dialog>
  );
}

type RestoreRequest = { type: "account-restore"; email: string; at: string; pending: number; resolve: (choice: "restore" | "fresh" | "later") => void };

export function AccountRestoreDialog({ request, onClose }: DialogProps<RestoreRequest>) {
  const done = (choice: "restore" | "fresh" | "later") => {
    request.resolve(choice);
    onClose();
  };
  return (
    <Dialog
      title={t("anm.restore.title")}
      icon={<RotateCcw size={18} />}
      onClose={() => done("later")}
      width={520}
      footer={
        <>
          <span style={FOOT(2)}>
            <Btn variant="primary" onClick={() => done("restore")}>
              {t("anm.restore.restore")}
            </Btn>
          </span>
          <span style={{ flex: 1, order: 1 }} />
          <span style={FOOT(0)}>
            <Btn onClick={() => done("fresh")}>{t("anm.restore.fresh")}</Btn>
          </span>
        </>
      }
    >
      <p>{t("anm.restore.lead", { email: request.email, date: fmtDate(request.at) })}</p>
      <p>
        <strong>{t("anm.restore.pending", { count: request.pending })}</strong>
      </p>
      <p className="app-muted">{t("anm.restore.freshHint")}</p>
    </Dialog>
  );
}
