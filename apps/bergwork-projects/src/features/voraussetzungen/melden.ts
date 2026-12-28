// Voraussetzungen (domain/voraussetzungen.ts) als gemeinsame Hinweise (platform/hinweise.ts): was gerade klemmt, steht
// in der Aktivitätsanzeige, und verschwindet von selbst, sobald es erfüllt ist (`behoben`). Gemeldet wird nur, was neu
// ist oder sich geändert hat – sonst zählte jeder Zustandswechsel den Hinweis hoch.

import type { State } from "../../domain/types";
import { activePrereqs } from "../../domain/voraussetzungen";
import { behoben, melde } from "../../platform/hinweise";
import { getState, subscribe } from "../../store/store";
import { prereqHinweis } from "./texte";
import { graphSync } from "../../graph/boot";

const shown = new Map<string, string>();

/** Hinweise an den Zustand angleichen (neu, geändert, erledigt) */
export function meldePrereqs(s: State, now = Date.now()): void {
  const next = new Map(
    activePrereqs(s, now).map((p0) => {
      const write = !!graphSync()?.status().capabilities?.teamMembersWrite;
      const p = p0.kind === "memberMissing" || p0.kind === "stewardNotOwner" ? { ...p0, write } : p0;
      const h = prereqHinweis(p);
      return [h.key, { h, sig: JSON.stringify([h.was, h.warum ?? "", h.wer, h.schwere, p.requested ?? "", p.count ?? 0, (h.aktionen ?? []).map((a) => a.label)]) }] as const;
    }),
  );
  for (const key of [...shown.keys()])
    if (!next.has(key)) {
      shown.delete(key);
      behoben(key);
    }
  for (const [key, { h, sig }] of next) {
    if (shown.get(key) === sig) continue;
    // geändert (z. B. „angefragt“): neu statt hochgezählt
    if (shown.has(key)) behoben(key);
    shown.set(key, sig);
    melde(h);
  }
}

let watching = false;

/** Ab jetzt mitlaufen (einmal, nach dem Start des Abgleichs; graph/boot.ts) */
export function watchPrereqs(): void {
  if (watching) return;
  watching = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: State | null = null;
  const run = () => {
    timer = undefined;
    const s = getState();
    if (s === last) return;
    last = s;
    meldePrereqs(s);
  };
  subscribe(() => void (timer ??= setTimeout(run, 400)));
  run();
}
