// Statusmodell: frei benannte Status (Name, Symbol, Farbe, Reihenfolge) mit fester Grundart und einzeln
// überschreibbaren Eigenschaften (VERALLGEMEINERUNG.md §3). Code rechnet nur über Grundart und Eigenschaften,
// nie über den Namen. Ebenen: Unternehmen (`setup.workflow`) → Vorlage (`template.buckets`) → Projekt (Buckets, kopiert).

import { DATA_TEXTS, dataText, defaultStatusNames } from "../i18n";
import { deriveCompanyStorage } from "./company-storage";
import { storageLabel } from "./workspace";
import type { Bucket, ProjectTemplate, State, StatusDef, StatusFlag, StatusKind, TaskColor } from "./types";
import { t as tr } from "../i18n";
import { migrateMailCategories } from "./mail-tools";
import { migrateAbsence } from "./regional";

export type StatusResult = { ok: true } | { ok: false; reason: string };

export const STATUS_KINDS: StatusKind[] = ["open", "active", "waiting", "done", "canceled"];
export const STATUS_FLAGS: StatusFlag[] = ["countsDone", "countsTotal", "actionable", "parksProject", "reminders", "stopsTimer", "review"];

interface KindInfo {
  icon: string;
  color: TaskColor;
  flags: Record<StatusFlag, boolean>;
  /** Planner-percentComplete */
  planner: 0 | 50 | 100;
}

// „Beendet Zeit“ ist im Standard von den anderen Eigenschaften abgeleitet (`flagOf`); hier der Wert ohne Überschreibungen
// „Prüfung“ ist nie Standard einer Grundart (jeder Status kann Prüfstatus sein)
const F = (countsDone: boolean, countsTotal: boolean, actionable: boolean, parksProject: boolean, reminders: boolean) => ({ countsDone, countsTotal, actionable, parksProject, reminders, stopsTimer: !actionable || !countsTotal || countsDone, review: false });

/** Standard je Grundart (Tabelle §3.2) */
export const KIND_INFO: Record<StatusKind, KindInfo> = {
  open: { icon: "circle", color: "default", flags: F(false, true, true, false, true), planner: 0 },
  active: { icon: "circle-dot", color: "blue", flags: F(false, true, true, false, true), planner: 50 },
  waiting: { icon: "clock-3", color: "orange", flags: F(false, true, false, true, true), planner: 50 },
  done: { icon: "circle-check", color: "green", flags: F(true, true, false, false, false), planner: 100 },
  canceled: { icon: "circle-slash", color: "grey", flags: F(false, false, false, false, false), planner: 100 },
};

/** Wert einer Eigenschaft: eigener Wert oder Standard (ohne Status: wie „offen“) */
export function flagOf(st: Pick<StatusDef, "kind" | StatusFlag> | undefined, flag: StatusFlag): boolean {
  return st?.[flag] ?? defaultFlag(st, flag);
}

/**
 * Standard einer Eigenschaft: der Grundart; „Beendet Zeit“ folgt den übrigen Eigenschaften des Status (nicht
 * handlungsfähig, erledigt oder nicht mitzählend beendet laufende Zeit) – so bleibt ein „In Produktion“
 * (`active`, nicht handlungsfähig) ohne eigene Einstellung beim bisherigen Verhalten.
 */
export function defaultFlag(st: Pick<StatusDef, "kind" | StatusFlag> | undefined, flag: StatusFlag): boolean {
  if (flag === "stopsTimer") return !flagOf(st, "actionable") || !flagOf(st, "countsTotal") || flagOf(st, "countsDone");
  return KIND_INFO[st?.kind ?? "open"].flags[flag];
}

export const statusIcon = (st: Pick<StatusDef, "kind" | "icon">) => st.icon ?? KIND_INFO[st.kind].icon;
export const statusColor = (st: Pick<StatusDef, "kind" | "color">): TaskColor => st.color ?? KIND_INFO[st.kind].color;

/** Startstatus darf weder erledigt noch verworfen sein */
export const canBeDefault = (st: Pick<StatusDef, "kind" | StatusFlag>) => st.kind !== "done" && st.kind !== "canceled" && !flagOf(st, "countsDone");

