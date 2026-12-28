// @vitest-environment happy-dom
// #389: Ein nachgeladener Teil erscheint auch neben laufenden Aktualisierungen. Die Rotprobe mit React.lazy steht daneben:
// sie hält fest, warum es nachladen.tsx gibt – wird sie grün (neue React-Version), ist der Lader entbehrlich.
import { join } from "node:path";
import { Component, StrictMode, Suspense, createElement as h, lazy, startTransition, useEffect, useState, type ComponentType, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NachladeFehler, nachladen } from "./nachladen";
import { lazyStellen } from "./nachladen-regel";

const warte = (ms: number) => new Promise((r) => setTimeout(r, ms));
let root: Root | undefined;
let el: HTMLElement;
function zeige(node: ReactNode) {
  root?.unmount();
  el = document.createElement("div");
  document.body.append(el);
  root = createRoot(el);
  root.render(node);
}
const da = () => el.querySelector("[role=dialog]");
const bis = (ok: () => unknown, ms = 5000) => vi.waitFor(() => expect(ok()).toBeTruthy(), { timeout: ms, interval: 10 });

afterEach(() => {
  root?.unmount();
  root = undefined;
  document.body.replaceChildren();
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
/** `eingabe`: Vorrang wie beim Tippen und Klicken – der unterbricht auch `startTransition`, der gewöhnliche Takt nur `lazy` */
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
const kaputt = async (): Promise<{ default: ComponentType<object> }> => {
  throw new TypeError("Failed to fetch dynamically imported module");
};

class Grenze extends Component<{ children?: ReactNode }, { fehler: boolean }> {
  override state = { fehler: false };
  static getDerivedStateFromError = () => ({ fehler: true });
  override render() {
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
    // Ein gewöhnlicher Takt (setInterval mit setState) ließe eine solche Lösung grün aussehen; erst der Vorrang einer
    // Eingabe unterbricht die Transition jedes Mal (#397). Darum prüft der Test unten beide Arten von Takt.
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

  it("Platzhalter bis zum Modul (als Funktion mit den Eigenschaften); vorgeladen steht der Teil sofort da", async () => {
    const lade = vi.fn(async () => (await warte(60), { default: ({ wort }: { wort: string }) => h("i", { role: "dialog" }, wort) }));
    const B = nachladen<{ wort: string }>("b", lade, { platzhalter: ({ wort }) => h("u", null, `lädt ${wort}`) });
    expect(B.istDa()).toBe(false);
    zeige(h(StrictMode, null, h(B, { wort: "A" })));
    await bis(() => el.querySelector("u")?.textContent === "lädt A");
    await bis(da);
    expect(el.querySelector("u")).toBeNull();
    expect(B.istDa()).toBe(true);
    const bilder: string[] = [];
    function Schreiber() {
      useEffect(() => void bilder.push(el.innerHTML));
      return null;
    }
    zeige(h("div", null, h(B, { wort: "B" }), h(Schreiber)));
    await bis(() => bilder.length);
    expect(bilder[0]).toContain("dialog");
    expect(lade).toHaveBeenCalledTimes(1);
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

  it("Vorladen scheitert: sofort ins Protokoll, Hinweis erst, wenn der Teil gezeigt werden soll", async () => {
    const protokolliere = vi.fn(), zeigeFehler = vi.fn();
    const Teil = nachladen("wackelig", kaputt, { protokolliere, zeigeFehler });
    await Teil.laden();
    expect(protokolliere).toHaveBeenCalledTimes(1);
    expect(protokolliere).toHaveBeenCalledWith("wackelig", expect.any(NachladeFehler));
    expect(zeigeFehler).not.toHaveBeenCalled();
    zeige(h("div", null, h("b", null, "Rest"), h(Teil)));
    await bis(() => zeigeFehler.mock.calls.length);
    await warte(50);
    expect(zeigeFehler).toHaveBeenCalledTimes(1);
    expect(zeigeFehler.mock.calls[0]![1].message).toContain("Failed to fetch");
    expect(el.textContent).toBe("Rest");
  });

  it("beiFehler „werfen“: an die Fehlergrenze ohne Hinweis, neu eingehängt lädt es erneut", async () => {
    let offen = false;
    const zeigeFehler = vi.fn();
    const still = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const Teil = nachladen("grenze", async () => (offen ? laden() : kaputt()), { beiFehler: "werfen", zeigeFehler });
    zeige(h(Grenze, null, h(Teil)));
    await bis(() => el.querySelector("button"));
    expect(zeigeFehler).not.toHaveBeenCalled();
    offen = true;
    el.querySelector("button")!.click();
    await bis(da);
    still.mockRestore();
  });

  // berg:work Projects prüft seine Stellen selbst (apps/bergwork-projects/src/ui/nachladen.test.ts)
  it.each(["packages/ui-bergwork/src", "packages/ui-bergwork/schliff", "packages/image-editor/src", "apps/bergwork-image", "apps/bergwork-pdf", "packages/pdf-editor"])(
    "keine Stelle in %s nutzt React.lazy oder Suspense", (ordner) => {
      // gemeinsame Regel (nachladen-regel.ts), Projects prüft mit derselben
      const { quellen, treffer } = lazyStellen(join(import.meta.dirname, "../../..", ordner));
      expect(quellen).toBeGreaterThan(0);
      expect(treffer).toEqual([]);
    });
});
