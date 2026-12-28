// Beitreten, obwohl man schon selbst eingerichtet hat (Rückmeldung 23.11.2026: was gilt, wenn jemand im Team schon
// anders eingerichtet hat; das gehört zu „robust“;
// interne Notiz team-staende).
//
// Regeln (wie ein Mandantenwechsel in Teams bzw. „Mit Server zusammenführen“ in Outlook-Profilen):
// - Firmenweite Einstellungen kommen aus der gemeinsamen Einrichtung. Vorher sieht man die eigenen abweichenden Werte
//   (Einstellung, deine, Firma) und wählt je Punkt: Firma, deine (nur wer die Firma verwalten darf) oder als Vorschlag
//   an den Verwalter.
// - Die bisherige eigene Einrichtung wird vorher in den eigenen OneDrive-App-Ordner gesichert, wiederherstellbar.
// - Persönliches (einstellungen.json) bleibt, wie es ist. Nichts wird gelöscht, die eigene einrichtung.json am alten
//   Ort bleibt liegen.
// Rein (ohne Netz), damit testbar; Lesen/Schreiben in graph/setup-join.ts.

import type { JoinedSetup, ProjectTemplate, SetupProposal, State, StorageLocation } from "./types";
import { updatePersonalSetup } from "./onboarding";
import { sameJson } from "./doc-merge";
import { t } from "../i18n";
import "../i18n/einrichtung";
import "../i18n/einrichtung";

type Json = Record<string, unknown>;
/** Einrichtungsdatei in der Form von graph/docs.ts `setupToDoc` (ohne Abhängigkeit zur Graph-Schicht) */
export interface SetupDocLike {
  company?: { name?: string; domain?: string; teamName?: string; sharedMailbox?: string };
  setup?: Json;
  templates?: ProjectTemplate[];
}

/** Gehört zum Ort bzw. zur Verwaltung, nicht zu den Einstellungen: nie zur Wahl */
const IDENTITY = new Set([
  "projectsStorage",
  "teamId",
  "teamSource",
  "teamAt",
  "steward",
  "coStewards",
  "origin",
  "history",
  "presets",
  "completedAt",
  "completedBy",
  "consentAt",
  "consentBy",
  "tenant",
  "teamNotebookGraphId",
  "teamNotebookId",
]);

const LABEL: Record<string, string> = {
  numberScheme: "einr.key.numberScheme",
  projectDepth: "einr.key.projectDepth",
  folders: "einr.key.folders",
  behavior: "einr.key.behavior",
  createProjects: "einr.key.createProjects",
  createProjectsIds: "einr.key.createProjects",
  editTemplates: "einr.key.editTemplates",
  editTemplatesIds: "einr.key.editTemplates",
  attachmentRule: "einr.key.attachmentRule",
  links: "einr.key.links",
  billing: "einr.key.billing",
  insights: "einr.key.insights",
  workflow: "einr.key.workflow",
  kindLabels: "einr.key.workflow",
  modules: "einr.key.modules",
  contactSuggestions: "einr.key.contactSuggestions",
  region: "einr.key.region",
  currency: "einr.key.region",
  holidays: "einr.key.region",
  absenceCategories: "einr.key.absenceCategories",
  shareProjectMails: "einr.key.shareProjectMails",
  unassignedTasksFor: "einr.key.unassignedTasksFor",
  intakeFolders: "einr.key.intakeFolders",
  mailboxAccess: "einr.key.mailboxAccess",
  approval: "einr.key.approval",
  docTemplatesFolder: "einr.key.docTemplates",
  deadlineVariable: "einr.key.docTemplates",
  companyMailbox: "einr.key.companyMailbox",
};

export type JoinChoice = "company" | "mine" | "suggest";

export interface JoinRow {
  /** `setup.<feld>`, `templates.<name>`, `automations.<name>` */
  key: string;
  label: string;
  mine: string;
  company: string;
}

