// @vitest-environment happy-dom
// #389: Ein nachgeladener Teil erscheint auch neben laufenden Aktualisierungen. Die Rotprobe mit React.lazy steht daneben:
// sie hält fest, warum es den Lader gibt – wird sie grün (neue React-Version), ist er entbehrlich. Der Lader ist der
// gemeinsame Kern (packages/ui-bergwork/schliff/nachladen.tsx, #397); hier läuft er mit der Projects-Schicht.
import { join } from "node:path";
import { Component, StrictMode, Suspense, createElement as h, lazy, startTransition, useEffect, useState, type ComponentType, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { lazyStellen } from "@bergwork/schliff/nachladen-regel";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dismissToast, getUI } from "../store/ui";
import { onAppLog } from "../platform/applog";
import { t } from "../i18n";
import { nachladen } from "./nachladen";

const warte = (ms: number) => new Promise((r) => setTimeout(r, ms));
let root: Root | undefined;
let el: HTMLElement;
function zeige(node: ReactNode) {
  el = document.createElement("div");
  document.body.append(el);
  root = createRoot(el);
  root.render(node);
}
const da = () => el.querySelector("[role=dialog]");
const bis = (ok: () => unknown, ms = 3000) => vi.waitFor(() => expect(ok()).toBeTruthy(), { timeout: ms, interval: 10 });

afterEach(() => {
  root?.unmount();
  root = undefined;
  document.body.replaceChildren();
  for (const x of [...getUI().toasts]) dismissToast(x.id);
});

/** Fenster aus vielen Teilen, das zu zeichnen länger dauert als der Takt der Uhr; dazwischen kann React unterbrechen */
const TAKT = 50;
let gezeichnet = 0;
function Teilchen() {
  gezeichnet += 1;
  const t = performance.now();
  while (performance.now() - t < 4);
  return null;
}
const Fenster = () => h("div", { role: "dialog" }, Array.from({ length: 50 }, (_, i) => h(Teilchen, { key: i })));
/** `eingabe`: Vorrang wie beim Tippen und Klicken (flushSync) – der unterbricht auch `startTransition`, der gewöhnliche
 * Takt nur `lazy` (#397: ein gewöhnlicher Takt allein ließe eine Lösung mit `startTransition` grün aussehen) */
function Uhr({ eingabe = false }: { eingabe?: boolean }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    const weiter = () => setN((x) => x + 1);
    const id = setInterval(() => (eingabe ? flushSync(weiter) : weiter()), TAKT);
    return () => clearInterval(id);
  }, []);
  return h("time", null, n);
}
const laden = async () => {
  await warte(20);
  return { default: Fenster as ComponentType<object> };
};

class Grenze extends Component<{ children?: ReactNode }, { fehler: boolean }> {
  state = { fehler: false };
  static getDerivedStateFromError = () => ({ fehler: true });
  render() {
    return this.state.fehler ? h("button", { onClick: () => this.setState({ fehler: false }) }, "noch einmal") : this.props.children;
  }
}

