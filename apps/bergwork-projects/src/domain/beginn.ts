// Beginn mit berg:work festhalten (#412): Mails davor gelten auf Wunsch als erledigt (domain/selectors.ts `settledWhy`).
// Eine Stelle für den Abgleich (graph/map.ts) und den Beginn der Einrichtung (domain/firstrun.ts `beginFirstRun`): vorher
// setzte nur der Abgleich ihn, und beim allerersten Abgleich gab es den Erststart noch nicht – bis zum nächsten Takt
// zählten alle älteren Mails als offen („55 offen“, dann weniger). Zeitpunkt ist der erste Abgleich, nicht „jetzt“.
//
// Bedingungen (wie bisher in map.ts): nur wer wirklich begonnen hat (Einrichtung abgeschlossen bzw. erster Start, nicht
// „demo“); nie einen vorhandenen Beginn überschreiben (anderes Gerät, von Hand); nur mit einem Abgleich, in dem der
// persönliche Stand gelesen werden konnte (sonst überschriebe er einen früheren Beginn eines anderen Geräts) – ohne
// diesen Zeitpunkt (`at` fehlt) bleibt es beim nächsten Abgleich.

import type { ISO, State } from "./types";

/** Beginn setzen, wenn er fehlt; `at`: Zeitpunkt des (ersten) Abgleichs mit gelesenem persönlichen Stand. true = gesetzt */
export function beginnFesthalten(s: State, at: ISO | undefined): boolean {
  const own = s.personalSetup?.[s.me];
  if (!own || own.since || !at) return false;
  const started = !!own.completedAt || (!!own.firstRun && own.firstRun.path !== "demo");
  if (!started) return false;
  own.since = own.completedAt ?? at;
  return true;
}
