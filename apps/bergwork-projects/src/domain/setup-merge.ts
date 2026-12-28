// Gleichzeitige Änderungen an der Firmen-Einrichtung (einrichtung.json) zusammenführen – je Einstellung statt je
// Datei-Abschnitt (Prüfung Übernahme 21.11.2026): Vorher führte jede gleichzeitige Änderung zu „Konflikt: setup“, eine
// Übernahme fiel dabei auf den alten Verwalter zurück. Jetzt gilt:
// - Übernahme gewinnt immer gegen Änderungen des bisherigen Verwalters (Verwalter + Protokoll werden eingesetzt).
// - Eigene Einstellungen, die niemand sonst geändert hat, kommen dazu; hat jemand dieselbe Einstellung geändert, gilt
//   seine Fassung – und was nicht gespeichert wurde, steht als Hinweis mit „Anzeigen/Kopieren“ da.
// Rein (ohne Netz), damit testbar; wer überhaupt schreiben darf, entscheidet der Aufrufer (graph/exec.ts).

import { t } from "../i18n";
import "../i18n/einrichtung";
import { CLASH, merge3 } from "./doc-merge";

type Json = Record<string, unknown>;
type Entry = { at?: string; action?: string; by?: { id?: string; email?: string } };

const norm = (v: unknown): unknown => (Array.isArray(v) ? v.map(norm) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v as Json).filter(([, x]) => x !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, norm(x)])) : v);
export const sameJson = (a: unknown, b: unknown) => JSON.stringify(norm(a)) === JSON.stringify(norm(b));

// ---------------------------------------------------------------- Bezeichnungen (für Hinweise)

const SETUP_KEYS: Record<string, "einr.key.other" | `einr.key.${string}`> = {
  numberScheme: "einr.key.numberScheme",
  projectDepth: "einr.key.projectDepth",
  projectsStorage: "einr.key.projectsStorage",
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
  teamId: "einr.key.team",
  teamSource: "einr.key.team",
  teamAt: "einr.key.team",
  companyMailbox: "einr.key.companyMailbox",
  automations: "einr.key.automations",
  steward: "einr.key.steward",
  coStewards: "einr.key.coStewards",
};
/** Schlüssel, die nur Buchhaltung sind (nicht als „nicht gespeichert“ melden) */
const QUIET = new Set(["history", "origin", "presets", "completedAt", "completedBy", "consentAt", "consentBy", "tenant", "teamNotebookGraphId"]);

const setupLabel = (k: string) => t((SETUP_KEYS[k] ?? "einr.key.other") as "einr.key.other");

function valueText(v: unknown): string {
  if (v === undefined || v === null || v === "") return "–";
  if (typeof v !== "object") return String(v);
  const s = JSON.stringify(v, null, 2);
  return s.length > 1500 ? `${s.slice(0, 1500)} …` : s;
}

/** Name einer Vorlage bzw. Automation (für Hinweise) */
const nameOf = (x: unknown) => String((x as { name?: string; manifest?: { name?: string } } | undefined)?.name ?? (x as { manifest?: { name?: string } } | undefined)?.manifest?.name ?? (x as { id?: string } | undefined)?.id ?? "");

/** Lesbare Liste der Änderungen eines Eintrags (Basis → eigene Fassung), z. B. „Projektnummern“, „Vorlage „Leer““ */
export function describeChanges(base: Json | undefined, fields: Json | undefined, only?: Set<string>): { items: string[]; detail: string } {
  const items: string[] = [];
  const lines: string[] = [];
  const add = (key: string, label: string, value: unknown) => {
    if (only && !only.has(key)) return;
    if (!items.includes(label)) items.push(label);
    lines.push(`${label}: ${valueText(value)}`);
  };
  for (const top of Object.keys(fields ?? {})) {
    const b = (base?.[top] ?? undefined) as unknown;
    const f = fields![top];
    if (sameJson(b, f)) continue;
    if (top === "setup" || top === "company") {
      const bs = (b ?? {}) as Json;
      const fs = (f ?? {}) as Json;
      for (const k of new Set([...Object.keys(bs), ...Object.keys(fs)])) {
        if (QUIET.has(k) || sameJson(bs[k], fs[k])) continue;
        if (k === "automations") for (const id of changedIds(bs[k], fs[k])) add(`setup.automations.${id}`, t("einr.key.automation", { name: nameOf(byId(fs[k])[id] ?? byId(bs[k])[id]) }), byId(fs[k])[id] ?? t("einr.key.removed"));
        else add(`${top}.${k}`, top === "company" ? t("einr.key.company") : setupLabel(k), fs[k]);
      }
    } else if (top === "templates") {
      for (const id of changedIds(b, f)) add(`templates.${id}`, t("einr.key.template", { name: nameOf(byId(f)[id] ?? byId(b)[id]) }), byId(f)[id] ? nameOf(byId(f)[id]) : t("einr.key.removed"));
    }
  }
  return { items, detail: lines.join("\n\n") };
}

