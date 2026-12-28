// Projektwerte in einen Entwurf aus einer Projektvorlage neu einsetzen, ohne Handarbeit zu überschreiben.
// Wird erst beim Klick auf „Werte aus dem Projekt neu einsetzen“ geladen (nicht im Startpfad).
//
// Dreiwege-Vergleich: Basis = Vorlagenquelltext mit den zuletzt eingesetzten Werten, aktuell = Text des Nutzers,
// neu = Vorlagenquelltext mit den heutigen Werten. Die Basis wird zeichengenau gegen den aktuellen Text ausgerichtet
// (erst zeilen-, dann zeichenweise, Myers). Ein Platzhalterbereich, den der Nutzer nicht berührt hat (alle Zeichen
// unverändert und zusammenhängend, kein eingetipptes Zeichen direkt angeklebt), wird an seiner heutigen Stelle durch
// den neuen Wert ersetzt; alles andere bleibt, wie der Nutzer es geschrieben hat. Danach werden noch sichtbare f{…}
// aufgelöst.

import type { Address, MailMessage } from "./types";
import { fill, low, resolve, resolveRecipients, TOKEN, type ResolveContext } from "./templates";

/** Mehr Änderungen je Abschnitt richtet der Vergleich nicht aus (Speicher/Zeit); der Abschnitt gilt dann als berührt. */
const MAX_EDITS = 1000;

export interface Layout {
  text: string;
  /** Bereiche der Platzhalter im Text, [Anfang, Ende) */
  regions: [number, number][];
}

/** Anzahl der (nicht maskierten) Platzhalter eines Quelltexts */
export function tokenCount(source: string): number {
  let n = 0;
  for (const m of source.matchAll(TOKEN)) if (!m[1]) n += 1;
  return n;
}

/** Text, der aus Quelltext und eingesetzten Werten entsteht, mit den Bereichen der Werte */
export function layout(source: string, values: readonly string[]): Layout {
  let text = "";
  let last = 0;
  let i = 0;
  const regions: [number, number][] = [];
  for (const m of source.matchAll(TOKEN)) {
    text += source.slice(last, m.index);
    last = m.index! + m[0].length;
    if (m[1]) {
      text += m[0].slice(1);
      continue;
    }
    const value = values[i++] ?? m[0];
    regions.push([text.length, text.length + value.length]);
    text += value;
  }
  return { text: text + source.slice(last), regions };
}

export interface RefillResult {
  text: string;
  /** eingesetzte Werte je Platzhalter (Basis fürs nächste Neu-Einsetzen) */
  values: string[];
  /** Stellen, deren Wert sich geändert hätte, die der Nutzer aber von Hand bearbeitet hat */
  skipped: number;
}

/**
 * Setzt neue Werte in `current` ein. `previous` = zuletzt eingesetzte Werte (fehlt bei alten Entwürfen: dann werden
 * nur noch sichtbare f{…} aufgelöst). `resolveText` löst sichtbare f{…} auf (unbekannte bleiben stehen).
 */
export function refillText(source: string, current: string, previous: readonly string[] | undefined, next: readonly string[], resolveText: (text: string) => string): RefillResult {
  const values = [...next];
  const count = tokenCount(source);
  if (!previous || previous.length !== count || next.length !== count) return { text: resolveText(current), values, skipped: 0 };
  const base = layout(source, previous);
  if (base.text === current) return { text: layout(source, next).text, values, skipped: 0 };

  const map = align(base.text, current);
  const matched = new Uint8Array(current.length);
  for (const j of map) if (j >= 0) matched[j] = 1;
  const glued = (j: number) => j >= 0 && j < current.length && !matched[j] && /\S/.test(current[j]!);

  // Platzhalterbereiche, die unberührt im aktuellen Text stehen → [Anfang, Ende) im aktuellen Text
  const swaps: { from: number; to: number; value: string }[] = [];
  const inRegion = new Uint8Array(base.text.length);
  let skipped = 0;
  base.regions.forEach(([a, b], k) => {
    for (let i = a; i < b; i++) inRegion[i] = 1;
    let intact = b > a && map[a]! >= 0;
    for (let i = a + 1; intact && i < b; i++) intact = map[i] === map[i - 1]! + 1;
    if (intact && (glued(map[a]! - 1) || glued(map[b - 1]! + 1))) intact = false;
    if (intact) swaps.push({ from: map[a]!, to: map[b - 1]! + 1, value: next[k]! });
    else if (next[k] !== previous[k]) skipped += 1;
  });

  // Rest des aktuellen Texts behalten; dort sichtbare f{…} auflösen, außer sie stammen wörtlich aus der Vorlage
  // (maskiertes \f{…}). Zeichen aus der Vorlage: ausgerichtet auf ein Basiszeichen außerhalb der Platzhalterbereiche.
  const fromTemplate = new Uint8Array(current.length);
  for (let i = 0; i < map.length; i++) if (map[i]! >= 0 && !inRegion[i]) fromTemplate[map[i]!] = 1;
  const keep = (from: number, to: number) =>
    current.slice(from, to).replace(TOKEN, (whole: string, escape: string, _raw: string, at: number) => {
      if (escape) return whole;
      for (let x = from + at; x < from + at + whole.length; x++) if (!fromTemplate[x]) return resolveText(whole);
      return whole;
    });
  let text = "";
  let pos = 0;
  for (const s of swaps) {
    text += keep(pos, s.from) + s.value;
    pos = s.to;
  }
  return { text: text + keep(pos, current.length), values, skipped };
}

