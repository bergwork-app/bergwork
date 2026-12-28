// Überblick (#343, Entwurf #342): Gesamturteil aus allen Bereichen – Ablagen (ablagen/modell.ts), Microsoft 365
// (m365/struktur.ts und Anfrage-Rekorder) und Team (team.ts). Liefert Stufe (Ampel), einen Satz in Alltagssprache, eine
// Unterzeile, Hinweise mit Endzeit (Drosselung: geht von selbst weiter), „Zu beheben“ und die drei Bereichs-Chips.
// Jedes Problem, das der Kopf zählt, hat unter „Zu beheben“ eine Zeile – mit Knopf oder mit Sprung zu seinem Abschnitt
// (#359). Rein, ohne Oberfläche (Tests in modell.test.ts, zahl-359.test.ts).

import { t } from "../../i18n";
import "../../i18n/ablagen";
import "../../i18n/ueberblick";
import { addDays, fmtRelative, fmtTime, sameDay, weekdayShort } from "../../domain/dates";
import { fmtNumber } from "../../i18n/format";
import type { Bereich as AnfrageBereich, FehlerQuelle, Zaehler } from "../../graph/anfragen";
import { alleKnoten, type Knoten } from "../m365/struktur";
import { istProblem, lageRang, type AktionId, type Aktionen, type Lage } from "../ablagen/modell";
import { grundLabel } from "../ablagen/grund";
import type { AblageZustand } from "../ablagen/schnittstelle";
import { teamStand, type TeamLage, type TeamPerson } from "./team";

const HOUR = 3_600_000;

export type Stufe = "ok" | "hinweis" | "fehler";
export type Ton = "warn" | "bad";
export type Abschnitt = "ablagen" | "m365" | "team";

// ---------------------------------------------------------------- Zeit

/** „14:02“, „gestern 18:10“, „Mo 09:12“, sonst Datum */
export function wann(ms: number, now: number): string {
  const d = new Date(ms);
  const n = new Date(now);
  if (sameDay(d, n)) return fmtTime(d);
  if (sameDay(d, addDays(n, -1))) return t("ueb.gestern", { time: fmtTime(d) });
  const tage = (n.getTime() - d.getTime()) / 86_400_000;
  if (tage > 0 && tage < 6) return `${weekdayShort(d)} ${fmtTime(d)}`;
  return fmtRelative(d.toISOString(), n);
}

// ---------------------------------------------------------------- Microsoft 365: Dienste

export type DienstId = "mail" | "calendar" | "teams" | "planner" | "onenote" | "files";
export const DIENSTE: readonly DienstId[] = ["mail", "calendar", "teams", "planner", "onenote", "files"];
const DIENST_KNOTEN: Record<DienstId, string> = { mail: "mailboxes", calendar: "calendars", teams: "teams", planner: "planner", onenote: "onenote", files: "storages" };
export const DIENST_BEREICHE: Record<DienstId, AnfrageBereich[]> = { mail: ["mail"], calendar: ["calendar"], teams: ["teams"], planner: ["planner"], onenote: ["onenote"], files: ["files", "projectsDrive"] };

export interface Dienst {
  id: DienstId;
  zustand: "ok" | "throttled" | "blocked" | "off";
  /** gedrosselt bis */
  bis?: number;
  /** nicht lesbar seit */
  seit?: number;
  /** Unterzeile: Zahlen (Postfächer, Kalender, Kanäle …) */
  zahl: { n: number; kanaele?: number };
  /** Anfragen je Stunde der letzten 24 h (älteste zuerst) */
  stunden: { ok: number; thr: number; err: number }[];
  /** Fehler (4xx, 5xx, keine Antwort) in der laufenden Stunde */
  fehlerStunde: number;
  /** davon von Automationen gestellt (#348), meiste zuerst */
  quellen: { id: string; n: number }[];
}

const zahlDerKinder = (k: Knoten | undefined) => (k?.kinder ?? []).reduce((n, c) => n + (c.art === "bundle" ? (c.anzahl ?? 0) : 1), 0);