/** Kurzer Wert für die Liste (nicht der ganze Inhalt) */
function short(v: unknown): string {
  if (v === undefined || v === null || v === "") return t("stand.join.missing");
  if (typeof v === "boolean") return v ? t("common.yes") : t("common.no");
  if (typeof v === "string" || typeof v === "number") return String(v).length > 40 ? `${String(v).slice(0, 39)}…` : String(v);
  if (Array.isArray(v)) return v.every((x) => typeof x === "string" || typeof x === "number") && v.length <= 3 ? v.join(", ") || t("stand.join.missing") : String(v.length);
  const o = v as Json;
  const named = o.name ?? o.label ?? o.pattern ?? o.mode;
  if (typeof named === "string") return short(named);
  return t("stand.join.present");
}

const nameOf = (x: { name?: string; manifest?: { name?: string }; id?: string }) => (x.name ?? x.manifest?.name ?? x.id ?? "").trim();
const byName = <T extends { name?: string; manifest?: { name?: string }; id?: string }>(list: T[] | undefined) => new Map((list ?? []).map((x) => [nameOf(x).toLowerCase(), x]));
/** Vorlage/Automation inhaltlich gleich (ohne ID und Zeitstempel, die je Einrichtung verschieden sind) */
const content = (x: unknown) => {
  const { id: _i, updatedAt: _u, createdAt: _c, approved: _a, version: _v, ...rest } = (x ?? {}) as Json;
  void [_i, _u, _c, _a, _v];
  return rest;
};

/**
 * Eigene Werte, die von der gemeinsamen Einrichtung abweichen (nur, was die eigene Einrichtung gesetzt hat; Ort,
 * Verwalter, Protokoll zählen nicht). Leer: beitreten ohne Rückfrage.
 */
export function joinRows(mine: SetupDocLike | null | undefined, company: SetupDocLike): JoinRow[] {
  if (!mine?.setup) return [];
  const rows: JoinRow[] = [];
  const ms = mine.setup;
  const cs = company.setup ?? {};
  const seen = new Set<string>();
  for (const k of Object.keys(ms)) {
    if (IDENTITY.has(k) || k === "automations" || ms[k] === undefined || sameJson(ms[k], cs[k])) continue;
    const label = LABEL[k] ? t(LABEL[k] as "einr.key.numberScheme") : t("einr.key.other");
    // mehrere Felder einer Einstellung (z. B. Region, Währung, Feiertage) als eine Zeile
    const key = `setup.${k}`;
    if (seen.has(label) && LABEL[k]) {
      const row = rows.find((r) => r.label === label)!;
      row.key += `,${key}`;
      continue;
    }
    seen.add(label);
    rows.push({ key, label, mine: short(ms[k]), company: short(cs[k]) });
  }
  const tpl = byName(company.templates);
  for (const x of mine.templates ?? []) {
    const other = tpl.get(nameOf(x).toLowerCase());
    if (other && sameJson(content(other), content(x))) continue;
    rows.push({ key: `templates.${x.id}`, label: t("stand.join.template", { name: nameOf(x) }), mine: other ? t("stand.join.changed") : t("stand.join.present"), company: other ? t("stand.join.present") : t("stand.join.missing") });
  }
  const auto = byName(cs.automations as { id: string; manifest?: { name?: string } }[] | undefined);
  for (const x of (ms.automations as { id: string; manifest?: { name?: string } }[] | undefined) ?? []) {
    const other = auto.get(nameOf(x).toLowerCase());
    if (other && sameJson(content(other), content(x))) continue;
    rows.push({ key: `automations.${x.id}`, label: t("stand.join.automation", { name: nameOf(x) }), mine: other ? t("stand.join.changed") : t("stand.join.present"), company: other ? t("stand.join.present") : t("stand.join.missing") });
  }
  return rows;
}

