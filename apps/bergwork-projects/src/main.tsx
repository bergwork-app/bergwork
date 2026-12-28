// Zuerst: Kennung dieser Seite an alle Aufrufe der Rust-Seite (#400, platform/seite.ts)
import "./platform/seite-start";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@bergwork/schliff/library/tokens.css";
import "./styles/base.css";
import "@bergwork/schliff/fonts.css";
import "@bergwork/schliff/tokens.css";
import "@bergwork/schliff/components.css";
import "@bergwork/schliff/mobile.css";
import "./styles/schliff.css";
// Tinte (Studie 8, Rückmeldung 18.12.2026): gemeinsame Schicht der berg:work-UI, dann die Regeln von Projects.
import "@bergwork/schliff/tinte.css";
import "./styles/tinte.css";
import "./shell/theme";
import { followsMainWindow, initPlatform, platform, takeBootError } from "./platform";
import { blockWebviewKeys } from "./ui/keys";
import { appLog, errorText, installAppLog, logMark, setHeapParts, startLaufPuls } from "./platform/applog";
import { ErrorBoundary, FaultPage, faultReport } from "./shell/Fault";
import { preloadStartView } from "./platform/view-preload";
import { currentLang, expectedLang, initLocale, loadSeedTexts, onLangChange, preloadLocale, t } from "./i18n";
import { tauriAufruf } from "./platform/seite";