/** Dienste aus Struktur und Zählern; `verbunden` = Konto angemeldet (sonst alle „off“); `fq`: Fehler mit Auslöser (#348) */
export function dienste(wurzel: Knoten, zaehler: readonly Zaehler[], now: number, verbunden: boolean, fq: readonly FehlerQuelle[] = []): Dienst[] {
  const byId = new Map(alleKnoten(wurzel).map((k) => [k.id, k]));
  const top = Math.floor(now / HOUR);
  return DIENSTE.map((id): Dienst => {
    const k = byId.get(DIENST_KNOTEN[id]);
    // Dateien: nur der Abschnitt selbst (Pause des Abgleichs); einzelne Ablagen zeigt der Bereich Ablagen
    const knoten = id === "files" ? (k ? [k] : []) : k ? alleKnoten(k) : [];
    let zustand: Dienst["zustand"] = "ok";
    let bis: number | undefined;
    let seit: number | undefined;
    for (const x of knoten) {
      if (x.zustand === "blocked") {
        zustand = "blocked";
        seit = x.seit ?? seit;
      } else if (x.zustand === "throttled" && zustand !== "blocked") {
        zustand = "throttled";
        if (x.bis && x.bis > now) bis = Math.max(bis ?? 0, x.bis);
      }
    }
    if (!verbunden) zustand = "off";
    const stunden = Array.from({ length: 24 }, () => ({ ok: 0, thr: 0, err: 0 }));
    let fehlerStunde = 0;
    const areas = DIENST_BEREICHE[id] as string[];
    for (const z of zaehler) {
      if (!areas.includes(z.what) || z.klasse === "skip") continue;
      const i = 23 - (top - Math.floor(z.hour / HOUR));
      if (i < 0 || i > 23) continue;
      const bar = stunden[i]!;
      if (z.klasse === "ok" || z.klasse === "fehlt") bar.ok += z.n;
      else if (z.klasse === "429") bar.thr += z.n;
      else {
        bar.err += z.n;
        if (i === 23) fehlerStunde += z.n;
      }
    }
    // Auslöser nur der laufenden Stunde (wie `fehlerStunde`)
    const jeQuelle = new Map<string, number>();
    for (const q of fq) if (areas.includes(q.area) && Math.floor(q.hour / HOUR) === top) jeQuelle.set(q.quelle, (jeQuelle.get(q.quelle) ?? 0) + q.n);
    const quellen = [...jeQuelle].map(([q, n]) => ({ id: q, n })).sort((a, b) => b.n - a.n || a.id.localeCompare(b.id));
    const team = id === "teams" ? k?.kinder?.find((c) => c.art === "team") : undefined;
    const zahl = id === "teams" ? { n: team ? 1 : 0, kanaele: team?.anzahl ?? 0 } : id === "planner" || id === "onenote" ? { n: k?.anzahl ?? zahlDerKinder(k) } : { n: zahlDerKinder(k) };
    return { id, zustand, ...(bis ? { bis } : {}), ...(seit ? { seit } : {}), zahl, stunden, fehlerStunde, quellen };
  });
}

/** Summen der letzten 24 h über alle Bereiche (Fuß des Abschnitts) */
export function summen(zaehler: readonly Zaehler[]): { d: number; thr: number; err: number } {
  let d = 0;
  let thr = 0;
  let err = 0;
  for (const z of zaehler) {
    if (z.what.startsWith("k:") || z.klasse === "skip") continue;
    d += z.n;
    if (z.klasse === "429") thr += z.n;
    else if (z.klasse !== "ok" && z.klasse !== "fehlt") err += z.n;
  }
  return { d, thr, err };
}

// ---------------------------------------------------------------- Probleme und Kopf

export type Knopf =
  | { art: "aktion"; ablage: AblageZustand; id: AktionId }
  | { art: "nachricht"; email: string; vorname: string };

export interface Problem {
  id: string;
  abschnitt: Abschnitt;
  ton: Ton;
  /** Lage-Symbol der Ansicht */
  lage: Lage | TeamLage | "konflikte" | "dienst";
  /** Ursache (Titel der Zeile unter „Zu beheben“) */
  titel: string;
  /** Objekt · Ort · seit … */
  teile: string[];
  /** Satz für den Kopf (wenn es das einzige Problem ist) */
  satz: string;
  seit?: number;
  /** Ordner nicht gelöscht, nur nicht erreichbar (#398): zählt nicht als „fehlt“ */
  unerreichbar?: true;
  /** Zahl betroffener Projektordner (Sammelzeile) */
  anzahl?: number;
  knopf: Knopf | null;
  /** Sprung: Abschnitt und Zeile (Ablage-ID, „projects“, Person, Dienst) */
  ziel: { abschnitt: Abschnitt; id: string };
  /** Ablagen, für die diese Zeile steht (Sprung aus einem Hinweis „Im Überblick zeigen“ auf genau diese Zeile) */
  ablagen?: string[];
}

