// Ziehen zwischen Haupt-, Projekt- und Bereichsfenstern (Desktop).
//
// - Natives Ziehen (Mail- und Dateizeilen): funktioniert über Fenstergrenzen hinweg – nur gibt der Browser die Daten
//   erst beim Ablegen heraus, und die Ziele brauchen schon beim Überfahren Art und IDs (Hinweis „Konversation
//   zuordnen“, „Nach … kopieren“ …). Darum meldet das Quellfenster den Inhalt beim Start per Ereignis an alle Fenster;
//   das Ziel erkennt das fremde Ziehen am Kennzeichen `FOREIGN_TYPE` (ui/dnd.ts).
// - Zeiger-Ziehen (Anhänge, Aufgaben, Kontakte, Notizen …): der Zeiger bleibt beim Quellfenster, auch außerhalb. Es
//   fragt Rust, welches Fenster unter dem Zeiger liegt (`fenster_unter`), und schickt diesem Position und Inhalt; das
//   Fenster hebt sein Ziel hervor und legt beim Loslassen ab.
// Abgelegt wird im Zielfenster mit denselben Aktionen wie innerhalb eines Fensters (in eigenen Fenstern gehen die
// Änderungen ans Hauptfenster).

import { emit, emitTo, listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { cursorPosition, getCurrentWindow } from "@tauri-apps/api/window";
import { foreignPointer, foreignPointerDrop, overKey, setCrossWindow, setForeignDrag, type DragPayload } from "../../ui/dnd";
import { toClientPoint } from "../../platform/fenster-lage";

let installed = false;

/** Bildschirmposition (physisch) → Fensterkoordinaten dieses Fensters */
async function toClient(screen: { x: number; y: number }): Promise<{ x: number; y: number }> {
  const win = getCurrentWindow();
  const [pos, scale] = await Promise.all([win.innerPosition(), win.scaleFactor()]);
  return toClientPoint(screen, pos, scale);
}

/**
 * Zeiger (physisch) aus Rust statt `screenX × devicePixelRatio` der Seite: das rechnete mit der Skalierung dieses
 * Fensters und lag auf einem zweiten Bildschirm mit anderer Skalierung daneben (#215). Rückfall: die Schätzung der Seite.
 */
const pointer = (guess: { x: number; y: number }) =>
  cursorPosition()
    .then((p) => ({ x: p.x, y: p.y }))
    .catch(() => guess);

interface PointerMsg {
  from: string;
  payload: DragPayload | null;
  screen: { x: number; y: number };
}

export async function installCrossWindowDrag(): Promise<void> {
  if (installed) return;
  installed = true;
  const self = getCurrentWindow().label;

  // Zeiger-Ziehen: Fenster unter dem Zeiger höchstens alle 40 ms erfragen, Wechsel des Fensters melden
  let target: string | null = null;
  let asking = false;
  let queued: { p: DragPayload; screen: { x: number; y: number } } | null = null;
  /** Ende des Ziehens: eine noch laufende Abfrage meldet danach nichts mehr */
  let gen = 0;
  const leave = () => {
    // still: Ziehen zwischen Fenstern: Ereignis verloren = Ziehen endet ohne Wirkung, nichts verändert
    if (target) void emitTo(target, "bw-fenster:zeiger", { from: self, payload: null, screen: { x: 0, y: 0 } } satisfies PointerMsg).catch(() => undefined);
    target = null;
  };
  const ask = async () => {
    if (asking || !queued) return;
    asking = true;
    const { p, screen: guess } = queued;
    queued = null;
    const mine = gen;
    try {
      const screen = await pointer(guess);
      if (mine !== gen) return;
      // still: Ziehen zwischen Fenstern: Ereignis verloren = Ziehen endet ohne Wirkung, nichts verändert
      const label = await invoke<string | null>("fenster_unter", { x: Math.round(screen.x), y: Math.round(screen.y) }).catch(() => null);
      if (mine !== gen) return;
      const next = label && label !== self ? label : null;
      if (next !== target) leave();
      target = next;
      // still: Ziehen zwischen Fenstern: Ereignis verloren = Ziehen endet ohne Wirkung, nichts verändert
      if (target) await emitTo(target, "bw-fenster:zeiger", { from: self, payload: p, screen } satisfies PointerMsg).catch(() => undefined);
    } finally {
      setTimeout(() => {
        asking = false;
        void ask();
      }, 40);
    }
  };

  setCrossWindow({
    // still: Ziehen zwischen Fenstern: Ereignis verloren = Ziehen endet ohne Wirkung, nichts verändert
    started: (p) => void emit("bw-fenster:ziehen", { from: self, payload: { kind: p.kind, items: p.items } }).catch(() => undefined),
    // still: Ziehen zwischen Fenstern: Ereignis verloren = Ziehen endet ohne Wirkung, nichts verändert
    ended: () => void emit("bw-fenster:ziehen-ende", { from: self }).catch(() => undefined),
    pointer: {
      hover(p, screen) {
        if (!p) {
          queued = null;
          gen += 1;
          return leave();
        }
        queued = { p, screen };
        void ask();
      },
      drop(p, guess) {
        queued = null;
        void pointer(guess)
          .then((screen) => invoke<string | null>("fenster_unter", { x: Math.round(screen.x), y: Math.round(screen.y) }).then((label) => ({ label, screen })))
          .then(({ label, screen }) => {
            if (label && label !== self) return emitTo(label, "bw-fenster:ablegen", { from: self, payload: p, screen } satisfies PointerMsg);
          })
          // still: Ziehen zwischen Fenstern: Ereignis verloren = Ziehen endet ohne Wirkung, nichts verändert
          .catch(() => undefined);
      },
    },
  });

  await Promise.all([
    listen<{ from: string; payload: DragPayload }>("bw-fenster:ziehen", (e) => {
      if (e.payload.from !== self) setForeignDrag(e.payload.payload);
    }),
    listen<{ from: string }>("bw-fenster:ziehen-ende", (e) => {
      // Ablegen im Ziel läuft vor dem Ende der Quelle; danach aufräumen
      if (e.payload.from !== self) setTimeout(() => setForeignDrag(null), 0);
    }),
    listen<PointerMsg>(
      "bw-fenster:zeiger",
      (e) => {
        const { payload, screen } = e.payload;
        if (!payload) return foreignPointer(null);
        void toClient(screen).then((at) => {
          foreignPointer(payload, at);
          // Rückmeldung, welches Ziel unter dem Zeiger liegt (ein wieder hineingezogenes Fenster dockt über der
          // Tab-Leiste gleich an, store/fenster-andocken.ts)
          // still: Ziehen zwischen Fenstern: Ereignis verloren = kein Andocken beim Überfahren, Loslassen geht weiter
          void emitTo(e.payload.from, "bw-fenster:ueber", { key: overKey() }).catch(() => undefined);
        });
      },
      { target: self },
    ),
    listen<PointerMsg>(
      "bw-fenster:ablegen",
      (e) => {
        const { payload, screen } = e.payload;
        if (!payload) return;
        void toClient(screen).then((at) => {
          const taken = foreignPointerDrop(payload, at);
          // still: Ziehen zwischen Fenstern: Ereignis verloren = Ziehen endet ohne Wirkung, nichts verändert
          if (taken) void getCurrentWindow().setFocus().catch(() => undefined);
          // Antwort an die Quelle (ein wieder hineingezogenes Fenster schließt nur, wenn die Tab-Leiste es nahm)
          void emitTo(e.payload.from, "bw-fenster:abgelegt", { taken }).catch(() => undefined);
        });
      },
      { target: self },
    ),
  ]);
}
