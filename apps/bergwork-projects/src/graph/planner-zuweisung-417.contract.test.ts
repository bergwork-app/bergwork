// #417: Geht eine Planner-Zuweisung zweimal hinaus, und nimmt sie dabei die Änderung eines Kollegen zurück? Gezählt wird
// beim Mock, wer eine Mail „hat dir eine Aufgabe zugewiesen“ bekäme (Planner mailt nur neu Zuständigen).
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { State, Task } from "../domain/types";
import { aussenFreigeben, vergissAussenFreigaben } from "../domain/aussen";
import { flagOf, plannerPercent } from "../domain/status";
import { moveTask, toggleAssignee } from "../domain/tasks";
import { categoriesFromColor } from "./convert";
import { dumpableKv } from "./bestand-fixture";
import type { QueuedOp } from "./queue";
import { dumpRequests, harness, type Harness } from "./testing";

afterAll(() => dumpRequests());
afterEach(() => vergissAussenFreigaben());

const T = "t-417";
const PATCH = /^\/planner\/tasks\/[^/]+$/;
/** Planner führt aus, die Verbindung reißt vor der Antwort ab: Der Auftrag bleibt mit unklarem Ausgang stehen */
async function antwortVerloren(h: Harness, fn: (d: State) => void) {
  h.mock.inject({ method: "PATCH", path: PATCH, status: 0, after: true });
  await h.change(fn);
  expect(h.sync.queue.ops.find((o) => o.kind === "task.patch"), "Auftrag steht noch, Ausgang unklar").toMatchObject({ unknown: true });
}
const abarbeiten = async (h: Harness) => {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};
const kollegen = (s: State) => s.people.filter((p) => p.id !== s.me && p.graph?.id && p.email);
const aufgabe = (h: Harness): Task => h.store.getState().tasks.find((t) => t.id === T)!;
const inPlanner = (h: Harness) => h.mock.tenant.tasks.get(aufgabe(h).graph!.id)! as Record<string, unknown> & { assignments: Record<string, unknown>; title: string };
const mails = (h: Harness) => h.mock.post().filter((p) => p.art === "assign").map((p) => p.an);
/** Kollege ändert in Planner: neue Fassung (ETag) */
const inPlannerGeaendert = (h: Harness, fn: (x: ReturnType<typeof inPlanner>) => void) => {
  const x = inPlanner(h);
  fn(x);
  x._v = ((x._v as number | undefined) ?? 1) + 1;
};
const zuweisen = (id: string) => (d: State) => {
  aussenFreigeben(T);
  toggleAssignee(d, T, id);
};

/** Aufgabe ohne Zuständige, in Planner angelegt und gelesen; schreibt jede Fassung der Warteschlange mit */
async function start(aussen: "send" | "skip" = "skip", asked: { an: { email: string; art: string }[] }[] = []) {
  const kv = dumpableKv({});
  const schlangen: QueuedOp[][] = [];
  const set = kv.set.bind(kv);
  kv.set = async (key, value) => {
    if (key === "queue") schlangen.push(structuredClone(value as QueuedOp[]));
    return set(key, value);
  };
  const h = await harness({ kv, aussen, asked });
  await h.change((d) => {
    const vorlage = d.tasks.find((t) => t.graph?.id && !t.graph.extra?.todoListId && !t.deleted)!;
    d.tasks.push({ ...structuredClone(vorlage), id: T, title: "Punkte prüfen 417", graph: undefined, notes: "", checklist: [], assigneeIds: [] });
  });
  await abarbeiten(h);
  await h.pull();
  h.mock.clearPost();
  schlangen.length = 0;
  const [a, b] = kollegen(h.store.getState());
  return { h, kv, schlangen, asked, a: a!, b: b! };
}