/**
 * Empfänger beim Neu-Einsetzen: von Hand hinzugefügte bleiben; aus Platzhaltern stammende werden aktualisiert
 * (neue kommen dazu, weggefallene gehen), von Hand entfernte kommen nicht wieder. Alte Entwürfe ohne Aufzeichnung
 * (`previous` fehlt) bekommen Empfänger nur, wenn sie noch keinen haben.
 */
export function mergeRecipients(current: Address[], previous: string[] | undefined, fresh: Address[]): Address[] {
  const has = (list: Address[], email: string) => list.some((a) => low(a.email) === low(email));
  if (!previous) return current.length ? current : fresh;
  const old = new Set(previous.map(low));
  const now = new Set(fresh.map((a) => low(a.email)));
  return [...current.filter((a) => !old.has(low(a.email)) || now.has(low(a.email))), ...fresh.filter((a) => !has(current, a.email) && !old.has(low(a.email)))];
}

type TemplateDraft = Pick<MailMessage, "to" | "subject" | "body"> & { templateSource?: MailMessage["templateSource"] };

/** Eingesetzter Wert im aktuellen Text: [Anfang, Ende) und welcher Platzhalter (Rohtext ohne f{}) */
export interface FilledMark {
  start: number;
  end: number;
  token: string;
}

/**
 * Wo im aktuellen Text noch unberührt die aus der Vorlage eingesetzten Werte stehen (Anzeige „aus f{…}“ im Entwurf).
 * Gleiche Regeln wie beim Neu-Einsetzen: von Hand geänderte Werte zählen nicht mehr als eingesetzt.
 */
export function filledMarks(source: string, values: readonly string[] | undefined, current: string): FilledMark[] {
  if (!values || !source.includes("f{")) return [];
  const tokens = [...source.matchAll(TOKEN)].filter((m) => !m[1]).map((m) => m[2]!.trim());
  if (tokens.length !== values.length) return [];
  const base = layout(source, values);
  // Lücken (Platzhalter ohne Wert) stehen roh im Text und werden eigens gezeigt
  const real = (k: number) => values[k] !== `f{${tokens[k]}}` && values[k] !== "";
  if (base.text === current) return base.regions.flatMap(([start, end], k) => (real(k) && end > start ? [{ start, end, token: tokens[k]! }] : []));
  const map = align(base.text, current);
  const matched = new Uint8Array(current.length);
  for (const j of map) if (j >= 0) matched[j] = 1;
  const glued = (j: number) => j >= 0 && j < current.length && !matched[j] && /\S/.test(current[j]!);
  const out: FilledMark[] = [];
  base.regions.forEach(([a, b], k) => {
    if (!real(k) || b <= a) return;
    let intact = map[a]! >= 0;
    for (let i = a + 1; intact && i < b; i++) intact = map[i] === map[i - 1]! + 1;
    if (intact && (glued(map[a]! - 1) || glued(map[b - 1]! + 1))) intact = false;
    if (intact) out.push({ start: map[a]!, end: map[b - 1]! + 1, token: tokens[k]! });
  });
  return out;
}

/** Ergebnis von „Werte aus dem Projekt neu einsetzen“ */
export interface Refilled {
  to: Address[];
  subject: string;
  body: string;
  templateSource: NonNullable<MailMessage["templateSource"]>;
  /** Platzhalter, die weiterhin keinen Wert haben (auch im An-Feld) */
  missing: string[];
  /** Stellen mit neuem Wert, die von Hand geändert wurden und deshalb stehen bleiben */
  skipped: number;
}

