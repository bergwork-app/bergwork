// Hinweise zum Konto oben im Fenster (Prüfung An-/Abmeldung 20.11.2026): Ausstehendes wartet (keine Verbindung /
// Anmeldung nötig – nichts geht verloren, Befund 1), die IT hat Berechtigungen zurückgenommen (Befund 2), eine Rolle ist
// entfallen oder man ist nicht mehr im gemeinsamen Team (Befund 7). Nachgeladen nur, wenn es etwas zu sagen gibt.

import { useState } from "react";
import { CloudOff, Copy, FolderX, KeyRound, ShieldAlert, TriangleAlert, Users } from "../ui/icons";
import { mutate, useSelect } from "../store/store";
import { openDialog, toast, useUIValue } from "../store/ui";
import { Btn } from "../ui/primitives";
import { MS_ROLE_LABEL } from "../domain/onboarding-setup";
import { shareCompanyStorage } from "../domain/ablagen";
import type { AccountNotice, MsRole } from "../domain/types";
import { areasOf } from "../graph/account";
import { onlyNewMissing } from "../graph/scopes";
import { t } from "../i18n";
import { copyText } from "../ui/clipboard";
import "../i18n/anmeldung";
import "../i18n/einrichtung";
import "../i18n/einrichtung";
import "./account-banner.css";
import { literalError } from "../ui/errors";

export default function AccountBanner() {
  // Anmeldung nötig zeigt sich auch ohne Wartendes (sonst liefen alte Daten still weiter)
  const paused = useSelect((s) => (s.graph?.pending || s.graph?.paused === "auth" ? s.graph?.paused : undefined));
  const authError = useSelect((s) => (s.graph?.paused === "auth" ? s.graph?.error : undefined));
  const pending = useSelect((s) => s.graph?.pending ?? 0);
  // „Ein Schritt fehlt noch“ (Teil-Freigabe) liegt nicht über der Arbeit, sondern ruhig im Kontomenü (shell/TitleBar.tsx)
  const notice = useSelect((s) => s.graph?.notices?.find((n) => n.kind !== "consent") ?? null);
  const account = useSelect((s) => s.graph?.account?.email);
  const dialog = useUIValue("dialog");
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  if (dialog) return null;
  if (paused) {
    const signIn = async () => {
      setBusy(true);
      try {
        await (await import("../graph/boot")).graphSync()?.login();
      } catch (error) {
        toast(literalError(error));
      } finally {
        setBusy(false);
      }
    };
    const retry = () => void import("../graph/boot").then((m) => m.graphSync()?.syncNow());
    return (
      <div className="acct-banner" role="status">
        {paused === "auth" ? <KeyRound size={17} /> : <CloudOff size={17} />}
        <span className="acct-banner-text">{paused === "auth" ? (authError && authError !== t("sync.microsoftSigninRequired") ? authError : pending ? t("anm.paused.auth", { count: pending }) : t("sync.microsoftSigninRequired")) : t("anm.paused.offline", { count: pending })}</span>
        <span className="acct-banner-actions">
          {paused === "auth" ? (
            <Btn variant="primary" disabled={busy} onClick={() => signIn()}>
              {t("anm.paused.signIn")}
            </Btn>
          ) : (
            <Btn onClick={retry}>{t("anm.paused.retry")}</Btn>
          )}
        </span>
      </div>
    );
  }
  if (!notice) return null;
  const dismiss = () => mutate(t("anm.notice.ok"), (d) => void (d.graph && (d.graph.notices = (d.graph.notices ?? []).filter((x) => x.id !== notice.id))), { undoable: false });
  // selbst verbundene Unternehmensablage: für alle (schreibt ablagen.json) oder bewusst nur hier – nie still
  const decideCompany = (share: boolean) =>
    mutate(t(share ? "abl.notice.share" : "abl.notice.local"), (d) => {
      shareCompanyStorage(d, share);
      if (d.graph) d.graph.notices = (d.graph.notices ?? []).filter((x) => x.id !== notice.id);
    });
  const zeigbar = (notice.kind === "setup" || notice.kind === "contact" || notice.kind === "event" || notice.kind === "eventHeld") && !!notice.detail;
  const open = shown === notice.id && !!notice.detail;
  const icon = notice.kind === "revoked" || notice.kind === "limited" ? <ShieldAlert size={17} /> : notice.kind === "setup" || notice.kind === "contact" || notice.kind === "event" || notice.kind === "eventHeld" || notice.kind === "draft" || notice.kind === "newer" || notice.kind === "localOnly" ? <TriangleAlert size={17} /> : notice.kind === "takeover" ? <KeyRound size={17} /> : notice.kind === "setupGone" || notice.kind === "companyStorage" ? <FolderX size={17} /> : <Users size={17} />;
  return (
    <div className={`acct-banner${open ? " is-open" : ""}`} role="status">
      {icon}
      <span className="acct-banner-text">
        {noticeText(notice)}
        {notice.kind === "revoked" && <span className="acct-banner-hint">{t("anm.notice.revokedHint")}</span>}
        {open && notice.detail && <pre className="acct-banner-detail">{notice.detail}</pre>}
      </span>
      <span className="acct-banner-actions">
        {notice.kind === "revoked" && <Btn onClick={() => openDialog({ type: "full-access" })}>{t("anm.notice.forIt")}</Btn>}
        {zeigbar && <Btn onClick={() => setShown(open ? null : notice.id)}>{open ? t("einr.notice.hide") : t("einr.notice.show")}</Btn>}
        {zeigbar && (
          <Btn icon={<Copy size={14} />} onClick={() => copyText(`${noticeText(notice)}\n\n${notice.detail}`, t("einr.notice.copied"))}>
            {t("einr.notice.copy")}
          </Btn>
        )}
        {notice.kind === "setupGone" && <Btn onClick={() => openDialog({ type: "company-setup", section: "storage" })}>{t("einr.notice.setupGoneAction")}</Btn>}
        {notice.kind === "companyStorage" && (
          <>
            <Btn onClick={() => decideCompany(false)}>{t("abl.notice.local")}</Btn>
            <Btn variant="primary" onClick={() => decideCompany(true)}>
              {t("abl.notice.share")}
            </Btn>
          </>
        )}
        {notice.kind === "newer" && (
          <Btn onClick={() => (openDialog({ type: "update" }), void import("../platform/update").then((m) => m.checkForUpdates({ quiet: true })))}>
            {t("stand.update")}
          </Btn>
        )}
        {notice.kind === "limited" && (
          <Btn icon={<Copy size={14} />} onClick={() => copyText(t("anm.notice.limitedForIt", { email: account ?? "", areas: notice.items.join(", ") }), t("anm.notice.limitedCopied"))}>
            {t("anm.notice.limitedCopy")}
          </Btn>
        )}
        {notice.kind !== "companyStorage" && (
          <Btn variant="primary" onClick={dismiss}>
            {t("anm.notice.ok")}
          </Btn>
        )}
      </span>
    </div>
  );
}

