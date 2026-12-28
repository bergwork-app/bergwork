// „Vollen Umfang freischalten“ (Nebenpfad, jederzeit über Konto, Einrichtung und Unternehmenseinstellungen; lokal ohne
// Microsoft stattdessen „Mit Microsoft 365 verbinden“, Connect.tsx):
// zeigt je Funktion, ob die Berechtigung erteilt ist, wofür sie da ist und was ohne sie passiert; erzeugt den
// Freigabe-Link und die Anleitung für die IT (PDF und Mail-Entwurf), prüft auf Knopfdruck neu.

import { useEffect, useState } from "react";
import { Check, Copy, FileDown, KeyRound, Lock, Mail, RefreshCw, Send, Users } from "../../../ui/icons";
import type { DialogProps } from "../../registry";
import { getState, mutate, useAppState } from "../../../store/store";
import { navigate } from "../../../store/nav";
import { closeDialog, openDialog, toast } from "../../../store/ui";
import { adminConsentUrl, fullAccess, waitingForAdmin, type AccessStatus } from "../../../domain/access";
import { onlyNewMissing } from "../../../graph/scopes";
import { buildItGuide, saveItMail } from "../../../domain/it-guide";
import { firstRunOf, markChecked, markGuideCreated, setItAddress } from "../../../domain/firstrun";
import { canConsent, grantConsent } from "../../../domain/onboarding-setup";
import { tenantLabel } from "../../../domain/workspace";
import { isEmail } from "../../../domain/mail-actions";
import { me } from "../../../domain/selectors";
import { fmtRelative } from "../../../domain/dates";
import { putBlob } from "../../../domain/blobs";
import { uid } from "../../../domain/id";
import { graphAuth } from "../../../graph/boot";
import { useMicrosoftSignIn } from "../../../platform/session";
import { Btn, Dialog } from "../../../ui/primitives";
import { saveBlob } from "../../files/download";
import { accessContext, accessText, authConfig, recheckAccess } from "./shared";
import { ConnectDialog, signInError } from "./Connect";
import { t } from "../../../i18n";
import "./firstrun.css";
import "../../../i18n/einstellungen";
import { userError } from "../../../ui/errors";

export default function FullAccessDialog({ request, onClose }: DialogProps<{ type: "full-access"; /** Schritt „Mit Microsoft 365 verbinden“ (Erinnerung beim Start) */ connect?: boolean }>) {
  const s = useAppState();
  // Lokal (ohne Microsoft) gibt es nichts freizuschalten: erst verbinden (Connect.tsx, derselbe Schritt wie bei der Anmeldung)
  if (request.connect || accessContext(s).mode === "local") return <ConnectDialog onClose={onClose} />;
  return <FullAccess onClose={onClose} />;
}

