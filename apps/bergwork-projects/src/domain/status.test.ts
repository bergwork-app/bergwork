// Statusmodell: Florians Beispiele (VERALLGEMEINERUNG.md §3.3), verlustfreie Migration (§3.4), Namens-Invarianz,
// Invarianten, Planner-/To-Do-Abbildung.

import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { seedVariant } from "./seed-edge";
import type { State, StatusDef } from "./types";
import { bucketOf, bucketsOf, companyGroup, isActionable, isCompleted, openCountOf, personalGroup, progressOf, tasksOf, waitingGroupLabel } from "./selectors";
import { addBucket, addTask, completeTask, deleteBucket, moveTask, renameBucket, reopenTask, setBucketStatus } from "./tasks";
import {
  companyWorkflow, defaultWorkflow, kindLabel, deleteTemplateStatus, flagOf, fromLegacyClass, guessStatus, migrateState, moveTemplateStatus, normalizeDefault, patchStatusList, plannerPercent, statusForTodo,
  statusIcon, todoStatus,
} from "./status";
import { instantiate, saveAsTemplate } from "./templates";
import { projectToDoc } from "../graph/docs";

const P = "p-sonnenhain";
const byName = (s: State, name: string, projectId = P) => bucketsOf(s, projectId).find((b) => b.name === name)!;
const task = (s: State, title: string, projectId = P) => s.tasks.find((t) => t.projectId === projectId && t.title === title)!;

/** Alles, was Ansichten aus dem Status ableiten – muss bei reinen Namens-/Symboländerungen gleich bleiben */
function metrics(s: State) {
  return s.projects.map((p) => ({
    id: p.id,
    progress: progressOf(s, p.id),
    company: openCountOf(s, p.id, "company"),
    personal: openCountOf(s, p.id, "personal"),
    personalGroup: personalGroup(s, p.id),
    companyGroup: companyGroup(s, p),
    done: tasksOf(s, p.id).map((t) => isCompleted(s, t)),
    actionable: tasksOf(s, p.id).map((t) => isActionable(s, t)),
    planner: tasksOf(s, p.id).map((t) => (t.completedAt ? 100 : plannerPercent(bucketOf(s, t)))),
  }));
}

describe("Florians Beispiele", () => {
  it("eigene Symbole je Status (Statusform oder Projektsymbol), Rechnung unverändert", () => {
    const s = seed();
    const before = metrics(s);
    expect(setBucketStatus(s, byName(s, "ToDo").id, { icon: "inbox", color: "blue" }).ok).toBe(true);
    expect(setBucketStatus(s, byName(s, "Abgeschlossen").id, { icon: "trophy" }).ok).toBe(true);
    expect(statusIcon(byName(s, "ToDo"))).toBe("inbox");
    expect(byName(s, "ToDo").color).toBe("blue");
    expect(statusIcon(byName(s, "Abgeschlossen"))).toBe("trophy");
    expect(metrics(s)).toEqual(before);
    // Symbol zurück auf Standard der Grundart
    setBucketStatus(s, byName(s, "Abgeschlossen").id, { icon: undefined });
    expect(statusIcon(byName(s, "Abgeschlossen"))).toBe("circle-check");
  });

  it("„Abgeschlossen“ anders benennen – gleiche Funktion (Haken, Fortschritt, Gruppen)", () => {
    const s = seed();
    const before = metrics(s);
    renameBucket(s, byName(s, "Abgeschlossen").id, "Fertig gestellt");
    expect(metrics(s)).toEqual(before);
    const t = task(s, "Vorabsteckung");
    expect(completeTask(s, t.id).ok).toBe(true);
    expect(bucketOf(s, t)!.name).toBe("Fertig gestellt");
    expect(isCompleted(s, t)).toBe(true);
    expect(t.completedAt).toBeTruthy();
    expect(progressOf(s, P).done).toBe(before.find((x) => x.id === P)!.progress.done + 1);
    reopenTask(s, t.id);
    expect(isCompleted(s, t)).toBe(false);
  });

  it("weiterer Status, der wie „Bearbeitung Extern“ nicht als erledigt zählt", () => {
    const s = seed();
    const before = progressOf(s, P);
    // „Beim Kunden zur Freigabe“: begonnen, aber gerade nichts zu tun – ohne das Projekt zu parken
    const kunde = addBucket(s, P, { name: "Beim Kunden zur Freigabe", kind: "active", actionable: false }, byName(s, "Prüfung").id);
    const t = task(s, "Lageplan erstellen");
    moveTask(s, t.id, kunde);
    expect(isCompleted(s, t)).toBe(false);
    expect(t.completedAt).toBeUndefined();
    expect(progressOf(s, P)).toEqual(before);
    expect(isActionable(s, t)).toBe(false);
    expect(openCountOf(s, P, "company").tasks).toBe(openCountOf(seed(), P, "company").tasks - 1);
    expect(plannerPercent(bucketOf(s, t))).toBe(50);
    // zweiter wartender Status mit „Projekt wartet“
    const amt = addBucket(s, P, { name: "Bei der Behörde", kind: "waiting" });
    for (const x of tasksOf(s, P)) if (!isCompleted(s, x)) moveTask(s, x.id, amt);
    expect(companyGroup(s, s.projects.find((p) => p.id === P)!)).toBe("waiting");
    expect(waitingGroupLabel(s, [P], false)).toBe(kindLabel("waiting", s));
  });

  it("ganz andere Sachen: Verworfen zählt nicht, Ideen nicht in Meine Aufgaben, zweiter Erledigt-Status", () => {
    const s = seed();
    const verworfen = addBucket(s, P, { name: "Verworfen", kind: "canceled" });
    const ideen = addBucket(s, P, { name: "Ideen", kind: "open", actionable: false });
    const abgerechnet = addBucket(s, P, { name: "Abgerechnet", kind: "done" });
    const before = progressOf(s, P);
    const a = task(s, "Vorabsteckung");
    moveTask(s, a.id, verworfen);
    expect(progressOf(s, P)).toEqual({ done: before.done, total: before.total - 1, percent: Math.round((before.done / (before.total - 1)) * 100) });
    expect(plannerPercent(bucketOf(s, a))).toBe(100);
    const b = task(s, "Schnurgerüst einschneiden");
    moveTask(s, b.id, ideen);
    expect(isActionable(s, b)).toBe(false);
    expect(personalGroup(s, P)).toBe("active");
    const c = task(s, "Lageplan erstellen");
    moveTask(s, c.id, abgerechnet);
    expect(isCompleted(s, c)).toBe(true);
    expect(c.completedAt).toBeTruthy();
  });
});

