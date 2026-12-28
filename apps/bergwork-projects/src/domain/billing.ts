// Datengrundlage für Rechnung und Kalkulation – bewusst kein Rechnungsmodul (das macht externe Software).
// Leistungen (Tätigkeitsarten), Stundensätze (gültig ab, je Person/Rolle/Projekt/Leistung), Budgets je Projekt,
// Abrechnungsstatus je Segment und ein stabiles Exportformat. Alles optional: ohne Einrichtung gibt es einfach
// keine Beträge. Siehe docs/ZEITEN-ANALYTICS.md.

import type { ActivityInterval, BillingSetup, BudgetPosition, ID, ProjectBudget, Rate, ServiceType, State } from "./types";
import { currencyOf } from "./regional";
import { uid } from "./id";
import { ensureSetup } from "./onboarding";
import { dayKey } from "./dates";
import { t as tr } from "../i18n";
import { fmtNumber } from "../i18n/format";
import { findIn, rawItems, where } from "./draft";
import { memoOn, projectIndex } from "./indexes";

export const EMPTY_BILLING: BillingSetup = { serviceTypes: [], rates: [], costCenters: [], defaultBillable: true };

export function billingSetup(s: State): BillingSetup {
  return s.setup?.billing ?? EMPTY_BILLING;
}

export function ensureBilling(s: State): BillingSetup {
  const setup = ensureSetup(s);
  setup.billing ??= structuredClone(EMPTY_BILLING);
  return setup.billing;
}

// ---------------------------------------------------------------- Leistungen

export function serviceType(s: State, id: ID | undefined): ServiceType | undefined {
  return id ? billingSetup(s).serviceTypes.find((x) => x.id === id) : undefined;
}

export function addServiceType(s: State, input: Partial<Omit<ServiceType, "id">> & { name: string }): ID {
  const id = uid("svc");
  ensureBilling(s).serviceTypes.push({ id, billable: true, ...input, name: input.name.trim() });
  return id;
}

export function updateServiceType(s: State, id: ID, patch: Partial<Omit<ServiceType, "id">>) {
  const x = ensureBilling(s).serviceTypes.find((t) => t.id === id);
  if (x) Object.assign(x, patch);
}

/** Löschen; schon gebuchte Leistungen werden nur archiviert (Segmente behalten ihre Zuordnung) */
export function removeServiceType(s: State, id: ID): "removed" | "archived" {
  const b = ensureBilling(s);
  const used = rawItems(s.activities).some((a) => a.serviceTypeId === id) || s.projects.some((p) => p.budget?.positions?.some((x) => x.serviceTypeId === id));
  if (used) {
    updateServiceType(s, id, { archived: true });
    return "archived";
  }
  b.serviceTypes = b.serviceTypes.filter((t) => t.id !== id);
  b.rates = b.rates.filter((r) => r.serviceTypeId !== id);
  return "removed";
}

// ---------------------------------------------------------------- Stundensätze

export function addRate(s: State, input: Omit<Rate, "id">): ID {
  const id = uid("rate");
  ensureBilling(s).rates.push({ id, ...input });
  return id;
}

export function updateRate(s: State, id: ID, patch: Partial<Omit<Rate, "id">>) {
  const r = ensureBilling(s).rates.find((x) => x.id === id);
  if (!r) return;
  Object.assign(r, patch);
  for (const k of ["projectId", "personId", "role", "serviceTypeId"] as const) if (r[k] === "" || r[k] === undefined) delete r[k];
}

export function removeRate(s: State, id: ID) {
  const b = ensureBilling(s);
  b.rates = b.rates.filter((r) => r.id !== id);
}

/** Wie spezifisch ein Satz ist (Projekt > Person > Leistung > Rolle) */
const WEIGHT = { projectId: 8, personId: 4, serviceTypeId: 2, role: 1 } as const;

/** Passender Stundensatz eines Segments an seinem Tag; undefined = keiner hinterlegt */
/** Tag (lokal) eines Zeitpunkts – für Auswertungen über Zehntausende Segmente zwischengespeichert */
const days = new Map<string, string>();
function dayOfIso(iso: string): string {
  let d = days.get(iso);
  if (d === undefined) {
    if (days.size > 200_000) days.clear();
    days.set(iso, (d = dayKey(iso)));
  }
  return d;
}

