// Aufgabe bzw. Termin in eigenem Fenster (#298, Rückmeldung 03.12.2026: eine angeklickte Aufgabe in einem eigenen
// Fenster zeigen, dessen Größe sich ändern lässt). Wie Outlook Mails und Termine öffnet: ein Fenster je Objekt, Größe änderbar,
// verschiebbar, mehrere nebeneinander, auf jedem Bildschirm. Der Inhalt ist derselbe wie im Popup (TaskPeek,
// EventDetail); sein Kopf wird die Titelleiste des Fensters (ziehen, Doppelklick maximiert, Fensterknöpfe rechts).
// Den Stand führt das Hauptfenster, dieses Fenster ist ein Abbild davon (store/fenster-folger.ts) – wie die Projektfenster.
// Tastatur: Strg W schließt; Esc schließt, wenn kein Eingabefeld den Fokus hat (Esc im Feld verwirft erst dessen
// Eingabe, wie überall). Wird das Objekt gelöscht, schließt das Fenster.

import { useEffect, useMemo, useRef } from "react";
import { windowItem } from "../platform";
import { closeThisWindow } from "../platform/fenster";
import { useAppState } from "../store/store";
import { eventById } from "../domain/calendar-series";
import { TaskPeek } from "../features/tasks/TaskPeek";
import { EventDetail } from "../features/calendar/Detail";
import { ItemWindowFrame } from "../ui/centerPeek";
import { overlayOpen } from "../ui/keys";
import { Empty } from "../ui/primitives";
import { WindowControls, useWindowDrag } from "./WindowControls";
import { DialogHost, Toasts, TooltipHost } from "./Overlays";
import { HinweisToasts } from "./ViewHints";
import { t } from "../i18n";
import "./item-window.css";

/** Eingabefeld (Text, Auswahl), in dem Esc zuerst die Eingabe verwirft */
const isField = (el: EventTarget | null) => el instanceof HTMLElement && !!el.closest("input, textarea, select, [contenteditable='true'], [role='textbox']");

export default function ItemWindow() {
  const item = windowItem!;
  const s = useAppState();
  const task = item.kind === "task" ? s.tasks.find((x) => x.id === item.id && !x.deleted) : undefined;
  const ev = item.kind === "event" ? eventById(s, item.id) : undefined;
  const present = !!(task ?? ev);
  // war da und ist weg (gelöscht, in einem anderen Fenster oder von Microsoft 365): Fenster schließt
  const seen = useRef(false);
  if (present) seen.current = true;
  useEffect(() => {
    if (seen.current && !present) closeThisWindow();
  }, [present]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.shiftKey && e.key.toLowerCase() === "w") {
        e.preventDefault();
        return closeThisWindow();
      }
      if (e.key !== "Escape" || mod || e.shiftKey || overlayOpen() || isField(e.target)) return;
      e.preventDefault();
      closeThisWindow();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  const drag = useWindowDrag();
  const frame = useMemo(() => ({ drag, controls: <WindowControls /> }), [drag]);
  const focusTitle = /[?&]neu=1\b/.test(location.hash);

  return (
    <div className="item-window" data-ui-root>
      <ItemWindowFrame.Provider value={frame}>
        <main className="item-window-body" aria-label={t("common.content")}>
          {task ? (
            <TaskPeek s={s} task={task} onClose={closeThisWindow} inProject={false} mobile={false} focusTitle={focusTitle} />
          ) : ev ? (
            <EventDetail s={s} ev={ev} onClose={closeThisWindow} mobile={false} />
          ) : (
            <Empty>{t("fenster.itemGone")}</Empty>
          )}
        </main>
      </ItemWindowFrame.Provider>
      <DialogHost />
      <Toasts />
      <HinweisToasts />
      <TooltipHost />
    </div>
  );
}