describe("Zuweisung nach verlorener Antwort", () => {
  it("nichts dazwischen: eine Mail, Zuweisung steht", async () => {
    const { h, a } = await start();
    await antwortVerloren(h, zuweisen(a.id));
    await abarbeiten(h);
    expect(mails(h)).toEqual([a.email]);
    expect(Object.keys(inPlanner(h).assignments)).toEqual([a.graph!.id]);
    expect(aufgabe(h).graph?.conflict ?? null, "die eigene Änderung ist kein Konflikt").toBeNull();
  });

  it("503 nach dem Ausführen (der Transport wiederholt selbst): eine Mail, kein Konflikt", async () => {
    const { h, a } = await start();
    h.mock.inject({ method: "PATCH", path: PATCH, status: 503, after: true });
    await h.change(zuweisen(a.id));
    await abarbeiten(h);
    expect(mails(h)).toEqual([a.email]);
    expect(aufgabe(h).graph?.conflict ?? null).toBeNull();
  });

  it("die Person gibt die Aufgabe vor der Wiederholung zurück: nachgefragt, „Nicht senden“ lässt ihre Änderung stehen", async () => {
    const { h, a, asked } = await start();
    await antwortVerloren(h, zuweisen(a.id));
    expect(mails(h)).toEqual([a.email]);
    inPlannerGeaendert(h, (x) => void delete x.assignments[a.graph!.id]);
    await abarbeiten(h);
    expect(asked.map((q) => q.an.map((y) => y.email))).toEqual([[a.email]]);
    expect(mails(h)).toEqual([a.email]);
    expect(Object.keys(inPlanner(h).assignments)).toEqual([]);
    expect(aufgabe(h).assigneeIds).toEqual([]);
  });

  it("… „Senden“: genau einmal erneut zugewiesen, nicht noch einmal gefragt", async () => {
    const { h, a, asked } = await start("send");
    await antwortVerloren(h, zuweisen(a.id));
    inPlannerGeaendert(h, (x) => void delete x.assignments[a.graph!.id]);
    await abarbeiten(h);
    expect(asked).toHaveLength(1);
    expect(mails(h)).toEqual([a.email, a.email]);
    expect(Object.keys(inPlanner(h).assignments)).toEqual([a.graph!.id]);
  });

  it("der erste Versuch kam nie an: geht ohne Rückfrage genau einmal hinaus", async () => {
    const { h, a, asked } = await start();
    h.mock.inject({ method: "PATCH", path: PATCH, status: 0 });
    await h.change(zuweisen(a.id));
    expect(mails(h)).toEqual([]);
    await abarbeiten(h);
    expect(asked).toEqual([]);
    expect(mails(h)).toEqual([a.email]);
  });

  it("ein Kollege weist vor der Wiederholung eine zweite Person zu: sie bleibt", async () => {
    const { h, a, b } = await start();
    await antwortVerloren(h, zuweisen(a.id));
    inPlannerGeaendert(h, (x) => void (x.assignments[b.graph!.id] = { orderHint: "x" }));
    await abarbeiten(h);
    await h.pull();
    expect(Object.keys(inPlanner(h).assignments).sort()).toEqual([a.graph!.id, b.graph!.id].sort());
    expect([...aufgabe(h).assigneeIds].sort()).toEqual([a.id, b.id].sort());
    expect(mails(h)).toEqual([a.email]);
  });
});

describe("Neustart mit älterem Stand, Zuweisung war schon ausgeführt", () => {
  const LAGEN = ["alte Schlange", "beides alt", "Zustand alt"] as const;
  it.each(LAGEN)("%s, die Person hat die Aufgabe zurückgegeben: keine zweite Mail", async (lage) => {
    const { h, kv, schlangen, a } = await start();
    h.store.mutate("Test", zuweisen(a.id));
    const alt = structuredClone(h.store.getState());
    await h.sync.flush();
    await abarbeiten(h);
    expect(mails(h)).toEqual([a.email]);
    const schlange = schlangen.find((s) => s.some((o) => o.kind === "task.patch" && !o.started))!;
    expect(schlange).toBeTruthy();
    const neu = structuredClone(h.store.getState());
    inPlannerGeaendert(h, (x) => void delete x.assignments[a.graph!.id]);
    vergissAussenFreigaben();
    const inhalt: Record<string, unknown> = { ...kv.dump(), queue: lage === "Zustand alt" ? [] : schlange };
    if (lage === "beides alt") delete inhalt.queueErledigt;
    const h2 = await harness({ kv: dumpableKv(inhalt), aussen: "skip", mock: h.mock, initial: lage === "alte Schlange" ? neu : alt });
    await abarbeiten(h2);
    await h2.pull();
    await abarbeiten(h2);
    expect(mails(h2)).toEqual([a.email]);
    expect(Object.keys(inPlanner(h2).assignments)).toEqual([]);
  });
});

