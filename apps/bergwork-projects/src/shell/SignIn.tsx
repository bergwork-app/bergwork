// Erster Start, vor der Anmeldung: Willkommen (was berg:work ist, Clip aus der App) → Anmeldung: Microsoft 365, Beispieldaten
// (und lokal ohne Microsoft). Mit der eingebauten Client-ID (Release-Build) meldet „Mit Microsoft 365 anmelden“ direkt an.
// Fehlt die Freigabe der IT, weiß die App das selbst (zweistufige Anmeldung, src-tauri/src/auth) und zeigt „Deine IT muss
// berg:work Projects einmal freigeben“ (firstrun/Consent.tsx) mit dem Link für genau diesen Mandanten; sie prüft still
// weiter und meldet „Freigabe ist da – verbunden“, auch nach einem Neustart.
// Ohne Client-ID (eigene Builds) bzw. als Nebenweg „Eigene App-Registrierung“ führt sie zu „Mit Microsoft 365 verbinden“
// (firstrun/Connect.tsx); wartet man auf die IT, beginnt die Seite dort. Danach übernimmt das Onboarding.
// Nachgeladen (App.tsx), angemeldete Nutzer brauchen sie nicht.

import { useCallback, useEffect, useState } from "react";
import { DrawerRahmen } from "./MobileDrawer";
import { useVorschau } from "../store/projektvorschau";
import { navigate } from "../store/nav";
import { LeistenVorschau, Lesefortschritt, UebersichtVorschau } from "../ui/Projektvorschau";
import "../features/projects/projects.css";
import { Building2, ArrowRight, ChevronLeft, FolderOpen, Layers, PlayCircle, Sparkles, Cloud } from "../ui/icons";
import { getMode, getState, mutate, resetSignedOut, startDemo, startReal, useSelect, useStateOf } from "../store/store";
import { useSyncProgress, type SyncProgress } from "../graph/progress";
import { lastLogReason, retryActivity, stalled, useActivities, type Activity } from "../platform/activity";
import { fmtTime } from "../domain/dates";
import { firstRunOf } from "../domain/firstrun";
import { isNative, platform } from "../platform";
import { useMicrosoftSignIn } from "../platform/session";
import { toast } from "../store/ui";
import { Toasts } from "./Overlays";
import { useMobile } from "../ui/primitives";
import { WindowControls, useWindowDrag } from "./WindowControls";
import { TourMedia } from "../features/onboarding/firstrun/shared";
import { ConnectPanel, ConnectPreview, LocalStart, afterSignIn, canStartLocal, clientIdOf, itRequest, signInError, simulatedConsent } from "../features/onboarding/firstrun/Connect";
import { ConsentPanel, LegalLine, consentApi, simulatedSignInError } from "../features/onboarding/firstrun/Consent";
import { consentProblem, consentRequest, type ConsentProblem } from "../domain/consent";
import type { ItGuide } from "../domain/it-guide";
import { BrandMark } from "./Brand";
import { t } from "../i18n";
import "../features/onboarding/firstrun/welcome.css";
import "../i18n/anmeldung";

/** Anmeldung abgebrochen (Knopf „Abbrechen“ bzw. eine neue Anmeldung) – kein Fehler, der stehen bleiben müsste */
const isCancelled = (error: unknown) => /^(Error: )?cancelled: /.test(String((error as Error)?.message ?? error));

/** Wartenden Browser-Schritt beenden (Tab geschlossen, falsches Konto) – sonst bis zu 5 Minuten gesperrt */
const cancelSignIn = () => void import("../graph/boot").then((m) => m.graphSync()?.cancelLogin()).catch(() => undefined);

/** Web-Vorschau/Tests: `?signInError=<text>` – Anmeldung scheitert ohne Zustimmungsbezug (z. B. Schlüsselbund voll) */
const simulatedFailure = !isNative && typeof location !== "undefined" ? new URLSearchParams(location.search).get("signInError") : null;

