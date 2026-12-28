// Messlauf „Abgleich im Büro“ (nur ausdrücklich: PERF_ABGLEICH=1 npx vitest run src/graph/abgleich-buero.bench.test.ts,
// mit heavy --exclusive). Zwei Personen am selben Mock-Mandanten mit 191 Projekten (je projekt.json, 35 davon mit Plan,
// je 10 Aufgaben), virtuelle Uhr (Vitest-Fake-Timer): jede Anfrage kostet Zeit (250 ms + 10 ms je Teilanfrage eines
// $batch), Planner drosselt wie im Büro je Person und 5-Minuten-Fenster (Kontingent 1200 Teilanfragen, danach 429 mit
// Retry-After bis zum Ende des Fensters). Der Abgleich läuft jede Minute (wie die App, ein laufender wird nicht doppelt
// gestartet). Martin legt nach 6,5 min eine Aufgabe und nach 11,5 min einen Projektkanal an.
// Nutzt nur öffentliche Schnittstellen (harness, Mock, domain) – läuft unverändert gegen den Stand vor der Änderung.

import { describe, expect, it, vi } from "vitest";
import { createMockGraph } from "./mock/server";
import { b64, drivePath, putFile, unb64, type MockDrive } from "./mock/store";
import { harness } from "./testing";
import { seed } from "../domain/seed";
import { addTask } from "../domain/tasks";
import { createProjectChannel } from "../domain/workspace";
import { projectChannel } from "../domain/chat";
import { onAppLog } from "../platform/applog";

