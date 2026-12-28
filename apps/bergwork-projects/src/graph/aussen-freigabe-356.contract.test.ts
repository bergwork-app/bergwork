// #356 (Notiz outward-approval-set-by-lazy-import.md): Die Freigabe der Planner-Mail kam über einen nicht abgewarteten
// `import("domain/aussen")`. Auf einem langsamen PC (Chunk kalt) kam sie nach dem Übertragen an: die erste Zuweisung wurde
// erfragt, die verspätete Freigabe galt dann 60 s für alles an der Aufgabe – eine zweite Zuweisung derselben Aufgabe
// (Automation, anderer Weg ohne Rückfrage) ging ohne Rückfrage als Planner-Mail an einen Kollegen.
// Hier über die echten Wege der Oberfläche (Aufgabenmenü „Zuweisen“, Person auf Aufgabe ziehen) gegen den Mock; das
// langsame Nachladen ist nachgebildet: `aussenFreigeben` aus domain/aussen kommt erst nach SPAETER ms an. Gezählt wird, was
// Planner verschickt (`mock.post()`, Nachbildung nach der Microsoft-Doku). Nur Beispieldaten.

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ID, State, Task } from "../domain/types";
import { toggleAssignee } from "../domain/tasks";
import type { MenuEntry } from "../ui/menu";
import { t as tr } from "../i18n";
import { harness } from "./testing";

const SPAETER = 400;
type H = Awaited<ReturnType<typeof harness>>;
let H: H | null = null;

// Oberfläche arbeitet auf dem globalen Store: hier auf den des Testgeräts umgeleitet
vi.mock("../store/store", async (orig) => {
  const real = await orig<typeof import("../store/store")>();
  return { ...real, getState: () => H!.store.getState(), mutate: (label: string, fn: (d: State) => void) => H!.store.mutate(label, fn) };
});
vi.mock("../store/ui", async (orig) => ({ ...(await orig<typeof import("../store/ui")>()), toast: () => undefined }));
vi.mock("../ui/dnd", async (orig) => ({ ...(await orig<typeof import("../ui/dnd")>()), dropDone: () => undefined }));
// langsamer PC: der nachgeladene Teil (domain/aussen) kommt erst nach SPAETER ms an
vi.mock("../domain/aussen", async (orig) => {
  const real = await orig<typeof import("../domain/aussen")>();
  return { ...real, aussenFreigeben: (...a: Parameters<typeof real.aussenFreigeben>) => void setTimeout(() => real.aussenFreigeben(...a), SPAETER) };
});

const { taskMenu } = await import("../features/tasks/actions");
const { taskDrop } = await import("../features/dnd/targets");
const { vergissAussenFreigaben } = await import("../domain/aussen");

afterEach(() => {
  vergissAussenFreigaben();
  H = null;
});

type Asked = { an: { email: string; art: string }[] }[];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function geraet(aussen: "send" | "skip" = "skip") {
  const asked: Asked = [];
  const h = await harness({ asked, aussen });
  H = h;
  const s = h.store.getState();
  const task = s.tasks.find((t) => t.graph?.id && !t.graph.extra?.todoListId && !t.deleted && !t.completedAt)!;
  const [a, b] = s.people.filter((p) => p.id !== s.me && p.graph?.id && p.email && !task.assigneeIds.includes(p.id));
  expect(task && a && b).toBeTruthy();
  h.mock.clearRequests();
  h.mock.clearPost();
  return { h, asked, task, a: a!, b: b! };
}

/** Planner-Mails je Empfänger */
const mails = (h: H, email: string) => h.mock.post().filter((p) => p.art === "assign" && p.an === email.toLowerCase());
/** Schreibzugriffe auf Planner-Aufgaben, die eine Person zuweisen (`assignments: { <id>: {…} }`) */
const zuweisungen = (h: H, personGraphId: string) => h.mock.requests.filter((r) => (r.method === "PATCH" || r.method === "POST") && /\/planner\/tasks/.test(r.path) && JSON.stringify(r.body ?? {}).includes(`"${personGraphId}":{`));

/** Aufgabenmenü → „Zuweisen“ → Person (features/tasks/actions.tsx) */
function menuZuweisen(s: State, t: Task, personId: ID) {
  const name = s.people.find((p) => p.id === personId)!.name;
  const assign = taskMenu(s, t).find((e: MenuEntry) => typeof e === "object" && e !== null && "label" in e && e.label === tr("common.assign2")) as unknown as { items: { label: string; onSelect(): void }[] };
  const item = assign.items.find((i) => i.label === name)!;
  item.onSelect();
}

async function zweiteZuweisungOhneRueckfrage(h: H, task: Task, b: ID) {
  // die verspätete Freigabe ist angekommen; danach weist eine Automation (kein ausdrückliches Zuweisen) b zu
  await sleep(SPAETER + 100);
  await h.change((d) => void toggleAssignee(d, task.id, b));
  await h.sync.flush();
}

