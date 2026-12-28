// Projektnummer nach Schema – optional (Rückmeldung 20.11.2026: andere haben gar keine Nummern). Vorschlag der nächsten
// freien Nummer; aus Ordnernamen wird nichts zerlegt (Bezeichnung = Ordnername, `domain/naming.ts`).
// Ebenen: Unternehmen (`setup.numberScheme`) → Vorlage (`template.numberScheme`, darf abweichen). ""/fehlt = keine Nummer.
// Platzhalter in beiden Sprachen: {JJ}/{YY} Jahr zweistellig, {JJJJ}/{YYYY} Jahr vierstellig, {N…} Zähler
// (Stellen = Anzahl N, mit Nullen aufgefüllt); alles andere ist fester Text (Präfix, Trennzeichen).

import type { ID, State } from "./types";
import { currentLang, t as tr } from "../i18n";

type Part = { kind: "text"; text: string } | { kind: "year2" } | { kind: "year4" } | { kind: "counter"; digits: number };

const TOKEN = /\{([^{}]*)\}/g;

function tokenKind(raw: string): Part | null {
  const k = raw.trim().toUpperCase();
  if (k === "JJ" || k === "YY") return { kind: "year2" };
  if (k === "JJJJ" || k === "YYYY") return { kind: "year4" };
  if (/^N+$/.test(k)) return { kind: "counter", digits: k.length };
  return null;
}

/** Schema in Teile zerlegen; null bei unbekanntem Platzhalter */
function partsOf(scheme: string): Part[] | null {
  const out: Part[] = [];
  let last = 0;
  for (const m of scheme.matchAll(TOKEN)) {
    if (m.index! > last) out.push({ kind: "text", text: scheme.slice(last, m.index) });
    const part = tokenKind(m[1]!);
    if (!part) return null;
    out.push(part);
    last = m.index! + m[0].length;
  }
  if (last < scheme.length) out.push({ kind: "text", text: scheme.slice(last) });
  return out;
}

/** Beispiel-Schema zum Einschalten („Projektnummern verwenden?“): Jahr zweistellig, Bindestrich, dreistelliger Zähler */
export const defaultNumberScheme = () => (currentLang() === "en" ? "{YY}-{NNN}" : "{JJ}-{NNN}");

/** Platzhalter zum Einfügen (Anzeige in Nutzersprache) */
export const numberTokens = (): { token: string; label: string }[] => {
  const en = currentLang() === "en";
  return [
    { token: en ? "{YY}" : "{JJ}", label: tr("numbering.year2") },
    { token: en ? "{YYYY}" : "{JJJJ}", label: tr("numbering.year4") },
    { token: "{NNN}", label: tr("numbering.counter") },
  ];
};

/** Schema einer Vorlage bzw. des Unternehmens; "" = keine Nummer (Vorgabe, solange niemand Nummern einschaltet) */
export function numberSchemeOf(s: State, templateId?: ID | null): string {
  const t = s.templates.find((x) => x.id === templateId);
  return t?.numberScheme ?? s.setup?.numberScheme ?? "";
}

/** Fehler im Schema (unbekannte Platzhalter, mehrere Zähler) – leer = in Ordnung */
export function schemeProblems(scheme: string): string[] {
  if (!scheme.trim()) return [];
  const parts = partsOf(scheme);
  if (!parts) {
    const bad = [...scheme.matchAll(TOKEN)].find((m) => !tokenKind(m[1]!));
    return [tr("setup.unknownPlaceholder", { name: bad?.[0] ?? scheme })];
  }
  if (parts.filter((p) => p.kind === "counter").length > 1) return [tr("numbering.oneCounter")];
  return [];
}

/** Nummer für Jahr und Zähler nach Schema */
export function formatNumber(scheme: string, year: number, counter: number): string {
  const parts = partsOf(scheme);
  if (!parts || !scheme.trim()) return "";
  return parts
    .map((p) => (p.kind === "text" ? p.text : p.kind === "year2" ? String(year % 100).padStart(2, "0") : p.kind === "year4" ? String(year) : String(counter).padStart(p.digits, "0")))
    .join("");
}

const escape = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Regex-Quelltext eines Schemas mit Gruppen y2/y4/n; Trennzeichen - _ . sind untereinander austauschbar */
function sourceOf(parts: Part[]): string {
  return parts
    .map((p) => {
      if (p.kind === "year2") return "(?<y2>\\d{2})";
      if (p.kind === "year4") return "(?<y4>\\d{4})";
      if (p.kind === "counter") return `(?<n>\\d{${Math.max(1, p.digits)},})`;
      return [...p.text].map((c) => (/[-_.]/.test(c) ? "[-_.]" : /\s/.test(c) ? "\\s+" : escape(c))).join("");
    })
    .join("");
}