/** Planner-Fortschritt: erledigt/verworfen 100, offen 0, sonst 50 */
export function plannerPercent(st: Pick<StatusDef, "kind" | StatusFlag> | undefined): 0 | 50 | 100 {
  if (!st) return 0;
  if (flagOf(st, "countsDone")) return 100;
  return KIND_INFO[st.kind].planner === 100 ? 100 : st.kind === "open" ? 0 : 50;
}

/** To-Do-Status: Offenes vor dem Startstatus gilt als zurückgestellt (`deferred`) */
export function todoStatus(list: StatusDef[], st: StatusDef | undefined): "notStarted" | "inProgress" | "waitingOnOthers" | "completed" | "deferred" {
  if (!st) return "notStarted";
  if (flagOf(st, "countsDone") || st.kind === "canceled") return "completed";
  if (st.kind === "waiting") return "waitingOnOthers";
  if (st.kind === "active") return "inProgress";
  const start = list.findIndex((x) => x.isDefault);
  return start >= 0 && list.indexOf(st) >= 0 && list.indexOf(st) < start ? "deferred" : "notStarted";
}

/** Status für einen To-Do-Status (Gegenrichtung); `current` bleibt, wenn er schon passt */
export function statusForTodo<T extends StatusDef>(list: T[], status: string, current?: T): T | undefined {
  if (current && todoStatus(list, current) === status) return current;
  const start = list.find((x) => x.isDefault) ?? list.find(canBeDefault);
  const pick = (fn: (x: T) => boolean) => list.find(fn);
  switch (status) {
    case "completed":
      return pick((x) => flagOf(x, "countsDone"));
    case "waitingOnOthers":
      return pick((x) => x.kind === "waiting") ?? start;
    case "inProgress":
      return pick((x) => x.kind === "active" && flagOf(x, "actionable")) ?? pick((x) => x.kind === "active") ?? start;
    case "deferred":
      return pick((x) => todoStatus(list, x) === "deferred") ?? start;
    default:
      return start;
  }
}

// ---------------------------------------------------------------- Namen

export function defaultKindLabel(kind: StatusKind): string {
  switch (kind) {
    case "open":
      return tr("status.kindOpen");
    case "active":
      return tr("status.kindActive");
    case "waiting":
      return tr("status.kindWaiting");
    case "done":
      return tr("status.kindDone");
    case "canceled":
      return tr("status.kindCanceled");
  }
}

/** Name einer Grundart: Unternehmenseinstellung, sonst Standardname in Nutzersprache */
export function kindLabel(kind: StatusKind, s?: Pick<State, "setup">): string {
  return s?.setup?.kindLabels?.[kind]?.trim() || defaultKindLabel(kind);
}

export function flagLabel(flag: StatusFlag | "isDefault"): string {
  switch (flag) {
    case "countsDone":
      return tr("status.flagCountsDone");
    case "countsTotal":
      return tr("status.flagCountsTotal");
    case "actionable":
      return tr("status.flagActionable");
    case "parksProject":
      return tr("status.flagParksProject");
    case "reminders":
      return tr("status.flagReminders");
    case "stopsTimer":
      return tr("status.flagStopsTimer");
    case "review":
      return tr("approval.flagReview");
    case "isDefault":
      return tr("status.isDefault");
  }
}

export function flagTip(flag: StatusFlag | "isDefault"): string {
  switch (flag) {
    case "countsDone":
      return tr("status.tipCountsDone");
    case "countsTotal":
      return tr("status.tipCountsTotal");
    case "actionable":
      return tr("status.tipActionable");
    case "parksProject":
      return tr("status.tipParksProject");
    case "reminders":
      return tr("status.tipReminders");
    case "stopsTimer":
      return tr("status.tipStopsTimer");
    case "review":
      return tr("approval.tipReview");
    case "isDefault":
      return tr("status.tipIsDefault");
  }
}

// ---------------------------------------------------------------- Standardablauf