// Plattform zuerst (Gerät, gespeicherter Zustand), dann App und Store laden.
// Messpunkte (User Timing, docs/PERFORMANCE.md): bw:platform, bw:modules, bw:first-frame
async function boot() {
  // Ansicht der Startadresse schon jetzt holen (nur holen und parsen, ausgeführt wird sie mit App; #264)
  preloadStartView();
  installAppLog();
  // Testzugang über die App statt über Quelldateien (#254, src/testing/module-loader.ts): nur unter Testautomatisierung
  // (Playwright/WebDriver); so laufen die Prüfungen auch gegen den gebauten Stand
  if (navigator.webdriver) (window as unknown as { __bergworkMod?: (name: string) => Promise<unknown> }).__bergworkMod = (name) => import("./testing/module-loader").then((m) => m.load(name));
  logMark("Start", `${navigator.userAgent}`);
  preloadLocale();
  // Projekt in eigenem Fenster: erst beim Hauptfenster anmelden (es speichert und hält das Schreiben an), dann den
  // gespeicherten Stand lesen wie beim Start (store/fenster-folger.ts)
  if (followsMainWindow) await (await import("./store/fenster-start")).handshake();
  await initPlatform().catch((error) => console.error("Plattform", error));
  performance.mark("bw:platform");
  // Desktop: F5/Strg R laden die Oberfläche nicht neu, Strg P druckt sie nicht (Entwicklung: Neuladen bleibt)
  if (platform.kind === "tauri" && !import.meta.env.DEV) blockWebviewKeys();
  logMark("Plattform", `Version ${platform.info.version || "?"} ${platform.kind}`);
  // Sprache vor dem Store (Beispieldaten) und dem ersten Bild: gewählt, sonst Systemsprache (Desktop: Betriebssystem,
  // Web: Browser); der Katalog lädt schon seit preloadLocale() parallel zur Plattform
  // Prüfdaten der Web-Vorschau (`?seed=…`) vor dem Store, parallel zur Sprache
  // Texte der Beispieldaten (Englisch, allgemeines Büro) ebenso: geschätzt vorladen, nach der Sprache sicherstellen
  const variant = import("./store/variant").then(async (m) => {
    // still: Beispieltexte: werden direkt danach noch einmal geladen
    void loadSeedTexts(m.seedFlavor, expectedLang()).catch(() => {});
    await m.loadVariant();
    return m.seedFlavor;
  });
  await initLocale(platform.info.locales).catch((error) => console.error("Sprache", error));
  const flavor = await variant.catch((error) => console.error("Beispieldaten", error));
  await loadSeedTexts(flavor ?? "standard", currentLang()).catch((error) => console.error("Beispieldaten", error));
  // gespeicherter Stand war nicht lesbar: sichtbar machen (platform/index.ts), nicht still leer beginnen
  const bootError = takeBootError();
  if (bootError) {
    console.error("Gespeicherter Stand nicht lesbar", bootError);
    void import("./platform/hinweis-melden").then((m) => m.meldeStandNichtLesbar(bootError));
  }
  platform.setLocale?.(currentLang());
  onLangChange(() => platform.setLocale?.(currentLang()));
  // Oberfläche und Microsoft-Anbindung parallel laden (nicht nacheinander)
  const [{ bootGraph, offerSignIn }, { default: App, loadProjectWindow }, { startDesktop, startAfterFirstFrame }] = await Promise.all([import("./graph/boot"), import("./App"), import("./platform/session")]);
  // ab hier Abbild des Hauptfensters (Änderungen gehen dorthin, nichts wird hier gespeichert)
  const projectWindow = followsMainWindow ? await loadProjectWindow() : null;
  projectWindow?.attach();
  const graphFailed = (error: unknown) => void import("./platform/hinweis-melden").then((m) => m.meldeStart("microsoft", error));
  // Projektfenster: nur Lesen mit derselben Anmeldung (klein), vor dem Bild. Hauptfenster: Anmeldung schon anbieten,
  // der Abgleich selbst startet nach dem gemalten Bild (#264, graph/boot.ts)
  if (followsMainWindow) await bootGraph().catch(graphFailed);
  else offerSignIn();
  performance.mark("bw:modules");
  logMark("Module");
  // Lebenszeichen und Heap an die Lauf-Marke (src-tauri/src/lauf.rs), Warnzeile mit den größten Bereichen (#330)
  if (!followsMainWindow) {
    startLaufPuls();
    // erst nach dem Start nachladen: die Größenzählung zieht Diagnose und Automationen nach, die gehören nicht vor das
    // erste Bild (tests/startpfad-netz.spec.ts); gebraucht wird sie frühestens für die Heap-Warnung nach Stunden
    setTimeout(() => void Promise.all([import("./store/store"), import("./platform/diagnostics")]).then(([store, d]) => setHeapParts(() => d.storeCounts(store.getState()))), 60_000);
  }
  // Fenster beim letzten Mal abgestürzt (WebView2-Renderer, src-tauri/src/applog.rs): erst das Fehlerbild zeigen,
  // „Neu laden“ startet dann normal – sonst liefe ein Absturz beim Start im Kreis
  const crash = await nativeCrash();
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      {crash ? (
        <FaultPage error={new Error(crash)} title={t("fault.crashed")} report={faultReport(new Error(crash), "webview")} />
      ) : (
        <ErrorBoundary where="wurzel">
          {(await testFault()) ? <ThrowForTest /> : <App />}
        </ErrorBoundary>
      )}
    </StrictMode>,
  );
  requestAnimationFrame(() => {
    performance.mark("bw:first-frame");
    logMark("Erstes Bild");
  });
  // Fehlerbild: der Abgleich lief schon bisher (Ausstehendes geht raus, „Abmelden“ legt es beiseite), sonst nichts
  if (crash) return void (await bootGraph().catch(graphFailed));
  // Projektfenster: zeigt sich erst in `startProjectWindow` – sofort weiter
  if (projectWindow) {
    await startDesktop();
    return projectWindow.startProjectWindow();
  }
  // Startaufgaben (Abgleich, Dateiabgleich, Entwürfe, Schnittstelle, Automationen) erst nach dem gemalten Bild (#264)
  await startAfterFirstFrame(() => bootGraph().catch(graphFailed));
}

/** Prüfauslöser fürs Fehlerbild: Desktop mit `BERGWORK_TEST_FAULT=1`, Web nur im Entwicklungsserver mit `?testFault` */
async function testFault(): Promise<boolean> {
  const api = tauriAufruf();
  // still: Prüfschalter: ohne Antwort normaler Start
  if (api) return api.invoke<boolean>("app_test_fault").catch(() => false);
  return import.meta.env.DEV && new URLSearchParams(location.search).has("testFault");
}

function ThrowForTest(): never {
  throw new Error("Prüfauslöser: absichtlicher Renderfehler (BERGWORK_TEST_FAULT)"); // i18n-ignore
}

async function nativeCrash(): Promise<string | null> {
  const api = tauriAufruf();
  // still: Absturzmeldung: ohne Antwort normaler Start
  return api ? api.invoke<string | null>("app_crash_take").catch(() => null) : null;
}

// Nichts darf das Fenster leer lassen: Fehler beim Start selbst → Fehlerbild direkt in #root
boot().catch((error) => {
  appLog("error", "start", errorText(error));
  createRoot(document.getElementById("root")!).render(<FaultPage error={error} report={faultReport(error, "start")} />);
});