describe("gleichzeitig, ohne verlorene Antwort", () => {
  it("Kollege weist B zu, ich weise A zu, bevor der Abgleich B kennt: beide bleiben", async () => {
    const { h, a, b } = await start();
    inPlannerGeaendert(h, (x) => void (x.assignments[b.graph!.id] = { orderHint: "x" }));
    await h.change(zuweisen(a.id));
    await abarbeiten(h);
    expect(Object.keys(inPlanner(h).assignments).sort()).toEqual([a.graph!.id, b.graph!.id].sort());
  });
  it("Kollege benennt um, ich benenne um und weise zu: kein stilles Überschreiben des Titels", async () => {
    const { h, a } = await start();
    inPlannerGeaendert(h, (x) => void (x.title = "Titel vom Kollegen"));
    await h.change((d) => {
      zuweisen(a.id)(d);
      d.tasks.find((t) => t.id === T)!.title = "Mein Titel";
    });
    await abarbeiten(h);
    expect(inPlanner(h).title).toBe("Titel vom Kollegen");
    expect(aufgabe(h).graph?.conflict ?? null).not.toBeNull();
  });
  it("Kollege trägt B aus, ich weise A zu: B kommt nicht zurück", async () => {
    const { h, a, b } = await start();
    await h.change(zuweisen(b.id));
    await abarbeiten(h);
    await h.pull();
    h.mock.clearPost();
    inPlannerGeaendert(h, (x) => void delete x.assignments[b.graph!.id]);
    await h.change(zuweisen(a.id));
    await abarbeiten(h);
    expect(Object.keys(inPlanner(h).assignments)).toEqual([a.graph!.id]);
    expect(mails(h)).toEqual([a.email]);
  });
  it("Gegenprobe: ich trage A aus und weise B zu – beides kommt an", async () => {
    const { h, a, b } = await start();
    await h.change(zuweisen(a.id));
    await abarbeiten(h);
    await h.pull();
    await h.change((d) => {
      zuweisen(b.id)(d);
      toggleAssignee(d, T, a.id);
    });
    await abarbeiten(h);
    expect(Object.keys(inPlanner(h).assignments)).toEqual([b.graph!.id]);
  });
  it("ich trage A aus, während der Kollege B einträgt: nur B bleibt, auch bei mir", async () => {
    const { h, a, b } = await start();
    await h.change(zuweisen(a.id));
    await abarbeiten(h);
    await h.pull();
    inPlannerGeaendert(h, (x) => void (x.assignments[b.graph!.id] = { orderHint: "x" }));
    await h.change((d) => void toggleAssignee(d, T, a.id));
    await abarbeiten(h);
    expect(Object.keys(inPlanner(h).assignments)).toEqual([b.graph!.id]);
    expect(aufgabe(h).assigneeIds).toEqual([b.id]);
  });
  it("zwei Personen gleichzeitig an zwei Geräten: beide zuständig, je eine Mail, kein Hinweis, danach überall gleich", async () => {
    const { h, a, b } = await start();
    const c = kollegen(h.store.getState())[2]!;
    const h2 = await harness({ mock: h.mock, user: c.email, aussen: "skip" });
    await h2.pull();
    const t2 = () => h2.store.getState().tasks.find((t) => t.graph?.id === aufgabe(h).graph!.id)!;
    h.mock.clearPost();
    await h.change(zuweisen(a.id));
    await h2.change((d) => {
      aussenFreigeben(t2().id);
      toggleAssignee(d, t2().id, h2.store.getState().people.find((p) => p.graph?.id === b.graph!.id)!.id);
    });
    await abarbeiten(h);
    await abarbeiten(h2);
    await h.pull();
    await h2.pull();
    const beide = [a.graph!.id, b.graph!.id].sort();
    expect(Object.keys(inPlanner(h).assignments).sort()).toEqual(beide);
    expect(mails(h).sort()).toEqual([a.email, b.email].sort());
    for (const [g, t] of [[h, aufgabe(h)], [h2, t2()]] as const) {
      expect(t.assigneeIds.map((id) => g.store.getState().people.find((p) => p.id === id)?.graph?.id).sort()).toEqual(beide);
      expect(t.graph?.conflict ?? null).toBeNull();
    }
  });
  it("zwei eigene Zuweisungen kurz hintereinander vor dem Abgleich: beide, je eine Mail, B vom Kollegen bleibt", async () => {
    const { h, a, b } = await start();
    const c = kollegen(h.store.getState())[2]!;
    inPlannerGeaendert(h, (x) => void (x.assignments[b.graph!.id] = { orderHint: "vom-kollegen" }));
    await h.change(zuweisen(a.id));
    expect([...aufgabe(h).assigneeIds].sort(), "Antwort übernommen").toEqual([a.id, b.id].sort());
    await h.change(zuweisen(c.id));
    await abarbeiten(h);
    expect(Object.keys(inPlanner(h).assignments).sort()).toEqual([a, b, c].map((p) => p.graph!.id).sort());
    expect(inPlanner(h).assignments[b.graph!.id]).toEqual({ orderHint: "vom-kollegen" });
    expect(mails(h).sort()).toEqual([a.email, c.email].sort());
  });
  it("412 zwischen Lesen und Schreiben: der Kollege trägt B genau dann ein – beide bleiben, kein Konflikt", async () => {
    const { h, a, b } = await start();
    let einmal = true;
    h.mock.inject({
      method: "PATCH",
      path: PATCH,
      status: 500,
      when: () => {
        if (einmal) inPlannerGeaendert(h, (x) => void (x.assignments[b.graph!.id] = { orderHint: "x" }));
        einmal = false;
        return false;
      },
    });
    await h.change(zuweisen(a.id));
    await abarbeiten(h);
    expect(einmal).toBe(false);
    expect(Object.keys(inPlanner(h).assignments).sort()).toEqual([a.graph!.id, b.graph!.id].sort());
    expect(mails(h)).toEqual([a.email]);
    expect(aufgabe(h).graph?.conflict ?? null).toBeNull();
  });
  it("Planner meldet die gleichzeitige Änderung als 409 statt 412: neu gelesen, genau eine Mail", async () => {
    const { h, a } = await start();
    h.mock.inject({ method: "PATCH", path: PATCH, status: 409, body: { error: { code: "Conflict", message: "The attempted changes conflicted with already accepted changes." } } });
    await h.change(zuweisen(a.id));
    await abarbeiten(h);
    expect(mails(h)).toEqual([a.email]);
    expect(aufgabe(h).graph?.conflict ?? null).toBeNull();
  });
  it("Person nur als Kennung bekannt: bleibt bei meiner Zuweisung, und nach dem Abgleich kann ich sie austragen", async () => {
    const { h, a } = await start();
    const fremd = "0f0f0f0f-1111-4222-8333-444455556666";
    inPlannerGeaendert(h, (x) => void (x.assignments[fremd] = { orderHint: "x" }));
    await h.change(zuweisen(a.id));
    await abarbeiten(h);
    expect(Object.keys(inPlanner(h).assignments).sort()).toEqual([fremd, a.graph!.id].sort());
    await h.pull();
    const platzhalter = h.store.getState().people.find((p) => p.graph?.id === fremd)!;
    expect(aufgabe(h).assigneeIds).toContain(platzhalter.id);
    await h.change((d) => void toggleAssignee(d, T, platzhalter.id));
    await abarbeiten(h);
    expect(Object.keys(inPlanner(h).assignments)).toEqual([a.graph!.id]);
  });
  it("Auftrag aus einer früheren Fassung ohne Stand von vorher: trägt niemanden aus", async () => {
    const { h, a, b } = await start();
    inPlannerGeaendert(h, (x) => void (x.assignments[b.graph!.id] = { orderHint: "x" }));
    h.mock.inject({ method: "GET", path: PATCH, status: 0, times: 20 });
    await h.change(zuweisen(a.id));
    const op = h.sync.queue.ops.find((o) => o.kind === "task.patch")!;
    expect(op).toBeTruthy();
    delete op.base;
    h.mock.clearInjections();
    await abarbeiten(h);
    expect(Object.keys(inPlanner(h).assignments).sort()).toEqual([a.graph!.id, b.graph!.id].sort());
  });
  it("Umbenennen und Zuweisen in einem Auftrag, Kollege weist nur B zu: alles kommt an, kein Konflikt", async () => {
    const { h, a, b } = await start();
    inPlannerGeaendert(h, (x) => void (x.assignments[b.graph!.id] = { orderHint: "x" }));
    await h.change((d) => {
      zuweisen(a.id)(d);
      d.tasks.find((t) => t.id === T)!.title = "Mein Titel";
    });
    await abarbeiten(h);
    expect(inPlanner(h).title).toBe("Mein Titel");
    expect(Object.keys(inPlanner(h).assignments).sort()).toEqual([a.graph!.id, b.graph!.id].sort());
    expect(aufgabe(h).graph?.conflict ?? null).toBeNull();
  });
});

