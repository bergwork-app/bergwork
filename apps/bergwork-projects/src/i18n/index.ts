// Übersetzung Deutsch/Englisch: eigene kleine Lösung (kein Laufzeit-Paket, ~1 kB). Deutsch ist die Quelle der Schlüssel
// (de.ts, auch Rückfall für fehlende Einträge). Beide Kataloge sind eigene Chunks: `initLocale()` lädt beim Start die
// nötigen (parallel zum übrigen Start, nicht im Start-Chunk). Ohne Deutsch oder Englisch in den Systemsprachen: Englisch.
// Die Web-Vorschau nimmt `?lang=de|en` als Wahl für diese Sitzung (Webseite: Demo in der Sprache der Seite).
// Texte der Beispieldaten (domain/seed-texts.ts) lädt `loadSeedTexts` je Beispielmandant und Sprache nach.
// Schlüssel und Platzhalter sind typisiert: t("files.newFolder"), t("mail.unread", { count }) – Tippfehler = TS-Fehler.
// Formatierung (Datum, Zeit, Zahl, Währung, relativ) über Intl mit der aktuellen Sprache (format.ts).

import { useSyncExternalStore } from "react";
import { accountPrefs } from "../domain/account-prefs";
import type { de, Messages } from "./de";
import type { onboardingDe } from "./onboarding";
import type { einrichtungDe } from "./einrichtung";
import type { anmeldungDe } from "./anmeldung";
import type { automationsDe } from "./automations";
import type { automationReadmesDe } from "./automation-readmes";
import type { downloadsDe } from "./downloads";
import type { laufwerkeDe } from "./laufwerke";
import type { apiDe } from "./api";
import type { einstellungenDe } from "./einstellungen";
import type { apiOpsDe } from "./api-ops";
import type { sucheDe } from "./suche";
import type { mobilDe } from "./mobil";
import type { mobil3De } from "./mobil3";
import type { ansichtenDe } from "./ansichten";
import type { vorschauDe } from "./vorschau";
import type { aboutDe } from "./about";
import type { m365De } from "./m365";
import type { ablagenDe } from "./ablagen";
import type { ueberblickDe } from "./ueberblick";
import type { projektwahlDe } from "./projektwahl";
import type { auswahlDe } from "./auswahl";
import type { planungDe } from "./planung";
import type { aufgabenTeamDe } from "./aufgaben-team";
import type { aufgabeAnlegenDe } from "./aufgabe-anlegen";
import type { voraussetzungenDe } from "./voraussetzungen";
import type { aussenDe } from "./aussen";
import type { mailortDe } from "./mailort";
import type { verlaufDe } from "./verlauf";
import type { aufgabenAnhaengeDe } from "./aufgaben-anhaenge";
import type { aufgabenBilderDe } from "./aufgaben-bilder";
import type { projektLoeschenDe } from "./projekt-loeschen";
import type { hinweiseDe } from "./hinweise";
import type { linksDe } from "./links";
import type { adressenDe } from "./adressen";
import type { benachrichtigenDe } from "./benachrichtigen";
import type { zahlkarteDe } from "./zahlkarte";
import type { ordnerPruefungDe } from "./ordner-pruefung";
import type { aktivitaetenDe } from "./aktivitaeten";
import type { vorlageOrdnerDe } from "./vorlage-ordner";
import type { mailBildDe } from "./mail-bild";

export type Lang = "de" | "en";
export type LangPref = Lang | "system";
// Schlüssel: Hauptkatalog + nachgeladene Teilkataloge (nur Typen; die Texte kommen über `addCatalog`)
type De = typeof de & typeof onboardingDe & typeof einrichtungDe & typeof anmeldungDe & typeof automationsDe & typeof automationReadmesDe & typeof downloadsDe & typeof laufwerkeDe & typeof apiDe & typeof einstellungenDe & typeof apiOpsDe & typeof sucheDe & typeof mobilDe & typeof mobil3De & typeof vorschauDe & typeof ansichtenDe & typeof aboutDe & typeof m365De & typeof ablagenDe & typeof ueberblickDe & typeof projektwahlDe & typeof auswahlDe & typeof planungDe & typeof aufgabenTeamDe & typeof voraussetzungenDe & typeof hinweiseDe & typeof aufgabenAnhaengeDe & typeof aufgabenBilderDe & typeof projektLoeschenDe & typeof aussenDe & typeof aufgabeAnlegenDe & typeof mailortDe & typeof linksDe & typeof adressenDe & typeof benachrichtigenDe & typeof aktivitaetenDe & typeof vorlageOrdnerDe & typeof verlaufDe & typeof mailBildDe & typeof zahlkarteDe & typeof ordnerPruefungDe;
export type MessageKey = keyof De;