describe("Name-Invarianz", () => {
  it("alle Statusnamen zufällig umbenennen → Fortschritt, Offen-Zahlen, Gruppen, Planner gleich", () => {
    for (const s of [seed(), seedVariant("edge")]) {
      const before = metrics(s);
      let n = 0;
      for (const b of s.buckets) b.name = `Status ${(n += 7919) % 1000}`;
      expect(metrics(s)).toEqual(before);
    }
  });

  it("projekt.json trägt die Bedeutung, nicht den Namen", () => {
    const s = seed();
    const p = s.projects.find((x) => x.id === P)!;
    renameBucket(s, byName(s, "Abgeschlossen").id, "Geliefert");
    const doc = projectToDoc(s, p);
    expect(doc.statuses?.find((x) => x.name === "Geliefert")).toMatchObject({ kind: "done" });
    expect(doc.statuses?.filter((x) => x.isDefault)).toHaveLength(1);
  });
});

describe("Migration Datenstand 2 → 3", () => {
  /** Seed zurück in die alte Form (feste Bucketklasse) */
  function legacy(s: State): State {
    const old = structuredClone(s);
    const cls = (b: StatusDef) =>
      b.kind === "done" ? "completed" : b.kind === "waiting" ? "waiting_external" : b.kind === "active" ? (b.icon === "eye" ? "review" : "in_progress") : b.icon === "circle-dashed" ? "backlog" : "todo";
    const strip = (b: StatusDef) => {
      const out = { name: b.name, cls: cls(b) } as Record<string, unknown>;
      for (const k of Object.keys(b)) if (!["kind", "icon", "color", "isDefault"].includes(k)) out[k] = (b as unknown as Record<string, unknown>)[k];
      return out;
    };
    old.buckets = old.buckets.map(strip) as never;
    for (const t of old.templates) t.buckets = t.buckets.map(strip) as never;
    (old as { version: number }).version = 2;
    return old;
  }

  /** Rechnung wie bis Datenstand 2 (feste Klassen) */
  function oldMetrics(s: State) {
    const cls = (t: State["tasks"][number]) => (s.buckets.find((b) => b.id === t.bucketId) as unknown as { cls?: string } | undefined)?.cls ?? "todo";
    return s.projects.map((p) => {
      const tasks = tasksOf(s, p.id);
      const done = tasks.filter((t) => cls(t) === "completed").length;
      return {
        id: p.id,
        progress: { done, total: tasks.length, percent: tasks.length ? Math.round((done / tasks.length) * 100) : null },
        planner: tasks.map((t) => (t.completedAt ? 100 : ["in_progress", "review", "waiting_external"].includes(cls(t)) ? 50 : 0)),
        waiting: tasks.filter((t) => cls(t) === "waiting_external").length,
        open: tasks.filter((t) => !["completed", "waiting_external"].includes(cls(t))).length,
      };
    });
  }

  it("Seed: alte Buckets → gleiche Status (Aussehen) und gleiche Rechnung", () => {
    for (const fresh of [seed(), seedVariant("edge")]) {
      const old = legacy(fresh);
      const expected = oldMetrics(old);
      const migrated = migrateState(structuredClone(old));
      expect(migrated.version).toBe(3);
      // gleiche Darstellung: Grundart, Symbol, Farbe, Startstatus
      const look = (s: State) => s.buckets.map((b) => ({ id: b.id, kind: b.kind, icon: statusIcon(b), color: b.color ?? null, isDefault: !!b.isDefault }));
      expect(look(migrated)).toEqual(look(fresh));
      expect(migrated.templates.map((t) => t.buckets)).toEqual(fresh.templates.map((t) => t.buckets));
      // gleiche Rechnung
      const now = migrated.projects.map((p) => {
        const tasks = tasksOf(migrated, p.id);
        const c = openCountOf(migrated, p.id, "company");
        return { id: p.id, progress: progressOf(migrated, p.id), planner: tasks.map((t) => (t.completedAt ? 100 : plannerPercent(bucketOf(migrated, t)))), waiting: c.waiting, open: c.tasks };
      });
      expect(now).toEqual(expected);
      // idempotent
      expect(migrateState(structuredClone(migrated))).toEqual(migrated);
    }
  });

  it("jede alte Klasse hat ein Gegenstück; erster todo-Bucket wird Startstatus", () => {
    expect(["backlog", "todo", "in_progress", "waiting_external", "review", "completed"].map((c) => fromLegacyClass(c).kind)).toEqual(["open", "open", "active", "waiting", "active", "done"]);
    const s = { buckets: [{ id: "a", projectId: "p", name: "A", cls: "backlog", order: 0 }, { id: "b", projectId: "p", name: "B", cls: "todo", order: 1 }, { id: "c", projectId: "p", name: "C", cls: "completed", order: 2 }], templates: [], version: 2 } as unknown as State;
    migrateState(s);
    expect(s.buckets.map((b) => !!b.isDefault)).toEqual([false, true, false]);
    expect(s.buckets.every((b) => !("cls" in b))).toBe(true);
  });
});