/** Wert(e) einer Zeile aus der eigenen Einrichtung (für „deine“ bzw. den Vorschlag) */
export function rowValues(mine: SetupDocLike, key: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const part of key.split(",")) {
    const [kind, ...rest] = part.split(".");
    const id = rest.join(".");
    if (kind === "setup") out[part] = mine.setup?.[id];
    else if (kind === "templates") out[part] = mine.templates?.find((x) => x.id === id);
    else if (kind === "automations") out[part] = (mine.setup?.automations as { id: string }[] | undefined)?.find((x) => x.id === id);
  }
  return out;
}

/**
 * Gewählte eigene Werte in die (gemeinsame) Einrichtung übernehmen – nur für wen die Firma verwalten darf; Vorlagen und
 * Automationen mit gleichem Namen werden ersetzt (ID der Firma bleibt), sonst hinzugefügt. Liefert die Zahl der Werte.
 */
export function applyValues(s: State, values: Record<string, unknown>): number {
  if (!s.setup) return 0;
  let n = 0;
  for (const [key, value] of Object.entries(values)) {
    const [kind, ...rest] = key.split(".");
    const id = rest.join(".");
    if (kind === "setup" && !IDENTITY.has(id)) {
      (s.setup as unknown as Json)[id] = structuredClone(value);
      n += 1;
    } else if (kind === "templates" && value && typeof value === "object") {
      const x = structuredClone(value) as ProjectTemplate;
      const same = s.templates.findIndex((y) => nameOf(y).toLowerCase() === nameOf(x).toLowerCase());
      if (same >= 0) s.templates[same] = { ...x, id: s.templates[same]!.id };
      else s.templates.push(s.templates.some((y) => y.id === x.id) ? { ...x, id: `${x.id}-${Date.now().toString(36)}` } : x);
      n += 1;
    } else if (kind === "automations" && value && typeof value === "object") {
      type Auto = { id: string; manifest?: { name?: string } };
      const holder = s.setup as unknown as { automations?: Auto[] };
      const list: Auto[] = (holder.automations ??= []);
      const x = structuredClone(value) as { id: string; manifest?: { name?: string } };
      // eigene Freigabe gilt nicht für die Firma (B1): wer sie dort ausführt, gibt sie neu frei
      delete (x as { approved?: unknown }).approved;
      const same = list.findIndex((y) => nameOf(y).toLowerCase() === nameOf(x).toLowerCase());
      if (same >= 0) list[same] = { ...x, id: list[same]!.id };
      else list.push(list.some((y) => y.id === x.id) ? { ...x, id: `${x.id}-${Date.now().toString(36)}` } : x);
      n += 1;
    }
  }
  return n;
}

/** Bezeichnungen der vorgeschlagenen Werte (für den Hinweis beim Verwalter) */
export function proposalLabels(rows: JoinRow[], keys: string[]): string[] {
  return rows.filter((r) => keys.includes(r.key)).map((r) => r.label);
}

/** Vorschlag des Kollegen übernehmen (Verwalter): Werte einsetzen, Vorschlag aus der Liste */
export function applyProposal(s: State, p: SetupProposal): number {
  const n = applyValues(s, p.values);
  if (s.graph?.proposals) s.graph.proposals = s.graph.proposals.filter((x) => x.itemId !== p.itemId);
  return n;
}

/** Ein Punkt eines Vorschlags (eine Einstellung, Vorlage, Automation; mehrere Felder einer Einstellung zusammen) */
export interface ProposalItem {
  /** Schlüssel der Werte, durch „,“ getrennt wie `JoinRow.key` */
  key: string;
  label: string;
  /** Firma (geltend) und Vorschlag, kurz */
  company: string;
  proposed: string;
}

/**
 * Punkte eines Vorschlags aus seinen Werten (gleich gruppiert wie die Zeilen beim Beitreten, `joinRows`): so lässt sich
 * je Punkt übernehmen oder verwerfen, ohne dass die Datei mehr tragen muss als die Werte
 */
