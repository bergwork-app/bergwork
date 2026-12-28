// „Deine IT muss berg:work Projects einmal freigeben“ – die App weiß es selbst, nicht erst der Browser.
// Die Anmeldung ist zweistufig (src-tauri/src/auth/mod.rs): Stufe 1 im Browser nur Konto und Mandant, Stufe 2 still alle
// Berechtigungen. Fehlt die Freigabe, kennt die App Konto und Mandanten (wartende Anmeldung): Link für genau diesen
// Mandanten, Mail/PDF an die IT, und sie prüft still (alle 2 Minuten, beim Zurückkommen ins Fenster), bis die Freigabe
// da ist – dann „Freigabe ist da – verbunden“ und weiter, ohne neues Durchklicken (domain/consent.ts `watchConsent`).
// Lässt die Firma nicht einmal Stufe 1 zu, fehlt das Konto: Firmenadresse eintragen (oder vom Windows-Konto), der
// Mandant wird ohne Anmeldung aufgelöst; daneben „Nur abgebrochen? Erneut anmelden“.
// Nebenweg „Ich darf selbst zustimmen“ (im Browser); eigene App-Registrierung der IT (Connect.tsx) nur noch als Nebenweg.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Check, ChevronDown, ChevronRight, Copy, FileDown, KeyRound, PlayCircle, RefreshCw, Send } from "../../../ui/icons";
import { ACCESS, BERGWORK_CLIENT_ID, adminConsentUrl } from "../../../domain/access";
import { consentProblem, consentRequest, linkTenant, rememberConsentRequest, signInCancelled, watchConsent, type ConsentProblem, type ConsentRequest } from "../../../domain/consent";
import { buildItGuide, itMailto, type ItGuide } from "../../../domain/it-guide";
import { isEmail } from "../../../domain/mail-actions";
import { fmtDate } from "../../../domain/dates";
import { toast } from "../../../store/ui";
import { isNative } from "../../../platform";
import { getMicrosoftConsent, nativeCommand, type MicrosoftConsent, type PendingAccount } from "../../../platform/session";
import { openAppLink } from "../../m365/OpenIn";
import { openDialog } from "../../../store/ui";
import { saveBlob } from "../../files/download";
import { Btn } from "../../../ui/primitives";
import { currentLang, localeTag, t, tn } from "../../../i18n";
import "./welcome.css";
import { literalError, userError } from "../../../ui/errors";
import { useCheckOnLeave } from "../../../ui/checkOnLeave";

/** Web-Vorschau ohne Rust-Schicht: Client-ID für den Link (wie release.config.json `graphClientId`) */
export const PREVIEW_CLIENT_ID = BERGWORK_CLIENT_ID;

interface AuthInfo {
  clientId: string;
  authorityHost?: string;
}

/** Link für die Administratorzustimmung: Rust (`graph_auth_admin_consent_url`), in der Web-Vorschau dieselbe Adresse aus domain/access.ts */
export async function consentLinkFor(tenant: string): Promise<{ url: string; clientId: string }> {
  // still: Einrichtung: ohne Antwort keine Vorschläge bzw. kein Fund – die Auswahl bleibt bedienbar, der Abgleich prüft erneut
  const cfg = await nativeCommand<AuthInfo>("graph_auth_get_config").catch(() => null);
  const clientId = cfg?.clientId || PREVIEW_CLIENT_ID;
  // still: Einrichtung: ohne Antwort keine Vorschläge bzw. kein Fund – die Auswahl bleibt bedienbar, der Abgleich prüft erneut
  const url = cfg ? await nativeCommand<string>("graph_auth_admin_consent_url", { tenant }).catch(() => null) : null;
  return { url: url ?? adminConsentUrl({ clientId, tenant, authorityHost: cfg?.authorityHost }), clientId };
}

/** Anleitung für die IT: nur Zustimmung, alle Berechtigungen der App in der Liste */
export const consentGuide = (clientId: string, url: string): ItGuide => buildItGuide(null, { clientId, consentUrl: url, missing: ACCESS, consentOnly: true });

// ---------------------------------------------------------------- Web-Vorschau (`?consentRequired`, Prüfen und Bilder)