/** Eingebauter Standard (Voreinstellung = die sechs Buckets aus Florians Büro), Namen in Nutzersprache */
export function defaultWorkflow(): StatusDef[] {
  const n = defaultStatusNames();
  return [
    { name: n.backlog, kind: "open", icon: "circle-dashed", color: "grey" },
    { name: n.todo, kind: "open", isDefault: true },
    { name: n.inProgress, kind: "active" },
    { name: n.waiting, kind: "waiting" },
    { name: n.review, kind: "active", icon: "eye", color: "purple", review: true },
    { name: n.done, kind: "done" },
  ];
}

/** Ablauf für Projekte ohne Vorlage: Unternehmensstandard oder eingebauter Standard (Kopie, Lücken gefüllt) */
export function companyWorkflow(s: Pick<State, "setup">): StatusDef[] {
  return completeWorkflow(companyWorkflowAsSaved(s));
}

/** Unternehmensablauf, wie er eingestellt ist (Editor) – mit Lücken, die erst neue Projekte füllen */
export function companyWorkflowAsSaved(s: Pick<State, "setup">): StatusDef[] {
  const list = s.setup?.workflow;
  return list?.length ? list.map(copyDef) : defaultWorkflow();
}

/** Nur die Statusfelder (ohne ID, Projekt, Graph) */
export function copyDef(st: StatusDef): StatusDef {
  const out: StatusDef = { name: st.name, kind: st.kind };
  for (const k of DEF_KEYS) if (k !== "name" && k !== "kind" && st[k] !== undefined) (out as unknown as Record<string, unknown>)[k] = st[k];
  return out;
}

const DEF_KEYS = ["name", "icon", "color", "kind", ...STATUS_FLAGS, "isDefault"] as const satisfies readonly (keyof StatusDef)[];

// ---------------------------------------------------------------- Invarianten und Bearbeiten

/**
 * Lücken eines Ablaufs: kein Status zählt als erledigt, keiner taugt als Startstatus. Beim Bearbeiten sperrt das nichts
 * (Zwischenstände wie bei Planner/Jira erlaubt, Rückmeldung 23.11.); Vorlage und Unternehmensablauf füllen die Lücken beim
 * Anlegen eines Projekts (`completeWorkflow`), der Editor zeigt das am Status. Leerer Ablauf = keine Lücke (dann gilt
 * der Unternehmensablauf).
 *  - `doneAt`: dieser Status (der letzte, der nicht der einzige Startstatus ist, nicht verworfen) wird erledigt
 *    (Grundart, damit Unternehmensansicht, Planner und API ihn wie jeden erledigten finden)
 *  - `addDone`: es gibt keinen solchen, ein Status „Abgeschlossen“ kommt ans Ende
 *  - `addStart`: kein Status taugt als Start, „Zu erledigen“ kommt an den Anfang
 */
export function workflowGaps(list: Pick<StatusDef, "kind" | StatusFlag>[]): { doneAt?: number; addDone?: true; addStart?: true } {
  const out: { doneAt?: number; addDone?: true; addStart?: true } = {};
  if (!list.length) return out;
  if (!list.some((x) => flagOf(x, "countsDone"))) {
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i]!.kind !== "canceled" && list.some((x, j) => j !== i && canBeDefault(x))) {
        out.doneAt = i;
        break;
      }
    }
    if (out.doneAt === undefined) out.addDone = true;
  }
  if (!list.some(canBeDefault)) out.addStart = true;
  return out;
}

/** Ablauf mit gefüllten Lücken (`workflowGaps`), Kopie; `shift` = um so viel rücken Indizes (Vorlagenaufgaben) */
export function completeWorkflowShift(list: StatusDef[]): { list: StatusDef[]; shift: number } {
  const out = list.map(copyDef);
  const gaps = workflowGaps(out);
  if (gaps.doneAt !== undefined) applyPatch(out[gaps.doneAt]!, { kind: "done" });
  const builtIn = defaultWorkflow();
  if (gaps.addDone) out.push(copyDef(builtIn.find((x) => x.kind === "done")!));
  if (gaps.addStart) out.unshift(copyDef(builtIn.find((x) => x.isDefault)!));
  if (out.length) normalizeDefault(out);
  return { list: out, shift: gaps.addStart ? 1 : 0 };
}

