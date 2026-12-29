// Vertragstest „Alle zeigt alle Aufgaben“ (Rückmeldung 23.11.2026: unter „Alle“ müssen auch die Aufgaben der anderen
// erscheinen). Zwei Personen am selben Mock-Mandanten: Florian (Konto Tobias)
// legt Aufgaben an, Martin (Konto Alex) liest sie unter Unternehmen › Aufgaben. Was er nicht lesen darf (nicht im
// Firmenteam, Plan gesperrt), steht als Hinweis da statt still zu fehlen (interne Notiz aufgaben-team).

import { afterAll, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { addTask } from "../domain/tasks";
import { scopeTasks } from "../features/tasks/model";
import { tasksGap } from "../domain/tasks-access";
import { dumpRequests, harness } from "./testing";
import { createMockGraph } from "./mock/server";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const FLORIAN = mail("u-tobias");
const MARTIN = mail("u-alex");
const P = "p-uferbogen";

type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};
afterAll(() => dumpRequests());

async function team() {
  const florian = await harness({ user: FLORIAN });
  const martin = await harness({ mock: florian.mock, user: MARTIN });
  return { florian, martin };
}

/** Zwei Personen; solange `fail.on`, beantwortet `answer` passende Anfragen (Response) oder wirft (Netz weg) */
async function teamWith(answer: (url: string) => Response | null) {
  const mock = createMockGraph({});
  const orig = mock.fetch;
  const fail = { on: false };
  mock.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const res = fail.on ? answer(url) : null;
    return res ?? orig(input, init);
  }) as typeof fetch;
  const florian = await harness({ mock, user: FLORIAN });
  const martin = await harness({ mock, user: MARTIN });
  return { florian, martin, fail };
}

/** Florian legt eine Aufgabe für sich selbst an (wie „Neu“ in Meine Aufgaben) */
async function florianTask(florian: H, title: string) {
  await florian.change((d) => void addTask(d, { projectId: P, title, assigneeIds: [d.me] }));
  await flushAll(florian);
  const t = florian.store.getState().tasks.find((x) => x.title === title)!;
  expect(t.graph?.id, "in Planner angelegt").toBeTruthy();
  return t;
}

const allTitles = (h: H) => scopeTasks(h.store.getState(), "company", null).map((t) => t.title);
const mineTitles = (h: H) => scopeTasks(h.store.getState(), "personal", null).map((t) => t.title);
const martinUserId = (h: H) => [...h.mock.tenant.users.values()].find((u) => String(u.mail).toLowerCase() === MARTIN.toLowerCase())!.id as string;