describe("nachladen (#389)", () => {
  it("Rotprobe: React.lazy bleibt neben einem schnellen Takt aus, obwohl das Modul längst da ist", async () => {
    gezeichnet = 0;
    const Lazy = lazy(laden);
    zeige(h("div", null, h(Uhr), h(Suspense, { fallback: null }, h(Lazy))));
    await warte(2000);
    expect(da()).toBeNull();
    expect(gezeichnet, "immer wieder angefangen und verworfen").toBeGreaterThan(50);
  });

  it("Rotprobe: ein Lader mit startTransition bleibt neben einem Takt mit Eingabe-Vorrang (flushSync) aus", async () => {
    gezeichnet = 0;
    let modul: ComponentType<object> | null = null;
    function MitTransition() {
      const [m, setM] = useState<ComponentType<object> | null>(() => modul);
      useEffect(() => {
        if (m) return;
        void laden().then((x) => {
          modul = x.default;
          startTransition(() => setM(() => x.default));
        });
      }, [m]);
      return m ? h(m) : null;
    }
    zeige(h("div", null, h(Uhr, { eingabe: true }), h(MitTransition)));
    await warte(2000);
    expect(modul, "Modul längst geladen").not.toBeNull();
    expect(da()).toBeNull();
    expect(gezeichnet, "immer wieder angefangen und verworfen").toBeGreaterThan(50);
  });

  it.each([false, true])("erscheint neben demselben Takt, in einem Zug gezeichnet (Takt mit Eingabe-Vorrang: %s)", async (eingabe) => {
    gezeichnet = 0;
    const Teil = nachladen("probe", laden);
    zeige(h("div", null, h(Uhr, { eingabe }), h(Teil)));
    await bis(da);
    expect(gezeichnet).toBe(50);
  });

  it("vorgeladen: beim ersten Zeichnen ohne Platzhalter da; sonst Platzhalter bis zum Modul", async () => {
    const B = nachladen("b", async () => (await warte(60), { default: () => h("i", { role: "dialog" }) }), { platzhalter: h("u") });
    zeige(h(StrictMode, null, h(B)));
    await bis(() => el.querySelector("u"));
    await bis(da);
    expect(el.querySelector("u")).toBeNull();
    root!.unmount();
    const bilder: string[] = [];
    function Schreiber() {
      useEffect(() => void bilder.push(el.innerHTML));
      return null;
    }
    zeige(h("div", null, h(B), h(Schreiber)));
    await bis(() => bilder.length);
    expect(bilder[0]).toContain("dialog");
  });

  it("bleibt eingehängt (Eingaben, Fokus), wenn darüber neu gezeichnet wird", async () => {
    const Feld = nachladen("feld", async () => ({ default: () => h("input", { role: "dialog" }) }));
    let neu!: (n: number) => void;
    function Oben() {
      const [n, setN] = useState(0);
      neu = setN;
      return h("div", { "data-n": n }, h(Feld));
    }
    zeige(h(Oben));
    await bis(da);
    const feld = da() as HTMLInputElement;
    feld.value = "getippt";
    feld.focus();
    neu(1);
    await bis(() => el.querySelector("[data-n='1']"));
    expect(da()).toBe(feld);
    expect(document.activeElement).toBe(feld);
  });

  it("Laden scheitert: Hinweis mit „Neu laden“ und Protokollzeile, der Rest bleibt", async () => {
    const zeilen: string[] = [];
    const ab = onAppLog((_, text) => void zeilen.push(text));
    const Teil = nachladen("wackelig", async () => {
      throw new TypeError("Failed to fetch dynamically imported module");
    });
    zeige(h("div", null, h("b", null, "Rest"), h(Teil)));
    await bis(() => getUI().toasts.length);
    ab();
    expect(getUI().toasts).toHaveLength(1);
    expect(el.textContent).toBe("Rest");
    expect(zeilen.join()).toContain("[nachladen] wackelig: Datei nicht geladen");
    expect(getUI().toasts[0]!.action!.label).toBe(t("fault.reload"));
  });

  it("beiFehler „werfen“: an die Fehlergrenze, neu eingehängt lädt es erneut", async () => {
    let offen = false;
    const still = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const Teil = nachladen("grenze", async () => {
      if (!offen) throw new TypeError("Failed to fetch");
      return laden();
    }, { beiFehler: "werfen" });
    zeige(h(Grenze, null, h(Teil)));
    await bis(() => el.querySelector("button"));
    expect(getUI().toasts).toHaveLength(0);
    offen = true;
    el.querySelector("button")!.click();
    await bis(da);
    still.mockRestore();
  });

  it("keine Stelle der App nutzt React.lazy oder Suspense (gemeinsame Regel, auch React.lazy( und <React.Suspense)", () => {
    const { quellen, treffer } = lazyStellen(join(__dirname, ".."));
    expect(quellen).toBeGreaterThan(100);
    expect(treffer).toEqual([]);
  });

  // Unsere Läufe führen die Tests des Pakets nicht aus: die Bausteine, die Projects benutzt, deshalb auch hier (23.12.)
  it("auch die gemeinsamen Bausteine (Schliff) nicht, die Regeldatei eingeschlossen", () => {
    const { quellen, treffer } = lazyStellen(join(__dirname, "../../../../packages/ui-bergwork/schliff"));
    expect(quellen).toBeGreaterThan(10);
    expect(treffer).toEqual([]);
  });
});

describe("Merker für Prüfungen (#397, tests/laden.ts nachgeladen)", () => {
  const mitWebdriver = async (an: boolean) => {
    Object.defineProperty(navigator, "webdriver", { value: an, configurable: true });
    vi.resetModules();
    return (await import("./nachladen")).nachladen;
  };
  afterEach(() => {
    Object.defineProperty(navigator, "webdriver", { value: false, configurable: true });
    document.documentElement.removeAttribute("data-nachladen");
  });

  it("unter Testautomatisierung: data-nachladen, solange ein eingehängter Teil wartet – im selben Zug wie der Teil", async () => {
    const lader = await mitWebdriver(true);
    let frei!: () => void;
    const Teil = lader("merker", () => new Promise<{ default: ComponentType<object> }>((r) => (frei = () => r({ default: () => h("i", { role: "dialog" }) }))));
    zeige(h("div", { className: "view" }, h(Teil)));
    await bis(() => el.querySelector(".view"));
    expect(document.documentElement.hasAttribute("data-nachladen")).toBe(true);
    frei();
    await bis(da);
    expect(document.documentElement.hasAttribute("data-nachladen")).toBe(false);
    // ausgehängt, solange er noch wartet: Merker weg
    const Zweiter = lader("zweiter", () => new Promise<{ default: ComponentType<object> }>(() => undefined));
    root!.render(h("div", null, h(Zweiter)));
    await bis(() => document.documentElement.hasAttribute("data-nachladen"));
    root!.render(h("div"));
    await bis(() => !document.documentElement.hasAttribute("data-nachladen"));
  });

  it("ohne Testautomatisierung: kein Merker, keine Zwischenschicht", async () => {
    const lader = await mitWebdriver(false);
    const Teil = lader("still", () => new Promise<{ default: ComponentType<object> }>(() => undefined));
    expect(Teil.displayName).toBe("Nachgeladen(still)");
    zeige(h(Teil));
    await warte(50);
    expect(document.documentElement.hasAttribute("data-nachladen")).toBe(false);
  });
});