export function rateFor(s: State, a: Pick<ActivityInterval, "userId" | "projectId" | "serviceTypeId" | "start">, kind: Rate["kind"] = "sell"): Rate | undefined {
  const day = dayOfIso(a.start);
  const role = s.people.find((p) => p.id === a.userId)?.title;
  let best: { r: Rate; w: number } | undefined;
  for (const r of billingSetup(s).rates) {
    if (r.kind !== kind || r.validFrom > day) continue;
    if (r.projectId && r.projectId !== a.projectId) continue;
    if (r.personId && r.personId !== a.userId) continue;
    if (r.serviceTypeId && r.serviceTypeId !== a.serviceTypeId) continue;
    if (r.role && r.role !== role) continue;
    const w = (r.projectId ? WEIGHT.projectId : 0) + (r.personId ? WEIGHT.personId : 0) + (r.serviceTypeId ? WEIGHT.serviceTypeId : 0) + (r.role ? WEIGHT.role : 0);
    if (!best || w > best.w || (w === best.w && r.validFrom > best.r.validFrom)) best = { r, w };
  }
  return best?.r;
}

// ---------------------------------------------------------------- Budgets

/** Budget eines Projekts; ohne eigenes die Vorgabe der Vorlage */
export function budgetOf(s: State, projectId: ID): { budget: ProjectBudget | undefined; from: "project" | "template" | null } {
  const p = projectIndex(s)?.get(projectId) ?? s.projects.find((x) => x.id === projectId);
  if (p?.budget) return { budget: p.budget, from: "project" };
  const tpl = p?.templateId ? s.templates.find((t) => t.id === p.templateId)?.budget : undefined;
  return tpl ? { budget: tpl, from: "template" } : { budget: undefined, from: null };
}

/** Budget ändern; beim ersten Ändern wird die Vorlagen-Vorgabe übernommen */
export function setBudget(s: State, projectId: ID, patch: Partial<ProjectBudget>) {
  const p = s.projects.find((x) => x.id === projectId);
  if (!p) return;
  p.budget ??= structuredClone(budgetOf(s, projectId).budget ?? {});
  Object.assign(p.budget, patch);
  for (const k of Object.keys(p.budget) as (keyof ProjectBudget)[]) if (p.budget[k] === undefined || (p.budget[k] as unknown) === "") delete p.budget[k];
}

export function addBudgetPosition(s: State, projectId: ID, input: Omit<BudgetPosition, "id">): ID {
  const id = uid("pos");
  setBudget(s, projectId, {});
  const p = s.projects.find((x) => x.id === projectId);
  if (p?.budget) (p.budget.positions ??= []).push({ id, ...input });
  return id;
}

export function updateBudgetPosition(s: State, projectId: ID, id: ID, patch: Partial<Omit<BudgetPosition, "id">>) {
  setBudget(s, projectId, {});
  const x = s.projects.find((p) => p.id === projectId)?.budget?.positions?.find((q) => q.id === id);
  if (x) Object.assign(x, patch);
}

export function removeBudgetPosition(s: State, projectId: ID, id: ID) {
  setBudget(s, projectId, {});
  const b = s.projects.find((p) => p.id === projectId)?.budget;
  if (b?.positions) b.positions = b.positions.filter((q) => q.id !== id);
}

/** Summe der Positionen (Stunden, Betrag) – sonst die Gesamtangaben */
export function budgetTotals(b: ProjectBudget | undefined): { hours?: number; amount?: number } {
  if (!b) return {};
  const pos = b.positions ?? [];
  const hours = b.hours ?? (pos.some((x) => x.hours) ? pos.reduce((n, x) => n + (x.hours ?? 0), 0) : undefined);
  const amount = b.amount ?? (pos.some((x) => x.amount) ? pos.reduce((n, x) => n + (x.amount ?? 0), 0) : undefined);
  return { hours, amount };
}

// ---------------------------------------------------------------- Segmente

/** Abrechenbar: Segment > internes Projekt (nie) > Leistung > Unternehmensstandard; nicht zugeordnete Zeit nie */
/**
 * Abrechenbar je Segment, gemerkt solange Einrichtung (Leistungen), Projekte (Budget) und Vorlagen gleich bleiben –
 * Auswertungen fragen es für Zehntausende Segmente mehrmals. Entwürfe/Tests rechnen direkt.
 */