const on = !!(globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.PERF_ABGLEICH;
const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const FLORIAN = mail("u-tobias");
const MARTIN = mail("u-alex");

const PROJECTS = 191;
const PLANS = 35;
const TASKS = 10;
const BUDGET = 1200;
const WINDOW = 300_000;
const MINUTES = 20;
const START = Date.parse("2026-11-24T08:00:00Z");

type Mock = ReturnType<typeof createMockGraph>;
type Json = Record<string, any>;

/** Mandant auf 191 Projekte / 35 Pläne bringen: Projekte der Vorlage klonen (projekt.json, Plan, Buckets, Aufgaben) */
function grow(mock: Mock) {
  const t = mock.tenant;
  const loc = mock.seed.state.setup!.projectsStorage;
  const drive = [...t.drives.values()].find((d) => d.webUrl === loc.url)! as MockDrive;
  const base = drivePath(drive, drive.rootId, loc.path, true)!;
  const docs = [...drive.items.values()].filter((x) => x.name === "projekt.json" && x.content).map((x) => ({ item: x, doc: JSON.parse(unb64(x.content!)) as Json }));
  const tpl = docs.find((d) => d.doc.m365?.planId && [...t.tasks.values()].some((x) => x.planId === d.doc.m365.planId))!;
  const tplFolder = drive.items.get(drive.items.get(tpl.item.parentId!)!.parentId!)!;
  const tplPlan = t.plans.get(tpl.doc.m365.planId)!;
  const tplBuckets = [...t.buckets.values()].filter((b) => b.planId === tplPlan.id);
  const tplTasks = [...t.tasks.values()].filter((x) => x.planId === tplPlan.id);
  let plans = t.plans.size;
  let projects = docs.length;
  for (let i = 0; projects < PROJECTS; i += 1) {
    const withPlan = plans < PLANS;
    const name = `Messprojekt ${String(i).padStart(3, "0")}`;
    const doc: Json = structuredClone(tpl.doc);
    doc.id = `p-mess-${i}`;
    doc.number = `M-${i}`;
    doc.tasks = {};
    delete doc.channelPins;
    const folderName = tplFolder.name.replace(tpl.doc.name, name).replace(String(tpl.doc.number ?? "\u0000"), doc.number);
    doc.name = name;
    if (withPlan) {
      const planId = `plan-mess-${i}`;
      t.plans.set(planId, { ...structuredClone(tplPlan), id: planId, title: folderName, _v: 1 });
      const bucketMap = new Map<string, string>();
      for (const b of tplBuckets) {
        const id = `bkt-mess-${i}-${b.id}`;
        bucketMap.set(b.id, id);
        t.buckets.set(id, { ...structuredClone(b), id, planId, _v: 1 });
      }
      for (let k = 0; k < TASKS; k += 1) {
        const src = tplTasks[k % tplTasks.length]!;
        const id = `tsk-mess-${i}-${k}`;
        t.tasks.set(id, { ...structuredClone(src), id, planId, bucketId: bucketMap.get(src.bucketId), title: `${src.title} ${k}`, _v: 1 });
        const det = t.details.get(src.id);
        t.details.set(id, { ...structuredClone(det ?? { description: "", checklist: {}, references: {}, previewType: "automatic" }), id, _v: 1 });
      }
      doc.m365 = { planId };
      doc.statuses = (doc.statuses ?? []).map((s: Json) => (s.graphId ? { ...s, graphId: bucketMap.get(s.graphId) ?? s.graphId } : s));
      plans += 1;
    } else {
      doc.m365 = {};
    }
    const folder = drivePath(drive, base.id, folderName, true)!;
    putFile(drive, drivePath(drive, folder.id, ".bergwork", true)!.id, "projekt.json", b64(JSON.stringify(doc)), "application/json");
    projects += 1;
  }
  return { plans: t.plans.size, projects };
}

interface Net {
  /** virtuelle Zeit → Anzahl (Teil-)Anfragen */
  log: { at: number; n: number; planner: number; throttled: number }[];
}

/** Netz eines Geräts: Latenz und Planner-Drosselung (je Person, 5-Minuten-Fenster) */
function network(net: Net) {
  const used = new Map<number, number>();
  const window = () => Math.floor((Date.now() - START) / WINDOW);
  const retry = () => String(Math.max(1, Math.ceil((START + (window() + 1) * WINDOW - Date.now()) / 1000)));
  const take = () => {
    const w = window();
    const n = used.get(w) ?? 0;
    if (n >= BUDGET) return false;
    used.set(w, n + 1);
    return true;
  };
  const isPlanner = (u: string) => /\/planner\//.test(u.replace(/\?.*/, ""));
  return (f: typeof fetch): typeof fetch =>
    (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const isBatch = /\/\$batch$/.test(url.replace(/\?.*/, ""));
      let body: { requests: { id: string; url: string }[] } | undefined;
      if (isBatch && typeof init?.body === "string") body = JSON.parse(init.body);
      const n = body ? body.requests.length : 1;
      await new Promise((r) => setTimeout(r, 250 + (body ? 10 * n : 0)));
      if (/\/oauth2|login\.microsoftonline|\/token/.test(url) && !url.includes("graph.microsoft.com/v1.0")) return f(input, init);
      if (body) {
        const blocked = body.requests.filter((r) => isPlanner(r.url) && !take());
        const pass = body.requests.filter((r) => !blocked.includes(r));
        net.log.push({ at: Date.now(), n, planner: body.requests.filter((r) => isPlanner(r.url)).length, throttled: blocked.length });
        if (!blocked.length) return f(input, init);
        const responses: Json[] = blocked.map((r) => ({ id: r.id, status: 429, headers: { "Retry-After": retry() }, body: { error: { code: "TooManyRequests", message: "throttled" } } }));
        if (pass.length) {
          const res = await f(input, { ...init, body: JSON.stringify({ ...body, requests: pass }) });
          responses.push(...((await res.json()) as { responses: Json[] }).responses);
        }
        return new Response(JSON.stringify({ responses }), { status: 200, headers: { "content-type": "application/json" } });
      }
      const planner = isPlanner(url) ? 1 : 0;
      if (planner && !take()) {
        net.log.push({ at: Date.now(), n: 1, planner: 1, throttled: 1 });
        return new Response(JSON.stringify({ error: { code: "TooManyRequests", message: "throttled" } }), { status: 429, headers: { "content-type": "application/json", "retry-after": retry() } });
      }
      net.log.push({ at: Date.now(), n: 1, planner, throttled: 0 });
      return f(input, init);
    }) as typeof fetch;
}

