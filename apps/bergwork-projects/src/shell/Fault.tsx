// Nie wieder schwarz: Fehlergrenze an der Wurzel (main.tsx) und um Ansicht/Onboarding-Ebene (App.tsx). Statt eines
// leeren Fensters (React hängt bei einem Renderfehler den ganzen Baum ab) kommt ein Fehlerbild mit kurzer Meldung,
// „Neu laden“, „Abmelden“, „Protokoll-Ordner öffnen“, „Fehlerbericht kopieren“ und dem Update-Angebot – damit ein
// späteres Update ankommt, selbst wenn die Hülle abstürzt. Das Fehlerbild hängt an möglichst wenig: keine Store-Abos,
// keine nachgeladenen Teile; Texte aus dem Startkatalog (mit Rückfall, falls selbst der fehlt).
// Auch für einen abgestürzten WebView2-Renderer (src-tauri/src/applog.rs lädt dann neu und meldet es beim Start).

import { Component, useEffect, useState, type ErrorInfo, type ReactNode } from "react";
import { appLog, errorText, recentLog } from "../platform/applog";
import { t } from "../i18n";
import { BrandMark } from "./Brand";
import "./fault.css";
import { tauriAufruf } from "../platform/seite";

const internals = () => tauriAufruf();

/** Text aus dem Katalog; fehlt der (Fehler beim Start), der Schlüssel als letzte Rettung */
function tx(key: Parameters<typeof t>[0], params?: Record<string, string | number>): string {
  try {
    return t(key, params as never);
  } catch {
    return String(key);
  }
}

/** Fehlerbericht ohne Tokens und Inhalte: Version, Ort, Meldung, Stacks, letzte Protokollzeilen dieser Sitzung */
export function faultReport(error: unknown, where: string, componentStack?: string): string {
  const nav = typeof navigator !== "undefined" ? navigator.userAgent : "";
  return [
    `berg:work Projects – Fehlerbericht ${new Date().toISOString()}`, // i18n-ignore (Bericht für den Support)
    `Ort: ${where}`, // i18n-ignore
    `Browser: ${nav}`,
    "",
    errorText(error),
    componentStack ? `\nKomponenten:${componentStack.split("\n").slice(0, 16).join("\n")}` : "", // i18n-ignore
    "",
    "Protokoll (diese Sitzung):", // i18n-ignore
    ...recentLog().slice(-60),
  ].join("\n");
}

interface BoundaryProps {
  where: string;
  children: ReactNode;
  /** kleines Fehlerbild im Inhaltsbereich statt der ganzen Seite */
  inline?: boolean;
  /** das kleine Fehlerbild einfassen (Fenster des Dialog-Hosts) */
  rahmen?: (bild: ReactNode) => ReactNode;
}

export class ErrorBoundary extends Component<BoundaryProps, { error: unknown; stack?: string }> {
  state: { error: unknown; stack?: string } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    this.setState({ stack: info.componentStack ?? undefined });
    appLog("error", "fehlergrenze", `${this.props.where}: ${errorText(error)}\nKomponenten:${(info.componentStack ?? "").split("\n").slice(0, 16).join("\n")}`);
  }

  render() {
    if (!this.state.error) return this.props.children;
    const report = faultReport(this.state.error, this.props.where, this.state.stack);
    if (!this.props.inline) return <FaultPage error={this.state.error} report={report} />;
    const bild = <InlineFault error={this.state.error} report={report} onRetry={() => this.setState({ error: null })} />;
    return this.props.rahmen ? this.props.rahmen(bild) : bild;
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Rückfall ohne Clipboard-API
    const area = document.createElement("textarea");
    area.value = text;
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
}

/** Abmelden ohne die (vielleicht kaputte) Oberfläche: Anmeldung in Rust löschen, Zustand auf „abgemeldet“, neu laden */
async function signOut() {
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "fehlerbild", "Abmelden");
  // Läuft der Abgleich noch: Ausstehendes samt Stand beiseitelegen (wird demselben Konto wieder angeboten), sonst
  // nur die Anmeldung in Rust löschen (Prüfung 20.11.2026, Befund 5)
  const sync = await import("../graph/boot").then((m) => m.graphSync()).catch(() => null);
  if (sync) await sync.logout();
  // still: Fehlerbild: Rückfall ohne weitere Wege, die Knöpfe bleiben
  else await internals()?.invoke("graph_auth_logout").catch(() => undefined);
  try {
    const store = await import("../store/store");
    store.resetSignedOut();
    await new Promise((r) => setTimeout(r, 300));
    await store.flush();
  } catch (error) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("error", "fehlerbild", `Abmelden: ${errorText(error)}`);
  }
  location.reload();
}

interface UpdateOffer {
  version: string;
}