const billableRoot = new WeakMap<object, unknown>();
let lastBillable: { s: State; cache: WeakMap<ActivityInterval, boolean> | null } | null = null;
export function isBillable(s: State, a: ActivityInterval): boolean {
  if (lastBillable?.s !== s) lastBillable = { s, cache: memoOn(billableRoot, [s.setup, s.projects, s.templates], "", () => new WeakMap<ActivityInterval, boolean>()) };
  const cache = lastBillable.cache;
  if (!cache) return billableRaw(s, a);
  let v = cache.get(a);
  if (v === undefined) cache.set(a, (v = billableRaw(s, a)));
  return v;
}

function billableRaw(s: State, a: ActivityInterval): boolean {
  if (!a.projectId) return false;
  if (a.billable !== undefined) return a.billable;
  // internes Projekt: nichts abrechenbar, egal welche Leistung
  if (budgetOf(s, a.projectId).budget?.billable === false) return false;
  const svc = serviceType(s, a.serviceTypeId);
  if (svc) return svc.billable;
  return billingSetup(s).defaultBillable;
}

export function costCenterOf(s: State, a: ActivityInterval): string | undefined {
  const p = s.projects.find((x) => x.id === a.projectId);
  return serviceType(s, a.serviceTypeId)?.costCenter ?? p?.costCenter ?? budgetOf(s, a.projectId).budget?.costCenter;
}

const pick = (s: State, ids: ID[]) => where(s.activities, (a) => ids.includes(a.id));

export function setSegmentService(s: State, ids: ID[], serviceTypeId: ID | undefined) {
  for (const a of pick(s, ids)) {
    if (serviceTypeId) a.serviceTypeId = serviceTypeId;
    else delete a.serviceTypeId;
  }
}

/** Abrechenbar setzen; `undefined` = wieder Vorgabe */
export function setSegmentBillable(s: State, ids: ID[], billable: boolean | undefined) {
  for (const a of pick(s, ids)) {
    if (billable === undefined) delete a.billable;
    else a.billable = billable;
  }
}

/** Als abgerechnet markieren (Rechnungsnummer kommt aus der Rechnungssoftware); nur beendete, zugeordnete Segmente */
export function markBilled(s: State, ids: ID[], invoice: string, by: ID = s.me, now = new Date()): number {
  let n = 0;
  for (const a of pick(s, ids)) {
    if (!a.end || !a.projectId) continue;
    a.billing = { status: "billed", invoice: invoice.trim() || undefined, at: now.toISOString(), by };
    n += 1;
  }
  return n;
}

export function markOpen(s: State, ids: ID[]) {
  for (const a of pick(s, ids)) delete a.billing;
}

export const isBilled = (a: ActivityInterval) => a.billing?.status === "billed";

/** Notiz/Titel eines Segments (in Outlook umbenannt) */
export function setSegmentTitle(s: State, id: ID, title: string) {
  const a = findIn(s.activities, (x) => x.id === id);
  if (!a) return;
  if (title.trim()) a.title = title.trim();
  else delete a.title;
}

// ---------------------------------------------------------------- Export (externe Rechnungssoftware, Kalkulation)

/** Exportzeile; Schlüssel und Werte (status, source) sind stabiles Englisch für JSON/API – CSV/XLSX zeigen sie übersetzt */
export interface ExportRow {
  id: ID;
  date: string;
  start: string;
  end: string;
  hours: number;
  person: string;
  email: string;
  projectNumber: string;
  project: string;
  task: string;
  service: string;
  serviceCode: string;
  title: string;
  billable: boolean;
  rate: number | null;
  amount: number | null;
  costRate: number | null;
  cost: number | null;
  costCenter: string;
  status: "open" | "billed";
  invoice: string;
  source: "timeclock" | "manual" | "outlook" | "calendar";
}

/** Spalten für CSV/XLSX in Nutzersprache (Überschriften beim Lesen übersetzt) */
export const exportColumns = (): { key: keyof ExportRow; label: string }[] => [
  { key: "date", label: tr("common.date") },
  { key: "start", label: tr("common.start") },
  { key: "end", label: tr("common.end") },
  { key: "hours", label: tr("insights.hours") },
  { key: "person", label: tr("common.person") },
  { key: "email", label: tr("insights.email") },
  { key: "projectNumber", label: tr("common.projectNumber") },
  { key: "project", label: tr("common.project") },
  { key: "task", label: tr("common.task") },
  { key: "service", label: tr("insights.service") },
  { key: "serviceCode", label: tr("insights.serviceCode") },
  { key: "title", label: tr("common.title") },
  { key: "billable", label: tr("insights.billable") },
  { key: "rate", label: tr("insights.rateH") },
  { key: "amount", label: tr("insights.amount") },
  { key: "costRate", label: tr("insights.costRateH") },
  { key: "cost", label: tr("insights.cost") },
  { key: "costCenter", label: tr("insights.costCenter") },
  { key: "status", label: tr("common.status") },
  { key: "invoice", label: tr("common.invoice") },
  { key: "source", label: tr("common.source") },
  { key: "id", label: tr("insights.segmentId") },
];

