// Nachgeladene Teile (Ansichten, Dialoge, Leisten) – statt `React.lazy` mit `Suspense` (#389). Der Lader selbst ist der
// gemeinsame Kern aller berg:work-Apps (packages/ui-bergwork/schliff/nachladen.tsx, #397); hier nur, was Projects dazu
// sagt: Protokollzeile beim Fehlschlag, Hinweis mit „Neu laden“, wenn der fehlende Teil gezeigt werden soll. Aufrufe
// bleiben wie bisher (`nachladen(kennung, lade, { platzhalter, schonDa, beiFehler })`).
//
// Die Signatur hier ist die bisherige von Projects, mit eigenen Typen: über die Typen des Kerns leitete TypeScript `P` bei
// `import(…).then((m) => ({ default: m.X }))` als `never` ab (tsc #397, an 10 Stellen).

import { createElement, useLayoutEffect, type ComponentType, type ReactNode } from "react";
import { nachladen as kern, NachladeFehler } from "@bergwork/schliff/nachladen";
import { appLog, errorText } from "../platform/applog";
import { toast } from "../store/ui";
import { t } from "../i18n";

export { NachladeFehler };

type Modul<P> = { default: ComponentType<P> };

export interface NachladenOptionen<P> {
  /** Platzhalter, bis das Modul da ist */
  platzhalter?: ReactNode;
  /** Modul schon anderswo geladen: sofort zeigen */
  schonDa?: () => Modul<P> | null;
  /**
   * Laden schlägt fehl (Datei fehlt nach einem Update, offline). `melden` (Standard): Hinweis mit „Neu laden“, der
   * Rest der Seite bleibt. `werfen`: an die nächste Fehlergrenze – nur, wo es eine eigene gibt (Ansicht, Dialog, Vorschau).
   */
  beiFehler?: "melden" | "werfen";
}

export type Nachgeladen<P> = ComponentType<P> & {
  /** Vorladen; danach steht der Teil beim ersten Zeichnen ohne Platzhalter da */
  laden(): Promise<void>;
  /** Modul geladen? Zeichnet neu, sobald es da ist – im selben Bild wie der Teil selbst */
  useDa(): boolean;
  /** wie `useDa`, außerhalb von React */
  istDa(): boolean;
};

function protokolliere(kennung: string, fehler: NachladeFehler) {
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("error", "nachladen", `${kennung}: Datei nicht geladen: ${errorText(fehler.cause ?? fehler)}`);
}

function zeigeFehler() {
  toast(t("fault.inlineTitle"), { label: t("fault.reload"), run: () => location.reload() });
}

/**
 * Unter Testautomatisierung (`navigator.webdriver`, wie `__bergworkMod` in main.tsx): `data-nachladen` am `<html>`, solange
 * ein eingehängter Teil noch auf sein Modul wartet. Prüfungen warten darauf statt auf eine feste Zeit (tests/laden.ts
 * `nachgeladen`, #397: eine Ansicht war nach `.view` + 400 ms unter Last noch leer). Gesetzt im Layout-Effekt, also im
 * selben Zug wie der Teil selbst – zwischen `.view` und dem Merker sieht eine Prüfung keine Lücke.
 */
const pruefbar = typeof navigator !== "undefined" && navigator.webdriver === true;
let wartend = 0;
function zaehle(d: number) {
  wartend += d;
  document.documentElement.toggleAttribute("data-nachladen", wartend > 0);
}

export function nachladen<P extends object>(kennung: string, lade: () => Promise<Modul<P>>, optionen: NachladenOptionen<P> = {}): Nachgeladen<P> {
  const teil = kern<P>(kennung, lade, { ...optionen, protokolliere, zeigeFehler });
  if (!pruefbar) return teil;
  function Pruefbar(props: P) {
    const da = teil.useDa();
    useLayoutEffect(() => {
      if (da) return;
      zaehle(1);
      return () => zaehle(-1);
    }, [da]);
    return createElement(teil as ComponentType<P>, props);
  }
  Pruefbar.displayName = `Pruefbar(${kennung})`;
  return Object.assign(Pruefbar, { laden: teil.laden, useDa: teil.useDa, istDa: teil.istDa });
}