export interface BereichChip {
  id: Abschnitt;
  stufe: Stufe | "off";
  wort: string;
}

export interface Kopf {
  stufe: Stufe;
  satz: string;
  unterzeile: string;
  /** von selbst vorbei (Drosselung mit Endzeit); nicht unter „Zu beheben“ */
  hinweise: string[];
  probleme: Problem[];
  /** Zeilen unter „Zu beheben“: jedes gezählte Problem (#359), Knopf oder Sprung */
  zuBeheben: Problem[];
  bereiche: BereichChip[];
  /** Teil der Unterzeile, der woanders hinführt (#348: die Automation, deren Anfragen fehlschlagen) */
  sprung?: { art: "automation"; id: string; text: string };
}

export interface KopfInput {
  now: number;
  /** alle Ablagen mit ihren Aktionen (Hauptablage, weitere, Projektordner, verknüpfte) */
  ablagen: readonly { ablage: AblageZustand; aktionen: Aktionen }[];
  dienste: readonly Dienst[];
  /** null bzw. leer = keine Team-Daten (Bereich ausgeblendet) */
  team: readonly TeamPerson[] | null;
  /** zuletzt abgeglichen */
  zuletzt?: number;
  /** Automationen: ID → Name (Auslöser fehlschlagender Anfragen, #348) */
  automationen?: Readonly<Record<string, string>>;
}

/** Projektordner mit gleicher Lage ab so vielen: eine Zeile (wie #335) */
export const GRUPPE_AB = 4;

const LAGE_TON: Record<Lage, Ton> = { fehltOnline: "bad", ordnerFehlt: "warn", falscherOrt: "bad", anderesKonto: "bad", nichtLesbar: "bad", lokalUngleich: "warn", verknuepft: "warn", gedrosselt: "warn", nurOnline: "warn", ok: "warn" };
const TEAM_TON: Record<TeamLage | "konflikte", Ton> = { falscherOrt: "bad", anderesKonto: "bad", ordnerFehlt: "warn", lokalUngleich: "warn", ausweich: "warn", verknuepft: "warn", nurOnline: "warn", ok: "warn", konflikte: "warn" };

const artName = (a: AblageZustand) => t(`abl.art.${a.art}`);
const objektName = (a: AblageZustand) => (a.art === "project" || a.art === "other" ? a.name : artName(a));
const dienstName = (id: DienstId) => t(`ueb.dienst.${id}`);
const vorname = (name: string) => name.split(/\s+/)[0] ?? name;

function ablageSeit(a: AblageZustand, l: Lage): number | undefined {
  if (l === "fehltOnline") return a.m365?.seit;
  if (l === "ordnerFehlt" || l === "falscherOrt" || l === "anderesKonto") return a.lokal?.seit;
  if (l === "nichtLesbar") return a.m365?.seit;
  if (l === "lokalUngleich") return a.vergleich?.at;
  return undefined;
}

