// „For enterprise“ für alle drei berg:work-Apps (Projects, PDF, Image): ein ruhiger Text-Knopf für Titelleiste oder
// Menü und ein Fenster mit den Regeln der Lizenz in einfachen Worten, „Preis auf Anfrage“ und der Anfrage per Mail.
// Am Desktop ein Dialog in der Mitte, am Handy (PHONE_MEDIA) ein Blatt von unten (touch/Sheet: Zurück-Taste und
// Wischen schließen). Die App reicht nur Produkt, Version, Sprache und ihr Öffnen von Adressen herein (Tauri-Opener,
// Browser) – kein `if (tauri)` hier. Galerie: demo/ dieses Pakets, Bilder per scripts/demo-shots.mjs.

import { useEffect, useState } from "react";
import { Modal, copyText, openWith } from "../dialog/Modal";
import {
  ENTERPRISE_EMAIL,
  ENTERPRISE_TEXT,
  enterpriseMailto,
  licenseUrl,
  type EnterpriseLocale,
  type EnterpriseRequest,
} from "./enterpriseText";
import "./enterprise.css";

export { ENTERPRISE_EMAIL, ENTERPRISE_TEXT, enterpriseLocale, enterpriseMailto, legalLinks, licenseUrl } from "./enterpriseText";
export type { EnterpriseLocale, EnterpriseProduct, EnterpriseRequest, LegalLink } from "./enterpriseText";
export { EnterpriseButton } from "./EnterpriseButton";

export function EnterpriseDialog(props: {
  locale: EnterpriseLocale;
  request: EnterpriseRequest;
  onClose: () => void;
  /** Öffnet mailto:/https: im System (Tauri-Opener); ohne: Browser */
  openUrl?: ((url: string) => void | Promise<void>) | undefined;
}) {
  const t = ENTERPRISE_TEXT[props.locale];
  const [copied, setCopied] = useState<"" | "ok" | "failed">("");
  const open = (url: string) => openWith(props.openUrl, url);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(""), 1800);
    return () => clearTimeout(timer);
  }, [copied]);

  const body = (
    <div className="bw-enterprise">
      <section aria-labelledby="bw-ent-free">
        <h3 id="bw-ent-free" className="bw-enterprise-head">{t.freeHead}</h3>
        <ul className="bw-enterprise-list">
          {t.free.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <p className="bw-enterprise-note">{t.tryAll}</p>
      </section>
      <section aria-labelledby="bw-ent-paid">
        <h3 id="bw-ent-paid" className="bw-enterprise-head">{t.paidHead}</h3>
        <p className="bw-enterprise-text">{t.paid}</p>
        <p className="bw-enterprise-price">{t.price}</p>
      </section>
      <div className="bw-enterprise-actions">
        <button type="button" className="bw-modal-btn is-primary is-wide" onClick={() => open(enterpriseMailto(props.locale, props.request))}>
          {t.write}
        </button>
        <p className="bw-enterprise-address">
          <span>
            {t.noMail} <span className="bw-enterprise-mail">{ENTERPRISE_EMAIL}</span>
          </span>
          <button type="button" className="bw-modal-btn" onClick={() => void copyText(ENTERPRISE_EMAIL).then((ok) => setCopied(ok ? "ok" : "failed"))}>
            {copied === "ok" ? t.copied : copied === "failed" ? t.copyFailed : t.copy}
          </button>
        </p>
        <span className="bw-modal-live" aria-live="polite">
          {copied === "ok" ? t.copied : copied === "failed" ? t.copyFailed : ""}
        </span>
        <a
          className="bw-enterprise-link"
          href={licenseUrl(props.locale)}
          onClick={(event) => {
            event.preventDefault();
            open(licenseUrl(props.locale));
          }}
        >
          {t.license}
        </a>
      </div>
    </div>
  );

  return (
    <Modal title={t.title} closeLabel={t.close} onClose={props.onClose} className="bw-enterprise-window">
      {body}
    </Modal>
  );
}