describe("Planner liefert kurz nach dem eigenen Schreiben noch die vorige Fassung", () => {
  const farbe = (c: Task["color"]) => (d: State) => void (d.tasks.find((t) => t.id === T)!.color = c);
  it("Farbe zweimal hintereinander: die letzte gilt, kein Konflikt", async () => {
    const { h } = await start();
    h.mock.lieferAlteFassung(PATCH, 0);
    await h.change(farbe("blue"));
    h.mock.lieferAlteFassung(PATCH, 1);
    await h.change(farbe("red"));
    await abarbeiten(h);
    expect(aufgabe(h).graph?.conflict ?? null).toBeNull();
    expect(Object.entries(inPlanner(h).appliedCategories as Record<string, boolean>).filter(([, v]) => v).map(([k]) => k)).toEqual(Object.keys(categoriesFromColor("red")));
  });
  it("zwei Zuweisungen hintereinander: beide stehen, je genau eine Mail", async () => {
    const { h, a, b, asked } = await start();
    h.mock.lieferAlteFassung(PATCH, 0);
    await h.change(zuweisen(a.id));
    h.mock.lieferAlteFassung(PATCH, 2);
    await h.change(zuweisen(b.id));
    await abarbeiten(h);
    expect(Object.keys(inPlanner(h).assignments).sort()).toEqual([a.graph!.id, b.graph!.id].sort());
    expect(mails(h).sort()).toEqual([a.email, b.email].sort());
    expect([...aufgabe(h).assigneeIds].sort()).toEqual([a.id, b.id].sort());
    expect(asked).toEqual([]);
  });
  it("eben zugewiesen, gleich wieder ausgetragen: niemand mehr zuständig", async () => {
    const { h, a } = await start();
    h.mock.lieferAlteFassung(PATCH, 0);
    await h.change(zuweisen(a.id));
    h.mock.lieferAlteFassung(PATCH, 1);
    await h.change((d) => void toggleAssignee(d, T, a.id));
    await abarbeiten(h);
    expect(Object.keys(inPlanner(h).assignments)).toEqual([]);
    expect(mails(h)).toEqual([a.email]);
  });
  it("Antwort verloren, Wiederholung liest noch die alte Fassung: keine zweite Mail, keine Rückfrage", async () => {
    const { h, a, asked } = await start();
    h.mock.lieferAlteFassung(PATCH, 0);
    await antwortVerloren(h, zuweisen(a.id));
    h.mock.lieferAlteFassung(PATCH, 1);
    await abarbeiten(h);
    expect(mails(h)).toEqual([a.email]);
    expect(asked).toEqual([]);
    expect(aufgabe(h).assigneeIds).toEqual([a.id]);
  });
});