export function noticeText(n: AccountNotice): string {
  if (n.kind === "setup") {
    const items = n.items.length ? n.items.join(", ") : t("einr.notice.someSettings");
    const name = n.by ?? "";
    if (n.reason === "clash") return t("einr.sync.clash", { items });
    if (n.reason === "takenOver") return t("einr.sync.takenOver", { name, items });
    if (n.reason === "noWrite") return t("einr.sync.noWrite", { name, items });
    return t("einr.sync.notSteward", { name, items });
  }
  if (n.kind === "contact") return t("sync.contactInputNotSaved", { items: n.items.join(", ") });
  if (n.kind === "event") return t("sync.descriptionNotSaved", { items: n.items.join(", ") });
  if (n.kind === "eventHeld") return t("sync.eventNotSaved", { items: n.items.join(", ") });
  if (n.kind === "draft") return t("sync.draftTwoVersions", { items: n.items.join(", ") });
  if (n.kind === "takeover") return t("einr.notice.takeover", { name: n.by ?? "" });
  if (n.kind === "newer") return n.by ? t("stand.newer", { name: n.by, items: n.items.join(", ") }) : t("stand.newerUnknown", { items: n.items.join(", ") });
  if (n.kind === "setupGone") return t("einr.notice.setupGone");
  if (n.kind === "companyStorage") return t("abl.notice.offer", { place: n.items[0] ?? "" });
  if (n.kind === "localOnly") return t("sync.localOnlyNotice", { items: n.items.join(", ") });
  if (n.kind === "revoked") return t("anm.notice.revoked", { areas: areasOf(n.items).join(", ") });
  // Büro mit älterer Freigabe: nur neue Funktionen fehlen; noch nie freigegeben: der Schritt der IT (#377)
  if (n.kind === "consent") return onlyNewMissing(n.items) ? t("anm.notice.consentNew") : t("anm.notice.consent", { areas: areasOf(n.items).join(", ") });
  if (n.kind === "limited") return t("anm.notice.limited", { areas: n.items.join(", ") });
  if (n.kind === "team") return n.items[0] ? t("anm.notice.team", { team: n.items[0] }) : t("anm.notice.teamUnnamed");
  return t("anm.notice.role", { roles: n.items.map((r) => MS_ROLE_LABEL[r as MsRole] ?? r).join(", ") });
}