describe("Invarianten und Startstatus", () => {
  it("Lücken im Ablauf sperren nichts (Rückmeldung 23.11.); nur Startstatus nie erledigt", () => {
    const s = seed();
    expect(setBucketStatus(s, byName(s, "Abgeschlossen").id, { isDefault: true }).ok).toBe(false);
    expect(setBucketStatus(s, byName(s, "Abgeschlossen").id, { kind: "active" }).ok).toBe(true);
    expect(setBucketStatus(s, byName(s, "Abgeschlossen").id, { kind: "done" }).ok).toBe(true);
    expect(deleteBucket(s, byName(s, "Abgeschlossen").id, byName(s, "ToDo").id).ok).toBe(true);
    // ohne Erledigt-Spalte markiert der Haken nur (wie Teams-Standardplan)
    const t = task(s, "Vorabsteckung");
    expect(completeTask(s, t.id).ok).toBe(true);
    expect(isCompleted(s, t)).toBe(true);
  });

  it("Startstatus verlegen: neue Aufgaben landen dort; gelöschter Startstatus zieht nach", () => {
    const s = seed();
    expect(setBucketStatus(s, byName(s, "Backlog").id, { isDefault: true }).ok).toBe(true);
    expect(bucketsOf(s, P).filter((b) => b.isDefault).map((b) => b.name)).toEqual(["Backlog"]);
    const id = addTask(s, { projectId: P, title: "Neu" });
    expect(bucketOf(s, s.tasks.find((t) => t.id === id)!)!.name).toBe("Backlog");
    expect(deleteBucket(s, byName(s, "Backlog").id, byName(s, "ToDo").id).ok).toBe(true);
    expect(bucketsOf(s, P).filter((b) => b.isDefault)).toHaveLength(1);
  });

  it("Grundart wechseln setzt Eigenschaften auf deren Standard; eigene Werte nur, wenn abweichend", () => {
    const list = defaultWorkflow();
    expect(patchStatusList(list, 3, { actionable: true }).ok).toBe(true);
    expect(list[3]!.actionable).toBe(true);
    expect(patchStatusList(list, 3, { actionable: false }).ok).toBe(true);
    expect(list[3]!.actionable).toBeUndefined();
    expect(patchStatusList(list, 3, { parksProject: false }).ok).toBe(true);
    expect(patchStatusList(list, 3, { kind: "active" }).ok).toBe(true);
    expect(list[3]!.parksProject).toBeUndefined();
    expect(flagOf(list[3], "actionable")).toBe(true);
  });

  it("normalizeDefault: genau einer, bevorzugt offen und handlungsfähig", () => {
    const list: StatusDef[] = [{ name: "a", kind: "done", isDefault: true }, { name: "b", kind: "open", actionable: false }, { name: "c", kind: "open" }, { name: "d", kind: "open", isDefault: true }];
    normalizeDefault(list);
    expect(list.map((x) => !!x.isDefault)).toEqual([false, false, false, true]);
  });
});