/**
 * Setzt die aktuellen Projektwerte in einen Entwurf aus einer Vorlage neu ein, ohne Handarbeit zu überschreiben
 * (Dreiwege-Vergleich, siehe oben). Unveränderter Entwurf = frisch gefüllte Vorlage.
 */
export function refillDraft(d: TemplateDraft, ctx: ResolveContext): Refilled {
  const src = d.templateSource!;
  const before = src.filled;
  const text = (x: string) => resolve(x, ctx).text;
  const subject = refillText(src.subject, d.subject, before?.subject, fill(src.subject, ctx).values, text);
  const body = refillText(src.body, d.body, before?.body, fill(src.body, ctx).values, text);
  const recipients = resolveRecipients(src.to, ctx);
  const tokens = [...resolve(`${subject.text}\n${body.text}`, ctx).problems, ...recipients.problems].map((p) => p.token);
  return {
    to: mergeRecipients(d.to, before?.to, recipients.to),
    subject: subject.text,
    body: body.text,
    templateSource: { ...src, filled: { subject: subject.values, body: body.values, to: recipients.to.map((a) => a.email) } },
    missing: Array.from(new Set(tokens)),
    skipped: subject.skipped + body.skipped,
  };
}

/**
 * Ausrichtung `a` → `b`: für jedes Zeichen von `a` seine Stelle in `b` (oder −1, wenn es fehlt). Erst zeilenweise
 * (lange Einfügungen kosten nichts), geänderte Zeilenblöcke dann zeichenweise.
 */
export function align(a: string, b: string): Int32Array {
  const map = new Int32Array(a.length).fill(-1);
  const la = lines(a);
  const lb = lines(b);
  const pairs = myers(la.text, lb.text, MAX_EDITS);
  if (!pairs) {
    charAlign(a, 0, a.length, b, 0, b.length, map);
    return map;
  }
  let pi = 0;
  let pj = 0;
  const flush = (i: number, j: number) => {
    // ungleicher Block: Zeilen pi..i in a gegen pj..j in b
    if (i > pi && j > pj) charAlign(a, la.start[pi]!, la.start[i]!, b, lb.start[pj]!, lb.start[j]!, map);
  };
  for (const [i, j] of pairs) {
    flush(i, j);
    const sa = la.start[i]!;
    const sb = lb.start[j]!;
    for (let x = 0; x < la.text[i]!.length; x++) map[sa + x] = sb + x;
    pi = i + 1;
    pj = j + 1;
  }
  flush(la.text.length, lb.text.length);
  return map;
}

/** Zeilen samt Zeilenumbruch und ihr Anfang; `start` hat ein Element mehr (Ende) */
function lines(s: string): { text: string[]; start: number[] } {
  const text: string[] = [];
  const start: number[] = [];
  let at = 0;
  while (at < s.length) {
    const nl = s.indexOf("\n", at);
    const end = nl < 0 ? s.length : nl + 1;
    start.push(at);
    text.push(s.slice(at, end));
    at = end;
  }
  start.push(s.length);
  return { text, start };
}

function charAlign(a: string, a0: number, a1: number, b: string, b0: number, b1: number, map: Int32Array) {
  let p = 0;
  while (a0 + p < a1 && b0 + p < b1 && a[a0 + p] === b[b0 + p]) (map[a0 + p] = b0 + p), (p += 1);
  let q = 0;
  while (a1 - q - 1 >= a0 + p && b1 - q - 1 >= b0 + p && a[a1 - q - 1] === b[b1 - q - 1]) (map[a1 - q - 1] = b1 - q - 1), (q += 1);
  const pairs = myers(a.slice(a0 + p, a1 - q), b.slice(b0 + p, b1 - q), MAX_EDITS);
  for (const [i, j] of pairs ?? []) map[a0 + p + i] = b0 + p + j;
}

/** Myers-Differenz: gleiche Paare [i, j] in aufsteigender Folge; null bei mehr als `maxEdits` Änderungen */
export function myers(a: ArrayLike<string>, b: ArrayLike<string>, maxEdits: number): [number, number][] | null {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, maxEdits);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  // je Runde d die Werte für k ∈ [−d−1, d+1] (kompakt: Index k + d + 1)
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? v[off + k + 1]! : v[off + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) (x += 1), (y += 1);
      v[off + k] = x;
      if (x >= n && y >= m) return backtrack(trace, n, m);
    }
  }
  return null;
}

function backtrack(trace: Int32Array[], n: number, m: number): [number, number][] {
  const pairs: [number, number][] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const t = trace[d]!;
    const at = (k: number) => t[k + d + 1]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      pairs.push([x, y]);
    }
    x = prevX;
    y = prevY;
  }
  return pairs.reverse();
}