export default function SignIn({ connecting = false }: { connecting?: boolean }) {
  const microsoft = useMicrosoftSignIn();
  const vorschau = useVorschau(useStateOf((s) => [s.projects, s.graph?.account]));
  const mobile = useMobile();
  // Wartet die Einrichtung auf die IT (Link bzw. Anleitung verschickt), geht es gleich dort weiter
  const [stage, setStage] = useState<"welcome" | "choose" | "connect" | "consent">(() => (canStartLocal && consentRequest() ? "consent" : canStartLocal && itRequest() ? "connect" : "welcome"));
  const [problem, setProblem] = useState<ConsentProblem>("admin");
  /** Nebenweg „Eigene App-Registrierung der IT“ (aus dem Zustimmungsschritt) */
  const [ownRegistration, setOwnRegistration] = useState(false);
  const [guide, setGuide] = useState<ItGuide | null>(null);
  const onGuide = useCallback((g: ItGuide) => setGuide(g), []);
  // Ohne Client-ID ist „lokal starten“ nur ein Nebenweg (unter den Optionen statt als eigene Karte)
  const [noClientId, setNoClientId] = useState(false);
  const [busy, setBusy] = useState(false);
  /** Anmeldung gescheitert (nicht Zustimmung): Text bleibt unter dem Knopf stehen, damit man ihn schicken kann */
  const [error, setError] = useState<string | null>(null);
  const local = canStartLocal;

  useEffect(() => {
    void clientIdOf().then((id) => {
      setNoClientId(id === "");
      // Client-ID inzwischen da (eingebaut, Richtlinie): der Registrierungsschritt ist erledigt
      if (id) setStage((st) => (st === "connect" ? "choose" : st));
    });
    // wartende Anmeldung (Freigabe der IT fehlt, auch nach einem Neustart): gleich auf der IT-Seite, dort wird still geprüft
    void consentApi()
      ?.pending()
      .then((p) => p && setStage((st) => (st === "welcome" || st === "choose" ? "consent" : st)))
      // still: Anmeldung: Abbruch bzw. Vorschau des Kontos – Fehler der Anmeldung zeigt sie selbst
      .catch(() => undefined);
  }, []);
  const connected = useCallback(() => void afterSignIn("auto"), []);

  const connect = async () => {
    if (simulatedConsent) throw new Error(simulatedSignInError());
    if (simulatedFailure) throw new Error(simulatedFailure);
    if (microsoft) await microsoft();
    // Web-Vorschau ohne Anbindung: Beispielkonto
    else mutate(t("shell.signedIn"), (d) => void (d.signedIn = true), { undoable: false });
    void afterSignIn("auto");
  };
  const signIn = async () => {
    // Ohne Client-ID (App-Registrierung noch nicht eingerichtet): zentraler Schritt mit Anleitung für die IT
    if ((await clientIdOf()) === "") return setStage("connect");
    setBusy(true);
    setError(null);
    try {
      await connect();
    } catch (error) {
      if (!isCancelled(error)) failed(error);
    } finally {
      setBusy(false);
    }
  };
  // Zustimmung fehlt: Schritt mit dem Link für die IT statt einer Fehlermeldung
  const failed = (error: unknown) => {
    const p = consentProblem(error);
    if (!p) {
      setError(signInError(error));
      return setStage("choose");
    }
    setProblem(p);
    setStage("consent");
  };
  const retry = async () => {
    try {
      await connect();
    } catch (error) {
      failed(error);
    }
  };
  const startLocal = async () => {
    setBusy(true);
    // still: Einrichtung: ohne Antwort keine Vorschläge bzw. kein Fund – die Auswahl bleibt bedienbar, der Abgleich prüft erneut
    const [{ localState }, syncs] = await Promise.all([import("../platform/localmode"), platform.files?.syncRoots().catch(() => []) ?? []]);
    startReal(localState(platform.info, syncs, t("localMode.companyName")));
    void afterSignIn("local");
  };
  const demo = () => {
    // schon in den Beispieldaten gewesen (abgemeldet): dort weitermachen
    if (getMode() === "demo" && firstRunOf(getState())) return mutate(t("shell.signedIn"), (d) => void (d.signedIn = true), { undoable: false });
    startDemo();
    void afterSignIn("demo");
  };

  if (connecting && vorschau) return <ErsteProjekte v={vorschau} mobile={mobile} />;

  return (
    <div className={`welcome${mobile ? " is-mobile" : ""}`} data-tauri-drag-region>
      {isNative && <WindowControls floating />}
      <div className={`welcome-grid${(stage === "connect" || stage === "consent") && !connecting ? " is-connect" : ""}`}>
        <div className="welcome-text" key={connecting ? "connecting" : stage}>
          <div className="welcome-brand">
            <BrandMark size={30} />
          </div>
          {connecting ? (
            <>
              <h1>{t("welcome.connecting")}</h1>
              <p className="welcome-lead">{t("welcome.connectingHint")}</p>
              <ConnectingProgress />
            </>
          ) : stage === "welcome" ? (
            <>
              <h1>{t("welcome.title")}</h1>
              <p className="welcome-lead">{t("welcome.lead")}</p>
              <ul className="welcome-points">
                <li>
                  <Layers size={16} />
                  {t("welcome.point1")}
                </li>
                <li>
                  <Cloud size={16} />
                  {t("welcome.point2")}
                </li>
                <li>
                  <Sparkles size={16} />
                  {t("welcome.point3")}
                </li>
              </ul>
              <button type="button" className="app-btn is-primary welcome-go" onClick={() => setStage("choose")} autoFocus>
                {t("welcome.start")}
                <ArrowRight size={16} />
              </button>
            </>
          ) : stage === "consent" ? (
            <>
              <ConsentPanel
                variant="page"
                problem={problem}
                onRetry={retry}
                onConnected={connected}
                onGuide={onGuide}
                onDemo={demo}
                onOwnRegistration={() => {
                  setOwnRegistration(true);
                  setStage("connect");
                }}
              />
              <button type="button" className="app-btn is-ghost welcome-back" onClick={() => setStage("choose")}>
                <ChevronLeft size={15} />
                {t("common.back")}
              </button>
            </>
          ) : stage === "connect" ? (
            <>
              <ConnectPanel variant="page" onSignIn={connect} onDemo={demo} onLocal={local ? () => void startLocal() : undefined} ownRegistration={ownRegistration} onConnected={connected} />
              <button type="button" className="app-btn is-ghost welcome-back" onClick={() => setStage("choose")}>
                <ChevronLeft size={15} />
                {t("common.back")}
              </button>
            </>
          ) : (
            <>
              <h1>{t("welcome.signInTitle")}</h1>
              <div className="welcome-options">
                <button type="button" className="welcome-option is-primary" disabled={busy} onClick={() => void signIn()} autoFocus>
                  <span className="welcome-option-icon">
                    <MsLogo />
                  </span>
                  <span className="welcome-option-text">
                    <strong>{busy ? t("welcome.signingIn") : t("welcome.microsoft")}</strong>
                    <span>{t("welcome.microsoftHint")}</span>
                  </span>
                  <ArrowRight size={16} className="welcome-option-go" />
                </button>
                {local && !noClientId && (
                  <button type="button" className="welcome-option" disabled={busy} onClick={() => void startLocal()}>
                    <span className="welcome-option-icon">
                      <FolderOpen size={18} />
                    </span>
                    <span className="welcome-option-text">
                      <strong>{t("welcome.local")}</strong>
                      <span>{t("welcome.localHint")}</span>
                    </span>
                    <ArrowRight size={16} className="welcome-option-go" />
                  </button>
                )}
                <button type="button" className="welcome-option" disabled={busy} onClick={demo}>
                  <span className="welcome-option-icon">
                    <PlayCircle size={18} />
                  </span>
                  <span className="welcome-option-text">
                    <strong>{t("welcome.demo")}</strong>
                    <span>{t("welcome.demoHint")}</span>
                  </span>
                  <ArrowRight size={16} className="welcome-option-go" />
                </button>
              </div>
              <LegalLine />
              {busy && isNative && (
                <div className="welcome-error-hint" role="status">
                  <span>{t("anm.signin.browserHint")} </span>
                  <button type="button" className="app-btn is-ghost" onClick={cancelSignIn}>
                    {t("anm.signin.cancel")}
                  </button>
                </div>
              )}
              {error && (
                <div className="welcome-error" role="alert">
                  <strong>{t("welcome.signInFailed")}</strong>
                  <span className="welcome-error-text">{error}</span>
                  {isNative && <span className="welcome-error-hint">{t("welcome.signInFailedHint")}</span>}
                </div>
              )}
              {local && noClientId && <LocalStart onLocal={() => void startLocal()} disabled={busy} />}
              <button type="button" className="app-btn is-ghost welcome-back" onClick={() => setStage("welcome")}>
                <ChevronLeft size={15} />
                {t("common.back")}
              </button>
            </>
          )}
        </div>
        {stage === "consent" && !connecting ? !mobile && <ConnectPreview guide={guide} /> : stage === "connect" && !connecting ? !mobile && <ConnectPreview /> : <TourMedia id="projects" label={t("welcome.title")} className="welcome-media" />}
      </div>
      {/* Meldungen der Schritte (Consent/Connect: Link kopiert, Fehler …) – die angemeldete Oberfläche hat ihre eigenen */}
      <Toasts />
    </div>
  );
}

