// „Mit Microsoft 365 verbinden“: der zentrale Schritt, solange die App keine eingebaute Client-ID hat (release.config.json
// `graphClientId` leer). Erst damit ist Projects richtig nutzbar; die IT richtet einmal eine App-Registrierung ein. Von
// hier: Anleitung an die IT (Mail im Standard-Mailprogramm, PDF, Text), Client-ID und Mandant eintragen → anmelden.
// Bis die IT antwortet, wartet die Einrichtung hier (die Anfrage merkt sich das Gerät, `itRequest`); zum Überbrücken
// gibt es die Beispieldaten, „lokal starten“ nur als Nebenweg für Firmen ohne Microsoft 365.
// Anmeldeseite: shell/SignIn.tsx (Stufe „connect“); lokal bzw. in den Beispieldaten: Dialog über das Kontomenü
// (FullAccessDialog) und beim nächsten Start (`useConnectReminder`).

import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Copy, FileDown, KeyRound, PlayCircle, Send } from "../../../ui/icons";
import { ACCESS, isClientId } from "../../../domain/access";
import { consentProblem, rememberConsentRequest, signInCancelled, type ConsentProblem } from "../../../domain/consent";
import { buildItGuide, isTenant, itGuideText, itMailto, parseItReply, type ItGuide } from "../../../domain/it-guide";
import { isEmail } from "../../../domain/mail-actions";
import { fmtDate } from "../../../domain/dates";
import { beginFirstRun, detectPath, firstRunOf, markGuideCreated, setItAddress } from "../../../domain/firstrun";
import { getMode, getState, mutate, subscribe } from "../../../store/store";
import { openDialog, setFirstRunPending, toast } from "../../../store/ui";
import { isNative, platform } from "../../../platform";
import { nativeCommand, useMicrosoftSignIn } from "../../../platform/session";
import { appLog } from "../../../platform/applog";
import { openAppLink } from "../../m365/OpenIn";
import { saveBlob } from "../../files/download";
import { Btn, Dialog } from "../../../ui/primitives";
import { ConsentPanel, PREVIEW_CLIENT_ID } from "./Consent";
import { t } from "../../../i18n";
import "./welcome.css";
import { literalError } from "../../../ui/errors";
import { useCheckOnLeave } from "../../../ui/checkOnLeave";

// ---------------------------------------------------------------- Anfrage an die IT (je Gerät)

export interface ItRequest {
  /** Adresse der IT (leer: nur PDF gespeichert bzw. Text kopiert) */
  to: string;
  at: string;
}

const KEY = "bergwork-projects:it-request";

/** Vor der Anmeldung gibt es keinen Zustand einer Person – die Anfrage liegt deshalb beim Gerät */
export function itRequest(): ItRequest | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<ItRequest> | null;
    return v && typeof v.at === "string" ? { to: String(v.to ?? ""), at: v.at } : null;
  } catch {
    return null;
  }
}

function rememberRequest(r: ItRequest | null) {
  try {
    if (r) localStorage.setItem(KEY, JSON.stringify(r));
    else localStorage.removeItem(KEY);
  } catch {
    // ohne Speicher erscheint der Schritt beim nächsten Start ohne „Wartet auf deine IT“
  }
  // lokal: auch im Onboarding-Stand (wie „Vollen Umfang freischalten“)
  const s = getState();
  if (r && getMode() === "real" && firstRunOf(s))
    mutate(t("access.guide"), (d) => {
      if (r.to) setItAddress(d, r.to);
      markGuideCreated(d, new Date(r.at));
    }, { undoable: false });
}

// ---------------------------------------------------------------- Anmeldung

const previewFlag = (name: string) => !isNative && typeof location !== "undefined" && new URLSearchParams(location.search).has(name);
/** Web-Vorschau: `?noClientId` zeigt den Schritt wie die Desktop-App ohne Client-ID (Prüfen, Bilder; Speichern simuliert) */
const simulated = previewFlag("noClientId");
/**
 * Web-Vorschau: `?consentRequired` wie die Desktop-App mit eingebauter Client-ID in einer Firma, in der die IT Apps
 * freigeben muss – Stufe 1 klappt, die Freigabe fehlt (`=blocked`: nicht einmal Stufe 1), Consent.tsx
 */
export const simulatedConsent = previewFlag("consentRequired");
/** Lokal starten gibt es in der Desktop-App (und im Test) */
export const canStartLocal = isNative || !!platform.info.e2e || simulated || simulatedConsent;