export function proposalItems(s: State, p: SetupProposal): ProposalItem[] {
  const out: ProposalItem[] = [];
  const setup = (s.setup ?? {}) as unknown as Json;
  for (const [key, value] of Object.entries(p.values ?? {})) {
    const [kind, ...rest] = key.split(".");
    const id = rest.join(".");
    if (kind === "setup") {
      if (IDENTITY.has(id)) continue;
      const label = LABEL[id] ? t(LABEL[id] as "einr.key.numberScheme") : t("einr.key.other");
      const same = LABEL[id] ? out.find((x) => x.label === label) : undefined;
      if (same) {
        same.key += `,${key}`;
        continue;
      }
      out.push({ key, label, company: short(setup[id]), proposed: short(value) });
    } else if (kind === "templates" || kind === "automations") {
      const x = (value ?? {}) as { name?: string; manifest?: { name?: string }; id?: string };
      const list: { id: string; name?: string; manifest?: { name?: string } }[] = kind === "templates" ? s.templates : ((setup.automations as { id: string; manifest?: { name?: string } }[] | undefined) ?? []);
      const other = byName(list).get(nameOf(x).toLowerCase());
      const label = t(kind === "templates" ? "stand.join.template" : "stand.join.automation", { name: nameOf(x) });
      out.push({ key, label, company: other ? t("stand.join.present") : t("stand.join.missing"), proposed: other ? t("stand.join.changed") : t("stand.join.present") });
    }
  }
  return out;
}

/** Werte der gewählten Punkte */
export function itemValues(p: SetupProposal, keys: string[]): Record<string, unknown> {
  const want = new Set(keys.flatMap((k) => k.split(",")));
  return Object.fromEntries(Object.entries(p.values ?? {}).filter(([k]) => want.has(k)));
}

/**
 * Punkte erledigt (übernommen oder verworfen): aus dem Vorschlag nehmen; ohne übrige Punkte fällt er weg. Liefert den
 * Rest (null = erledigt).
 */
export function settleItems(s: State, p: SetupProposal, keys: string[]): SetupProposal | null {
  const drop = new Set(keys.flatMap((k) => k.split(",")));
  const values = Object.fromEntries(Object.entries(p.values ?? {}).filter(([k]) => !drop.has(k)));
  const rest: SetupProposal | null = Object.keys(values).length ? { ...p, values, labels: [] } : null;
  if (rest) rest.labels = proposalItems(s, rest).map((x) => x.label);
  if (s.graph?.proposals) s.graph.proposals = s.graph.proposals.flatMap((x) => (x.itemId !== p.itemId ? [x] : rest ? [rest] : []));
  return rest;
}

export { keepOwnSetup, rivalOffer } from "./einrichtung";

/**
 * Was nach dem Beitreten tatsächlich gilt (Team-Protokoll 23.11.: der Dialog meldete „beigetreten“, auch wenn nach dem
 * Abgleich weiter eine andere Einrichtung galt – z. B. die gemeinsame nicht lesbar). `ok` nur, wenn die gelesene
 * Einrichtung die gewählte ist (gleicher Ursprung); sonst die geltende, zum Anzeigen.
 */
export function joinOutcome(s: State, target: SetupDocLike): { ok: true } | { ok: false; company: string; by: string } {
  const want = (target.setup as { origin?: { at?: string } } | undefined)?.origin?.at;
  const now = s.setup?.origin;
  if (want && now?.at === want && s.graph?.docs?.setup) return { ok: true };
  return { ok: false, company: s.company.name, by: now?.name || now?.email || "" };
}

/** Beitreten hat nicht gegriffen: gemerkte Einrichtung und – falls der Abgleich ihn nicht ersetzt hat – Ort wie vorher */
export function undoJoin(d: State, target: StorageLocation, before: { joined?: JoinedSetup; storage?: StorageLocation }) {
  updatePersonalSetup(d, { joinedSetup: before.joined });
  const at = d.setup?.projectsStorage;
  if (d.setup && before.storage && at?.driveId === target.driveId && at?.itemId === target.itemId) d.setup.projectsStorage = before.storage;
}