/** Update-Angebot direkt über Rust (ohne platform/update, das am Store hängt) */
function useUpdateOffer(): [UpdateOffer | null, "idle" | "busy" | "error", () => void] {
  const [offer, setOffer] = useState<UpdateOffer | null>(null);
  const [phase, setPhase] = useState<"idle" | "busy" | "error">("idle");
  useEffect(() => {
    const api = internals();
    if (!api) return;
    void api
      .invoke<{ supported: boolean; ready?: UpdateOffer }>("update_status")
      .then(async (s) => {
        if (!s.supported) return;
        // still: Fehlerbild: Rückfall ohne weitere Wege, die Knöpfe bleiben
        setOffer(s.ready ?? (await api.invoke<UpdateOffer | null>("update_check").catch(() => null)));
      })
      // still: Fehlerbild: Rückfall ohne weitere Wege, die Knöpfe bleiben
      .catch(() => undefined);
  }, []);
  const install = () => {
    setPhase("busy");
    void internals()
      ?.invoke("update_install")
      .catch((error) => {
        appLog("error", "fehlerbild", `Update: ${String(error)}`);
        setPhase("error");
      });
  };
  return [offer, phase, install];
}

/** Protokoll-ZIP von der Fehlerseite (platform/diagnostics nachgeladen; scheitert das, bleibt „Protokoll-Ordner öffnen“) */
function useLogZip(where: string) {
  const [open, setOpen] = useState<(share: boolean) => Promise<void>>();
  const [note, setNote] = useState("");
  const save = () => {
    setOpen(undefined);
    setNote(tx("logzip.saving"));
    void import("../platform/diagnostics")
      .then((m) => m.saveLogBundle(where))
      .then((r) => {
        setOpen(() => r.open);
        setNote(r.path ? tx("logzip.saved", { path: r.path }) : tx("logzip.failed", { error: r.error ?? "?" }));
      })
      .catch((error) => setNote(tx("logzip.failed", { error: String(error) })));
  };
  return [note, save, open && ((share: boolean) => void open(share).catch((error) => setNote(String(error))))] as const;
}

export function FaultPage({ error, report, title }: { error: unknown; report: string; title?: string }) {
  const [copied, setCopied] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [zipNote, saveZip, openZip] = useLogZip(report.split("\n")[1] ?? "");
  const [offer, phase, install] = useUpdateOffer();
  const native = !!internals();
  const android = native && typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);
  return (
    <div className="fault" role="alert">
      <div className="fault-card">
        <div className="fault-brand">
          <BrandMark size={30} />
        </div>
        <h1>{title ?? tx("fault.title")}</h1>
        <p className="fault-lead">{tx("fault.lead")}</p>
        <pre className="fault-message">{message(error)}</pre>
        {saveError && <p>{tx("hw.save.failed")}</p>}
        {offer && (
          <div className="fault-update">
            <span>{tx("fault.update", { version: offer.version })}</span>
            <button type="button" className="app-btn is-primary" disabled={phase === "busy"} onClick={install}>
              {phase === "busy" ? tx("fault.updating") : tx("fault.updateNow")}
            </button>
          </div>
        )}
        <div className="fault-actions">
          <button type="button" className="app-btn is-primary" onClick={() => location.reload()} autoFocus>
            {tx("fault.reload")}
          </button>
          <button type="button" className="app-btn" onClick={() => void signOut().catch(() => setSaveError(true))}>
            {tx("fault.signOut")}
          </button>
          {native && (
            <button type="button" className="app-btn" onClick={saveZip}>
              {tx("logzip.save")}
            </button>
          )}
          {openZip && <>
            <button type="button" className="app-btn" onClick={() => openZip(false)}>{tx("transfers.open")}</button>
            <button type="button" className="app-btn" onClick={() => openZip(true)}>{tx("transfers.share")}</button>
          </>}
          {native && !android && (
            <button type="button" className="app-btn" onClick={() => void internals()?.invoke("app_log_open_dir").catch(() => undefined /* still: Fehlerbild: Rückfall ohne weitere Wege, die Knöpfe bleiben */)}>
              {tx("fault.openLogs")}
            </button>
          )}
          <button type="button" className="app-btn" onClick={() => void copy(report).then(setCopied)}>
            {copied ? tx("fault.copied") : tx("fault.copyReport")}
          </button>
        </div>
        {zipNote && <p className="fault-hint" role="status">{zipNote}</p>}
        <p className="fault-hint">{android ? tx("logzip.hint") : native ? `${tx("logzip.hint")} ${tx("fault.logsHint")}` : tx("fault.hintWeb")}</p>
      </div>
    </div>
  );
}

function InlineFault({ error, report, onRetry }: { error: unknown; report: string; onRetry: () => void }) {
  const [copied, setCopied] = useState(false);
  // Datei nicht geladen (ui/nachladen.tsx `NachladeFehler`): ein neuer Versuch bekäme denselben Fehler
  const neuLaden = error instanceof Error && error.name === "NachladeFehler";
  return (
    <div className="fault-inline" role="alert">
      <strong>{tx("fault.inlineTitle")}</strong>
      <pre className="fault-message">{message(error)}</pre>
      <div className="fault-actions">
        {!neuLaden && (
          <button type="button" className="app-btn is-primary" onClick={onRetry}>
            {tx("fault.retry")}
          </button>
        )}
        <button type="button" className={`app-btn${neuLaden ? " is-primary" : ""}`} onClick={() => location.reload()}>
          {tx("fault.reload")}
        </button>
        <button type="button" className="app-btn" onClick={() => void copy(report).then(setCopied)}>
          {copied ? tx("fault.copied") : tx("fault.copyReport")}
        </button>
      </div>
    </div>
  );
}