export interface ParsedNumber {
  /** normalisiert nach Schema (Trennzeichen, Stellen) */
  number: string;
  year?: number;
  counter?: number;
}

function parsedOf(scheme: string, m: RegExpMatchArray): ParsedNumber {
  const g = m.groups ?? {};
  const year = g.y4 ? Number(g.y4) : g.y2 ? 2000 + Number(g.y2) : undefined;
  const counter = g.n ? Number(g.n) : undefined;
  return { number: formatNumber(scheme, year ?? new Date().getFullYear(), counter ?? 0), year, counter };
}

/** Passt `text` genau auf das Schema? */
export function parseNumber(scheme: string, text: string): ParsedNumber | null {
  const parts = scheme.trim() ? partsOf(scheme) : null;
  if (!parts) return null;
  const m = text.trim().match(new RegExp(`^${sourceOf(parts)}$`, "i"));
  return m ? parsedOf(scheme, m) : null;
}

/**
 * Steht am Anfang einer Bezeichnung eine Nummer nach Schema (z. B. Ordner im Explorer mit Nummer vorn angelegt)? Nur für den Vorschlag der
 * nächsten freien Nummer (damit er keine vergebene trifft) – die Bezeichnung selbst bleibt unzerlegt.
 */
function leadingNumber(scheme: string, text: string): ParsedNumber | null {
  const parts = scheme.trim() ? partsOf(scheme) : null;
  if (!parts) return null;
  const m = text.trim().match(new RegExp(`^${sourceOf(parts)}(?=$|[\\s_–-])`, "i"));
  return m ? parsedOf(scheme, m) : null;
}

/**
 * Nächste freie Nummer: höchster Zähler unter den Projektnummern und den Bezeichnungen/Ordnernamen, die mit einer
 * Nummer nach Schema beginnen (mit Jahr im Schema: nur dieses Jahr) + 1. Schema ohne Zähler: die Nummer selbst;
 * keine Nummer: "".
 */
export function nextNumber(s: State, scheme: string, now = new Date()): string {
  const parts = scheme.trim() ? partsOf(scheme) : null;
  if (!parts) return "";
  const year = now.getFullYear();
  const yearly = parts.some((p) => p.kind === "year2" || p.kind === "year4");
  const used: number[] = [];
  const take = (x: ParsedNumber | null) => x?.counter !== undefined && (!yearly || x.year === year) && used.push(x.counter);
  for (const p of s.projects) {
    take(parseNumber(scheme, p.number));
    take(leadingNumber(scheme, p.name));
  }
  for (const c of s.folderCandidates ?? []) if (!c.ignored) take(leadingNumber(scheme, c.name));
  return formatNumber(scheme, year, (used.length ? Math.max(...used) : 0) + 1);
}

/**
 * Kennt der Vorschlag alle vergebenen Nummern? Im echten Betrieb erst, wenn die Hauptablage einmal gelesen wurde
 * (graph/map.ts merkt sich das als `graph.docs.storageRead`) – vorher fehlen Ordner und Projekte anderer, die nächste
 * „freie“ Nummer kann schon vergeben sein (Audit Projekte P2). Demo/lokal: Listen liegen vor.
 */
export const numbersKnown = (s: State) => !s.graph || !!s.graph.docs?.storageRead;

/** Vorschlag für ein neues Projekt (Schema der Vorlage bzw. des Unternehmens) */
export function suggestNumber(s: State, templateId?: ID | null, now = new Date()): string {
  return nextNumber(s, numberSchemeOf(s, templateId), now);
}

/**
 * „Nummer vergeben“: Projekt ohne Nummer bekommt die nächste freie nach dem Schema seiner Vorlage bzw. des
 * Unternehmens. Ordner, Outlook-Ordner usw. bleiben, wie sie heißen (angleichen nur auf Wunsch). Liefert die Nummer
 * oder "" (Schema ohne Nummer, Projekt hat schon eine).
 */
export function assignNumber(s: State, projectId: ID, now = new Date()): string {
  const p = s.projects.find((x) => x.id === projectId);
  if (!p || p.number.trim()) return "";
  const number = suggestNumber(s, p.templateId, now);
  if (number) p.number = number;
  return number;
}

/** Kann ein Projekt eine Nummer bekommen? (keine Nummer, Schema mit Nummer) */
export function canAssignNumber(s: State, projectId: ID): boolean {
  const p = s.projects.find((x) => x.id === projectId);
  return !!p && !p.number.trim() && !!numberSchemeOf(s, p.templateId).trim();
}
