// Notizen erst beim Öffnen lesen (#307, Rückmeldung 04.12.2026: Notizen erst abfragen, wenn jemand sie im Projekt
// öffnet, und zeigen, dass gerade nachgesehen wird): der Zwischenstand steht
// sofort da, `loading` zeigt, dass nachgesehen wird; `paused`: OneNote drosselt, alle Anfragen warten (graph/throttle.ts).
import { useCallback, useEffect, useState } from "react";
import type { ID } from "../../domain/types";
import { onThrottle, throttledFor } from "../../graph/throttle";

const ONENOTE = "/me/onenote/notebooks";

export function useNotesRead(projectId: ID | null): { loading: boolean; paused: boolean; reload: () => void } {
  const [loading, setLoading] = useState(false);
  const [paused, setPaused] = useState(() => throttledFor(ONENOTE) > 0);
  const read = useCallback(
    (force: boolean) => {
      let live = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      setLoading(true);
      // Abgleich noch nicht bereit (gleich nach der Anmeldung: kein Abgleich bzw. Fähigkeiten unbekannt): kurz danach erneut
      const attempt = (left: number) =>
        void import("../../graph/boot")
          .then((b) => b.graphSync()?.readNotes?.(projectId, force))
          .then((r) => {
            if (!live) return;
            if (r === "pending" && left > 0) return void (timer = setTimeout(() => attempt(left - 1), 1500));
            if (r === "paused") setPaused(true);
            setLoading(false);
          })
          .catch(() => live && setLoading(false));
      attempt(20);
      return () => {
        live = false;
        clearTimeout(timer);
      };
    },
    [projectId],
  );
  useEffect(() => read(false), [read]);
  // „Neu aus Microsoft 365 laden“: offene Ansicht liest gleich neu
  useEffect(() => {
    let off: (() => void) | undefined;
    let live = true;
    void import("../../graph/boot").then((b) => {
      if (live) off = b.graphSync()?.onNotesReset?.(() => void read(true));
    });
    return () => {
      live = false;
      off?.();
    };
  }, [read]);
  // Pause sichtbar, solange sie dauert
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      const left = throttledFor(ONENOTE);
      setPaused(left > 0);
      clearTimeout(timer);
      if (left > 0) timer = setTimeout(update, left + 50);
    };
    update();
    const off = onThrottle((service) => (service === "onenote" || service === "") && update());
    return () => {
      off();
      clearTimeout(timer);
    };
  }, []);
  return { loading, paused, reload: () => void read(true) };
}