function ablagenProbleme(x: KopfInput): { probleme: Problem[]; drossel: { name: string; bis?: number }[] } {
  const now = x.now;
  const list = x.ablagen.filter((p) => istProblem(p.aktionen.lage)).sort((p, q) => lageRang(p.aktionen.lage) - lageRang(q.aktionen.lage));
  const drossel: { name: string; bis?: number }[] = [];
  const jeLage = new Map<Lage, number>();
  for (const p of list) if (p.ablage.art === "project") jeLage.set(p.aktionen.lage, (jeLage.get(p.aktionen.lage) ?? 0) + 1);
  const main = x.ablagen.find((p) => p.ablage.art === "main");
  // Projektordner, deren Zeile die Hauptablage mit ihrem Knopf übernimmt (#355): dieselbe Lage ab GRUPPE_AB; fehlen sie in
  // Microsoft 365 (#353), solange die Hauptablage dort selbst nicht lesbar ist, jeder (Folge davon, ein Knopf)
  const deckt = (l: Lage) => !!main?.aktionen.empfohlen && ((main.aktionen.lage === l && (jeLage.get(l) ?? 0) >= GRUPPE_AB) || (l === "fehltOnline" && main.aktionen.lage === "nichtLesbar"));
  const gedeckt = (l: Lage) => list.filter((p) => p.ablage.art === "project" && p.aktionen.lage === l).map((p) => p.ablage.id);
  const out: Problem[] = [];
  const gruppiert = new Set<Lage>();
  for (const { ablage: a, aktionen: akt } of list) {
    const l = akt.lage;
    // gedrosselt ohne Knopf: geht von selbst weiter – Hinweis, kein Problem
    if (l === "gedrosselt" && !akt.empfohlen) {
      drossel.push({ name: objektName(a), ...(a.m365?.bis ? { bis: a.m365.bis } : {}) });
      continue;
    }
    const n = a.art === "project" ? (jeLage.get(l) ?? 0) : 0;
    // Hauptablage in derselben Lage (umgehängt, nur Verknüpfung, #355): ihre Zeile mit ihrem Knopf deckt die Projektordner
    if (a.art === "project" && deckt(l)) continue;
    if (n >= GRUPPE_AB) {
      if (gruppiert.has(l)) continue;
      gruppiert.add(l);
      // viele Projektordner auf einmal: Ursache meist an der Hauptablage darüber – sie neu einlesen; fehlen sie in
      // Microsoft 365: alle erneut versuchen
      const knopf: Knopf | null = !main ? null : l === "fehltOnline" ? { art: "aktion", ablage: main.ablage, id: "erneut" } : main.aktionen.liste.includes("einlesen") ? { art: "aktion", ablage: main.ablage, id: "einlesen" } : null;
      const anzahl = t("abl.count", { count: n });
      const satz = l === "ordnerFehlt" ? t("ueb.satz.ordnerFehlt.n", { count: n }) : l === "fehltOnline" ? t("ueb.satz.fehltOnline.n", { count: n }) : `${anzahl}: ${t(`abl.lage.${l}`)}`;
      out.push({ id: `gruppe:${l}`, abschnitt: "ablagen", ton: LAGE_TON[l], lage: l, titel: t(`abl.lage.${l}`), teile: [anzahl], satz, anzahl: n, knopf, ziel: { abschnitt: "ablagen", id: "projects" }, ablagen: gedeckt(l) });
      continue;
    }
    const seit = ablageSeit(a, l);
    const zeit = seit ? [t("abl.since", { when: wann(seit, now) })] : l === "gedrosselt" && a.m365?.bis ? [t("abl.until", { when: fmtTime(new Date(a.m365.bis)) })] : [];
    const mit = a.art === "main" ? [...(deckt(l) ? gedeckt(l) : []), ...(l === "nichtLesbar" && deckt("fehltOnline") ? gedeckt("fehltOnline") : [])] : [];
    const mitProjekten = mit.length ? [t("abl.count", { count: mit.length })] : [];
    const teile = [objektName(a), ...(a.art === "project" || a.art === "other" ? [artName(a)] : []), ...(l === "fehltOnline" && a.m365?.geloescht ? [t("abl.online.deleted")] : []), ...mitProjekten, ...zeit];
    // Laufwerk nicht da, kein Zugriff (#398): das nennen, nicht „fehlt“
    const grund = l === "ordnerFehlt" && a.lokal?.grund ? grundLabel(a.lokal.grund) : null;
    const satz = grund
      ? `${objektName(a)}: ${grund}`
      : l === "ordnerFehlt"
        ? a.art === "project"
          ? t("ueb.satz.ordnerFehlt.project")
          : t("ueb.satz.ordnerFehlt", { name: objektName(a) })
        : l === "fehltOnline"
          ? t(a.m365?.geloescht ? "ueb.satz.geloescht" : "ueb.satz.fehltOnline", { name: objektName(a) })
          : `${objektName(a)}: ${t(`abl.lage.${l}`)}`;
    out.push({
      id: `ablage:${a.id}`,
      abschnitt: "ablagen",
      ton: LAGE_TON[l],
      lage: l,
      titel: grund ?? t(`abl.lage.${l}`),
      ...(grund ? { unerreichbar: true as const } : {}),
      teile,
      satz,
      ...(seit ? { seit } : {}),
      ...(a.art === "project" ? { anzahl: 1 } : {}),
      knopf: akt.empfohlen ? { art: "aktion", ablage: a, id: akt.empfohlen } : null,
      ziel: { abschnitt: "ablagen", id: a.art === "project" ? "projects" : a.id },
      ablagen: [a.id, ...mit],
    });
  }
  return { probleme: out, drossel };
}

