// Kontowechsel-Rückfrage (ABLAUF.md Grundsatz 6): Hat sich ein anderes Konto angemeldet (z. B. die IT am PC des Chefs),
// wechselt berg:work nie still. Vorgabe ist „bleiben“ – Schließen heißt dasselbe; „neu beginnen“ sichert den Stand
// und legt Ausstehendes beiseite (graph/sync.ts).

import { Building2 } from "../../ui/icons";
import type { DialogProps } from "../registry";
import { Btn, Dialog } from "../../ui/primitives";
import { t } from "../../i18n";
import "../../i18n/einrichtung";

type Request = { type: "account-switch"; from: string; to: string; pending: number; resolve: (choice: "stay" | "switch") => void };

export default function AccountSwitchDialog({ request, onClose }: DialogProps<Request>) {
  const done = (choice: "stay" | "switch") => {
    request.resolve(choice);
    onClose();
  };
  return (
    <Dialog
      title={t("einr.switch.title")}
      icon={<Building2 size={18} />}
      onClose={() => done("stay")}
      width={520}
      footer={
        <>
          {/* Startfokus auf „bleiben“ (Vorgabe), optisch rechts; „neu beginnen“ links. Mit zwei langen Adressen bricht
              der Fuß um statt aus dem Dialog zu ragen (Abnahme 0.1.15) */}
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, width: "100%" }}>
            <span style={{ order: 2, display: "flex" }}>
              <Btn variant="primary" onClick={() => done("stay")}>
                {t("einr.switch.stay", { from: request.from })}
              </Btn>
            </span>
            <span style={{ order: 0, display: "flex", marginRight: "auto" }}>
              <Btn variant="danger" onClick={() => done("switch")}>
                {t("einr.switch.switch", { to: request.to })}
              </Btn>
            </span>
          </div>
        </>
      }
    >
      <p>{t("einr.switch.lead", { to: request.to, from: request.from })}</p>
      {request.pending > 0 && <p><strong>{t("einr.switch.pending", { count: request.pending, from: request.from })}</strong></p>}
      <p className="app-muted">{t("einr.switch.adminHint")}</p>
      <p className="app-muted">{t("einr.switch.switchHint", { from: request.from })}</p>
    </Dialog>
  );
}