/** Zellwert in Nutzersprache (Ja/Nein, Status, Herkunft); Zahlen bleiben Zahlen */
export function exportCell(row: ExportRow, key: keyof ExportRow): string | number | null {
  const v = row[key];
  if (typeof v === "boolean") return v ? tr("insights.yes") : tr("insights.no");
  if (key === "status") return v === "billed" ? tr("insights.billed") : tr("common.open");
  if (key === "source") return v === "outlook" ? "Outlook" : v === "manual" ? tr("insights.addedLater") : tr("common.timeClock");
  return v;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const hhmm = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** Beendete Segmente als Exportzeilen (laufende fehlen bewusst) */
export function exportRows(s: State, list: ActivityInterval[]): ExportRow[] {
  return list
    .filter((a) => a.end)
    .sort((a, b) => a.start.localeCompare(b.start))
    .map((a) => {
      const hours = round2((new Date(a.end!).getTime() - new Date(a.start).getTime()) / 3_600_000);
      const person = s.people.find((p) => p.id === a.userId);
      const proj = s.projects.find((p) => p.id === a.projectId);
      const task = a.taskId ? findIn(s.tasks, (t) => t.id === a.taskId) : undefined;
      const svc = serviceType(s, a.serviceTypeId);
      const billable = isBillable(s, a);
      const sell = rateFor(s, a, "sell");
      const cost = rateFor(s, a, "cost");
      return {
        id: a.id,
        date: dayKey(a.start),
        start: hhmm(a.start),
        end: hhmm(a.end!),
        hours,
        person: person?.name ?? "",
        email: person?.email ?? "",
        projectNumber: proj?.number ?? "",
        project: proj?.name ?? "",
        task: task?.title ?? "",
        service: svc?.name ?? "",
        serviceCode: svc?.code ?? "",
        title: a.title ?? "",
        billable,
        rate: sell ? sell.amount : null,
        amount: sell && billable ? round2(sell.amount * hours) : null,
        costRate: cost ? cost.amount : null,
        cost: cost ? round2(cost.amount * hours) : null,
        costCenter: costCenterOf(s, a) ?? "",
        status: isBilled(a) ? "billed" : "open",
        invoice: a.billing?.invoice ?? "",
        source: a.source === "outlook" ? "outlook" : a.source === "manual" ? "manual" : a.source === "event" ? "calendar" : "timeclock",
      };
    });
}

/** CSV für Excel in Nutzersprache: Deutsch mit Semikolon und Dezimalkomma, Englisch mit Komma und Punkt; mit BOM */
export function toCsv(rows: ExportRow[]): string {
  const decimalComma = fmtNumber(1.5).includes(",");
  const sep = decimalComma ? ";" : ",";
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return "";
    if (typeof v === "number") return decimalComma ? String(v).replace(".", ",") : String(v);
    const text = String(v);
    return text.includes(sep) || /["\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const cols = exportColumns();
  const head = cols.map((c) => cell(c.label)).join(sep);
  const body = rows.map((r) => cols.map((c) => cell(exportCell(r, c.key))).join(sep));
  return `\ufeff${[head, ...body].join("\r\n")}\r\n`;
}

/** JSON für Rechnungssoftware/API: stabiles Format mit englischen Schlüsseln (Version 2; Version 1 hatte deutsche) */
export function toJson(s: State, rows: ExportRow[], meta: { from?: string; to?: string; filter?: string } = {}): string {
  return JSON.stringify(
    {
      format: "bergwork.time",
      version: 2,
      company: s.company.name,
      exportedAt: new Date().toISOString(),
      ...meta,
      currency: currencyOf(s),
      serviceTypes: billingSetup(s).serviceTypes.map(({ id, name, code, billable, costCenter }) => ({ id, name, code, billable, costCenter })),
      rows,
    },
    null,
    2,
  );
}