describe("Alle zeigt die Aufgaben der Kollegen", () => {
  it("Florian legt an, Martin sieht sie unter Alle (nicht unter Meine), kein Hinweis", async () => {
    const { florian, martin } = await team();
    await florianTask(florian, "Florians Absteckung");
    await martin.pull();
    expect(allTitles(martin)).toContain("Florians Absteckung");
    expect(mineTitles(martin)).not.toContain("Florians Absteckung");
    expect(tasksGap(martin.store.getState())).toBeNull();
    expect(florian.mock.violations ?? []).toEqual([]);
  });

  it("Martin ist nicht im Firmenteam: Planner bleibt ungelesen – Hinweis mit Teamname statt still leer; nach dem Beitritt kommt alles", async () => {
    const { florian, martin } = await team();
    const tenant = florian.mock.tenant;
    const uid = martinUserId(martin);
    const membership = tenant.team!.members.find((m) => m.userId === uid)!;
    tenant.team!.members = tenant.team!.members.filter((m) => m !== membership);
    await florianTask(florian, "Nur im Team-Plan");
    await martin.pull();
    expect(allTitles(martin)).not.toContain("Nur im Team-Plan");
    const gap = tasksGap(martin.store.getState())!;
    expect(gap.kind).toBe("notMember");
    expect(gap.team).toBe(tenant.team!.displayName);
    // Planner wurde für Martin nicht abgefragt bzw. abgelehnt; nichts wurde für ihn gelöscht oder geschrieben
    expect(martin.mock.allRequests().filter((r) => r.method === "DELETE" && /planner/.test(r.path))).toEqual([]);
    // Beitritt (Teams: „Team beitreten“ bzw. Besitzer fügt hinzu): nächster Abgleich holt die Aufgaben, Hinweis weg
    tenant.team!.members.push(membership);
    await martin.pull();
    expect(allTitles(martin)).toContain("Nur im Team-Plan");
    expect(tasksGap(martin.store.getState())).toBeNull();
  });

  it("Planner antwortet 403 (Plan gesperrt): bekannte Aufgaben bleiben, Hinweis „keine Berechtigung“", async () => {
    const { florian, martin } = await team();
    await florianTask(florian, "Vor der Sperre");
    await martin.pull();
    expect(allTitles(martin)).toContain("Vor der Sperre");
    florian.mock.inject({ method: "GET", path: /\/groups\/[^/]+\/planner\/plans/, status: 403, times: 5 });
    await martin.pull();
    expect(allTitles(martin), "nichts still verloren").toContain("Vor der Sperre");
    expect(tasksGap(martin.store.getState())?.kind).toBe("denied");
  });

  it("429 beim Lesen der Pläne (auch nach den Wiederholungen): bekannte Aufgaben bleiben, Hinweis vorübergehend, nächster Abgleich holt nach", async () => {
    const { florian, martin, fail } = await teamWith((url) => /\/planner\/plans/.test(url) ? new Response(JSON.stringify({ error: { code: "TooManyRequests", message: "throttled" } }), { status: 429, headers: { "content-type": "application/json", "retry-after": "0" } }) : null);
    await florianTask(florian, "Vor 429");
    await martin.pull();
    await florianTask(florian, "Während 429");
    fail.on = true;
    await martin.pull();
    expect(allTitles(martin), "nichts still verloren").toContain("Vor 429");
    expect(tasksGap(martin.store.getState())?.kind).toBe("temporary");
    fail.on = false;
    await martin.pull();
    expect(allTitles(martin)).toContain("Während 429");
    expect(tasksGap(martin.store.getState())).toBeNull();
  });

  it("Plan eines Projekts liegt in einer anderen Gruppe (projekt.json nennt ihn, Liste nicht): Projekt im Hinweis, Aufgaben bleiben", async () => {
    const { florian, martin } = await team();
    await florianTask(florian, "Im fremden Plan");
    await martin.pull();
    const planId = martin.store.getState().projects.find((p) => p.id === P)!.graph!.extra!.planId!;
    // Plan wandert in eine Gruppe, in der Martin nicht ist (Planner: Plan „in ein anderes Team verschieben“)
    const plan = florian.mock.tenant.plans.get(planId)!;
    (plan.container as { containerId: string }).containerId = "grp-andere";
    await martin.pull();
    const gap = tasksGap(martin.store.getState())!;
    expect(gap.kind).toBe("plans");
    expect(gap.projects).toEqual([P]);
    expect(allTitles(martin), "bekannte Aufgaben bleiben stehen").toContain("Im fremden Plan");
  });

  it("offline beim Lesen der Pläne (Verbindung reißt ab): bekannte Aufgaben bleiben, Hinweis vorübergehend, danach alles da", async () => {
    const { florian, martin, fail } = await teamWith((url) => {
      if (/\/planner\/plans/.test(url)) throw new TypeError("Failed to fetch");
      return null;
    });
    await florianTask(florian, "Vor dem Abriss");
    await martin.pull();
    await florianTask(florian, "Während offline");
    fail.on = true;
    await martin.pull();
    expect(allTitles(martin), "nichts still verloren").toContain("Vor dem Abriss");
    expect(tasksGap(martin.store.getState())?.kind).toBe("temporary");
    fail.on = false;
    await martin.pull();
    expect(allTitles(martin)).toEqual(expect.arrayContaining(["Vor dem Abriss", "Während offline"]));
    expect(tasksGap(martin.store.getState())).toBeNull();
  });

  it("412: Florian benennt um, Martin setzt gleichzeitig die Fälligkeit – beides kommt an, bei beiden", async () => {
    const { florian, martin } = await team();
    const t = await florianTask(florian, "Grenztermin");
    await martin.pull();
    const mid = martin.store.getState().tasks.find((x) => x.graph?.id === t.graph!.id)!.id;
    // beide ändern auf demselben Stand; wer zweit schreibt, bekommt 412 und führt zusammen
    await martin.change((d) => void (d.tasks.find((x) => x.id === mid)!.due = "2026-12-04"));
    await florian.change((d) => void (d.tasks.find((x) => x.id === t.id)!.title = "Grenztermin vereinbaren"));
    await flushAll(martin);
    await flushAll(florian);
    await florian.pull();
    await martin.pull();
    for (const h of [florian, martin]) {
      const x = h.store.getState().tasks.find((y) => y.graph?.id === t.graph!.id)!;
      expect([x.title, x.due]).toEqual(["Grenztermin vereinbaren", "2026-12-04"]);
    }
    expect(allTitles(martin)).toContain("Grenztermin vereinbaren");
  });

  it("Martin nicht im Team legt eine Aufgabe an: 403 wird nie verworfen, wartet sichtbar; nach der Aufnahme kommt sie an, ohne doppelte Spalten", async () => {
    const { florian, martin } = await team();
    const tenant = florian.mock.tenant;
    const uid = martinUserId(martin);
    const membership = tenant.team!.members.find((m) => m.userId === uid)!;
    // Martin kennt Florians Projekt (früher gelesen), ist aber gerade nicht im Firmenteam (Planner antwortet 403)
    tenant.team!.members = tenant.team!.members.filter((m) => m !== membership);
    await martin.pull();
    expect(martin.store.getState().projects.some((p) => p.id === P), "Projekt bleibt bekannt").toBe(true);
    const planId = martin.store.getState().projects.find((p) => p.id === P)!.graph!.extra!.planId!;
    const planBuckets = () => [...tenant.buckets.values()].filter((b) => b.planId === planId).map((b) => String(b.name));
    const before = planBuckets();
    await martin.change((d) => void addTask(d, { projectId: P, title: "Von Martin vor der Aufnahme", assigneeIds: [d.me] }));
    await flushAll(martin);
    await martin.pull();
    const s1 = martin.store.getState();
    const local = s1.tasks.find((t) => t.title === "Von Martin vor der Aufnahme")!;
    expect(local, "nicht verworfen").toBeTruthy();
    expect(local.graph).toBeUndefined();
    expect(martin.sync.queue.ops.some((o) => o.kind === "task.create" && o.paused === "member"), "wartet auf Aufnahme").toBe(true);
    expect(["notMember", "noTeam"]).toContain(tasksGap(s1)?.kind);
    expect(s1.sync.some((e) => /Wartet auf Aufnahme ins Firmenteam/.test(e.text)), "im Protokoll sichtbar").toBe(true);
    // viele Abgleiche später: noch da (nie verworfen)
    for (let i = 0; i < 3; i += 1) await martin.pull();
    expect(martin.sync.queue.ops.some((o) => o.kind === "task.create")).toBe(true);

    // Florian nimmt Martin ins Team auf → der nächste Abgleich holt sofort nach
    tenant.team!.members.push(membership);
    await martin.pull();
    const s2 = martin.store.getState();
    const sent = s2.tasks.find((t) => t.title === "Von Martin vor der Aufnahme")!;
    expect(sent.graph?.id, "in Florians Plan angekommen").toBeTruthy();
    expect(tasksGap(s2)).toBeNull();
    expect(martin.sync.queue.ops.filter((o) => o.paused === "member")).toEqual([]);
    // keine doppelten Spalten, nichts Doppeltes in Planner
    expect(planBuckets()).toEqual(before);
    expect([...tenant.tasks.values()].filter((t) => t.title === "Von Martin vor der Aufnahme")).toHaveLength(1);
    await florian.pull();
    expect(scopeTasks(florian.store.getState(), "company", null).map((t) => t.title)).toContain("Von Martin vor der Aufnahme");
  });

  it("verschiedene Fassungen: Abgleich ohne tasksAccess (0.1.19-Zustand) zeigt keinen Hinweis und keinen Fehler", async () => {
    const { martin } = await team();
    await martin.pull();
    await martin.change((d) => void (d.graph = { ...d.graph!, tasksAccess: undefined }));
    expect(tasksGap(martin.store.getState())).toBeNull();
  });
});