function FullAccess({ onClose }: { onClose: () => void }) {
  const s = useAppState();
  const user = me(s);
  const fr = firstRunOf(s);
  const ctx = accessContext(s);
  const waiting = waitingForAdmin(ctx.report);
  const full = ctx.mode !== "local" && fullAccess(ctx.report);
  // Büro mit älterer Freigabe (#373): nur die drei neuen Funktionen fehlen – nichts ging verloren
  const newOnly = onlyNewMissing(waiting.flatMap((w) => w.missing));
  const newCount = waiting.flatMap((w) => w.missing).length;
  const [clientId, setClientId] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState<"" | "check" | "pdf" | "mail" | "consent">("");
  const [address, setAddress] = useState(fr?.itAddress ?? "");
  const [, bump] = useState(0);
  const signIn = useMicrosoftSignIn();
  const box = s.mailboxes.find((m) => m.id === s.company.sharedMailboxId && m.kind === "shared");

  // Freigabe-Link aus der Anmeldung (Client-ID, Mandant des Kontos)
  useEffect(() => {
    let live = true;
    void authConfig().then((cfg) => {
      if (!live || !cfg?.clientId) return;
      setClientId(cfg.clientId);
      setLink(adminConsentUrl({ clientId: cfg.clientId, tenant: ctx.tenant ?? cfg.tenantId, authorityHost: cfg.authorityHost }));
    });
    return () => {
      live = false;
    };
  }, [ctx.tenant]);

  const guide = () => buildItGuide(getState(), { clientId: clientId ?? undefined, consentUrl: link ?? undefined, missing: waiting.map((w) => w.def) });

  const check = async () => {
    setBusy("check");
    try {
      await recheckAccess();
    } catch (error) {
      toast(userError(error, "access"));
    }
    mutate(t("access.recheck"), (d) => markChecked(d), { undoable: false });
    setBusy("");
    bump((n) => n + 1);
    const after = accessContext(getState());
    toast(fullAccess(after.report) ? t("access.nowFull") : t("access.stillMissing"));
  };

  const pdf = async () => {
    setBusy("pdf");
    try {
      const g = guide();
      const { guidePdf } = await import("./guidePdf");
      saveBlob(await guidePdf(g), g.fileName);
      mutate(t("access.guide"), (d) => markGuideCreated(d), { undoable: false });
      toast(t("access.pdfSaved"));
    } finally {
      setBusy("");
    }
  };

  const mail = async () => {
    setBusy("mail");
    try {
      const g = guide();
      const { guidePdf } = await import("./guidePdf");
      const blob = await guidePdf(g);
      const key = await putBlob(blob);
      let id = "";
      mutate(t("access.mail"), (d) => {
        setItAddress(d, address);
        markGuideCreated(d);
        id = saveItMail(d, g, address, { id: uid("att"), name: g.fileName, mime: "application/pdf", size: blob.size, content: { type: "blob", key } });
      });
      toast(t("access.mailCreated"), {
        label: t("access.openDraft"),
        run: () => {
          closeDialog();
          navigate({ scope: "personal", projectId: null, tab: "mail", item: id });
        },
      });
    } finally {
      setBusy("");
    }
  };

  const consentNow = async () => {
    setBusy("consent");
    try {
      const auth = graphAuth();
      if (auth && ctx.mode === "graph") {
        const r = await auth.adminConsent(ctx.tenant);
        if (!r.ok && r.error) toast(r.error);
        await recheckAccess();
      } else {
        let error: string | null = null;
        mutate(t("onboarding.adminConsent"), (d) => void (error = grantConsent(d)));
        if (error) toast(error);
      }
      bump((n) => n + 1);
    } finally {
      setBusy("");
    }
  };
  const canSelfConsent = waiting.length > 0 && (ctx.mode === "graph" ? true : canConsent(user));

  return (
    <Dialog title={t("access.title")} icon={<KeyRound size={18} />} onClose={onClose} width={720} className="fa-dialog">
      <div className={`fa-hero${full ? " is-full" : ""}`}>
        <span className="fa-hero-icon">{full ? <Check size={20} strokeWidth={2.5} /> : ctx.mode === "local" ? <Lock size={18} /> : <KeyRound size={20} />}</span>
        <span className="fa-hero-text">
          <strong>{ctx.mode === "local" ? t("access.local") : ctx.kind === "personal" ? t("access.personal") : full ? t("access.full") : newOnly ? t("access.newWaiting", { count: newCount }) : t("access.waiting", { count: waiting.length || ctx.report.filter((r) => r.state === "user").length })}</strong>
          <span>{ctx.mode === "local" ? t("access.localHint") : ctx.kind === "personal" ? t("access.personalHint") : full ? t("access.fullHint") : newOnly ? t("access.newWaitingHint") : waiting.length ? t("access.waitingHint") : t("access.userMissing")}</span>
        </span>
        {ctx.mode === "local" ? (
          signIn && (
            <Btn variant="primary" onClick={() => signIn().catch((e) => toast(signInError(e)))}>
              {t("welcome.microsoft")}
            </Btn>
          )
        ) : (
          <span className="fa-check">
            {fr?.checkedAt && <span className="fa-checked">{t("access.checked", { time: fmtRelative(fr.checkedAt) })}</span>}
            <Btn icon={<RefreshCw size={14} className={busy === "check" ? "fa-spin" : undefined} />} disabled={!!busy} onClick={() => void check()}>
              {busy === "check" ? t("access.checking") : t("access.recheck")}
            </Btn>
          </span>
        )}
      </div>

      <div className="fa-list" role="list">
        {ctx.report.map((r) => (
          <AccessRow key={r.def.id} r={r} />
        ))}
      </div>
      {ctx.kind !== "personal" && (
        <p className="it-info-note">
          {t("consent.noServer")}{" "}
          <button type="button" className="fr-link" onClick={() => openDialog({ type: "it-info", tenant: ctx.tenant })}>
            {t("consent.forIt")}
          </button>
        </p>
      )}

      {waiting.length > 0 && (
        <section className="fa-section">
          <h3>{t("access.how")}</h3>
          <p className="fa-muted">{t("access.whoCan")}</p>
          {canSelfConsent && (
            <Btn variant="primary" icon={<KeyRound size={15} />} disabled={!!busy} onClick={() => void consentNow()}>
              {t("access.selfAdmin")}
            </Btn>
          )}
          <div className="fa-field">
            <span className="fa-label">{t("access.link")}</span>
            {link ? (
              <span className="fa-link">
                <input className="app-input" readOnly value={link} aria-label={t("access.link")} onFocus={(e) => e.currentTarget.select()} />
                <Btn icon={<Copy size={14} />} onClick={() => void navigator.clipboard?.writeText(link).then(() => toast(t("access.copied")))}>
                  {t("access.copy")}
                </Btn>
              </span>
            ) : (
              <span className="fa-muted">{t("access.linkMissing")}</span>
            )}
          </div>
          <div className="fa-field">
            <span className="fa-label" data-tip={t("access.guideHint")}>{t("access.guide")}</span>
            <span className="fa-guide">
              <input className="app-input" type="email" placeholder={t("access.itAddress")} aria-label={t("access.itAddress")} value={address} onChange={(e) => setAddress(e.target.value)} />
              <Btn icon={<FileDown size={14} />} disabled={!!busy} onClick={() => void pdf()}>
                {t("access.pdf")}
              </Btn>
              <Btn variant="primary" icon={<Send size={14} />} disabled={!!busy || (!!address.trim() && !isEmail(address))} onClick={() => void mail()}>
                {t("access.mail")}
              </Btn>
            </span>
          </div>
        </section>
      )}

      {box && ctx.kind !== "personal" && (
        <section className="fa-section">
          <h3 data-tip={t("access.mailboxHint")}>{t("access.mailbox")}</h3>
          <div className="fa-row">
            <Mail size={16} className="app-muted" />
            <span className="fa-row-main">
              <span>{box.address}</span>
              <span className="fa-muted">
                <Users size={12} /> {accessText(s, box)}
              </span>
            </span>
          </div>
          <ol className="fa-steps">
            <li>{t("itGuide.sharedMailbox.step1", { mailbox: box.address })}</li>
            <li>{t("itGuide.sharedMailbox.step2")}</li>
            <li>{t("itGuide.sharedMailbox.step3")}</li>
            <li>{t("itGuide.sharedMailbox.step4")}</li>
          </ol>
          {waiting.length === 0 && (
            <span className="fa-guide">
              <Btn icon={<FileDown size={14} />} disabled={!!busy} onClick={() => void pdf()}>
                {t("access.pdf")}
              </Btn>
            </span>
          )}
        </section>
      )}
      {tenantLabel(s) && <p className="fa-tenant">{t("consent.tenant", { tenant: tenantLabel(s) })}</p>}
    </Dialog>
  );
}

