// „Für deine IT“: was berg:work in Microsoft 365 darf und warum – zum Weitergeben (Text kopieren, PDF). Jedes Recht mit
// einem Satz, welcher Knopf es nutzt; dazu Datenweg (kein berg:work-Server), delegiert, Herausgeber, Lizenz, Widerruf.
// Schafft das Vertrauen, das die Publisher-Verifizierung (braucht ein Gewerbe, kommt später) noch nicht gibt.
// Dieselben Texte stehen für die Webseite in docs/onboarding/FUER-DIE-IT.md.

import { useEffect, useState } from "react";
import { Copy, FileDown, ShieldCheck } from "../../../ui/icons";
import type { DialogProps } from "../../registry";
import { toast } from "../../../store/ui";
import { ACCESS } from "../../../domain/access";
import { itGuideText, scopeWhy, type ItGuide } from "../../../domain/it-guide";
import { Btn, Dialog } from "../../../ui/primitives";
import { saveBlob } from "../../files/download";
import { consentGuide, consentLinkFor } from "./Consent";
import { t } from "../../../i18n";
import "./firstrun.css";
import { userError } from "../../../ui/errors";

export default function ItInfoDialog({ request, onClose }: DialogProps<{ type: "it-info"; tenant?: string }>) {
  const [guide, setGuide] = useState<ItGuide | null>(null);
  useEffect(() => {
    let live = true;
    void consentLinkFor(request.tenant ?? "organizations").then((l) => live && setGuide(consentGuide(l.clientId, l.url)));
    return () => {
      live = false;
    };
  }, [request.tenant]);
  const copy = async () => {
    if (!guide) return;
    try {
      await navigator.clipboard?.writeText(itGuideText(guide, false));
      toast(t("itInfo.copied"));
    } catch (error) {
      toast(userError(error, "consent"));
    }
  };
  const pdf = async () => {
    if (!guide) return;
    const { guidePdf } = await import("./guidePdf");
    saveBlob(await guidePdf(guide), guide.fileName);
    toast(t("access.pdfSaved"));
  };
  return (
    <Dialog title={t("itInfo.title")} icon={<ShieldCheck size={18} />} onClose={onClose} width={720} className="fa-dialog it-info">
      <div className="fa-hero">
        <span className="fa-hero-icon">
          <ShieldCheck size={20} />
        </span>
        <span className="fa-hero-text">
          <strong>{t("itInfo.lead")}</strong>
          <span>{t("itInfo.delegated")}</span>
        </span>
      </div>
      <p className="it-info-note">{t("itInfo.noServer")}</p>
      <div className="fa-list" role="list">
        {ACCESS.map((a) => (
          <div key={a.id} className="fa-item" role="listitem" data-group={a.id}>
            <span className="fa-item-main">
              <span className="fa-item-title">{a.label}</span>
              <span className="fa-item-why">{a.why}</span>
              <ul className="it-info-scopes">
                {a.scopes.map((sc) => (
                  <li key={sc}>
                    <code>{sc}</code>
                    <span>{scopeWhy(sc)}</span>
                  </li>
                ))}
              </ul>
            </span>
          </div>
        ))}
      </div>
      <section className="fa-section">
        <h3>{t("itInfo.trustTitle")}</h3>
        <p className="fa-muted">{t("itInfo.publisher")}</p>
        <p className="fa-muted">{t("itInfo.unverified")}</p>
        <p className="fa-muted">{t("itInfo.revoke")}</p>
        <span className="fa-guide">
          <Btn icon={<Copy size={14} />} disabled={!guide} onClick={() => void copy()}>
            {t("itInfo.copy")}
          </Btn>
          <Btn icon={<FileDown size={14} />} disabled={!guide} onClick={() => void pdf()}>
            {t("access.pdf")}
          </Btn>
        </span>
      </section>
    </Dialog>
  );
}