export const completeWorkflow = (list: StatusDef[]): StatusDef[] => completeWorkflowShift(list).list;

/** Genau ein Startstatus: der markierte, sonst erster offener handlungsfähiger, sonst erster möglicher */
export function normalizeDefault(list: StatusDef[]): void {
  const keep = list.find((x) => x.isDefault && canBeDefault(x)) ?? list.find((x) => x.kind === "open" && canBeDefault(x) && flagOf(x, "actionable")) ?? list.find(canBeDefault);
  for (const x of list) {
    if (x === keep) x.isDefault = true;
    else if (x.isDefault !== undefined) delete x.isDefault;
  }
}

export type StatusPatch = Partial<Pick<StatusDef, "name" | "icon" | "color" | "kind">> & Partial<Record<StatusFlag, boolean>> & { isDefault?: true };

/** Änderung auf einen Status anwenden. Neue Grundart setzt die Eigenschaften auf deren Standard zurück. */
function applyPatch(st: StatusDef, patch: StatusPatch) {
  if (patch.name !== undefined && patch.name.trim()) st.name = patch.name.trim();
  if ("icon" in patch) {
    if (patch.icon) st.icon = patch.icon;
    else delete st.icon;
  }
  if ("color" in patch) {
    if (patch.color) st.color = patch.color;
    else delete st.color;
  }
  if (patch.kind && patch.kind !== st.kind) {
    st.kind = patch.kind;
    for (const f of STATUS_FLAGS) delete st[f];
  }
  for (const f of STATUS_FLAGS) {
    const v = patch[f];
    if (v !== undefined) st[f] = v;
  }
  // Geänderte Eigenschaften nur als Abweichung vom Standard speichern („Beendet Zeit“ zuletzt, sein Standard hängt an den anderen)
  for (const f of STATUS_FLAGS) {
    if (patch[f] === undefined) continue;
    delete st[f];
    if (patch[f] !== defaultFlag(st, f)) st[f] = patch[f];
  }
}

/**
 * Status `index` einer Liste ändern (Projekt-Buckets, Vorlage, Unternehmensablauf); der Startstatus wird nachgezogen.
 * Sperrt nie wegen Lücken im Ablauf (`workflowGaps`) – nur ein erledigter Status kann nicht Startstatus werden.
 * Bestätigt einen geratenen Status.
 */
export function patchStatusList(list: (StatusDef & { unconfirmed?: boolean })[], index: number, patch: StatusPatch): StatusResult {
  const target = list[index];
  if (!target) return { ok: false, reason: tr("tasks.notFound") };
  const next = list.map(copyDef);
  applyPatch(next[index]!, patch);
  if (patch.isDefault) {
    if (!canBeDefault(next[index]!)) return { ok: false, reason: tr("status.defaultNotDone") };
    next.forEach((x, i) => i !== index && delete x.isDefault);
    next[index]!.isDefault = true;
  }
  normalizeDefault(next);
  list.forEach((x, i) => assignDef(x, next[i]!));
  if (patch.kind || STATUS_FLAGS.some((f) => f in patch)) delete target.unconfirmed;
  return { ok: true };
}

/** Statusfelder von `from` übernehmen (nur geänderte schreiben – schont Immer-Entwürfe und Undo-Patches) */
export function assignDef(to: StatusDef, from: StatusDef) {
  const rec = to as unknown as Record<string, unknown>;
  const src = from as unknown as Record<string, unknown>;
  for (const k of DEF_KEYS) {
    if (src[k] === undefined) {
      if (rec[k] !== undefined) delete rec[k];
    } else if (rec[k] !== src[k]) rec[k] = src[k];
  }
}

/** Reihenfolge ändern; liefert die Umrechnung alter → neuer Index (für Vorlagenaufgaben) */
export function moveInList<T>(list: T[], from: number, to: number): (i: number) => number {
  const order = list.map((_, i) => i);
  const [item] = list.splice(from, 1);
  const [o] = order.splice(from, 1);
  list.splice(to, 0, item!);
  order.splice(to, 0, o!);
  return (i) => order.indexOf(i);
}

// ---------------------------------------------------------------- Vorlagen-Ablauf (Aufgaben verweisen per Index)