describe("Freigabe der Planner-Mail steht vor der Änderung und gilt nur für sie (#356)", () => {
  it("Aufgabenmenü „Zuweisen“: genau eine Mail an die gewählte Person; die zweite Zuweisung wird erfragt, keine Mail", async () => {
    const { h, asked, task, a, b } = await geraet();
    menuZuweisen(h.store.getState(), task, a.id);
    await h.sync.flush();
    await zweiteZuweisungOhneRueckfrage(h, task, b.id);
    // b wurde nie ausdrücklich gewählt: keine Mail, kein Schreibzugriff mit b, Rückfrage
    expect(mails(h, b.email)).toEqual([]);
    expect(zuweisungen(h, b.graph!.id)).toEqual([]);
    expect(asked.flatMap((x) => x.an.map((y) => y.email.toLowerCase()))).toEqual([b.email.toLowerCase()]);
    expect(h.store.getState().tasks.find((t) => t.id === task.id)!.assigneeIds).not.toContain(b.id);
    // a ausdrücklich gewählt: ohne Rückfrage genau eine Mail
    expect(mails(h, a.email)).toHaveLength(1);
    expect(h.mock.post().filter((p) => p.art === "assign")).toHaveLength(1);
  });

  it("Person auf die Aufgabe gezogen: dasselbe", async () => {
    const { h, asked, task, a, b } = await geraet();
    const drop = taskDrop(task.id, { kind: "contact", items: [{ kind: "contact", id: a.id, title: a.name }] })!;
    drop.run!({ kind: "contact", items: [{ kind: "contact", id: a.id, title: a.name }] });
    await h.sync.flush();
    await zweiteZuweisungOhneRueckfrage(h, task, b.id);
    expect(mails(h, b.email)).toEqual([]);
    expect(zuweisungen(h, b.graph!.id)).toEqual([]);
    expect(asked.flatMap((x) => x.an.map((y) => y.email.toLowerCase()))).toEqual([b.email.toLowerCase()]);
    expect(mails(h, a.email)).toHaveLength(1);
    expect(h.mock.post().filter((p) => p.art === "assign")).toHaveLength(1);
  });

  it("Freigabe für a deckt b nicht, auch nicht in derselben Änderung", async () => {
    const { h, asked, task, a, b } = await geraet();
    menuZuweisen(h.store.getState(), task, a.id);
    // im selben Takt (vor dem Übertragen) weist eine Automation b zu
    h.store.mutate("Automation", (d) => void toggleAssignee(d, task.id, b.id));
    await h.sync.flush();
    expect(asked).toHaveLength(1);
    expect(mails(h, b.email)).toEqual([]);
  });
});

// #356b (Windows-Abnahme 0.1.83, AF): a ausdrücklich im Aufgabenmenü, gleich danach b ohne Wahl (Automation) – beides im
// selben Sammelfenster, also EIN task.patch. Die Rückfrage nennt nur b; „Nicht senden“ nahm aber den ganzen Auftrag zurück,
// a war danach weg. Jetzt nimmt „Nicht senden“ nur b zurück; a und alle übrigen Felder werden geschrieben.
describe("Gemischter Auftrag: ausdrücklich gewählt und ungefragt im selben Sammelfenster (#356b)", () => {
  /** a über das Menü, b (und ggf. mehr) ohne Wahl im selben Takt, dann übertragen und die Rückfrage abarbeiten */
  async function gemischt(h: H, task: Task, a: ID, b: ID, mehr?: (d: State) => void) {
    menuZuweisen(h.store.getState(), task, a);
    h.store.mutate("Automation", (d) => {
      toggleAssignee(d, task.id, b);
      mehr?.(d);
    });
    // ein Auftrag für beide Zuweisungen
    await h.sync.flush();
    for (let i = 0; i < 4; i += 1) {
      await sleep(20);
      for (const o of h.sync.queue.ops) o.nextAt = 0;
      await h.sync.flush();
    }
  }
  const imPlanner = (h: H, task: Task) => Object.keys((h.mock.tenant.tasks.get(task.graph!.id) as { assignments?: Record<string, unknown> }).assignments ?? {});

  it("„Nicht senden“: nur b zurück; a in Planner, genau eine Mail (an a)", async () => {
    const { h, asked, task, a, b } = await geraet();
    await gemischt(h, task, a.id, b.id);
    expect(asked.map((x) => x.an.map((y) => y.email.toLowerCase()))).toEqual([[b.email.toLowerCase()]]);
    expect(imPlanner(h, task)).toContain(a.graph!.id);
    expect(imPlanner(h, task)).not.toContain(b.graph!.id);
    expect(h.mock.post().filter((p) => p.art === "assign").map((p) => p.an)).toEqual([a.email.toLowerCase()]);
    const local = h.store.getState().tasks.find((t) => t.id === task.id)!;
    expect(local.assigneeIds).toContain(a.id);
    expect(local.assigneeIds).not.toContain(b.id);
    expect(h.sync.queue.size).toBe(0);
  });

  it("„Nicht senden“ mit weiterer Feldänderung im selben Auftrag: die Fälligkeit bleibt", async () => {
    const { h, task, a, b } = await geraet();
    const due = "2027-01-15";
    await gemischt(h, task, a.id, b.id, (d) => void (d.tasks.find((t) => t.id === task.id)!.due = due));
    const g = h.mock.tenant.tasks.get(task.graph!.id) as { dueDateTime?: string };
    expect(String(g.dueDateTime ?? "")).toContain(due);
    expect(h.store.getState().tasks.find((t) => t.id === task.id)!.due).toBe(due);
    expect(imPlanner(h, task)).toContain(a.graph!.id);
    expect(imPlanner(h, task)).not.toContain(b.graph!.id);
  });

  it("„Senden“: beide in Planner, je eine Mail", async () => {
    const { h, asked, task, a, b } = await geraet("send");
    await gemischt(h, task, a.id, b.id);
    expect(asked).toHaveLength(1);
    expect(imPlanner(h, task)).toEqual(expect.arrayContaining([a.graph!.id, b.graph!.id]));
    expect(h.mock.post().filter((p) => p.art === "assign").map((p) => p.an).sort()).toEqual([a.email.toLowerCase(), b.email.toLowerCase()].sort());
  });
});