// ---------------------------------------------------------------- Zusammenführen

const byId = (list: unknown): Record<string, unknown> => Object.fromEntries((Array.isArray(list) ? list : []).filter((x) => x && typeof x === "object" && "id" in x).map((x) => [String((x as { id: unknown }).id), x]));
function changedIds(base: unknown, next: unknown): string[] {
  const a = byId(base);
  const b = byId(next);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((id) => !sameJson(a[id], b[id]));
}

/** Liste nach ID: eigene Änderungen auf die entfernte Fassung, sofern dort dieselbe ID unverändert ist */
function mergeList(remote: unknown, base: unknown, mine: unknown, dropped: (id: string) => void): unknown[] {
  const r = Array.isArray(remote) ? [...remote] : [];
  const rb = byId(remote);
  const bb = byId(base);
  const mb = byId(mine);
  for (const id of changedIds(base, mine)) {
    if (!sameJson(rb[id], bb[id]) && !sameJson(rb[id], mb[id])) {
      dropped(id);
      continue;
    }
    const at = r.findIndex((x) => (x as { id?: unknown })?.id !== undefined && String((x as { id: unknown }).id) === id);
    if (mb[id] === undefined) {
      if (at >= 0) r.splice(at, 1);
    } else if (at >= 0) r[at] = mb[id];
    else r.push(mb[id]);
  }
  return r;
}

const entryKey = (e: Entry) => `${e.at}|${e.action}|${e.by?.id ?? e.by?.email ?? ""}`;

export interface MergeInput {
  /** aktuelle Fassung in Microsoft 365 */
  remote: Json;
  /** eigene, vollständige Fassung (setupToDoc) */
  local: Json;
  /** Eintrag der Warteschlange: geänderte oberste Schlüssel, eigene Fassung und Basis */
  fields: Json;
  base: Json;
  /** eigene Übernahme in diesem Eintrag: Verwalter + Protokoll gewinnen gegen die entfernte Fassung */
  takeover: boolean;
}

export interface MergeResult {
  doc: Json;
  /** eigene Änderungen, die nicht gespeichert wurden (jemand anderes hat dieselbe Einstellung geändert) */
  dropped: { items: string[]; detail: string };
}

export function mergeSetupDoc({ remote, local, fields, base, takeover }: MergeInput): MergeResult {
  const out: Json = { ...remote };
  const lost = new Set<string>();
  for (const top of Object.keys(fields)) {
    if (top === "format") continue;
    if (top === "templates") {
      out.templates = mergeList(remote.templates, base.templates, local.templates, (id) => lost.add(`templates.${id}`));
      continue;
    }
    if (top !== "setup" && top !== "company") {
      if (sameJson(remote[top], base[top])) out[top] = local[top];
      continue;
    }
    const r = { ...((remote[top] ?? {}) as Json) };
    const b = (base[top] ?? {}) as Json;
    const m = (local[top] ?? {}) as Json;
    for (const k of new Set([...Object.keys(b), ...Object.keys((fields[top] ?? {}) as Json)])) {
      if (sameJson(b[k], m[k])) continue;
      if (top === "setup" && k === "history") {
        const seen = new Set(((r.history as Entry[] | undefined) ?? []).map(entryKey));
        const extra = ((m.history as Entry[] | undefined) ?? []).filter((e) => !seen.has(entryKey(e)));
        r.history = [...((r.history as Entry[] | undefined) ?? []), ...extra].sort((x, y) => String(x.at).localeCompare(String(y.at)));
        continue;
      }
      if (top === "setup" && k === "steward" && takeover) {
        r.steward = m.steward;
        continue;
      }
      if (top === "setup" && k === "automations") {
        r.automations = mergeList(r.automations, b.automations, m.automations, (id) => lost.add(`setup.automations.${id}`));
        continue;
      }
      // je Eintrag zusammenführen: Felder, die diese App nicht kennt (neuere Fassung), bleiben; hat jemand anderes
      // dieselbe Einstellung anders geändert, bleibt seine Fassung
      const v = merge3(b[k], m[k], r[k]);
      if (v === CLASH) {
        if (!QUIET.has(k)) lost.add(`${top}.${k}`);
        continue;
      }
      if (v === undefined) delete r[k];
      else r[k] = v;
    }
    out[top] = r;
  }
  return { doc: out, dropped: lost.size ? describeChanges(base, fields, lost) : { items: [], detail: "" } };
}