/** Neuer Status: nach `after`, sonst vor den ersten erledigten/verworfenen (wie Projekt und Unternehmen) */
export function addTemplateStatus(t: ProjectTemplate, def: StatusDef, after?: number): number {
  const end = t.buckets.findIndex((b) => b.kind === "done" || b.kind === "canceled" || flagOf(b, "countsDone"));
  const at = after === undefined ? (end < 0 ? t.buckets.length : end) : after + 1;
  const { isDefault: _, ...rest } = copyDef(def);
  t.buckets.splice(at, 0, rest);
  for (const task of t.tasks) if (task.bucket >= at) task.bucket += 1;
  return at;
}

export function moveTemplateStatus(t: ProjectTemplate, from: number, to: number) {
  if (from === to || to < 0 || to >= t.buckets.length) return;
  const remap = moveInList(t.buckets, from, to);
  for (const task of t.tasks) task.bucket = remap(task.bucket);
}

/** Status aus der Vorlage löschen; Aufgaben darin wandern nach `target` */
export function deleteTemplateStatus(t: ProjectTemplate, index: number, target: number | null): StatusResult {
  if (t.tasks.some((x) => x.bucket === index) && (target === null || target === index || !t.buckets[target])) return { ok: false, reason: tr("tasks.chooseTargetBucket") };
  for (const task of t.tasks) {
    const b = task.bucket === index ? target! : task.bucket;
    task.bucket = b > index ? b - 1 : b;
  }
  t.buckets.splice(index, 1);
  normalizeDefault(t.buckets);
  return { ok: true };
}

/** Standardablauf des Unternehmens bearbeiten (legt beim ersten Mal eine Kopie des eingebauten Standards an) */
export function editWorkflow(s: State, fn: (list: StatusDef[]) => StatusResult | void): StatusResult {
  if (!s.setup) return { ok: false, reason: tr("tasks.notFound") };
  const list = s.setup.workflow?.length ? s.setup.workflow : companyWorkflowAsSaved(s);
  const r = fn(list) ?? { ok: true };
  if (r.ok) s.setup.workflow = list;
  return r;
}

export function deleteWorkflowStatus(list: StatusDef[], index: number): StatusResult {
  if (!list[index]) return { ok: false, reason: tr("tasks.notFound") };
  list.splice(index, 1);
  normalizeDefault(list);
  return { ok: true };
}

// ---------------------------------------------------------------- Raten (nur fremde Planner-Buckets) und Migration

/**
 * Grundart eines Buckets, den Bergwork noch nicht kennt (Planner-Plan ohne Eintrag in projekt.json): nur ein
 * **Vorschlag** (`unconfirmed`), den jemand im Board bestätigt. Erkennt allgemeine Wörter in Deutsch und Englisch.
 */
export function guessStatus(name: string, index: number, count: number): Pick<StatusDef, "kind"> & { unconfirmed: true } {
  const n = name.toLowerCase();
  const kind: StatusKind = /erledigt|fertig|abgeschlossen|done|complete|finished|closed/.test(n) // overfit-ok: nur Vorschlag für fremde Pläne, wird bestätigt
    ? "done"
    : /verworfen|abgebrochen|cancel|discard/.test(n) // overfit-ok: nur Vorschlag
      ? "canceled"
      : /wartet|warten|waiting|blocked|on hold/.test(n) // overfit-ok: nur Vorschlag
        ? "waiting"
        : /arbeit|progress|doing|prüf|review/.test(n) // overfit-ok: nur Vorschlag
          ? "active"
          : /todo|to do|offen|backlog|open|später|later/.test(n) // overfit-ok: nur Vorschlag
            ? "open"
            : index === count - 1 && count > 2
              ? "done"
              : index === 0
                ? "open"
                : "active";
  return { kind, unconfirmed: true };
}

/** Feste Bucketklasse bis Datenstand 2 */
export type LegacyClass = "backlog" | "todo" | "in_progress" | "waiting_external" | "review" | "completed";

