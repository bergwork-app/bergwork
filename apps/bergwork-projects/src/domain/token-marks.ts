// f{} im Entwurf: eingesetzte Werte stehen als normaler Text im Entwurf (so geht er auch nach Outlook), Bergwork merkt
// sich je Feld, welche Stellen aus welchem Platzhalter stammen („Marken“). Beim Tippen wandern die Marken mit; wer
// einen Wert von Hand ändert, macht daraus normalen Text. Vollständig getippte Platzhalter werden sofort aufgelöst,
// Platzhalter ohne Wert bleiben als sichtbare Lücke stehen (siehe templates.ts `tokenGaps`).

import { TOKEN, describeToken, type ResolveContext } from "./templates";

export interface TokenMark {
  start: number;
  end: number;
  /** Platzhalter (Rohtext ohne f{}, kanonisch oder in Nutzersprache) */
  token: string;
}

/** Marken nach einer Textänderung nachführen: davor bleibt, danach verschiebt sich, berührte Marken entfallen */
export function shiftMarks(marks: readonly TokenMark[], before: string, after: string): TokenMark[] {
  if (before === after || !marks.length) return [...marks];
  let p = 0;
  const max = Math.min(before.length, after.length);
  while (p < max && before[p] === after[p]) p += 1;
  let q = 0;
  while (q < max - p && before[before.length - 1 - q] === after[after.length - 1 - q]) q += 1;
  const editEnd = before.length - q;
  const delta = after.length - before.length;
  const out: TokenMark[] = [];
  for (const m of marks) {
    if (m.end <= p) out.push(m);
    else if (m.start >= editEnd) out.push({ ...m, start: m.start + delta, end: m.end + delta });
    // sonst: im geänderten Bereich → jetzt normaler Text
  }
  return out;
}

/** Wert an einer Stelle einsetzen (Einfügen aus dem Menü/der Vervollständigung) und als Marke merken */
export function insertValue(text: string, marks: readonly TokenMark[], at: number, to: number, value: string, token: string): { text: string; marks: TokenMark[] } {
  const next = text.slice(0, at) + value + text.slice(to);
  const moved = shiftMarks(marks, text, next).filter((m) => m.end <= at || m.start >= at + value.length);
  return { text: next, marks: [...moved, { start: at, end: at + value.length, token }].sort((a, b) => a.start - b.start) };
}

/**
 * Vollständig getippte Platzhalter mit Wert gleich auflösen (Rückmeldung 20.11.: im Entwurf schon das Richtige sehen);
 * ohne Wert oder unbekannt bleiben sie als Lücke stehen. `\f{…}` bleibt wörtlich.
 */
export function resolveTyped(text: string, marks: readonly TokenMark[], ctx: ResolveContext): { text: string; marks: TokenMark[] } {
  if (!text.includes("f{")) return { text, marks: [...marks] };
  let out = text;
  let list = [...marks];
  const hits = [...text.matchAll(TOKEN)].filter((m) => !m[1]).reverse();
  for (const m of hits) {
    const info = describeToken(m[2]!, ctx);
    if (info.status !== "ok") continue;
    const r = insertValue(out, list, m.index!, m.index! + m[0].length, info.value, m[2]!.trim());
    out = r.text;
    list = r.marks;
  }
  return { text: out, marks: list };
}

/** Marken, deren Text noch zum gemerkten Wert passt (nach Laden/Abgleich); sonst entfallen sie */
export function validMarks(text: string, marks: readonly TokenMark[]): TokenMark[] {
  return marks.filter((m) => m.start >= 0 && m.end <= text.length && m.end > m.start);
}

/** Marke bzw. Lücke an einer Cursorstelle */
export function markAt<T extends { start: number; end: number }>(list: readonly T[], caret: number): T | undefined {
  return list.find((m) => caret >= m.start && caret <= m.end);
}