function MsLogo() {
  return (
    <svg width="18" height="18" viewBox="0 0 21 21" aria-hidden>
      <rect x="1" y="1" width="9" height="9" fill="#f25022" />
      <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
      <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
      <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
    </svg>
  );
}

/**
 * Zeile der Verbindungsseite wie in der Aktivitätsanzeige (shell/Transfers.tsx): Bereich mit Anzahl, seit wann der erste
 * Abgleich läuft; ohne Rückmeldung (`stalled`) Grund statt stillem Balken – der Kollege sieht, dass es arbeitet
 */
export function connectingStatus(progress: SyncProgress, job: Activity | undefined, now: number): { line: string; hangs: string | null } {
  const step = progress.step ? t(`sync.step.${progress.step}` as "sync.step.mail") : null;
  const seconds = progress.at ? Math.round((now - progress.at) / 1000) : 0;
  const stepText = step ? (progress.count !== undefined ? t("sync.stepCount", { step, count: progress.count.toLocaleString() }) : `${step} …`) + (seconds >= 20 ? ` · ${seconds} s` : "") : "";
  const line = [stepText, job ? t("shell.since", { time: fmtTime(new Date(job.startedAt)) }) : ""].filter(Boolean).join(" · ");
  const hangs = job && stalled(job, now) ? [t("activity.stalled", { minutes: Math.max(1, Math.round((now - job.progressAt) / 60_000)) }), lastLogReason(job.logArea) ?? job.note].filter(Boolean).join(" · ") : null;
  return { line, hangs };
}

