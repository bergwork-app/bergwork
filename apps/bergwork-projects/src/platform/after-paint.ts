// Startaufgaben hinter das erste gemalte Bild (#264): `requestAnimationFrame` läuft vor dem Malen – was dort startet
// (Abgleich, Dateiabgleich, Automationen, Erinnerungen …), lädt und rechnet noch vor dem ersten sichtbaren Bild. Hier erst
// nach dem gemalten Bild und im Leerlauf, spätestens nach `MAX_MS`. Liegt im Startpfad, darum ohne Abhängigkeiten.

/** spätestens so lange nach dem Bild, auch wenn der Hauptfaden nie leer läuft */
export const MAX_MS = 1000;
let painted: Promise<void> | null = null;

/** erfüllt, sobald das erste Bild gemalt ist und der Hauptfaden kurz frei war (einmal; der erste Aufruf nach dem Rendern zählt) */
export function afterFirstPaint(): Promise<void> {
  painted ??= new Promise<void>((resolve) => {
    const ric = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    // rAF: vor dem Malen dieses Bildes; die Aufgabe danach läuft nach dem Malen
    const next = () => setTimeout(() => (ric ? ric(() => resolve(), { timeout: MAX_MS }) : setTimeout(resolve, 50)), 0);
    if (typeof requestAnimationFrame === "function" && typeof document !== "undefined" && document.visibilityState !== "hidden") requestAnimationFrame(next);
    // verstecktes Fenster (Autostart in den Infobereich): kein Bild, kein rAF – nicht ewig warten
    else next();
  });
  return painted;
}

/** `run` nach dem ersten gemalten Bild; Rückgabe bricht ab (für Effekte) */
export function whenPainted(run: () => void): () => void {
  let live = true;
  void afterFirstPaint().then(() => live && run());
  return () => void (live = false);
}

/**
 * Erfüllt nach der Marke `bw:first-frame` (main.tsx), spätestens nach `limitMs`. Für Arbeit, die schon beim Laden eines
 * Moduls angemeldet wird – `afterFirstPaint` dort zu rufen, legte dessen Zeitpunkt vor das Rendern. Was hier wartet,
 * lädt nicht mehr vor dem ersten Bild (#336: die Auswertung zog 10 kB in den Startpfad, tests/startpfad-netz.spec.ts).
 */
export function afterFirstFrame(limitMs = 10_000): Promise<void> {
  const done = () => typeof performance !== "undefined" && typeof performance.getEntriesByName === "function" && performance.getEntriesByName("bw:first-frame").length > 0;
  if (done() || typeof PerformanceObserver !== "function") return Promise.resolve();
  return new Promise<void>((resolve) => {
    const finish = () => {
      observer.disconnect();
      clearTimeout(timer);
      resolve();
    };
    const observer = new PerformanceObserver(() => void (done() && finish()));
    const timer = setTimeout(finish, limitMs);
    try {
      observer.observe({ type: "mark", buffered: true });
    } catch {
      finish();
    }
  });
}