describe("Farbe", () => {
  const farbe = (c: Task["color"]) => (d: State) => void (d.tasks.find((t) => t.id === T)!.color = c);
  const an = (h: Harness) => Object.entries((inPlanner(h).appliedCategories ?? {}) as Record<string, boolean>).filter(([, v]) => v).map(([k]) => k).sort();
  const kategorie = (c: Task["color"]) => Object.keys(categoriesFromColor(c))[0]!;
  it("weitere Kategorie des Kollegen bleibt, meine wechselt und bleibt nach dem Abgleich meine Farbe", async () => {
    const { h } = await start();
    await h.change(farbe("blue"));
    await abarbeiten(h);
    await h.pull();
    inPlannerGeaendert(h, (x) => void (x.appliedCategories = { [kategorie("green")]: true, [kategorie("blue")]: true }));
    await h.change(farbe("red"));
    await abarbeiten(h);
    expect(an(h)).toEqual([kategorie("green"), kategorie("red")].sort());
    await h.pull();
    expect(aufgabe(h).color).toBe("red");
    expect(aufgabe(h).graph?.conflict ?? null).toBeNull();
  });
  it("Kollege hat dieselbe Farbe umgestellt: Konflikt statt still überschrieben", async () => {
    const { h } = await start();
    await h.change(farbe("blue"));
    await abarbeiten(h);
    await h.pull();
    inPlannerGeaendert(h, (x) => void (x.appliedCategories = { [kategorie("green")]: true }));
    await h.change(farbe("red"));
    await abarbeiten(h);
    expect(an(h)).toEqual([kategorie("green")]);
    expect(aufgabe(h).graph?.conflict ?? null).not.toBeNull();
  });
});