/** Erster Abgleich: aktueller Bereich mit Anzahl (läuft es oder steht es?), bei Fehler Meldung mit Wiederholen/Abmelden */
function ConnectingProgress() {
  const progress = useSyncProgress();
  const job = useActivities().find((a) => a.key === "sync" && a.state === "running");
  const error = useSelect((s) => s.graph?.error ?? null);
  const [, tick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, []);
  if (error && !progress.step)
    return (
      <div className="welcome-error" role="alert">
        <p>{t("sync.connectFailed", { error })}</p>
        <div className="fault-actions">
          <button type="button" className="app-btn is-primary" onClick={() => void import("../graph/boot").then((m) => m.graphSync()?.syncNow())}>
            {t("sync.connectRetry")}
          </button>
          <button
            type="button"
            className="app-btn"
            onClick={() =>
              void import("../graph/boot")
                .then((m) => m.graphSync()?.logout())
                .then(() => resetSignedOut())
                .catch(() => toast(t("hw.save.failed")))
            }
          >
            {t("fault.signOut")}
          </button>
        </div>
      </div>
    );
  const { line, hangs } = connectingStatus(progress, job, Date.now());
  return (
    <>
      <span className="welcome-progress" role="progressbar" aria-label={t("welcome.connecting")} />
      {line && (
        <span className="welcome-step" aria-live="polite">
          {line}
        </span>
      )}
      {hangs && job && (
        <div className="welcome-error" role="alert">
          <p>{hangs}</p>
          {job.canRetry && (
            <div className="fault-actions">
              <button type="button" className="app-btn is-primary" onClick={() => retryActivity(job.id)}>
                {t("sync.connectRetry")}
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

// Die Verbindungsseite bleibt bis zur Einrichtung aktiv. Keine Befehle der normalen
// Arbeitsfläche einhängen, solange es noch keine Person und keinen vollständigen Stand gibt.
function ErsteProjekte({ v, mobile }: { v: NonNullable<ReturnType<typeof useVorschau>>; mobile: boolean }) {
  const [offen, setOffen] = useState(false);
  const drag = useWindowDrag();
  const oeffnen = (projectId: string) => navigate({ projectId, scope: "company" });
  const liste = <LeistenVorschau handy={mobile} q="" oeffnen={oeffnen}>{null}</LeistenVorschau>;
  const zeilen = <UebersichtVorschau handy={mobile} v={v} q="" sort={{ key: "number", dir: 1 }} oeffnen={oeffnen} />;
  return (
    <div className="app no-timebar" data-ui-root>
      <header className="titlebar" onMouseDown={drag}>
        {mobile ? (
          <button type="button" className="titlebar-context" onClick={() => setOffen(true)} aria-label={t("shell.chooseAreaOrProject")}>
            <Building2 size={16} />{t("common.projects")}
          </button>
        ) : <div className="brand"><BrandMark /></div>}
        <span className="titlebar-spacer" />
        {isNative && <WindowControls />}
      </header>
      <div className="workspace">
        {!mobile ? (
          <div className="sidebar-slot" style={{ width: 304 }}>
            <aside className="sidebar" aria-label={t("common.projects")}>
              <div className="sidebar-section"><div className="sidebar-head"><span className="sidebar-title">{t("common.projects")}</span></div></div>
              <div className="sidebar-list">{liste}</div>
            </aside>
          </div>
        ) : offen && (
          <DrawerRahmen close={() => setOffen(false)}>
            <div className="mdrawer-scroll">{liste}</div>
          </DrawerRahmen>
        )}
        <main className="main" aria-label={t("common.projects")}>
          <div className={mobile ? "pv-mlist" : "pv-scroll"}>
            {mobile ? zeilen : (
              <table className="app-table pv-table">
                <thead><tr><th className="pv-col-name">{t("common.project")}</th><th>{t("shell.number")}</th><th colSpan={9} /></tr></thead>
                <tbody>{zeilen}</tbody>
              </table>
            )}
            <Lesefortschritt v={v} />
          </div>
          <div className="sidebar-empty"><ConnectingProgress /></div>
        </main>
      </div>
    </div>
  );
}