function teamProbleme(x: KopfInput): Problem[] {
  const out: Problem[] = [];
  for (const p of x.team ?? []) {
    const pr = p.problem;
    if (!pr) continue;
    const lageText = pr.lage === "konflikte" ? t("ueb.team.konflikte", { count: pr.konflikte }) : t(`abl.lage.${pr.lage}`);
    const teile = [
      ...(pr.art ? [t(`ueb.team.art.${pr.art}`)] : []),
      ...(pr.lage === "ausweich" ? [t("abl.ausweich.n", { count: pr.geraet.ausweich })] : []),
      ...(pr.geraet.name ? [pr.geraet.name] : []),
      ...(pr.seit ? [t("abl.since", { when: wann(pr.seit, x.now) })] : []),
      ...(pr.lage !== "konflikte" && pr.konflikte ? [t("ueb.team.konflikte", { count: pr.konflikte })] : []),
    ];
    out.push({
      id: `team:${p.id}`,
      abschnitt: "team",
      ton: TEAM_TON[pr.lage],
      lage: pr.lage,
      titel: `${p.name}: ${lageText}`,
      teile,
      satz: pr.lage === "konflikte" ? t("ueb.satz.konflikte", { name: p.name, count: pr.konflikte }) : t("ueb.satz.team", { name: p.name }),
      ...(pr.seit ? { seit: pr.seit } : {}),
      knopf: p.email ? { art: "nachricht", email: p.email, vorname: vorname(p.name) } : null,
      ziel: { abschnitt: "team", id: p.id },
    });
  }
  return out;
}

function dienstProbleme(x: KopfInput): Problem[] {
  return x.dienste
    .filter((d) => d.zustand === "blocked")
    .map((d): Problem => ({
      id: `dienst:${d.id}`,
      abschnitt: "m365",
      ton: "bad",
      lage: "dienst",
      titel: t("ueb.dienst.blocked", { name: dienstName(d.id) }),
      teile: [t("ueb.m365"), ...(d.seit ? [t("abl.since", { when: wann(d.seit, x.now) })] : [])],
      satz: t("ueb.dienst.blocked", { name: dienstName(d.id) }),
      ...(d.seit ? { seit: d.seit } : {}),
      knopf: null,
      ziel: { abschnitt: "m365", id: d.id },
    }));
}

