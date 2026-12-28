// Zeitgeber für Zahlen, die an der Uhr hängen (Projektleiste, Reiterzahlen): Ein Termin fällt nach seinem Ende aus der
// Offen-Zahl, eine Serie springt zum nächsten Vorkommen, und um Mitternacht wechselt der Tag („Warten abgelaufen“,
// gemerkte Tageswerte). Ohne Zeitgeber rechnete die Projektleiste erst bei der nächsten Zustandsänderung neu.
// Neu gezeichnet wird nur zu diesen Zeitpunkten; dazwischen prüft eine Minutenschleife nur die Uhr (Ruhezustand des
// Rechners: Zeitgeber laufen danach verspätet, die Schleife holt das nach).

import { useEffect, useState } from "react";
import { getState, peekSection, useSelect } from "../store/store";
import type { State } from "../domain/types";
import { nextEventCountChange, nextMidnight } from "../domain/selectors";
import { digestKey, fromDigest } from "../domain/digest";

/** Längster Schritt der Schleife (ms) */
const STEP = 60_000;

/** Nächster Zeitpunkt (ms), an dem sich Zahlen durch die Uhr ändern */
export function nextCountChange(): number {
  const s = getState();
  // Termine noch nicht geparst (Start): Ablauf aus dem gespeicherten Auszug, sonst Mitternacht – nicht hier parsen
  if (!peekSection(s, "events")) return Math.min(nextMidnight(), fromDigest<number>(s, digestKey.eventsUntil, "events") ?? Infinity);
  return nextEventCountChange(s);
}

const eventsOf = (s: State) => peekSection(s, "events");

/** Zeichnet die Komponente neu, sobald sich Zahlen durch die Uhr ändern (Termin vorbei, Tageswechsel); Zähler für Merker */
export function useCountClock(): number {
  const [tick, setTick] = useState(0);
  // neue/geänderte Termine: Zeitpunkt neu bestimmen (ein neuer Termin kann früher enden)
  const events = useSelect(eventsOf);
  useEffect(() => {
    const target = nextCountChange();
    let timer = 0;
    const check = () => {
      const left = target - Date.now();
      if (left <= 0) setTick((n) => n + 1);
      else timer = window.setTimeout(check, Math.min(left + 5, STEP));
    };
    check();
    return () => window.clearTimeout(timer);
  }, [events, tick]);
  return tick;
}