/** Alte Klasse → Status, der gleich aussieht und gleich rechnet (§3.4) */
export function fromLegacyClass(cls: LegacyClass | string): Omit<StatusDef, "name"> {
  switch (cls) {
    case "backlog":
      return { kind: "open", icon: "circle-dashed", color: "grey" };
    case "in_progress":
      return { kind: "active" };
    case "waiting_external":
      return { kind: "waiting" };
    case "review":
      return { kind: "active", icon: "eye", color: "purple", review: true };
    case "completed":
      return { kind: "done" };
    default:
      return { kind: "open" };
  }
}

type MaybeLegacy = Partial<StatusDef> & { name: string; cls?: string };

/** Liste alter oder gemischter Status in das neue Modell bringen (idempotent); erster `todo` wird Startstatus */
export function migrateDefs<T extends MaybeLegacy>(list: T[]): void {
  if (!list.some((x) => x.cls !== undefined || !x.kind)) return;
  const firstTodo = list.find((x) => x.cls === "todo" && !x.kind);
  for (const x of list) {
    if (!x.kind) Object.assign(x, fromLegacyClass(x.cls ?? "todo"));
    delete x.cls;
  }
  if (firstTodo && !list.some((x) => x.isDefault)) firstTodo.isDefault = true;
  normalizeDefault(list as StatusDef[]);
}

/** Katalogschlüssel → Datentext (#302, #347): „common.projects“ → „Projekte“; auch als Teil (`*setup.incomingFolder*`) */
const dataKey = (flags = "") => new RegExp(DATA_TEXTS.map(([k]) => k.replace(/\./g, "\\.")).sort((a, b) => b.length - a.length).join("|"), flags);
const fixKeys = (v: string) => v.replace(dataKey("g"), (k) => {
  const [key, de, en] = DATA_TEXTS.find((x) => x[0] === k)!;
  return dataText(key, de, en);
});
const compactSite = (name: string) => name.replace(/[^A-Za-z0-9]/g, "");

/**
 * Datennamen, die als unübersetzter Schlüssel gespeichert wurden (t() vor dem Laden der Texte), auf den echten Namen
 * setzen; idempotent. Läuft auf dem **Endstand** jedes Ladewegs: Schnappschuss (`migrateState`), nach dem Nachspielen
 * des Journals (platform/persist.ts) und nach einrichtung.json (graph/docs.ts `applySetupDoc`). Nur der eigene Zustand,
 * nichts wird nach außen geschrieben: Ordner, die es in Microsoft 365 schon gibt (`graph`), behalten ihren Namen, Pfade
 * bleiben (sie nennen echte Ordner).
 */
