// Inhaltssuche neben der Namenssuche (Rückmeldung 20.11.2026: Dateinamen immer zuerst durchsuchen und sofort zeigen;
// die Inhaltssuche läuft daneben und darf das nicht aufhalten): startet nach kurzer Tipp-Pause, unabhängig davon, ob der Abschnitt gezeigt wird (der Zähler am
// Umschalter wächst schon vorher). Die Suche selbst lädt erst beim ersten Tippen nach (engine.ts).

import { useEffect, useState } from "react";
import { getState } from "../../../store/store";
import { fileIndex } from "../../../platform/fileindex";
import type { ContentResult, ContentScope } from "./engine";

/** Tipp-Pause, nach der die Inhalte gesucht werden (Namen kommen bei jedem Tastendruck sofort) */
export const CONTENT_DELAY = 150;

export function useContentSearch(query: string, scope: ContentScope | null): ContentResult | null {
  const q = query.trim();
  const active = !!scope && q.length >= 2;
  const key = active ? `${q}|${scope.rootIds.join(",")}|${scope.under ? `${scope.under.rootId}:${scope.under.rel}` : ""}` : "";
  const [state, setState] = useState<{ key: string; value: ContentResult } | null>(null);
  const [tick, setTick] = useState(0);
  // Index hat Neues gelesen: offene Suche nachziehen (gebündelt)
  useEffect(() => {
    const api = fileIndex();
    if (!active || !api?.onFulltext) return;
    let off: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    void api
      .onFulltext(() => {
        clearTimeout(timer);
        timer = setTimeout(() => setTick((t) => t + 1), 1500);
      })
      .then((u) => (live ? (off = u) : u()));
    return () => {
      live = false;
      off?.();
      clearTimeout(timer);
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!active) {
      setState(null);
      return;
    }
    let stale = false;
    const timer = setTimeout(() => {
      void import("./engine").then(({ searchContents }) =>
        // still: Inhaltssuche nicht verfügbar: es bleiben die Namenstreffer
        searchContents(getState(), q, scope, (value) => !stale && setState({ key, value }), () => stale).catch(() => undefined),
      );
    }, CONTENT_DELAY);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [key, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!active) return null;
  if (state?.key === key) return state.value;
  // bis die neuen Treffer da sind, die letzten zeigen (kein Springen beim Tippen), als „sucht noch“
  return state ? { ...state.value, loading: true } : { hits: [], total: 0, capped: false, loading: true, m365: "pending" };
}
