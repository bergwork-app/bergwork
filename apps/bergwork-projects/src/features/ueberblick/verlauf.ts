// Verlauf im Überblick (#343, Entwurf #342): Ereignisse der letzten Tage nur aus dem, was die App schon weiß – Hinweise
// („Ordner fehlt“), Drosselungen aus dem Anfrage-Rekorder (#329), Vergleiche lokal ↔ online und von Bergwork angelegte
// Orte (#334), Kollegen mit Problem (Team). Kein eigener Speicher, keine Graph-Anfrage. Rein (Tests in modell.test.ts).

import { t } from "../../i18n";
import "../../i18n/ablagen";
import "../../i18n/ueberblick";
import { fmtDuration, fmtTime } from "../../domain/dates";
import { fmtNumber } from "../../i18n/format";
import type { Anfrage } from "../../graph/anfragen";
import type { Hinweis } from "../../platform/hinweise";
import type { AblageZustand, AngelegterOrt } from "../ablagen/schnittstelle";
import { DIENST_BEREICHE, DIENSTE, type DienstId } from "./modell";
import type { TeamPerson } from "./team";

export const VERLAUF_TAGE = 7;
export const VERLAUF_MAX = 12;
/** Pause zwischen zwei Drosselungen: länger = zwei Ereignisse */
const DROSSEL_LUECKE_MS = 10 * 60_000;

export type EreignisArt = "angelegt" | "fehlt" | "eingelesen" | "drossel" | "team";

export interface Ereignis {
  id: string;
  at: number;
  art: EreignisArt;
  ton: "ok" | "warn" | "bad" | "";
  /** vorbei: grau */
  vorbei: boolean;
  /** Text; `{ b }` = hervorgehoben (Name) */
  teile: (string | { b: string })[];
  zusatz?: string;
}

export interface VerlaufInput {
  now: number;
  hinweise: readonly Hinweis[];
  anfragen: readonly Anfrage[];
  angelegt: readonly AngelegterOrt[];
  ablagen: readonly AblageZustand[];
  team: readonly TeamPerson[];
}

const dienstVon = (area: string): DienstId | undefined => DIENSTE.find((d) => (DIENST_BEREICHE[d] as string[]).includes(area));

/** Drosselungen je Dienst aus den letzten Anfragen (neueste zuerst im Rekorder) */
function drosselungen(anfragen: readonly Anfrage[], now: number): Ereignis[] {
  const jeDienst = new Map<DienstId, Anfrage[]>();
  for (const a of anfragen) {
    if (!a.thr) continue;
    const dienst = dienstVon(a.area);
    if (!dienst) continue;
    jeDienst.set(dienst, [...(jeDienst.get(dienst) ?? []), a]);
  }
  const out: Ereignis[] = [];
  for (const [d, list] of jeDienst) {
    const sorted = [...list].sort((a, b) => a.at - b.at);
    let start = sorted[0]!.at;
    let end = start;
    const push = () => {
      const vorbei = end <= now;
      const name = t(`ueb.dienst.${d}`);
      out.push({
        id: `drossel:${d}:${start}`,
        at: start,
        art: "drossel",
        ton: vorbei ? "" : "warn",
        vorbei,
        teile: [vorbei ? t("ueb.v.drosselte") : t("ueb.v.drosselt"), { b: name }],
        zusatz: vorbei ? fmtDuration(Math.max(60_000, end - start)) : t("abl.until", { when: fmtTime(new Date(end)) }),
      });
    };
    for (const a of sorted) {
      const bis = a.at + (a.ra ?? 0) * 1000;
      if (a.at - end > DROSSEL_LUECKE_MS) {
        push();
        start = a.at;
      }
      end = Math.max(end, bis);
    }
    push();
  }
  return out;
}

/** Angelegte Orte: gleiche Ablage und Minute zusammen („A, B angelegt · Projekt“) */
function angelegt(list: readonly AngelegterOrt[]): Ereignis[] {
  const gruppen = new Map<string, { at: number; ablage: string; namen: string[] }>();
  for (const o of list) {
    const teile = o.name.split(" › ");
    const ablage = teile.length > 1 ? teile.slice(0, -1).join(" › ") : "";
    const name = teile.at(-1) ?? o.name;
    const key = `${o.ablageId ?? ablage}|${Math.floor(o.at / 60_000)}`;
    const g = gruppen.get(key) ?? { at: o.at, ablage, namen: [] };
    if (!g.namen.includes(name)) g.namen.push(name);
    g.at = Math.max(g.at, o.at);
    gruppen.set(key, g);
  }
  return [...gruppen].map(([key, g]) => {
    const teile: Ereignis["teile"] = [];
    g.namen.slice(0, 3).forEach((n, i) => {
      if (i) teile.push(", ");
      teile.push({ b: n });
    });
    if (g.namen.length > 3) teile.push(` ${t("ueb.v.mehr", { count: g.namen.length - 3 })}`);
    teile.push(` ${t("ueb.v.angelegt")}`);
    // i18n-ignore (Ereignisart, kein Anzeigetext)
    return { id: `angelegt:${key}`, at: g.at, art: "angelegt" as const, ton: "" as const, vorbei: true, teile, ...(g.ablage ? { zusatz: g.ablage } : {}) };
  });
}

const ablageName = (a: AblageZustand) => (a.art === "project" || a.art === "other" ? a.name : t(`abl.art.${a.art}`));

export function verlauf(x: VerlaufInput): Ereignis[] {
  const ab = x.now - VERLAUF_TAGE * 86_400_000;
  const byId = new Map(x.ablagen.map((a) => [a.id, a]));
  const out: Ereignis[] = [];
  // Ordner fehlt (Hinweis `ordner:<Ablage>`, platform/hinweis-melden.ts meldeOrdnerFehlt): offen, solange er steht
  for (const h of x.hinweise) {
    if (!/^ordner:[^:]+$/.test(h.key)) continue;
    const a = byId.get(h.key.slice("ordner:".length));
    // i18n-ignore (Ereignisart, kein Anzeigetext)
    out.push({ id: `fehlt:${h.key}`, at: h.seit, art: "fehlt", ton: "warn", vorbei: false, teile: [t("ueb.v.fehlt"), { b: a ? ablageName(a) : (h.ziel?.name ?? "") }] });
  }
  // Vergleich lokal ↔ online (Neu einlesen, Verdacht)
  for (const a of x.ablagen) {
    const v = a.vergleich;
    if (!v) continue;
    out.push({ id: `eingelesen:${a.id}:${v.at}`, at: v.at, art: "eingelesen", ton: v.gross ? "warn" : "", vorbei: true, teile: [{ b: ablageName(a) }, ` ${t("ueb.v.eingelesen")}`], zusatz: t("abl.compare", { lokal: v.lokal === null ? "—" : fmtNumber(v.lokal), online: fmtNumber(v.online) }) });
  }
  out.push(...drosselungen(x.anfragen, x.now), ...angelegt(x.angelegt));
  for (const p of x.team) {
    const pr = p.problem;
    if (!pr?.seit) continue;
    const text = pr.lage === "konflikte" ? t("ueb.team.konflikte", { count: pr.konflikte }) : t(`abl.lage.${pr.lage}`);
    out.push({ id: `team:${p.id}`, at: pr.seit, art: "team", ton: pr.lage === "anderesKonto" || pr.lage === "falscherOrt" ? "bad" : "warn", vorbei: false, teile: [{ b: p.name }, `: ${text}`] });
  }
  return out
    .filter((e) => e.at >= ab && e.at <= x.now + 60_000)
    .sort((a, b) => b.at - a.at)
    .slice(0, VERLAUF_MAX);
}
