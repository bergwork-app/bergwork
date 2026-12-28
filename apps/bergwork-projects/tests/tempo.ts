// Tempo-Grenze in einer Playwright-Prüfung (#385, docs/PERFORMANCE.md): statt `expect(ms).toBeLessThan(…)`, denn das
// wird auf voller Maschine rot, ohne dass die App langsamer ist. Kern: packages/test-tempo, Urteil: browser.mjs.
//
//   const pruefe = tempoStart();                       // App ruhig, direkt vor der Eingabe
//   const ms = …;
//   const offen = pruefe("Senden", ms, 1500);          // rot, wenn sicher zu langsam
//   …                                                  // übrige Erwartungen laufen weiter
//   test.skip(!!offen, offen);                         // ganz am Ende: „nicht gemessen“ ist übersprungen mit Grund
import { availableParallelism, loadavg } from "node:os";
import { expect, test } from "@playwright/test";
import { urteileImBrowser } from "../../../packages/test-tempo/browser.mjs";
import { fenster } from "../../../packages/test-tempo/fremdlast.mjs";
import { melde } from "../../../packages/test-tempo/liste.mjs";
import { alsEintrag, alsText, eiche, ruhewert, UNGEEICHT } from "../../../packages/test-tempo/tempo.mjs";

export function tempoStart() {
  const vor = eiche().wand;
  const ende = fenster();
  /** Grund, wenn es kein Urteil gibt, sonst "" */
  return (was: string, ms: number, grenze: number): string => {
    const anteile = ende();
    const wert = { ms, vor, nach: eiche().wand, ruhe: ruhewert()?.wand ?? null, load: loadavg()[0]! / availableParallelism() };
    const ergebnis = urteileImBrowser(wert, anteile, grenze);
    const info = test.info();
    melde({ projekt: "projects", test: `${info.titlePath.join(" › ")} › ${was}`, ergebnis, ...alsEintrag(wert, grenze), ...anteile });
    const text = `${alsText(was, wert, grenze)}${anteile ? `, fremd ${Math.round(anteile.fremd * 100)} %` : ""}`;
    if (ergebnis === "gruen") return "";
    if (ergebnis === "rot") expect(ms, `ZU LANGSAM: ${text}`).toBeLessThan(grenze);
    const grund = `${wert.ruhe ? "NICHT GEMESSEN, Maschine zu voll" : UNGEEICHT}: ${text}`;
    if (process.env.TEMPO_STRENG) throw new Error(grund);
    console.warn(grund);
    return grund;
  };
}