export function repairDataKeys(s: State): void {
  const isKey = dataKey();
  // nur bei einem Treffer schreiben: ohne Schlüssel ändert die Reparatur nichts (auch keinen Entwurf im Abgleich)
  const fixField = <T extends object>(o: T | null | undefined, f: keyof T & string) => {
    const v = o?.[f];
    if (o && typeof v === "string" && isKey.test(v)) (o as Record<string, unknown>)[f] = fixKeys(v);
  };
  // Site und Bibliothek sind Anzeigenamen; die geratene Adresse „/sites/commonprojects/“ (sharePointLibrary mit dem
  // Schlüssel als Site) gibt es nirgends – sie folgt dem Namen wie bei der Hauptablage. Brotkrumen: nur Site/Bibliothek.
  const fixLoc = (loc: { site?: string; library?: string; url?: string; crumbs?: string[] } | null | undefined) => {
    if (!loc || typeof loc !== "object") return;
    for (const f of ["site", "library"] as const) {
      const v = loc[f];
      if (typeof v !== "string" || !isKey.test(v)) continue;
      const next = fixKeys(v);
      if (f === "site" && typeof loc.url === "string") loc.url = loc.url.replace(`/sites/${compactSite(v)}/`, `/sites/${compactSite(next)}/`);
      loc[f] = next;
    }
    // nur bei einem Treffer neu zuweisen: der Abgleich (applySetupDoc) soll ohne Schlüssel nichts ändern
    if (Array.isArray(loc.crumbs) && loc.crumbs.slice(0, 2).some((c) => typeof c === "string" && isKey.test(c))) loc.crumbs = loc.crumbs.map((c, i) => (i < 2 && typeof c === "string" ? fixKeys(c) : c));
  };
  const setup = s.setup as unknown as Record<string, unknown> | undefined;
  if (setup) {
    for (const v of Object.values(setup)) if (v && typeof v === "object" && ("library" in v || "site" in v)) fixLoc(v as { library?: string });
    fixField(setup, "inboxPattern");
    const rule = setup.attachmentRule as { path?: string } | undefined;
    fixField(rule, "path");
    const walk = (list: unknown) => {
      for (const f of Array.isArray(list) ? (list as { name?: string; children?: unknown }[]) : []) {
        fixField(f, "name");
        walk(f.children);
      }
    };
    walk(setup.folders);
  }
  for (const r of s.fileRoots ?? []) {
    // Anzeige des Orts: aus der Ablage abgeleitet (storageLabel) → neu ableiten, sonst nur die Schlüssel ersetzen
    const derived = r.storage && typeof r.location === "string" && r.location === storageLabel(r.storage);
    fixLoc(r.storage);
    fixLoc(r.storageFallback);
    if (typeof r.location === "string" && isKey.test(r.location)) r.location = derived && r.storage ? storageLabel(r.storage) : fixKeys(r.location);
    if (r.kind === "company") fixField(r, "label");
  }
  // Werte der Automationen (z. B. „Anhänge ablegen“ `values.path`): gelten statt attachmentRule, sobald die Automation
  // existiert (workspace.ts ruleOf/legacyFilingOff) – Unternehmen, persönlich, Projekt, Vorlage samt Overrides.
  // Die Freigabe (fingerprint: Code + Manifest) bleibt davon unberührt.
  const fixValues = (o: { values?: Record<string, unknown> } | null | undefined) => {
    const vals = o?.values;
    if (vals && typeof vals === "object") for (const k of Object.keys(vals)) fixField(vals, k);
  };
  const fixAutos = (list: unknown, overrides?: unknown) => {
    for (const d of Array.isArray(list) ? (list as { values?: Record<string, unknown> }[]) : []) fixValues(d);
    if (overrides && typeof overrides === "object") for (const o of Object.values(overrides as Record<string, { values?: Record<string, unknown> }>)) fixValues(o);
  };
  fixAutos(setup?.automations);
  for (const p of Object.values(s.personalSetup ?? {})) fixAutos(p?.automations);
  for (const p of s.projects ?? []) fixAutos(p.automations, p.automationOverrides);
  for (const tpl of s.templates ?? []) fixAutos(tpl.automations, tpl.automationOverrides);
  for (const g of s.projectGroups ?? []) fixLoc(g.storage);
  for (const p of Object.values(s.personalSetup ?? {})) for (const f of p?.projectFolders ?? []) fixLoc(f.storage);
  for (const f of s.mailFolders ?? []) if (!f.graph) fixField(f, "name");
  for (const x of s.sections ?? []) if (!x.graph) fixField(x, "name");
}

/**
 * Gespeicherten Zustand (localStorage, state.json) auf Datenstand 3 bringen: Bucketklasse → Grundart + Symbol/Farbe
 * (Aussehen und Rechnung unverändert), je Projekt genau ein Startstatus. Idempotent.
 */
export function migrateState(s: State): State {
  const byProject = new Map<string, Bucket[]>();
  for (const b of s.buckets) byProject.set(b.projectId, [...(byProject.get(b.projectId) ?? []), b]);
  for (const list of byProject.values()) migrateDefs(list.sort((a, b) => a.order - b.order));
  for (const t of s.templates ?? []) migrateDefs(t.buckets);
  if (s.setup?.workflow) migrateDefs(s.setup.workflow);
  // Verallgemeinerung (Paket 3/4): Outlook-Hauptkategorien – idempotent
  migrateMailCategories(s);
  deriveCompanyStorage(s);
  // Paket 6: Abwesenheit nicht mehr am Titel
  migrateAbsence(s);
  // #302/#347: Datennamen als unübersetzter Schlüssel gespeichert (vor dem Laden der Texte) – reparieren
  repairDataKeys(s);
  (s as { version: number }).version = 3;
  return s;
}