const realImmediate = (globalThis as unknown as { setImmediate: (f: () => void) => unknown }).setImmediate;
const turn = () => new Promise<void>((r) => realImmediate(r));

/** Promise unter der virtuellen Uhr zu Ende laufen lassen: erst alles Laufende, dann zum nächsten Zeitgeber springen */
async function drive<T>(p: Promise<T>): Promise<T> {
  let done = false;
  let error: unknown;
  let value: T | undefined;
  p.then(
    (v) => ((done = true), (value = v)),
    (e) => ((done = true), (error = e)),
  );
  while (!done) {
    for (let i = 0; i < 100 && !done; i += 1) await turn();
    if (!done) vi.advanceTimersToNextTimer();
    if (Date.now() > START + 3 * 3600_000) throw new Error("virtuelle Zeit über 3 h – hängt?");
  }
  if (error) throw error;
  return value as T;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))]!;

describe.skipIf(!on)("Messung Abgleich im Büro", () => {
  it("191 Projekte, 35 Pläne, Planner-Drosselung, 20 Minuten", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], now: START });
    try {
      const lines: string[] = [];
      const offTap = onAppLog((level, text) => void lines.push(`${((Date.now() - START) / 1000).toFixed(1)} ${level} ${text}`));
      const mock = createMockGraph({});
      const size = grow(mock);
      const netF: Net = { log: [] };
      const netM: Net = { log: [] };
      const florian = await drive(harness({ mock, user: FLORIAN, wrapFetch: network(netF) }));
      const firstSync = Date.now() - START;
      const martin = await drive(harness({ mock, user: MARTIN, wrapFetch: network(netM) }));
      const s = martin.store.getState();
      const fs0 = florian.store.getState();
      console.log(`MESS Stand: Florian ${fs0.projects.length} Projekte (${fs0.projects.filter((p) => p.graph?.extra?.planId).length} mit Plan), ${fs0.tasks.length} Aufgaben; Martin ${s.projects.length} Projekte (${s.projects.filter((p) => p.graph?.extra?.planId).length} mit Plan), ${s.tasks.length} Aufgaben`);
      if (!fs0.projects.length) console.log(`MESS keine Projekte übernommen – Protokoll:\n${lines.filter((l) => /abgebrochen|übernommen|error|warn/.test(l)).slice(0, 40).join("\n")}`);
      const planProject = s.projects.find((p) => p.id === "p-uferbogen") ?? s.projects.find((p) => p.graph?.extra?.planId && !p.archived && !p.id.startsWith("p-mess-"))!;
      const chanProject = s.projects.find((p) => !p.archived && !projectChannel(s, p.id) && p.id !== planProject?.id)!;
      const marks: { task?: number; taskSeen?: number; chan?: number; chanSeen?: number } = {};
      const flushAll = async () => {
        // wie harness.change: erst die Änderung einreihen (flush liest den Unterschied), dann abarbeiten
        await martin.sync.flush();
        for (let i = 0; i < 12 && martin.sync.queue.size; i += 1) {
          for (const o of martin.sync.queue.ops) o.nextAt = 0;
          await martin.sync.flush();
        }
      };
      // Martin arbeitet nebenher (eigene Zeitgeber, läuft parallel zu Florians Abgleichen)
      const t0 = Date.now();
      setTimeout(() => {
        void (async () => {
          martin.store.mutate("Test", (d) => void addTask(d, { projectId: planProject.id, title: "Aufgabe von Martin", assigneeIds: [d.me] }));
          await flushAll();
          if (martin.store.getState().tasks.find((x) => x.title === "Aufgabe von Martin")?.graph?.id) marks.task = Date.now();
          else console.log(`MESS Aufgabe bei Martin nicht in Planner angelegt: ${JSON.stringify(martin.sync.queue.ops.map((o) => ({ kind: o.kind, attempts: o.attempts, paused: o.paused, error: o.error })).slice(0, 5))}\n${lines.filter((l) => /schreiben|warteschlange|task/i.test(l)).slice(-15).join("\n")}`);
        })().catch((e) => console.log(`MESS Martin Aufgabe: ${String((e as Error)?.stack ?? e)}`));
      }, 6.5 * 60_000);
      setTimeout(() => {
        void (async () => {
          martin.store.mutate("Test", (d) => void createProjectChannel(d, chanProject.id));
          await flushAll();
          if (projectChannel(martin.store.getState(), chanProject.id)?.graph) marks.chan = Date.now();
          else console.log("MESS Kanal bei Martin nicht angelegt");
        })().catch((e) => console.log(`MESS Martin Kanal: ${String((e as Error)?.stack ?? e)}`));
      }, 11.5 * 60_000);

      const durations: number[] = [];
      const end = t0 + MINUTES * 60_000;
      const from = netF.log.length;
      while (Date.now() < end) {
        const a = Date.now();
        await drive(florian.sync.syncNow());
        durations.push(Date.now() - a);
        const fs = florian.store.getState();
        if (marks.task && !marks.taskSeen && fs.tasks.some((x) => x.title === "Aufgabe von Martin" && !x.deleted)) marks.taskSeen = Date.now();
        if (marks.chan && !marks.chanSeen && projectChannel(fs, chanProject.id)?.graph) marks.chanSeen = Date.now();
        // nächster Takt (setInterval 60 s): ein laufender Abgleich wird nicht doppelt gestartet
        const next = t0 + Math.ceil((Date.now() - t0 + 1) / 60_000) * 60_000;
        await drive(sleep(next - Date.now()));
      }
      const log = netF.log.slice(from);
      const minutes = (end - t0) / 60_000;
      const total = log.reduce((n, x) => n + x.n, 0);
      const planner = log.reduce((n, x) => n + x.planner, 0);
      const throttled = log.reduce((n, x) => n + x.throttled, 0);
      const s1 = (ms: number | undefined) => (ms === undefined ? "–" : `${(ms / 1000).toFixed(1)} s`);
      console.log(`MESS Mandant: ${size.projects} Projekte, ${size.plans} Pläne, je ${TASKS} Aufgaben; erster Abgleich ${s1(firstSync)}`);
      console.log(`MESS Abgleich (${durations.length} in ${MINUTES} min): Median ${s1(median(durations))}, p90 ${s1(pct(durations, 0.9))}, max ${s1(Math.max(...durations))}`);
      console.log(`MESS Dauern: ${durations.map((d) => (d / 1000).toFixed(0)).join(", ")} s`);
      console.log(`MESS Anfragen je Minute: ${(total / minutes).toFixed(0)} (Planner ${(planner / minutes).toFixed(0)}), gedrosselt ${throttled}, HTTP-Aufrufe ${log.length}`);
      console.log(`MESS Kollegen-Aufgabe sichtbar nach ${marks.task && marks.taskSeen ? s1(marks.taskSeen - marks.task) : "nie"}; Kollegen-Kanal sichtbar nach ${marks.chan && marks.chanSeen ? s1(marks.chanSeen - marks.chan) : "nie"}`);
      // Protokoll eines Abgleichs in der Mitte (Bereiche mit Dauer) und alles zu Drosselung/Planner/Projektordnern
      const starts = lines.map((l, i) => (/\[abgleich\] Start:/.test(l) ? i : -1)).filter((i) => i >= 0);
      const mid = starts[Math.floor(starts.length / 2)] ?? 0;
      const midEnd = lines.findIndex((l, i) => i > mid && /\[abgleich\] gelesen in/.test(l));
      console.log(`MESS Protokoll eines Abgleichs:\n${lines.slice(mid, midEnd + 1).filter((l) => /\[abgleich\]|\[drossel\]/.test(l)).join("\n")}`);
      console.log(`MESS Drossel-/Planner-Zeilen:\n${lines.filter((l) => /\[drossel\]|Planner:|Projektordner unverändert/.test(l)).slice(0, 60).join("\n")}`);
      offTap();
      expect(durations.length).toBeGreaterThan(0);
      florian.sync.stop();
      martin.sync.stop();
    } finally {
      vi.useRealTimers();
    }
  }, 1_800_000);
});