const rangTon = (x: Ton) => (x === "bad" ? 0 : 1);
const ABSCHNITT_RANG: Record<Abschnitt, number> = { ablagen: 0, team: 1, m365: 2 };
const STUFE_RANG: Record<Stufe | "off", number> = { off: 0, ok: 0, hinweis: 1, fehler: 2 };
const stufeVon = (ps: readonly Problem[]): Stufe => (ps.some((p) => p.ton === "bad") ? "fehler" : ps.length ? "hinweis" : "ok");
const gross = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** Gesamturteil */
export function kopf(x: KopfInput): Kopf {
  const now = x.now;
  const abl = ablagenProbleme(x);
  const probleme = [...abl.probleme, ...teamProbleme(x), ...dienstProbleme(x)].sort((a, b) => rangTon(a.ton) - rangTon(b.ton) || ABSCHNITT_RANG[a.abschnitt] - ABSCHNITT_RANG[b.abschnitt]);
  // die Zahl im Kopf passt immer zu den Zeilen darunter (#359): ohne Knopf führt die Zeile zu ihrem Abschnitt
  const zuBeheben = probleme;

  // Drosselung: Dienste und Ablagen, die von selbst weitergehen
  const gedrosselt = x.dienste.filter((d) => d.zustand === "throttled");
  const drosselNamen = [...new Set([...gedrosselt.map((d) => dienstName(d.id)), ...abl.drossel.map((d) => d.name)])];
  const drosselBis = Math.max(0, ...gedrosselt.map((d) => d.bis ?? 0), ...abl.drossel.map((d) => d.bis ?? 0));
  const drosselSatz = drosselNamen.length ? t("ueb.drossel", { names: drosselNamen.join(", ") }) : "";
  const weiter = drosselBis > now ? t("ueb.weiter", { time: fmtTime(new Date(drosselBis)) }) : "";
  const fehlerDienste = x.dienste.filter((d) => d.zustand === "ok" && d.fehlerStunde > 0);

  // Bereichs-Chips
  const bereiche: BereichChip[] = [];
  const ablProbleme = probleme.filter((p) => p.abschnitt === "ablagen");
  if (x.ablagen.length) {
    const nurFehlt = ablProbleme.length > 0 && ablProbleme.every((p) => p.lage === "ordnerFehlt" && !p.unerreichbar);
    const fehlt = ablProbleme.reduce((n, p) => n + (p.anzahl ?? 1), 0);
    const wort = !ablProbleme.length ? (abl.drossel.length ? t("ueb.chip.gedrosselt") : t("ueb.chip.aktuell")) : nurFehlt ? t("ueb.chip.fehlt", { count: fehlt }) : t("ueb.chip.zuBeheben", { count: ablProbleme.length });
    bereiche.push({ id: "ablagen", stufe: ablProbleme.length ? stufeVon(ablProbleme) : abl.drossel.length ? "hinweis" : "ok", wort });
  }
  const off = x.dienste.length > 0 && x.dienste.every((d) => d.zustand === "off");
  const blocked = x.dienste.filter((d) => d.zustand === "blocked");
  const fehlerN = fehlerDienste.reduce((n, d) => n + d.fehlerStunde, 0);
  bereiche.push(
    off
      ? { id: "m365", stufe: "off", wort: t("abl.online.off") }
      : blocked.length
        ? { id: "m365", stufe: "fehler", wort: t("abl.online.blocked") }
        : gedrosselt.length
          ? { id: "m365", stufe: "hinweis", wort: t("abl.online.throttled") }
          : fehlerN
            ? { id: "m365", stufe: "hinweis", wort: t("ueb.chip.fehler", { count: fehlerN }) }
            : { id: "m365", stufe: "ok", wort: t("abl.online.ok") },
  );
  const team = x.team?.length ? teamStand(x.team) : null;
  if (team) {
    const tp = probleme.filter((p) => p.abschnitt === "team");
    bereiche.push({ id: "team", stufe: stufeVon(tp), wort: tp.length ? t("ueb.chip.teamVon", { n: fmtNumber(team.aktuell), count: team.personen }) : t("ueb.chip.team", { count: team.personen }) });
  }
  // Ampel: schlechtester Bereich (so passen Marke und Chips immer zusammen)
  const stufe = bereiche.reduce<Stufe>((s, b) => (STUFE_RANG[b.stufe] > STUFE_RANG[s] ? (b.stufe as Stufe) : s), "ok");

  // Satz und Unterzeile: die Lage in Alltagssprache; Ursache und Knopf stehen eine Ebene tiefer
  const hinweise: string[] = [];
  let satz: string;
  let unterzeile: string;
  let sprung: Kopf["sprung"];
  if (probleme.length) {
    if (probleme.length === 1) {
      const p = probleme[0]!;
      satz = p.satz;
      const sonst = p.abschnitt === "team" ? t("ueb.beiDirAktuell") : t("ueb.sonstAktuell");
      unterzeile = [p.seit ? t("ueb.seit", { when: wann(p.seit, now) }) : "", sonst].filter(Boolean).join(" · ");
    } else {
      satz = t("ueb.satz.mehrere", { count: probleme.length });
      unterzeile = [...new Set(probleme.map((p) => p.abschnitt))].sort((a, b) => ABSCHNITT_RANG[a] - ABSCHNITT_RANG[b]).map((a) => t(`ueb.bereich.${a}`)).join(" · ");
    }
    if (drosselSatz) hinweise.push([drosselSatz, weiter].filter(Boolean).join(" · "));
  } else if (drosselSatz) {
    satz = drosselSatz;
    unterzeile = [gross(weiter), t("ueb.sonstAktuell")].filter(Boolean).join(" · ");
  } else if (fehlerDienste.length) {
    satz = t("ueb.satz.fehler");
    // Stellt eine Automation die fehlschlagenden Anfragen: sie nennen, ein Klick führt zu ihr (#348)
    const auto = fehlerDienste
      .flatMap((d) => d.quellen)
      .filter((q) => x.automationen?.[q.id] !== undefined)
      .sort((a, b) => b.n - a.n)[0];
    if (auto) sprung = { art: "automation", id: auto.id, text: t("ueb.automation", { name: x.automationen![auto.id]! }) };
    unterzeile = [fehlerDienste.map((d) => dienstName(d.id)).join(", "), sprung ? sprung.text : t("ueb.sonstAktuell")].join(" · ");
  } else {
    satz = t("ueb.satz.ok");
    const heute = x.zuletzt !== undefined && sameDay(new Date(x.zuletzt), new Date(now));
    unterzeile = [x.zuletzt ? (heute ? t("ueb.abgeglichen", { time: wann(x.zuletzt, now) }) : t("ueb.abgeglichenAm", { time: wann(x.zuletzt, now) })) : "",team ? t("ueb.teamAktuell", { count: team.personen }) : ""].filter(Boolean).join(" · ");
  }
  return { stufe, satz, unterzeile, hinweise, probleme, zuBeheben, bereiche, ...(sprung ? { sprung } : {}) };
}
