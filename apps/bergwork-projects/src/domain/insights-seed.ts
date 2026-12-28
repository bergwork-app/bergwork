// Beispieldaten für Auswertung und Abrechnungsgrundlage: Leistungen, Stundensätze, Kostenstellen, Budgets,
// acht Wochen Zeit-Historie (Alex, Jana, Lukas) mit Leistungen und teils abgerechneten Segmenten,
// ein nicht zugeordnetes Segment aus Outlook und ein wiederherstellbarer Hinweis. Alles erfunden.

import type { ActivityInterval, ID, State } from "./types";
import { at, workday } from "./dates";
import { L } from "./seed-texts";

export function seedInsights(s: State) {
  if (!s.setup) return;
  s.setup.billing = {
    serviceTypes: [
      { id: "svc-aussen", name: L("Außendienst", "service"), code: L("AD"), billable: true, costCenter: L("Vermessung", "costCenter") },
      { id: "svc-innen", name: L("Innendienst / Planung"), code: L("ID"), billable: true },
      { id: "svc-bespr", name: L("Besprechung"), code: L("BS"), billable: true },
      { id: "svc-fahrt", name: L("Fahrzeit"), code: L("FZ"), billable: true },
      { id: "svc-intern", name: L("Büro intern"), code: L("INT"), billable: false, costCenter: L("Verwaltung") },
    ],
    rates: [
      { id: "rate-2025", kind: "sell", amount: 88, validFrom: "2025-01-01" },
      { id: "rate-2026", kind: "sell", amount: 92, validFrom: "2026-01-01" },
      { id: "rate-aussen", kind: "sell", amount: 105, validFrom: "2026-01-01", serviceTypeId: "svc-aussen" },
      { id: "rate-fahrt", kind: "sell", amount: 65, validFrom: "2026-01-01", serviceTypeId: "svc-fahrt" },
      { id: "rate-gf", kind: "sell", amount: 135, validFrom: "2026-01-01", role: L("Geschäftsführung, ÖbVI") },
      { id: "rate-cost", kind: "cost", amount: 52, validFrom: "2026-01-01" },
      { id: "rate-cost-gf", kind: "cost", amount: 85, validFrom: "2026-01-01", personId: "u-tobias" },
    ],
    costCenters: [L("Vermessung", "costCenter"), L("Gebäude", "costCenter"), L("Verwaltung")],
    defaultBillable: true,
  };
  // Ausdrücklich erlaubt (Nachweis sichtbar in der Auswertung, jederzeit abschaltbar)
  s.setup.insights = { others: "people", viewers: "owners", viewerIds: ["u-mira"], allowedAt: at(-60, "10:00"), allowedBy: "u-tobias", basis: L("Betriebsvereinbarung Zeiterfassung vom 03.02.2026") };

  const verm = s.templates.find((t) => t.id === "tpl-verm");
  if (verm) verm.budget = { hours: 40, positions: [{ id: "tpos-ad", name: L("Außendienst", "service"), serviceTypeId: "svc-aussen", hours: 24 }, { id: "tpos-id", name: L("Innendienst / Planung"), serviceTypeId: "svc-innen", hours: 16 }] };
  const budget = (id: ID, b: NonNullable<State["projects"][number]["budget"]>, costCenter?: string) => {
    const p = s.projects.find((x) => x.id === id);
    if (!p) return;
    p.budget = b;
    if (costCenter) p.costCenter = costCenter;
  };
  budget("p-sonnenhain", {
    hours: 330,
    amount: 31_500,
    positions: [
      { id: "pos-sh-1", name: L("Bestandsaufnahme", "budget"), serviceTypeId: "svc-aussen", hours: 130, amount: 13_650 },
      { id: "pos-sh-2", name: L("Lageplan, Bestandsplan"), serviceTypeId: "svc-innen", hours: 170, amount: 15_640 },
      { id: "pos-sh-3", name: L("Abstimmungen"), serviceTypeId: "svc-bespr", hours: 30, amount: 2_760 },
    ],
  }, L("Vermessung", "costCenter"));
  budget("p-uferbogen", { hours: 60, amount: 5_500 }, L("Vermessung", "costCenter"));
  budget("p-waldterrassen", { hours: 380, amount: 38_000 }, L("Vermessung", "costCenter"));
  budget("p-muehlenhof", { hours: 120, amount: 12_000 }, L("Vermessung", "costCenter"));
  budget("p-kirchplatz", { amount: 4_800 }, L("Gebäude", "costCenter"));
  budget("p-lindenweg", { hours: 170, billable: false }, L("Vermessung", "costCenter"));

  // Leistungen an den vorhandenen Segmenten
  const svcFor = (a: ActivityInterval): ID => {
    if (a.userId === "u-lukas") return "svc-aussen";
    if (a.userId === "u-jana") return "svc-innen";
    if (a.projectId === "p-uferbogen") return "svc-bespr";
    if (a.projectId === "p-waldterrassen") return "svc-aussen";
    return "svc-innen";
  };
  for (const a of s.activities) if (a.projectId) a.serviceTypeId = svcFor(a);

  // Historie: Werktage −40 … (Alex −6, sonst −4); deterministisch
  let seedN = 7;
  const rnd = () => ((seedN = (seedN * 16807) % 2147483647) / 2147483647);
  const plan: Record<ID, [ID, ID, string | null][]> = {
    "u-alex": [
      ["p-sonnenhain", "svc-innen", L("Lageplan erstellen")],
      ["p-uferbogen", "svc-bespr", null],
      ["p-waldterrassen", "svc-aussen", null],
      ["p-kirchplatz", "svc-innen", null],
      ["p-sonnenhain", "svc-aussen", L("Bestandsaufnahme")],
      ["p-lindenweg", "svc-innen", null],
    ],
    "u-jana": [
      ["p-sonnenhain", "svc-innen", L("Bestandsplan zeichnen")],
      ["p-waldterrassen", "svc-innen", null],
      ["p-lindenweg", "svc-aussen", null],
      ["p-muehlenhof", "svc-innen", null],
    ],
    "u-lukas": [
      ["p-waldterrassen", "svc-aussen", L("Schnurgerüst einschneiden")],
      ["p-muehlenhof", "svc-aussen", null],
      ["p-sonnenhain", "svc-aussen", L("Bestandsaufnahme")],
      ["p-waldterrassen", "svc-fahrt", null],
    ],
  };
  const hm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
  let n = 0;
  for (const [userId, items] of Object.entries(plan)) {
    const last = userId === "u-alex" ? -6 : -4;
    for (let w = -40; w <= last; w += 1) {
      const day = workday(w);
      if (rnd() < 0.06) continue; // gelegentlich frei
      const startA = 450 + Math.floor(rnd() * 40); // 7:30–8:10
      const endA = 715 + Math.floor(rnd() * 30); // 11:55–12:25
      const startB = endA + 30 + Math.floor(rnd() * 15);
      const endB = startB + 200 + Math.floor(rnd() * 90);
      const blocks: [number, number][] = [
        [startA, endA],
        [startB, endB],
      ];
      for (const [from, to] of blocks) {
        n += 1;
        const workId = `work-h-${userId.slice(2)}-${n}`;
        s.work.push({ id: workId, userId, start: at(day, hm(from)), end: at(day, hm(to)), closedBy: to === endA ? "pause" : "out" });
        let cur = from + 5;
        while (cur < to - 20) {
          const [projectId, serviceTypeId, taskTitle] = items[Math.floor(rnd() * items.length)]!;
          const len = Math.min(to - cur - 5, 45 + Math.floor(rnd() * 120));
          if (len < 15) break;
          n += 1;
          const task = taskTitle ? s.tasks.find((t) => t.projectId === projectId && t.title === taskTitle) : undefined;
          const a: ActivityInterval = { id: `act-h-${n}`, userId, workIntervalId: workId, projectId, start: at(day, hm(cur)), end: at(day, hm(cur + len)), serviceTypeId };
          if (task) a.taskId = task.id;
          // Ältere Monate abgerechnet (Rechnungsnummer aus der Rechnungssoftware)
          if (w < -22 && projectId !== "p-lindenweg") a.billing = { status: "billed", invoice: `RE-2026-${projectId === "p-sonnenhain" ? "104" : projectId === "p-waldterrassen" ? "107" : "109"}`, at: at(workday(-21), "16:00"), by: "u-mira" };
          s.activities.push(a);
          cur += len + (rnd() < 0.3 ? 10 : 0);
        }
      }
    }
  }

  // Aus Outlook übernommen, noch nicht zugeordnet: Telefonat gestern vor der Mittagspause
  const yesterday = workday(-1);
  const morning = s.work.find((w) => w.userId === "u-alex" && w.start === at(yesterday, "07:34"));
  if (morning) s.activities.push({ id: "act-outlook-1", userId: "u-alex", workIntervalId: morning.id, projectId: "", title: L("Telefonat Stadtwerke"), start: at(yesterday, "11:50"), end: at(yesterday, "12:00"), source: "outlook" });

  // In Outlook gelöscht → wiederherstellbar
  const lost = s.activities.find((a) => a.userId === "u-alex" && a.projectId === "p-kirchplatz" && a.end && a.id.startsWith("act-h-"));
  if (lost) {
    s.activities = s.activities.filter((a) => a !== lost);
    s.timeNotices = [{ id: "tn-seed-1", at: at(-2, "08:12"), kind: "deleted", text: L("In Outlook gelöscht: 26-018 Gebäudeeinmessung Kirchplatz 4"), activity: lost }];
  }
}
