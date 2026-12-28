// Eigenes Fenster wieder hineinziehen (Rückmeldung 24.11.2026: auch wieder hineinziehen können): Wer ein
// Projekt- bzw. Bereichsfenster an der Titelleiste über die Tab-Leiste des Hauptfensters zieht, sieht dort die
// Einfügemarke; Loslassen macht es wieder zum Tab (an dieser Stelle, mit Reiter und Auswahl des Fensters), das Fenster
// schließt – wie in Chrome und Edge. „Zurück ins Hauptfenster“ in der Titelleiste bleibt der Weg ohne Ziehen.
//
// Das Fenster bewegt das Betriebssystem (Tauri `startDragging`); die Seite bekommt dabei keine Mausereignisse. Darum
// fragt sie Rust nach Zeiger, Maustaste und dem App-Fenster darunter (`fenster_andock_lage`) und meldet sich dem Ziel
// über dasselbe Zeiger-Ziehen wie Anhänge oder Aufgaben zwischen Fenstern (features/dnd/fenster-ziehen.ts: `zeiger`,
// `ablegen`): als gezogenes Projekt, das die Tab-Leiste annimmt (shell/tabs/TabArea.tsx). Nachgeladen, nur in eigenen
// Fenstern der Desktop-App.

import { emitTo, listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { thisWindowPlace } from "../platform/fenster";
import type { DragPayload } from "../ui/dnd";

interface Lage {
  x: number;
  y: number;
  /** linke Maustaste noch gedrückt (Windows); `null`: unbekannt (Linux/macOS: Stillstand gilt als Loslassen) */
  gedrueckt: boolean | null;
  ziel: string | null;
}

const POLL_MS = 50;
/**
 * Über der Tab-Leiste des Hauptfensters so lange verweilt = gleich wieder Tab, ohne Loslassen (wie Chrome/Edge: der
 * Tab rastet ein; Rückmeldung 26.11. #215: „kann das nicht beim grabben so klein werden?“). Sonst läge das gezogene
 * Fenster über der Leiste und verdeckte die Einfügemarke.
 */
const DOCK_MS = 250;
/** Schlüssel der Ablage auf der Tab-Leiste (shell/tabs/TabArea.tsx) */
const RAIL_KEY = "tabs-rail";
/** erst nach so viel Bewegung zählt es als Ziehen (ein Klick auf die Titelleiste dockt nie an) */
const MOVE_PX = 16;
/** ohne Tastenzustand: so lange still = losgelassen */
const STILL_MS = 600;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let running = false;

/** Beim Ziehen an der Titelleiste aufrufen (shell/WindowControls.tsx); läuft, bis die Maus losgelassen ist */
export async function watchDock(): Promise<void> {
  const place = thisWindowPlace();
  // Objektfenster (Aufgabe, Termin) werden kein Tab
  if (running || !place || place.kind === "item") return;
  running = true;
  const win = getCurrentWindow();
  const self = win.label;
  const title = document.title.split(" – ")[0] ?? "";
  const payload: DragPayload = { kind: "project", items: [{ kind: "project", id: place.kind === "project" ? place.id : `bereich:${place.scope}`, title, hash: location.hash }] };
  let target: string | null = null;
  let start: { x: number; y: number } | null = null;
  let last = { x: 0, y: 0 };
  let moved = false;
  let still = 0;
  // Rückmeldung des Ziels, was unter dem Zeiger liegt (features/dnd/fenster-ziehen.ts `bw-fenster:ueber`)
  let railSince = 0;
  const offOver = await listen<{ key: string | null }>("bw-fenster:ueber", (e) => {
    if (e.payload.key === RAIL_KEY) railSince ||= Date.now();
    else railSince = 0;
  }, { target: self }).catch(() => () => undefined);
  // still: Ziehen zwischen Fenstern: Ereignis verloren = Ziehen endet ohne Wirkung, nichts verändert
  const leave = () => (target ? emitTo(target, "bw-fenster:zeiger", { from: self, payload: null, screen: { x: 0, y: 0 } }).catch(() => undefined) : Promise.resolve());
  try {
    for (const begun = Date.now(); Date.now() - begun < 120_000; ) {
      await sleep(POLL_MS);
      const lage = await invoke<Lage | null>("fenster_andock_lage", { ausser: self }).catch(() => null);
      if (!lage) break;
      start ??= { x: lage.x, y: lage.y };
      if (!moved && Math.hypot(lage.x - start.x, lage.y - start.y) > MOVE_PX) moved = true;
      still = lage.x === last.x && lage.y === last.y ? still + POLL_MS : 0;
      last = { x: lage.x, y: lage.y };
      const released = lage.gedrueckt === false || (lage.gedrueckt === null && moved && still >= STILL_MS);
      const next = moved ? lage.ziel : null;
      if (next !== target) {
        await leave();
        target = next;
        railSince = 0;
      }
      // über der Tab-Leiste verweilt: jetzt andocken (das Fenster schließt, der Tab steht an der Einfügemarke)
      if (target && !released && railSince && Date.now() - railSince >= DOCK_MS) {
        if (await dropAt(target, self, payload, last)) {
          // i18n-ignore (Protokoll, nicht für Nutzer)
          void import("../platform/applog").then((l) => l.logInfo("fenster", "über der Tab-Leiste eingerastet: wieder Tab"));
          target = null;
          await win.close();
          break;
        }
        railSince = 0;
      }
      // still: siehe oben
      if (target && !released) await emitTo(target, "bw-fenster:zeiger", { from: self, payload, screen: last }).catch(() => undefined);
      if (!released) continue;
      if (target && (await dropAt(target, self, payload, last))) {
        target = null;
        await win.close();
      }
      break;
    }
  } finally {
    offOver();
    await leave();
    running = false;
  }
}

/** Im Zielfenster ablegen; liefert, ob es angenommen wurde (Antwort `abgelegt`, features/dnd/fenster-ziehen.ts) */
async function dropAt(target: string, self: string, payload: DragPayload, screen: { x: number; y: number }): Promise<boolean> {
  let answer: (taken: boolean) => void = () => undefined;
  const answered = new Promise<boolean>((resolve) => (answer = resolve));
  const off = await listen<{ taken: boolean }>("bw-fenster:abgelegt", (e) => answer(!!e.payload.taken), { target: self });
  try {
    await emitTo(target, "bw-fenster:ablegen", { from: self, payload, screen });
    return await Promise.race([answered, sleep(3000).then(() => false)]);
  } catch {
    return false;
  } finally {
    off();
  }
}
