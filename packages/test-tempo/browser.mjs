// Urteil für Messungen im Browser (Playwright): die Eichung (tempo.mjs) läuft im Testprozess, gemessen wird in anderen
// Prozessen mit vielen Threads. Gemessen am 22.12.2026, am Laptop, wo nichts anderes steht (docs/testing/STRATEGY.md, „Tempo-Tests“):
//   - Auf freier Maschine (4-9 % fremd) war die Eichung neben dem Browser schon 1,2- bis 1,5-mal langsamer als in Ruhe:
//     nach ihr allein wäre eine echte Verlangsamung „nicht gemessen“ geblieben.
//   - Unter 16 Lastprozessen auf 8 Threads (91 % fremd) brauchte Strg+A das 5,4-Fache, die Eichung nur das 1,6- bis
//     3,1-Fache: nach ihr allein gäbe es falsches Rot.
//   - Am PC (4 Threads) brauchte ein Undo bei 44 % fremd 1464 ms statt 387 ms in Ruhe, das 3,8-Fache, und die Eichung
//     davor und danach sah ruhig aus. Oberhalb von FREI sagt eine ruhige Eichung darum nichts.
// Darum entscheidet zuerst, wie viel Rechenzeit Fremde im Messfenster hatten (fremdlast.mjs), dann die Eichung.
// Eigene Schwellen, nicht die aus tempo.mjs: die gelten für Rechnungen im Testprozess.
import { urteile } from "./tempo.mjs";

/** bis zu diesem Anteil fremder Rechenzeit gilt die Maschine als frei (wie beim Eichen) */
export const FREI = 0.15;
/** darüber ist die Maschine zu voll für jedes rote Urteil */
const VOLL = 3;
/** Spielraum auf die mitgewachsene Grenze, wenn die Maschine belastet ist: der Browser litt bis zu 3,8-mal so stark wie die Eichung */
export const SPIEL_BROWSER = 6;
/** eine Eichung, die auf freier Maschine so viel langsamer ist, liegt am Takt (Stromsparen, Hitze) */
const GEDROSSELT = 2;

/** `wert` wie in urteile(); `anteile` aus fenster(), null ohne /proc (dann urteilt die Eichung allein) */
export function urteileImBrowser(wert, anteile, grenze) {
  if (!anteile || !wert.ruhe || wert.ms < grenze) return urteile(wert, grenze);
  const fremd = anteile.fremd + anteile.steal;
  const faktor = Math.max(1, wert.vor / wert.ruhe, wert.nach / wert.ruhe);
  if (fremd <= FREI) {
    // Niemand sonst hat gerechnet: Bremst etwas die Eichung, ist es der eigene Browser. Das entschuldigt nichts.
    return faktor > GEDROSSELT && anteile.eigen < FREI ? "nicht-gemessen" : "rot";
  }
  return faktor <= VOLL && wert.ms > grenze * faktor * SPIEL_BROWSER ? "rot" : "nicht-gemessen";
}