type Plural = { readonly one: string; readonly other: string; readonly zero?: string };
// Nur {name} aus Wortzeichen ist ein Platzhalter (CSS-Blöcke wie {font:13px} in HTML-Vorlagen nicht).
type NotName = " " | ":" | ";" | "." | "-" | "{" | '"' | "/" | "," | "(" | "#" | "%";
type Hole<P extends string> = P extends `${string}${NotName}${string}` ? never : P extends "" ? never : P;
type Holes<S extends string> = S extends `${string}{${infer P}}${infer Rest}` ? Hole<P> | Holes<Rest> : never;
type Value = string | number | boolean | null | undefined;
type ParamsOf<M> = M extends string ? { [K in Holes<M>]: Value } : M extends Plural ? { count: number } & { [K in Holes<M["one"] | M["other"]>]: Value } : never;
type Args<K extends MessageKey> = [Holes<Extract<De[K], string>>] extends [never]
  ? De[K] extends Plural
    ? [params: ParamsOf<De[K]>]
    : [params?: Record<string, never>]
  : [params: ParamsOf<De[K]>];

const listeners = new Set<() => void>();
/** Leer bis `initLocale()` – dann zeigt t() den Schlüssel */
let messages = {} as Messages;
let german: Messages | null = null;
let lang: Lang = "de";
let pref: LangPref = urlLang() ?? readPref();
let systemTags: readonly string[] = browserTags();
let tag = "de-DE";
let rules = new Intl.PluralRules(tag);
let loadEnglish: Promise<Messages> | null = null;
let loadGerman: Promise<Messages> | null = null;
let english: Messages | null = null;

/** Gewählte Sprache: folgt dem Microsoft-Konto (domain/account-prefs.ts, „Nur auf diesem Gerät“ wählbar) */
function readPref(): LangPref {
  const v = accountPrefs().get("lang");
  return v === "de" || v === "en" ? v : "system";
}

/** `?lang=de|en` der Web-Vorschau (nicht gemerkt) */
function urlLang(): Lang | null {
  try {
    const v = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("lang");
    return v === "de" || v === "en" ? v : null;
  } catch {
    return null;
  }
}

function browserTags(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  return navigator.languages?.length ? navigator.languages : navigator.language ? [navigator.language] : [];
}

/** Erste unterstützte Sprache aus einer Liste von BCP-47-Kennungen (System, Browser, später Microsoft-Konto). */
export function pickLang(tags: readonly string[]): Lang {
  for (const t of tags) {
    const base = t.toLowerCase().split(/[-_]/)[0];
    if (base === "de" || base === "en") return base;
  }
  return "en";
}

/** Regionale Kennung für Intl: passt die Systemregion zur Sprache, wird sie übernommen (en-GB, de-AT …). */
function formatTag(l: Lang): string {
  const own = systemTags.find((t) => t.toLowerCase().replace("_", "-").startsWith(`${l}-`));
  return own ? own.replace("_", "-") : l === "de" ? "de-DE" : "en-US";
}

function resolve(): Lang {
  return pref === "system" ? pickLang(systemTags) : pref;
}

async function apply(next: Lang) {
  const [deMessages, enMessages] = await Promise.all([(loadGerman ??= import("./de").then((m) => m.de)), next === "en" ? (loadEnglish ??= import("./en").then((m) => m.en)) : null]);
  german = deMessages;
  if (enMessages) english = enMessages;
  messages = enMessages ?? deMessages;
  lang = next;
  tag = formatTag(next);
  rules = new Intl.PluralRules(tag);
  if (typeof document !== "undefined") {
    document.documentElement.lang = next;
    // 12-Stunden-Uhr (en-US) braucht breitere Zeitfelder
    document.documentElement.dataset.clock = new Intl.DateTimeFormat(tag, { hour: "numeric" }).resolvedOptions().hour12 ? "12" : "24";
  }
  // Beispieldaten in der neuen Sprache bereithalten („Beispieldaten zurücksetzen“ nach dem Umschalten)
  for (const flavor of seedFlavors) void loadSeedTexts(flavor, next).catch(() => {});
  for (const l of listeners) l();
}

/** Sprache, die nach `initLocale()` voraussichtlich gilt (zum Vorladen) */
export function expectedLang(): Lang {
  return resolve();
}

// ---------------------------------------------------------------- Texte der Beispieldaten (domain/seed-texts.ts)

