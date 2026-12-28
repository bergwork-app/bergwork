// Nachgeladene Teile (Ansichten, Dialoge, Leisten) – statt `React.lazy` mit `Suspense`, für alle berg:work-Apps
// (Befund und Vorlage: berg:work Projects #389).
//
// React zeichnet einen fertig geladenen `lazy`-Teil mit seiner niedrigsten Priorität: jede andere Aktualisierung
// verwirft das angefangene Zeichnen, und anders als alle übrigen läuft diese Priorität nie ab (react-dom 18 und 19,
// `computeExpirationTime`: Retry-Lanes → `NoTimestamp`). Dauert das Zeichnen länger als die Lücke zwischen zwei
// Aktualisierungen, erscheint der Teil nie.
// Hier meldet der Lader das fertige Modul über `useSyncExternalStore`: React zeichnet es dann in einem Zug.
// `useSyncExternalStore` ist der Kern der Sache: nur damit ist das Zeichnen immer synchron. Nicht durch `useState`, `use`
// oder `startTransition` ersetzen: `use` hängt an derselben Priorität wie `lazy`, eine Transition unterbricht jede Eingabe,
// und bei `useState` entscheidet der Auslöser. Der Test daneben (nachladen.test.ts) prüft beide Arten von Takt.

import { createElement, useEffect, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";

type Modul<P> = { default: ComponentType<P> };

export interface NachladenOptionen<P> {
  /** Platzhalter, bis das Modul da ist; als Funktion bekommt er die Eigenschaften des Teils (z. B. für die Sprache) */
  platzhalter?: ReactNode | ((props: P) => ReactNode);
  /** Modul schon anderswo geladen: sofort zeigen */
  schonDa?: () => Modul<P> | null;
  /**
   * Laden schlägt fehl (Datei fehlt nach einem Update, offline). `melden` (Standard): `zeigeFehler`, der Rest der Seite
   * bleibt. `werfen`: an die nächste Fehlergrenze – nur, wo es eine eigene gibt.
   */
  beiFehler?: "melden" | "werfen";
  /** Sofort beim Fehlschlag, auch beim Vorladen im Hintergrund: fürs Protokoll, nicht für den Nutzer */
  protokolliere?: (kennung: string, fehler: NachladeFehler) => void;
  /** Erst, wenn der fehlende Teil gezeigt werden soll: Hinweis für den Nutzer (mit „Neu laden“) */
  zeigeFehler?: (kennung: string, fehler: NachladeFehler, props: P) => void;
}

/**
 * Datei eines Teils nicht geladen. Hilft nur „Neu laden“, kein neuer Versuch: Chromium merkt sich den fehlgeschlagenen
 * Abruf eines Moduls und holt es bis zum Neuladen der Seite nicht noch einmal (Trace #389)
 */
export class NachladeFehler extends Error {
  override name = "NachladeFehler";
}

export type Nachgeladen<P> = ComponentType<P> & {
  /** Vorladen; danach steht der Teil beim ersten Zeichnen ohne Platzhalter da */
  laden(): Promise<void>;
  /** Modul geladen? Zeichnet neu, sobald es da ist – im selben Bild wie der Teil selbst */
  useDa(): boolean;
  /** wie `useDa`, außerhalb von React */
  istDa(): boolean;
};

export function nachladen<P extends object>(kennung: string, lade: () => Promise<Modul<P>>, optionen: NachladenOptionen<P> = {}): Nachgeladen<P> {
  const { platzhalter = null, schonDa, beiFehler = "melden", protokolliere, zeigeFehler } = optionen;
  let teil: ComponentType<P> | null = null;
  let fehler: NachladeFehler | null = null;
  let laeuft: Promise<void> | null = null;
  const hoerer = new Set<() => void>();
  const melde = () => {
    for (const h of [...hoerer]) h();
  };
  const abo = (h: () => void) => {
    hoerer.add(h);
    return () => void hoerer.delete(h);
  };
  const lies = () => (teil ??= schonDa?.()?.default ?? null);
  const stand = () => lies() ?? fehler;

  /** Nie abgewiesen: den Fehler zeigt der Teil selbst */
  const laden = (): Promise<void> => {
    if (lies()) return Promise.resolve();
    fehler = null;
    return (laeuft ??= lade()
      .then(
        (m) => void (teil = m.default),
        (grund: unknown) => {
          fehler = new NachladeFehler(grund instanceof Error ? grund.message : String(grund), { cause: grund });
          protokolliere?.(kennung, fehler);
        },
      )
      .then(() => {
        laeuft = null;
        melde();
      }));
  };

  function Teil(props: P) {
    // neu eingehängt nach einem Fehler (Fenster noch einmal geöffnet): neuer Versuch
    useState(() => {
      if (!lies()) void laden();
    });
    useSyncExternalStore(abo, stand, stand);
    const nichtDa = beiFehler === "melden" && !teil ? fehler : null;
    useEffect(() => {
      if (nichtDa) zeigeFehler?.(kennung, nichtDa, props);
      // nur beim Fehler selbst, nicht bei jeder neuen Eigenschaft
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [nichtDa]);
    if (teil) return createElement(teil, props);
    if (fehler && beiFehler === "werfen") throw fehler;
    return <>{typeof platzhalter === "function" ? platzhalter(props) : platzhalter}</>;
  }
  Teil.displayName = `Nachgeladen(${kennung})`;

  return Object.assign(Teil, {
    laden,
    useDa: () => useSyncExternalStore(abo, () => !!lies(), () => !!lies()),
    istDa: () => !!lies(),
  });
}