const params = () => (!isNative && typeof location !== "undefined" ? new URLSearchParams(location.search) : null);
/** `?consentRequired` = Stufe 1 klappt, Freigabe fehlt; `?consentRequired=blocked` = Firma lässt nicht einmal Stufe 1 zu */
export const simulatedConsentMode = (): "pending" | "blocked" | null => {
  const p = params();
  if (!p?.has("consentRequired")) return null;
  return p.get("consentRequired") === "blocked" ? "blocked" : "pending";
};
const SIM_KEY = "bergwork-projects:sim-pending";
const SIM_TENANT = "3f6a9c2e-5b1d-4e8a-9c7f-2d4b6e8a1c3f";
const simAccount = (): PendingAccount => (currentLang() === "en" ? { name: "Alex Smith", email: "alex.smith@company.example", tenantId: SIM_TENANT } : { name: "Alex Muster", email: "alex.muster@firma.example", tenantId: SIM_TENANT });

/** Simulierte Anmeldung der Vorschau: derselbe Fehlertext wie aus src-tauri/src/auth (merkt sich Stufe 1) */
export function simulatedSignInError(): string {
  if (simulatedConsentMode() === "blocked") return "consent_declined: access_denied: error_subcode=cancel";
  try {
    localStorage.setItem(SIM_KEY, "1");
  } catch {
    // ohne Speicher: Seite ohne Konto
  }
  const a = simAccount();
  return `admin_consent_required: approval missing for ${a.email} (tenant ${a.tenantId}) – invalid_grant: AADSTS65001: The user or administrator has not consented to use the application.`;
}

function simulatedApi(): MicrosoftConsent {
  const signedIn = () => {
    try {
      return localStorage.getItem(SIM_KEY) === "1";
    } catch {
      return false;
    }
  };
  return {
    pending: async () => (simulatedConsentMode() === "pending" && signedIn() ? simAccount() : null),
    // `?consentGranted`: die IT hat inzwischen zugestimmt
    check: async () => !!params()?.has("consentGranted"),
    consentSelf: async () => {
      throw new Error("admin_consent_required: consent_declined: access_denied: error_subcode=cancel");
    },
    tenantOf: async (email) => (/@(firma|company)\.example$/i.test(email) ? SIM_TENANT : null),
    accountHint: async () => null,
  };
}

/** Anmeldung mit Microsoft (graph/boot.ts) bzw. die Simulation der Vorschau; ohne beides null */
export function consentApi(): MicrosoftConsent | null {
  return getMicrosoftConsent() ?? (simulatedConsentMode() ? simulatedApi() : null);
}

/** Vorschau: nach „Freigabe ist da“ nicht weiter (Bild des Zustands) */
const holdAfterGrant = () => !!params()?.has("consentGranted");

// ---------------------------------------------------------------- Rechtstexte

/** Nutzungsbedingungen und Datenschutzhinweis auf bergwork.app (Rechtstexte-Agent, feat/rechtstexte-enterprise) */
export const legalUrls = () => (currentLang() === "en" ? { terms: "https://bergwork.app/terms/", privacy: "https://bergwork.app/privacy/" } : { terms: "https://bergwork.app/de/terms/", privacy: "https://bergwork.app/de/privacy/" });

/** Eine ruhige Zeile „Es gelten …“ mit Links – kein Häkchen, keine eigene Zustimmung (Rechtstexte-Agent 21.12.2026) */
export function LegalLine() {
  const urls = legalUrls();
  const link = (url: string, label: string) => (
    <button key={url} type="button" className="fr-link" onClick={() => openAppLink(url)}>
      {label}
    </button>
  );
  return <p className="cn-legal">{tn("consent.legal", { terms: link(urls.terms, t("consent.terms")), privacy: link(urls.privacy, t("consent.privacy")) })}</p>;
}

// ---------------------------------------------------------------- Seite

interface Props {
  problem: ConsentProblem;
  /** page = Anmeldeseite, dialog = „Mit Microsoft 365 verbinden“ im Kontomenü */
  variant: "page" | "dialog";
  onRetry: () => Promise<void>;
  /** Freigabe ist da (still geprüft oder selbst zugestimmt): angemeldet, weiter ins Onboarding */
  onConnected?: () => void;
  /** Nebenweg: eigene App-Registrierung der IT (Client-ID eintragen) */
  onOwnRegistration?: () => void;
  /** Rechte Seite der Anmeldeseite: was die IT bekommt */
  onGuide?: (g: ItGuide) => void;
  /** Bis die IT zustimmt: Beispieldaten */
  onDemo?: () => void;
}