/** Beispielmandanten mit gemeinsamem Aufbau (domain/seed.ts): Standard und allgemeines Büro der Webseite */
export type SeedFlavor = "standard" | "allgemein";
/** Deutscher Quelltext → angezeigter Text */
export type SeedCatalog = Readonly<Record<string, string>>;

const seedLoaders: Partial<Record<`${SeedFlavor}.${Lang}`, () => Promise<{ default: string }>>> = {
  "standard.en": () => import("../domain/seed-texts/standard.en.json?raw"),
  "allgemein.de": () => import("../domain/seed-texts/allgemein.de.json?raw"),
  "allgemein.en": () => import("../domain/seed-texts/allgemein.en.json?raw"),
};
const seedTexts = new Map<string, SeedCatalog>();
const seedPending = new Map<string, Promise<void>>();
const seedFlavors = new Set<SeedFlavor>();

/** Katalog der Beispieldaten laden (einmal); der deutsche Standard braucht keinen */
export function loadSeedTexts(flavor: SeedFlavor, l: Lang): Promise<void> {
  seedFlavors.add(flavor);
  const k = `${flavor}.${l}` as const;
  const load = seedLoaders[k];
  if (!load || seedTexts.has(k)) return Promise.resolve();
  let p = seedPending.get(k);
  if (!p) {
    p = load().then((m) => void seedTexts.set(k, JSON.parse(m.default) as SeedCatalog));
    seedPending.set(k, p);
    p.catch(() => seedPending.delete(k));
  }
  return p;
}

/** Katalog: null = keiner nötig (Standard deutsch), undefined = noch nicht geladen */
export function seedCatalog(flavor: SeedFlavor, l: Lang): SeedCatalog | null | undefined {
  const k = `${flavor}.${l}` as const;
  return seedLoaders[k] ? seedTexts.get(k) : null;
}

/** Kataloge schon laden, während die Plattform startet (Sprache nach Browser bzw. gemerkter Wahl geschätzt) */
export function preloadLocale() {
  loadGerman ??= import("./de").then((m) => m.de);
  if (resolve() === "en") loadEnglish ??= import("./en").then((m) => m.en);
}

/** Beim Start: Systemsprache (Desktop: OS über Tauri, Web: navigator.languages) übernehmen und Sprache laden. */
export async function initLocale(osTags?: readonly string[]) {
  if (osTags?.length) systemTags = [...osTags, ...browserTags()];
  await apply(resolve());
}

/** Sprache, die „Systemsprache“ gerade ergibt */
export function systemLang(): Lang {
  return pickLang(systemTags);
}

/** Name einer Sprache in ihr selbst (wie in jeder Sprachauswahl üblich) */
export const LANG_NAMES: Record<Lang, string> = { de: "Deutsch", en: "English" };

export function langPref(): LangPref {
  return pref;
}

/** Sofort wirksam, ohne Neuladen; folgt dem Konto (andere Geräte übernehmen sie beim Abgleich). */
export async function setLangPref(next: LangPref) {
  pref = next;
  if (next === "system") accountPrefs().remove("lang");
  else accountPrefs().set("lang", next);
  await apply(resolve());
}

// Auf einem anderen Gerät umgestellt: übernehmen, sobald der Abgleich sie bringt (Vorschau mit ?lang= ausgenommen)
accountPrefs().subscribe(() => {
  if (urlLang() || readPref() === pref || !Object.keys(messages).length) return;
  pref = readPref();
  void apply(resolve());
});

export function currentLang(): Lang {
  return lang;
}

/** BCP-47-Kennung für Intl (de-DE, en-US, en-GB …). */
export function localeTag(): string {
  return tag;
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** Aktuelle Sprache; Komponenten mit memo() rufen das auf, damit sie beim Umschalten neu zeichnen. */
export function useLang(): Lang {
  return useSyncExternalStore(subscribe, currentLang, currentLang);
}

export function onLangChange(fn: () => void): () => void {
  return subscribe(fn);
}

function fill(text: string, params: Record<string, unknown> | undefined): string {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (all, name: string) => (name in params ? String(params[name]) : all));
}

// Nachgeladene Teilkataloge (z. B. Onboarding, i18n/onboarding.ts): nicht im Startpfad, melden sich beim Laden an
type Entry = string | Plural;
const extraDe: Record<string, Entry> = {};
const extraEn: Record<string, Entry> = {};
/** Englischer Teilkatalog: dieselben Schlüssel wie der deutsche */
export type Catalog<T> = { readonly [K in keyof T]: T[K] extends string ? string : Plural };

