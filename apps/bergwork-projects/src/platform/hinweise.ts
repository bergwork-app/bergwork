// Gemeinsamer Hinweis-Typ für alles, was klemmt (Rückmeldung 23.11.2026: jeder behebbare Fehler braucht einen Weg, ihn
// in der App zu beheben, ohne die Oberfläche zu überladen). Ein Hinweis sagt, WAS nicht ging, WARUM und WER es beheben kann, und
// trägt seine Auswege. Die Auswege hängen am Typ des Ziels (ui/Hinweis.tsx `auswege`): „Erneut versuchen“, „In Microsoft
// öffnen“, „An Verwalter senden“ – so hat auch ein Fehler, den niemand vorhergesehen hat, einen Weg.
//
// Hinweise leben nur im Speicher dieser Sitzung: sie erscheinen, solange etwas klemmt, und verschwinden, sobald die
// Stelle meldet, dass es wieder geht (`behoben`). Gezeigt werden sie an der Stelle, an der es klemmt (`HinweisZeile`
// bzw. `hinweisToast`), und gesammelt in der Aktivitätsanzeige der Titelleiste (shell/Transfers.tsx); jeder Hinweis
// steht im Protokoll (Details wie HTTP-Status nur dort, nie als Hauptinhalt).
// Klein und ohne Abhängigkeiten außer Protokoll und React-Abo: liegt im Startpfad wie platform/activity.ts.

// Umsetzung in platform/activity.ts (gleiches Modul wie die Aktivitäten: keine weitere Datei im Startpfad).

export {
  type HinweisWer,
  type HinweisBereich,
  type ZielArt,
  type HinweisZiel,
  type StandardAusweg,
  type HinweisAktion,
  type HinweisInit,
  type Hinweis,
  melde,
  behoben,
  ausblenden,
  getHinweise,
  onHinweise,
  useHinweise,
  useHinweiseFuer,
  useHinweisDa,
  useHinweisZu,
  type Grund,
  grundAusStatus,
  grundAusFehler,
  fehlerKurz,
  laut,
  onLaut,
  resetHinweise,
} from "./activity";
