// Offene Rückfragen der Schnittstelle an den Nutzer: Bestätigung einer Änderung, Freigabe eines neuen Clients.
// Eine Warteschlange – es erscheint immer nur ein Dialog, weitere warten dahinter.

import { useSyncExternalStore } from "react";
import type { PairRequest } from "../../platform/api";
import type { ConfirmRequest } from "./ops";

/** Nach dieser Zeit gilt eine Bestätigung als abgelehnt (der Server wartet etwas länger) */
const CONFIRM_TIMEOUT = 150_000;

export type Prompt =
  | { kind: "confirm"; key: string; request: ConfirmRequest; resolve: (ok: boolean) => void }
  | { kind: "pair"; key: string; request: PairRequest }
  | { kind: "agent"; key: string; title: string; items: string[]; answer: Promise<boolean>; resolve: (ok: boolean) => void };

let queue: Prompt[] = [];
const listeners = new Set<() => void>();
const set = (next: Prompt[]) => {
  queue = next;
  for (const l of listeners) l();
};

export function usePrompts(): Prompt[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => queue,
  );
}

let seq = 0;

export function askConfirm(request: ConfirmRequest): Promise<boolean> {
  return new Promise((resolve) => {
    seq += 1;
    const key = `c${seq}`;
    const timer = setTimeout(() => finish(false), CONFIRM_TIMEOUT);
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      set(queue.filter((p) => p.key !== key));
      resolve(ok);
    };
    set([...queue, { kind: "confirm", key, request, resolve: finish }]);
  });
}

/** So lange wartet „Codex möchte berg:work Projects nutzen“; danach abgelehnt (wie verfallene Anfragen, api/requests.rs) */
export const AGENT_TIMEOUT = 600_000;

/**
 * Ein Agent möchte sich selbst verbinden (`--mcp-install`, agent-requests.ts). Dieselbe Warteschlange wie die anderen
 * Rückfragen, nicht `confirmAction`: das ersetzt eine offene Rückfrage und meldet der alten nichts – die Antwort käme
 * dann nie (Rückmeldung 21.12.). Fragt derselbe Agent noch einmal, gilt die offene Frage für beide.
 */
export function askAgent(title: string, items: string[]): Promise<boolean> {
  const open = queue.find((p) => p.kind === "agent" && p.title === title);
  if (open?.kind === "agent") return open.answer;
  seq += 1;
  const key = `a${seq}`;
  let finish: (ok: boolean) => void = () => undefined;
  const answer = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => finish(false), AGENT_TIMEOUT);
    finish = (ok) => {
      clearTimeout(timer);
      set(queue.filter((p) => p.key !== key));
      resolve(ok);
    };
  });
  set([...queue, { kind: "agent", key, title, items, answer, resolve: finish }]);
  return answer;
}

export const showPairing = (request: PairRequest) => set([...queue, { kind: "pair", key: `p${request.id}`, request }]);
export const closePairing = (id: number) => set(queue.filter((p) => p.key !== `p${id}`));
export const dropPrompt = (key: string) => set(queue.filter((p) => p.key !== key));