/** Client-ID der Anmeldung: "" = keine eingerichtet (dieser Schritt), null = gibt es hier nicht (Web-Vorschau) */
export async function clientIdOf(): Promise<string | null> {
  if (simulated) return "";
  if (simulatedConsent) return PREVIEW_CLIENT_ID;
  if (!isNative) return null;
  // still: Einrichtung: ohne Antwort keine Vorschläge bzw. kein Fund – die Auswahl bleibt bedienbar, der Abgleich prüft erneut
  const c = await nativeCommand<{ clientId: string }>("graph_auth_get_config").catch(() => null);
  return c ? c.clientId : null;
}

/** Nach der Anmeldung: Onboarding beginnen, sobald der Zustand da ist (Microsoft: erster Abgleich) */
export async function afterSignIn(path: "auto" | "local" | "demo") {
  const graph = path === "auto" && !!getState().graph;
  // Stand schon da (gespeicherter, abgeglichener Stand desselben Kontos, lokal): sofort entscheiden, ohne Sperre und
  // ohne Warten – im selben Aufruf, die Hülle zeichnet gleich mit dem Ergebnis
  if (stateReady(graph)) return decideFirstRun(path);
  // Bis feststeht, ob die Einrichtung kommt, bleibt die Verbindungsseite stehen (App.tsx, mit Schritt des ersten
  // Abgleichs). Vorher zeigte die Hülle nach dem ersten Abgleich schon die App, und erst die nächste Runde hier (bis
  // 150 ms, unter Last länger) öffnete die Einrichtung darüber – ein Kollege sah kurz die App, dann sprang „Du trittst …
  // bei“ auf (Büro-Tag BT01/BT03/BT04/BT05/BT06, 24./25.11.)
  pendingSignIns += 1;
  setFirstRunPending(true);
  try {
    const started = Date.now();
    // Microsoft: auf den ersten Abgleich warten (Einrichtungsdatei entscheidet über Chef/Beitritt). 20 s waren zu knapp –
    // bei großen Postfächern entschied dann der Zufall, und eine zweite Person konnte die Einrichtung überschreiben
    const ready = await untilReady(graph, 120_000);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (!ready) appLog("warn", "einrichtung", `erster Abgleich nach ${Math.round((Date.now() - started) / 1000)} s nicht fertig – Weg ohne gelesene Einrichtungsdatei gewählt`);
    decideFirstRun(path);
  } finally {
    // im selben Takt wie der Beginn der Einrichtung: die Hülle zeichnet erst mit offener Einrichtung
    pendingSignIns -= 1;
    if (!pendingSignIns) setFirstRunPending(false);
  }
}

/** Einrichtung beginnen bzw. fortsetzen (Pfad aus der gelesenen Einrichtungsdatei) */
function decideFirstRun(path: "auto" | "local" | "demo") {
  // mit Microsoft verbunden: die Anfrage an die IT ist erledigt (Adresse bleibt für „Vollen Umfang freischalten“)
  const request = path === "auto" ? itRequest() : null;
  mutate(t("firstRun.title"), (d) => {
    beginFirstRun(d, path === "demo" ? "demo" : detectPath(d, path === "local"));
    if (request?.to) setItAddress(d, request.to);
  }, { undoable: false });
  if (path === "auto") {
    rememberRequest(null);
    rememberConsentRequest(null);
  }
}

/** laufende `afterSignIn` (zweimal angestoßen: Anmeldung und „verbunden“) – die Verbindungsseite bleibt bis zur letzten */
let pendingSignIns = 0;

/** Person da und (Microsoft) erster Abgleich fertig */
function stateReady(graph: boolean): boolean {
  const s = getState();
  return !!s.me && s.people.some((p) => p.id === s.me) && (!graph || !!s.graph?.lastSync);
}

/** Wartet auf `stateReady`: sofort beim Zustandswechsel, nicht erst in der nächsten Runde */
function untilReady(graph: boolean, timeout: number): Promise<boolean> {
  const ready = () => stateReady(graph);
  if (ready()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      clearTimeout(timer);
      off();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), timeout);
    const off = subscribe(() => void (ready() && done(true)));
  });
}

/** Fehlertext der Anmeldung für eine Meldung (Zustimmung fehlt → eigener Schritt, nicht hier) */
export function signInError(error: unknown): string {
  return signInCancelled(error) ? t("consent.cancelled") : literalError(error);
}