describe("Fälligkeit in Planner entfernt", () => {
  it.each([false, true])("Fremde Löschung gilt auch beim eigenen Verschieben des Termins (mit Zuweisung: %s)", async (mitZuweisung) => {
    const { h, a } = await start();
    inPlannerGeaendert(h, (g) => void (g.dueDateTime = "2027-01-03T12:00:00Z"));
    await h.pull();
    expect(aufgabe(h).due).toBe("2027-01-03");
    inPlannerGeaendert(h, (g) => void (g.dueDateTime = null));
    await h.change((d) => {
      if (mitZuweisung) zuweisen(a.id)(d);
      d.tasks.find((t) => t.id === T)!.due = "2027-01-04";
    });
    await abarbeiten(h);
    expect(inPlanner(h).dueDateTime).toBeNull();
    expect(aufgabe(h).graph?.conflict).toBeTruthy();
    expect(mails(h)).toEqual([]);
  });

  it("beide entfernen denselben Termin, kein Konflikt", async () => {
    const { h } = await start();
    inPlannerGeaendert(h, (g) => void (g.dueDateTime = "2027-01-03T12:00:00Z"));
    await h.pull();
    expect(aufgabe(h).due).toBe("2027-01-03");
    inPlannerGeaendert(h, (g) => void (g.dueDateTime = null));
    await h.change((d) => void delete d.tasks.find((t) => t.id === T)!.due);
    await abarbeiten(h);
    expect(aufgabe(h).graph?.conflict).toBeFalsy();
    expect(inPlanner(h).dueDateTime).toBeNull();
  });
});

describe("Fortschritt in Planner", () => {
  it.each([50, 100])("Verschieben zwischen offenen Status lässt fremde %i Prozent stehen", async (wert) => {
    const { h } = await start();
    // Die Vorlage aus dem Bestand ist erledigt: erst in einen offenen Status, dann zwischen offenen verschieben
    const offen = () => h.store.getState().buckets.filter((b) => b.graph && b.projectId === aufgabe(h).projectId && !flagOf(b, "countsDone"));
    if (aufgabe(h).completedAt) {
      await h.change((s) => void moveTask(s, T, offen()[0]!.id));
      await abarbeiten(h);
      await h.pull();
    }
    const task = aufgabe(h);
    const bucket = offen().find((b) => b.id !== task.bucketId)!;
    expect(bucket).toBeTruthy();
    expect(task.completedAt).toBeFalsy();
    expect(inPlanner(h).percentComplete ?? 0).toBeLessThan(100);
    inPlannerGeaendert(h, (g) => { g.percentComplete = wert; });
    h.mock.clearRequests();
    const ab = h.mock.allRequests().length;
    await h.change((s) => void moveTask(s, T, bucket.id));
    await abarbeiten(h);
    const reqs = h.mock.allRequests().slice(ab).filter((r) => r.method === "PATCH" && r.path === `/planner/tasks/${task.graph!.id}`);
    expect(reqs[0]?.status).toBe(412);
    expect(reqs.at(-1)?.body).toMatchObject({ bucketId: bucket.graph!.id });
    for (const r of reqs) expect(r.body).not.toHaveProperty("percentComplete");
    expect(inPlanner(h).percentComplete).toBe(wert);
    await h.pull();
    expect(!!aufgabe(h).completedAt).toBe(wert === 100);
    expect(mails(h)).toEqual([]);
  });

  it("Wechsel in einen Status mit anderem Fortschritt, Planner noch auf dem alten Wert: der neue geht hinaus (#419)", async () => {
    const { h } = await start();
    const offen = () => h.store.getState().buckets.filter((b) => b.graph && b.projectId === aufgabe(h).projectId && !flagOf(b, "countsDone"));
    if (aufgabe(h).completedAt) {
      await h.change((s) => void moveTask(s, T, offen().find((b) => plannerPercent(b) === 0)!.id));
      await abarbeiten(h);
      await h.pull();
    }
    expect(inPlanner(h).percentComplete ?? 0).toBe(0);
    const halb = offen().find((b) => plannerPercent(b) === 50);
    expect(halb, "Bestand hat einen Status mit 50 Prozent").toBeTruthy();
    await h.change((s) => void moveTask(s, T, halb!.id));
    await abarbeiten(h);
    expect(inPlanner(h).percentComplete).toBe(50);
    expect(mails(h)).toEqual([]);
  });

  it("eigener Wechsel zu erledigt sendet 100 Prozent", async () => {
    const { h } = await start();
    const ist = aufgabe(h);
    const fertig = h.store.getState().buckets.find((b) => b.graph && b.projectId === ist.projectId && flagOf(b, "countsDone"))!;
    await h.change((s) => void moveTask(s, T, fertig.id));
    await abarbeiten(h);
    expect(inPlanner(h).percentComplete).toBe(100);
  });
});