export function addCatalog(deTexts: Record<string, Entry>, enTexts: Record<string, Entry>) {
  Object.assign(extraDe, deTexts);
  Object.assign(extraEn, enTexts);
  for (const l of listeners) l();
}

function lookup(key: MessageKey): string | Plural {
  const main = messages as unknown as Record<string, Entry>;
  return (main[key] ?? (lang === "en" ? extraEn[key] : undefined) ?? (german as unknown as Record<string, Entry> | null)?.[key] ?? extraDe[key] ?? key) as string | Plural;
}

let textIndex: { of: unknown; size: number; exact: Map<string, string>; holes: { rx: RegExp; key: string; fixed: number }[] } | null = null;

/**
 * Schlüssel zu einem übersetzten Text (Protokoll: statt eines Satzes mit Projekt-, Ordner- oder Personennamen nur sein
 * Schlüssel, platform/teamlog.ts). Platzhalter passen auf alles; undefined = kein bekannter Text.
 */
export function keyOfText(text: string): string | undefined {
  const main = messages as unknown as Record<string, Entry>;
  const extra = lang === "en" ? extraEn : extraDe;
  const size = Object.keys(extra).length;
  if (!textIndex || textIndex.of !== main || textIndex.size !== size) {
    const exact = new Map<string, string>();
    const holes: { rx: RegExp; key: string; fixed: number }[] = [];
    for (const [key, entry] of [...Object.entries(extra), ...Object.entries(main)]) {
      for (const form of typeof entry === "string" ? [entry] : [entry.one, entry.other, entry.zero ?? ""]) {
        // zu wenig fester Text (z. B. nur „{name}“): passte auf alles
        if (!form || form.replace(/\{\w+\}/g, "").trim().length < 8) continue;
        if (!/\{\w+\}/.test(form)) exact.set(form, key);
        else holes.push({ key, fixed: form.replace(/\{\w+\}/g, "").length, rx: new RegExp(`^${form.split(/\{\w+\}/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\s\\S]*?")}$`) });
      }
    }
    // längere Vorlagen zuerst (genauer)
    holes.sort((a, b) => b.rx.source.length - a.rx.source.length);
    textIndex = { of: main, size, exact, holes };
  }
  const plain = text.trim();
  // fester Text muss mindestens die Hälfte ausmachen: „{name} gespeichert“ passt sonst auf jeden Satz mit „gespeichert“
  return textIndex.exact.get(plain) ?? textIndex.holes.find((h) => h.fixed * 2 >= plain.length && h.rx.test(plain))?.key;
}

/** Übersetzter Text zum Schlüssel; Plural über Intl.PluralRules (Parameter `count`). */
/**
 * Text, der als **Daten** in den Zustand geht (Name der Dokumentbibliothek, Ordnername; #302): nie der Schlüssel. t() gibt
 * ihn zurück, solange die Texte noch nachgeladen werden – ein Abgleich beim Start schrieb so „files.documents“ als
 * Bibliotheksnamen. Der Rückfall hat denselben Wortlaut wie de.ts/en.ts.
 */
export function dataText(key: MessageKey, de: string, en: string): string {
  const text = lookup(key);
  if (typeof text === "string" && text !== key) return text;
  return lang === "en" ? en : de;
}