export function ConsentPanel({ problem, variant, onRetry, onConnected, onOwnRegistration, onGuide, onDemo }: Props) {
  const api = useMemo(consentApi, []);
  const [request, setRequest] = useState<ConsentRequest | null>(consentRequest);
  /** undefined = wird geladen, null = kein Konto (Stufe 1 gesperrt) */
  const [pending, setPending] = useState<PendingAccount | null | undefined>(undefined);
  const [email, setEmail] = useState(() => request?.email ?? "");
  const [resolved, setResolved] = useState<string | null>(null);
  const [address, setAddress] = useState(() => request?.to ?? "");
  const check = useCheckOnLeave();
  const [link, setLink] = useState<{ url: string; clientId: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [checking, setChecking] = useState(false);
  const [granted, setGranted] = useState(false);
  const [selfDenied, setSelfDenied] = useState(false);
  const [more, setMore] = useState(false);
  const [reload, setReload] = useState(0);
  const known = !!pending;
  const typed = isEmail(email) ? email : "";
  const tenant = linkTenant(pending?.tenantId, resolved, typed);

  // Konto aus Stufe 1 (wartende Anmeldung); sonst die Adresse des Rechners als Vorschlag
  useEffect(() => {
    let live = true;
    void (async () => {
      // still: Einrichtung: ohne Antwort keine Vorschläge bzw. kein Fund – die Auswahl bleibt bedienbar, der Abgleich prüft erneut
      const p = (await api?.pending().catch(() => null)) ?? null;
      if (!live) return;
      setPending(p);
      if (p) return setEmail(p.email);
      // still: Einrichtung: ohne Antwort keine Vorschläge bzw. kein Fund – die Auswahl bleibt bedienbar, der Abgleich prüft erneut
      const hint = await api?.accountHint().catch(() => null);
      if (live && hint) setEmail((e) => e || hint);
    })();
    return () => {
      live = false;
    };
  }, [api, reload]);

  // ohne Konto: Mandant aus der eingetragenen Adresse auflösen (ohne Anmeldung)
  useEffect(() => {
    setResolved(null);
    if (known || !typed || !api) return;
    let live = true;
    const timer = setTimeout(() => void api.tenantOf(typed).then((tid) => live && setResolved(tid)), 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [typed, known, api]);

  useEffect(() => {
    let live = true;
    void consentLinkFor(tenant).then((l) => live && setLink(l));
    return () => {
      live = false;
    };
  }, [tenant]);
  const guide = useMemo(() => (link ? consentGuide(link.clientId, link.url) : null), [link]);
  useEffect(() => {
    if (guide) onGuide?.(guide);
  }, [guide, onGuide]);

  // Freigabe ist da: sofort weiter (Connect.tsx `afterSignIn` hält die Verbindungsseite, bis feststeht, ob die
  // Einrichtung kommt). Direkt im Aufruf, nicht erst nach dem Neuzeichnen: Mit dem Konto wechselt die Hülle auf
  // „verbinden“ und hängt diese Seite aus – vorher kam die App dann ohne Einrichtung (und mit 1,5 s Wartezeit ebenso).
  const connectedRef = useRef(onConnected);
  connectedRef.current = onConnected;
  const grantedOnce = useRef(false);
  const grantedNow = useCallback(() => {
    if (grantedOnce.current) return;
    grantedOnce.current = true;
    setGranted(true);
    rememberConsentRequest(null);
    if (!holdAfterGrant()) connectedRef.current?.();
  }, []);
  // still prüfen, solange die Seite offen ist (sofort, alle 2 Minuten, beim Zurückkommen ins Fenster)
  const [watch, setWatch] = useState<ReturnType<typeof watchConsent> | null>(null);
  useEffect(() => {
    if (!known || granted || !api) return;
    const w = watchConsent({
      check: async () => {
        setChecking(true);
        try {
          const ok = await api.check();
          // gleich hier, nicht erst über `onGranted`: mit dem Konto hängt die Hülle diese Seite aus (Prüfung gestoppt),
          // dann käme `onGranted` nie an und die Einrichtung würde übersprungen
          if (ok) grantedNow();
          return ok;
        } finally {
          setChecking(false);
        }
      },
      onChecked: (at) => setCheckedAt(at),
      onGranted: grantedNow,
      target: typeof window !== "undefined" ? window : null,
    });
    setWatch(w);
    void w.checkNow();
    return () => w.stop();
  }, [known, granted, api, grantedNow]);


  const sent = (to: string) => {
    const r = { to, email: (pending?.email ?? email).trim(), at: new Date().toISOString() };
    rememberConsentRequest(r);
    setRequest(r);
  };
  const savePdf = async (g: ItGuide) => {
    const { guidePdf } = await import("./guidePdf");
    saveBlob(await guidePdf(g), g.fileName);
  };
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    try {
      await f();
    } catch (error) {
      // Erneut anmelden meldet seine Fehler selbst (onRetry); hier nur Mail/PDF/Zwischenablage
      toast(userError(error, "consent"));
    } finally {
      setBusy(false);
    }
  };
  const mail = () =>
    run(async () => {
      if (!guide) return;
      const m = itMailto(guide, address);
      if (!m.full) await savePdf(guide);
      openAppLink(m.url);
      sent(address.trim());
      toast(m.full ? t("connect.mailOpenedFull") : t("connect.mailOpened"));
    });
  const pdf = () =>
    run(async () => {
      if (!guide) return;
      await savePdf(guide);
      sent(address.trim() || request?.to || "");
      toast(t("access.pdfSaved"));
    });
  const copy = () =>
    run(async () => {
      if (!link) return;
      await navigator.clipboard?.writeText(link.url);
      sent(address.trim() || request?.to || "");
      toast(t("consent.linkCopied"));
    });
  const retry = () =>
    run(async () => {
      await onRetry();
      setReload((n) => n + 1);
    });
  const self = async () => {
    if (!api) return;
    setBusy(true);
    try {
      await api.consentSelf(pending?.email ?? (typed || undefined));
      grantedNow();
    } catch (error) {
      if (consentProblem(error)) setSelfDenied(true);
      else if (!signInCancelled(error)) toast(literalError(error));
    } finally {
      setBusy(false);
    }
  };

  const badEmail = !!email.trim() && !isEmail(email);
  const badAddress = !!address.trim() && !isEmail(address);
  // rot erst nach dem Verlassen des Felds, nicht beim Tippen
  const waiting = !!request;
  const title = granted ? t("consent.granted") : waiting ? t("consent.waitingTitle") : t("consent.title");
  const lead = granted
    ? t("consent.grantedHint")
    : waiting && known
      ? t("consent.waitingLeadKnown", { date: fmtDate(request.at), to: request.to || "IT" })
      : waiting
        ? request.to
          ? t("consent.waitingLead", { date: fmtDate(request.at), to: request.to })
          : t("consent.waitingLeadNoTo", { date: fmtDate(request.at) })
        : known
          ? t("consent.leadKnown", { email: pending.email })
          : t("consent.leadUnknown");
  const time = checkedAt?.toLocaleTimeString(localeTag(), { hour: "2-digit", minute: "2-digit" });

  return (
    <div className="cn-consent" data-consent={granted ? "granted" : known ? "pending" : problem}>
      {variant === "page" ? (
        <>
          <h1>{title}</h1>
          <p className="welcome-lead">{lead}</p>
        </>
      ) : (
        <>
          <h2 className="cn-consent-title">{title}</h2>
          <p className="cn-lead">{lead}</p>
        </>
      )}

      {granted ? (
        <div className="cn-granted" role="status">
          <span className="cn-granted-icon">
            <Check size={18} />
          </span>
          <span>{pending?.email ?? email}</span>
          {holdAfterGrant() && (
            <Btn variant="primary" icon={<ArrowRight size={14} />} onClick={() => onConnected?.()}>
              {t("consent.continue")}
            </Btn>
          )}
        </div>
      ) : (
        <>
          {selfDenied && <p className="cn-note">{t("consent.selfDenied")}</p>}
          <div className="cn-steps">
            <section className={`cn-step${waiting && !known ? "" : " is-main"}`}>
              <h2>
                <span className="cn-num">1</span>
                {t("consent.linkLabel")}
              </h2>
              <div className="cn-link">
                <code className="cn-mono" title={link?.url}>
                  {link?.url ?? "…"}
                </code>
                <Btn variant="ghost" icon={<Copy size={14} />} disabled={busy || !link} onClick={() => void copy()}>
                  {t("consent.copyLink")}
                </Btn>
              </div>
              {!known && tenant === "organizations" && <p className="cn-hint">{t("consent.tenantOrganizations")}</p>}
              {!known && pending !== undefined && (
                <label className="cn-field">
                  <span data-tip={t("consent.yourEmailHint")}>{t("consent.yourEmail")}</span>
                  <input className="app-input" type="email" placeholder={t("consent.emailPlaceholder")} aria-invalid={check.shown("email", badEmail)} value={email} onChange={(e) => setEmail(e.target.value)} onBlur={check.leave("email")} />
                </label>
              )}
              <div className="cn-row">
                <input className="app-input" type="email" placeholder={t("connect.itAddress")} aria-label={t("connect.itAddress")} aria-invalid={check.shown("address", badAddress)} value={address} onChange={(e) => setAddress(e.target.value)} onBlur={check.leave("address")} />
                <Btn variant={waiting ? "default" : "primary"} icon={<Send size={14} />} disabled={busy || badAddress || !guide} tip={badAddress ? t("connect.badAddress") : undefined} onClick={() => void mail()}>
                  {t("connect.openMail")}
                </Btn>
              </div>
              {/* Nachrangiges für die IT eingeklappt: der Hauptweg (Link kopieren oder Mail) bleibt in 3 Sekunden klar */}
              <button type="button" className="fr-link cn-more-toggle" aria-expanded={more} onClick={() => setMore((m) => !m)}>
                {more ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                {t("consent.moreForIt")}
              </button>
              {more && (
                <div className="cn-more">
                  {tenant !== "organizations" && <p className="cn-hint">{t("consent.tenant", { tenant })}</p>}
                  <Btn variant="ghost" icon={<FileDown size={14} />} disabled={busy || !guide} onClick={() => void pdf()}>
                    {t("access.pdf")}
                  </Btn>
                  {onOwnRegistration && (
                    <button type="button" className="fr-link" disabled={busy} onClick={onOwnRegistration}>
                      {t("consent.ownRegistration")}
                    </button>
                  )}
                </div>
              )}
            </section>
            {known ? (
              <section className="cn-step cn-watch" aria-live="polite">
                <h2>
                  <span className="cn-num">2</span>
                  {t("consent.watching")}
                </h2>
                {time && <p className="cn-hint">{t("consent.lastCheck", { time })}</p>}
                <Btn variant="default" icon={<RefreshCw size={14} />} disabled={busy || checking || !watch} onClick={() => void watch?.checkNow()}>
                  {t("consent.checkNow")}
                </Btn>
              </section>
            ) : (
              <section className={`cn-step${waiting ? " is-main" : ""}`}>
                <h2>
                  <span className="cn-num">2</span>
                  {t("consent.step2")}
                </h2>
                <p className="cn-hint">{t("consent.step2Hint")}</p>
                <Btn variant={waiting ? "primary" : "default"} icon={<KeyRound size={14} />} disabled={busy} onClick={() => void retry()}>
                  {t("consent.retry")}
                </Btn>
              </section>
            )}
          </div>
          <div className="cn-local cn-side">
            {api && (
              <Btn variant="default" icon={<KeyRound size={14} />} disabled={busy} onClick={() => void self()}>
                {t("consent.selfConsent")}
              </Btn>
            )}
            {!known && (
              <button type="button" className="fr-link" disabled={busy} onClick={() => void retry()}>
                {t("consent.justCancelled")}
              </button>
            )}
          </div>
          <p className="cn-trust">
            {t("consent.noServer")}{" "}
            <button type="button" className="fr-link" onClick={() => openDialog({ type: "it-info", tenant })}>
              {t("consent.forIt")}
            </button>
          </p>
          <LegalLine />
          {onDemo && (
            <div className="cn-meanwhile">
              <span className="cn-label">{t("connect.meanwhile")}</span>
              <button type="button" className="welcome-option" disabled={busy} onClick={onDemo}>
                <span className="welcome-option-icon">
                  <PlayCircle size={18} />
                </span>
                <span className="welcome-option-text">
                  <strong>{t("connect.demo")}</strong>
                  <span>{t("connect.demoHint")}</span>
                </span>
                <ArrowRight size={16} className="welcome-option-go" />
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
