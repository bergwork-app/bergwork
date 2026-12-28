// Große Listen in Immer-Entwürfen (`mutate`): Wer über `d.mails` läuft (filter/find), lässt Immer für jeden Eintrag
// einen Proxy anlegen – bei 30 000 Mails über 100 ms für eine einzige Zuordnung. Diese Helfer prüfen an den Rohwerten
// des Entwurfs und holen nur die Treffer als bearbeitbare Entwurfseinträge. Außerhalb von Entwürfen: wie filter/find.

import { isDraft } from "immer";

/** Immers interner Zustand eines Entwurfs (stabil seit Immer 9: `Symbol.for("immer-state")`, `copy_`/`base_`) */
const IMMER_STATE = Symbol.for("immer-state");

/**
 * Aktuelle Einträge einer Liste ohne neue Proxys: schon angefasste als Entwurf, die übrigen unverändert. Nur lesen!
 * Kennt diese Immer-Version den Aufbau nicht, die Liste selbst (langsamer, aber richtig).
 */
export function rawItems<T>(list: readonly T[]): readonly T[] {
  if (!isDraft(list)) return list;
  const st = (list as unknown as Record<symbol, { copy_?: unknown; base_?: unknown } | undefined>)[IMMER_STATE];
  const raw = st?.copy_ ?? st?.base_;
  return Array.isArray(raw) && raw.length === list.length ? (raw as T[]) : list;
}

/** Wie `list.filter(keep)`, Treffer aber als bearbeitbare Einträge des Entwurfs */
export function where<T>(list: T[], keep: (x: T) => unknown): T[] {
  const raw = rawItems(list);
  if (raw === list) return list.filter(keep);
  const out: T[] = [];
  raw.forEach((x, i) => {
    if (keep(x)) out.push(list[i]!);
  });
  return out;
}

/** Wie `list.find(pred)`, Treffer als bearbeitbarer Eintrag des Entwurfs */
export function findIn<T>(list: T[], pred: (x: T) => unknown): T | undefined {
  const raw = rawItems(list);
  if (raw === list) return list.find(pred);
  const i = raw.findIndex(pred);
  return i < 0 ? undefined : list[i];
}