// i18n-ignore-start – Rückfall, solange die Texte nachgeladen werden (gleicher Wortlaut wie de.ts/en.ts)
/** Name der Dokumentbibliothek für Daten (#302) */
export const documentsLibrary = () => dataText("files.documents", "Dokumente", "Documents");
/** Name des Projektordners für Daten (#302) */
export const projectsFolder = () => dataText("common.projects", "Projekte", "Projects");
/** Name der Unternehmensablage bzw. -bibliothek für Daten (#347) */
export const companyFolder = () => dataText("common.company", "Unternehmen", "Company");
/** Name des Archivs (Bibliothek, ZIP-Datei) für Daten (#347) */
export const archiveFolder = () => dataText("common.archive", "Archiv", "Archive");
/** Eingangsordner eines Projekts (Ordnername, Muster `*Eingang*`) für Daten (#347) */
export const incomingFolder = () => dataText("setup.incomingFolder", "Eingang", "Incoming");
/** Ausgangsordner eines Projekts für Daten (#347) */
export const outgoingFolder = () => dataText("setup.outgoingFolder", "Ausgang", "Outgoing");
/** Vorgabename eines neuen Ordners für Daten (#347) */
export const newFolderName = () => dataText("common.newFolder", "Neuer Ordner", "New folder");
/** OneNote-Abschnitt eines eigenen Projektnotizbuchs für Daten (#347) */
export const projectSectionName = () => dataText("common.project", "Projekt", "Project");
/** Titel der Startseite eines Projekts in OneNote für Daten (#347) */
export const projectStartTitle = () => dataText("common.projectStart", "Projektstart", "Project start");
/** Platzhalter für einen unbekannten Absender bzw. Empfänger (Ordnername aus `{Absender}`) für Daten (#347) */
export const unknownName = () => dataText("common.unknown", "Unbekannt", "Unknown");
/** Platzhaltername einer Person aus Planner, solange ihr Name fehlt, für Daten (#347) */
export const plannerColleague = () => dataText("people.colleagueFromPlanner", "Kollege aus Planner", "Colleague from Planner");
/** Namen des eingebauten Standardablaufs (Planner-Buckets) für Daten (#347) */
export const defaultStatusNames = () => ({
  backlog: dataText("status.defaultBacklog", "Backlog", "Backlog"),
  todo: dataText("status.defaultTodo", "Zu erledigen", "To do"),
  inProgress: dataText("status.defaultInProgress", "In Bearbeitung", "In progress"),
  waiting: dataText("status.defaultWaiting", "Wartet extern", "Waiting on others"),
  review: dataText("status.defaultReview", "Prüfung", "Review"),
  done: dataText("status.defaultDone", "Abgeschlossen", "Done"),
});
/**
 * Alle Datennamen mit Schlüssel und Rückfall (Prüfung: Rückfall = Wortlaut in de.ts/en.ts, #347). Neue Hilfsfunktion
 * oben → hier eintragen.
 */
export const DATA_TEXTS: readonly (readonly [MessageKey, string, string])[] = [
  ["files.documents", "Dokumente", "Documents"],
  ["common.projects", "Projekte", "Projects"],
  ["common.company", "Unternehmen", "Company"],
  ["common.archive", "Archiv", "Archive"],
  ["setup.incomingFolder", "Eingang", "Incoming"],
  ["setup.outgoingFolder", "Ausgang", "Outgoing"],
  ["common.newFolder", "Neuer Ordner", "New folder"],
  ["common.project", "Projekt", "Project"],
  ["common.projectStart", "Projektstart", "Project start"],
  ["common.unknown", "Unbekannt", "Unknown"],
  ["people.colleagueFromPlanner", "Kollege aus Planner", "Colleague from Planner"],
  ["status.defaultBacklog", "Backlog", "Backlog"],
  ["status.defaultTodo", "Zu erledigen", "To do"],
  ["status.defaultInProgress", "In Bearbeitung", "In progress"],
  ["status.defaultWaiting", "Wartet extern", "Waiting on others"],
  ["status.defaultReview", "Prüfung", "Review"],
  ["status.defaultDone", "Abgeschlossen", "Done"],
];
// i18n-ignore-end

export function t<K extends MessageKey>(key: K, ...args: Args<K>): string {
  const params = args[0] as Record<string, unknown> | undefined;
  const msg = lookup(key);
  if (typeof msg === "string") return fill(msg, params);
  const count = Number(params?.count ?? 0);
  const form = count === 0 && msg.zero !== undefined ? msg.zero : rules.select(count) === "one" ? msg.one : msg.other;
  return fill(form, params);
}

/** Wie t(), aber Platzhalter dürfen React-Elemente sein (fett gesetzter Name im Satz o. Ä.). */
export function tn<K extends MessageKey, N>(key: K, params: { [P in keyof ParamsOf<De[K]>]: Value | N }): (string | N)[] {
  const raw = lookup(key);
  const text = typeof raw === "string" ? raw : rules.select(Number((params as Record<string, unknown>).count ?? 0)) === "one" ? raw.one : raw.other;
  const out: (string | N)[] = [];
  let last = 0;
  for (const m of text.matchAll(/\{(\w+)\}/g)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    const v = (params as Record<string, Value | N>)[m[1]!];
    out.push(typeof v === "number" ? String(v) : (v as string | N));
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Synchron in einer anderen Sprache rechnen, ohne die Oberfläche umzuschalten – z. B. deutsche Beispieldaten
 * bei englischer Oberfläche. Englisch muss dafür schon geladen sein, sonst gilt Deutsch. */
export function inLang<T>(l: Lang, fn: () => T): T {
  const saved = { messages, lang, tag, rules };
  messages = (l === "en" && english) || german || messages;
  lang = messages === english ? "en" : "de";
  tag = lang === "de" ? "de-DE" : "en-US";
  rules = new Intl.PluralRules(tag);
  try {
    return fn();
  } finally {
    ({ messages, lang, tag, rules } = saved);
  }
}