describe("Ebenen: Unternehmen → Vorlage → Projekt", () => {
  it("Projekt ohne Vorlage bekommt den Unternehmensablauf (Kopie)", () => {
    const s = seed();
    s.setup!.workflow = [{ name: "Neu", kind: "open", isDefault: true, icon: "inbox" }, { name: "Läuft", kind: "active" }, { name: "Geliefert", kind: "done", icon: "send" }];
    const id = instantiate(s, { templateId: null, name: "Ohne Vorlage", number: "", ownerId: s.me });
    expect(bucketsOf(s, id).map((b) => [b.name, b.icon, !!b.isDefault])).toEqual([["Neu", "inbox", true], ["Läuft", undefined, false], ["Geliefert", "send", false]]);
    bucketsOf(s, id)[0]!.name = "geändert";
    expect(companyWorkflow(s)[0]!.name).toBe("Neu");
  });

  it("Vorlage: Reihenfolge ändern und Löschen ziehen die Vorlagenaufgaben mit", () => {
    const s = seed();
    const t = s.templates.find((x) => x.id === "tpl-verm")!;
    const before = t.tasks.map((x) => t.buckets[x.bucket]!.name);
    moveTemplateStatus(t, 1, 4);
    expect(t.tasks.map((x) => t.buckets[x.bucket]!.name)).toEqual(before);
    const backlog = t.buckets.findIndex((b) => b.name === "Backlog");
    const todo = t.buckets.findIndex((b) => b.name === "ToDo");
    expect(deleteTemplateStatus(t, backlog, todo).ok).toBe(true);
    expect(t.tasks.every((x) => t.buckets[x.bucket])).toBe(true);
    expect(t.tasks.map((x) => t.buckets[x.bucket]!.name)).toEqual(before.map((n) => (n === "Backlog" ? "ToDo" : n)));
  });

  it("Vorlage aus Projekt: eigene Status (Symbol, Eigenschaften) gehen mit; Begonnenes startet im Startstatus", () => {
    const s = seed();
    setBucketStatus(s, byName(s, "Prüfung").id, { icon: "badge-check", reminders: false });
    const id = saveAsTemplate(s, { projectId: P, name: "Aus Sonnenhain", description: "", include: { folders: false, buckets: true, tasks: true, variables: false, roles: false }, draftMailIds: [] });
    const t = s.templates.find((x) => x.id === id)!;
    expect(t.buckets.find((b) => b.name === "Prüfung")).toMatchObject({ icon: "badge-check", reminders: false, kind: "active" });
    const start = t.buckets.findIndex((b) => b.isDefault);
    for (const x of t.tasks) expect(t.buckets[x.bucket]!.kind === "open" || x.bucket === start).toBe(true);
  });
});

describe("Planner / To Do", () => {
  it("Prozent und To-Do-Status aus Grundart und Eigenschaften, Gegenrichtung findet passenden Status", () => {
    const list = defaultWorkflow();
    expect(list.map((b) => plannerPercent(b))).toEqual([0, 0, 50, 50, 50, 100]);
    expect(list.map((b) => todoStatus(list, b))).toEqual(["deferred", "notStarted", "inProgress", "waitingOnOthers", "inProgress", "completed"]);
    expect(statusForTodo(list, "completed")).toBe(list[5]);
    expect(statusForTodo(list, "notStarted")).toBe(list[1]);
    expect(statusForTodo(list, "deferred")).toBe(list[0]);
    expect(statusForTodo(list, "inProgress", list[4])).toBe(list[4]);
    expect(plannerPercent({ kind: "canceled" })).toBe(100);
    expect(plannerPercent({ kind: "active", countsDone: true })).toBe(100);
  });

  it("geratene Grundart fremder Buckets ist nur Vorschlag", () => {
    expect(guessStatus("Geliefert", 1, 4)).toEqual({ kind: "active", unconfirmed: true });
    expect(guessStatus("Done", 3, 4).kind).toBe("done");
    expect(guessStatus("Irgendwas", 3, 4).kind).toBe("done");
    expect(guessStatus("Irgendwas", 0, 4).kind).toBe("open");
  });
});