/** Was ein fehlendes Recht in der App freischaltet, als Knopf/Funktion („Kollegen ins Firmenteam aufnehmen“) */
function missingButtons(missing: readonly string[]): string {
  const names = missing.map((x) => {
    const k = `feature.${x}`;
    const v = (t as unknown as (k: string) => string)(k);
    return v && v !== k ? v : null;
  });
  if (names.some((n) => !n)) return t("access.partial");
  return (onlyNewMissing(missing) ? t("access.newButtons", { list: names.join(", ") }) : t("access.missingButtons", { list: names.join(", ") }));
}

function AccessRow({ r }: { r: AccessStatus }) {
  const icon = r.state === "ok" ? <Check size={14} strokeWidth={2.5} /> : r.state === "admin" ? <Lock size={13} /> : <span className="fr-dash" aria-hidden>–</span>;
  return (
    <div className={`fa-item is-${r.state}`} role="listitem">
      <span className="fa-state">{icon}</span>
      <span className="fa-item-main">
        <span className="fa-item-title">
          {r.def.label}
          {r.state === "admin" && <span className="app-tag is-grey">{onlyNewMissing(r.missing) ? t("access.new") : t("access.admin")}</span>}
          {r.state === "na" && <span className="app-tag is-grey">{t("access.na")}</span>}
          {r.state === "off" && <span className="app-tag is-grey">{t("access.off")}</span>}
        </span>
        <span className="fa-item-why">{r.def.why}</span>
        {(r.state === "admin" || r.state === "user") && (
          // Teil-Freigabe (Büro mit älterer Zustimmung): nur einzelne Knöpfe fehlen, nicht die ganze Gruppe
          // Teil-Freigabe: die fehlenden Knöpfe beim Namen (#373), sonst was ohne die ganze Gruppe fehlt
          <span className="fa-item-without">{r.missing.length < r.def.scopes.length ? missingButtons(r.missing) : t("access.without", { text: r.def.without })}</span>
        )}
      </span>
    </div>
  );
}