/** Anleitung ohne Person und Unternehmen, außer lokal eingerichtet (der Nutzer schickt sie selbst) */
const guideFor = (dialog: boolean): ItGuide => buildItGuide(dialog && getMode() === "real" ? getState() : null, { missing: ACCESS });

// ---------------------------------------------------------------- Schritt

/** Schritt in dieser Sitzung schon gezeigt (Anmeldeseite, Dialog) – dann keine Erinnerung beim Start */
let reminded = false;

interface PanelProps {
  /** page = Anmeldeseite (vor der Anmeldung), dialog = lokal bzw. Beispieldaten */
  variant: "page" | "dialog";
  /** nach dem Speichern der Client-ID: anmelden */
  onSignIn: () => Promise<void>;
  onDemo?: () => void;
  onLocal?: () => void;
  /** Nebenweg für Fortgeschrittene: eigene App-Registrierung der IT statt der eingebauten Client-ID */
  ownRegistration?: boolean;
  /** Freigabe der IT kam später (still geprüft): angemeldet, ohne neues Durchklicken */
  onConnected?: () => void;
}

export function ConnectPanel({ variant, onSignIn, onDemo, onLocal, ownRegistration = false, onConnected }: PanelProps) {
  const dialog = variant === "dialog";
  // in dieser Sitzung schon gesehen: keine Erinnerung mehr (z. B. gleich danach lokal gestartet)
  reminded = true;
  const [request, setRequest] = useState(itRequest);
  const [configured, setConfigured] = useState<string | null>(null);
  const [address, setAddress] = useState(() => request?.to || (dialog && firstRunOf(getState())?.itAddress) || "");
  const check = useCheckOnLeave();
  const [clientId, setClientId] = useState("");
  const [tenant, setTenant] = useState("");
  const [busy, setBusy] = useState(false);
  const [own, setOwn] = useState(ownRegistration);
  const [consent, setConsent] = useState<ConsentProblem | null>(null);
  const local = dialog && getMode() === "real";
  const localProjects = local ? getState().projects.filter((p) => !p.archived).length : 0;

  useEffect(() => {
    let live = true;
    void clientIdOf().then((id) => {
      if (!live) return;
      // eigene Registrierung gewählt: Schritte wie ohne Client-ID, die eingebaute bleibt bis zum Speichern
      if (own) return setConfigured(null);
      setConfigured(id);
      // inzwischen eingerichtet (Richtlinie, eingebaute Client-ID): keine offene Anfrage mehr
      if (id) {
        rememberRequest(null);
        setRequest(null);
      }
    });
    return () => {
      live = false;
    };
  }, [own]);

  const sent = (to: string) => {
    const r = { to, at: new Date().toISOString() };
    rememberRequest(r);
    setRequest(r);
  };
  const savePdf = async (g: ItGuide) => {
    const { guidePdf } = await import("./guidePdf");
    saveBlob(await guidePdf(g), g.fileName);
  };
  const mail = async () => {
    setBusy(true);
    try {
      const g = guideFor(dialog);
      const m = itMailto(g, address);
      // Die ganze Anleitung passt fast nie in eine mailto-Adresse: dann Kurzfassung und das PDF zum Anhängen
      if (!m.full) await savePdf(g);
      openAppLink(m.url);
      sent(address.trim());
      toast(m.full ? t("connect.mailOpenedFull") : t("connect.mailOpened"));
    } finally {
      setBusy(false);
    }
  };
  const pdf = async () => {
    setBusy(true);
    try {
      await savePdf(guideFor(dialog));
      sent(address.trim() || request?.to || "");
      toast(t("access.pdfSaved"));
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    await navigator.clipboard?.writeText(itGuideText(guideFor(dialog), false));
    sent(address.trim() || request?.to || "");
    toast(t("connect.textCopied"));
  };
  const save = async () => {
    setBusy(true);
    try {
      // wie graph/auth `setConfig` (src-tauri/src/auth/config.rs prüft GUID und Mandant)
      if (!simulated && !simulatedConsent) await nativeCommand("graph_auth_set_config", { patch: { clientId: clientId.trim(), tenantId: tenant.trim() } });
      await onSignIn();
    } catch (error) {
      failed(error);
    } finally {
      setBusy(false);
    }
  };
  // Zustimmung fehlt (Standardrichtlinie des Mandanten): Weg über die IT statt einer Fehlermeldung
  const failed = (error: unknown) => {
    const problem = consentProblem(error);
    if (problem) setConsent(problem);
    else toast(signInError(error));
  };
  const signInOnly = async () => {
    setBusy(true);
    try {
      await onSignIn();
      setConsent(null);
    } catch (error) {
      failed(error);
    } finally {
      setBusy(false);
    }
  };

  if (consent)
    return (
      <ConsentPanel
        variant={variant}
        problem={consent}
        onRetry={signInOnly}
        onConnected={onConnected}
        onOwnRegistration={
          own
            ? undefined
            : () => {
                setConsent(null);
                setOwn(true);
              }
        }
      />
    );

  const badAddress = !!address.trim() && !isEmail(address);
  const badClient = !!clientId.trim() && !isClientId(clientId);
  const badTenant = !!tenant.trim() && !isTenant(tenant);
  // rot erst nach dem Verlassen des Felds, nicht beim Tippen
  const showAddress = check.shown("address", badAddress);
  const showClient = check.shown("client", badClient);
  const showTenant = check.shown("tenant", badTenant);
  const ready = isClientId(clientId) && isTenant(tenant);
  const localNote = local && <p className="cn-note">{t("connect.localData", { count: localProjects })}</p>;
  const waiting = request && !configured;

  const send = (n: number) => (
    <section className={`cn-step${waiting ? "" : " is-main"}`} key="send">
      <h2>
        <span className="cn-num">{n}</span>
        {waiting ? t("connect.step1Again") : t("connect.step1")}
      </h2>
      <p className="cn-hint">{t("connect.step1Hint")}</p>
      <div className="cn-row">
        <input className="app-input" type="email" placeholder={t("connect.itAddress")} aria-label={t("connect.itAddress")} aria-invalid={showAddress} value={address} onChange={(e) => setAddress(e.target.value)} onBlur={check.leave("address")} />
        <Btn variant={waiting ? "default" : "primary"} icon={<Send size={14} />} disabled={busy || badAddress} tip={badAddress ? t("connect.badAddress") : undefined} onClick={() => void mail()}>
          {t("connect.openMail")}
        </Btn>
      </div>
      <div className="cn-row">
        <Btn variant="ghost" icon={<FileDown size={14} />} disabled={busy} onClick={() => void pdf()}>
          {t("access.pdf")}
        </Btn>
        <Btn variant="ghost" icon={<Copy size={14} />} disabled={busy} onClick={() => void copy()}>
          {t("connect.copyText")}
        </Btn>
      </div>
    </section>
  );
  const enter = (n: number) => (
    <section className={`cn-step${waiting ? " is-main" : ""}`} key="enter">
      <h2>
        <span className="cn-num">{n}</span>
        {t("connect.step2")}
      </h2>
      <p className="cn-hint">{t("connect.step2Hint")}</p>
      <label className="cn-field">
        <span>{t("connect.clientId")}</span>
        <input
          className="app-input cn-mono"
          value={clientId}
          placeholder="00000000-0000-0000-0000-000000000000"
          spellCheck={false}
          aria-invalid={showClient}
          onBlur={check.leave("client")}
          onChange={(e) => {
            const v = parseItReply(e.target.value);
            setClientId(v.clientId);
            if (v.tenant) setTenant(v.tenant);
          }}
        />
        {showClient && <span className="cn-error">{t("connect.badClientId")}</span>}
      </label>
      <label className="cn-field">
        <span>{t("connect.tenant")}</span>
        <input className="app-input cn-mono" value={tenant} placeholder="firma.onmicrosoft.com" spellCheck={false} aria-invalid={showTenant} onChange={(e) => setTenant(e.target.value)} onBlur={check.leave("tenant")} />
        {showTenant && <span className="cn-error">{t("connect.badTenant")}</span>}
      </label>
      {localNote}
      <Btn variant={waiting ? "primary" : "default"} icon={<KeyRound size={14} />} disabled={busy || !ready} onClick={() => void save()}>
        {t("connect.saveAndSignIn")}
      </Btn>
    </section>
  );

  const lead = waiting ? (request.to ? t("connect.waitingLead", { date: fmtDate(request.at), to: request.to }) : t("connect.waitingLeadNoTo", { date: fmtDate(request.at) })) : configured ? t("connect.leadReady") : t("connect.lead");
  return (
    <>
      {dialog ? <p className={waiting ? "cn-note" : "cn-lead"}>{lead}</p> : (
        <>
          <h1>{waiting ? t("connect.waitingTitle") : t("connect.title")}</h1>
          <p className="welcome-lead">{lead}</p>
        </>
      )}
      {configured ? (
        // Client-ID ist eingerichtet: nur noch anmelden
        <div className="cn-steps">
          {localNote}
          <Btn variant="primary" icon={<KeyRound size={14} />} disabled={busy} onClick={() => void signInOnly()}>
            {t("connect.signIn")}
          </Btn>
        </div>
      ) : (
        <div className="cn-steps">{waiting ? [enter(1), send(2)] : [send(1), enter(2)]}</div>
      )}
      {(onDemo || onLocal) && (
        <div className="cn-meanwhile">
          {onDemo && (
            <>
              <span className="cn-label">{t("connect.meanwhile")}</span>
              <button type="button" className="welcome-option" disabled={busy} onClick={onDemo}>
                <span className="welcome-option-icon">
                  <PlayCircle size={18} />
                </span>
                <span className="welcome-option-text">
                  <strong>{getMode() === "demo" && dialog ? t("connect.demoBack") : t("connect.demo")}</strong>
                  <span>{t("connect.demoHint")}</span>
                </span>
                <ArrowRight size={16} className="welcome-option-go" />
              </button>
            </>
          )}
          {onLocal && <LocalStart onLocal={onLocal} disabled={busy} />}
        </div>
      )}
    </>
  );
}

/** Nebenweg „Ohne Microsoft 365 lokal starten“ mit ehrlichem Hinweis, was dann fehlt */
export function LocalStart({ onLocal, disabled }: { onLocal: () => void; disabled?: boolean }) {
  return (
    <div className="cn-local">
      <button type="button" className="fr-link" disabled={disabled} onClick={onLocal}>
        {t("connect.local")}
      </button>
      <span>{t("connect.localHint")}</span>
    </div>
  );
}

/** Rechts auf der Anmeldeseite: was die IT bekommt (dieselbe Anleitung wie im PDF; ohne `guide` die Registrierung) */
export function ConnectPreview({ guide }: { guide?: ItGuide | null }) {
  const fallback = useMemo(() => guideFor(false), []);
  const g = guide ?? fallback;
  return (
    <figure className="cn-paper" aria-label={t("connect.preview")}>
      <figcaption>
        <FileDown size={14} />
        {t("connect.preview")}
      </figcaption>
      <div className="cn-sheet" aria-hidden>
        <span className="cn-sheet-brand">berg:work Projects</span>
        <strong>{g.title}</strong>
        <p>{g.intro}</p>
        <ol>
          {g.sections.map((sec) => (
            <li key={sec.title}>
              <span>{sec.title}</span>
              {sec.lines.map((line) => (
                <span key={line} className="cn-sheet-line">
                  {line}
                </span>
              ))}
              {sec.code && (
                <span className="cn-code">
                  {sec.code.map((line, i) => (
                    <span key={i}>{line}</span>
                  ))}
                </span>
              )}
            </li>
          ))}
        </ol>
      </div>
    </figure>
  );
}

/** Lokal oder in den Beispieldaten (Kontomenü, Erinnerung beim Start): derselbe Schritt als Dialog */
export function ConnectDialog({ onClose }: { onClose: () => void }) {
  const signIn = useMicrosoftSignIn();
  // Fehler (z. B. fehlende Zustimmung) behandelt der Schritt selbst – erst nach erfolgreicher Anmeldung schließen
  const onSignIn = async () => {
    if (!signIn) return;
    await signIn();
    onClose();
    void afterSignIn("auto");
  };
  return (
    <Dialog title={t("connect.title")} icon={<KeyRound size={18} />} onClose={onClose} width={560} className="cn-dialog">
      <ConnectPanel
        variant="dialog"
        onSignIn={onSignIn}
        onDemo={getMode() === "demo" ? onClose : undefined}
        onConnected={() => {
          onClose();
          void afterSignIn("auto");
        }}
      />
    </Dialog>
  );
}

/** Nächster Start (lokal oder Beispieldaten) mit verschickter Anleitung und noch ohne Client-ID: den Schritt wieder zeigen */
export function useConnectReminder() {
  useEffect(() => {
    const r = itRequest();
    if (reminded || !r || Date.parse(r.at) >= performance.timeOrigin || getState().graph?.account) return;
    reminded = true;
    void clientIdOf().then((id) => id === "" && openDialog({ type: "full-access", connect: true }));
  }, []);
}
