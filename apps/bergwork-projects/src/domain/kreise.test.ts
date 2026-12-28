// Projektleiste je Personenkreis (Rückmeldung 24.11.2026): „Meine“, eine Person, „Alle“ – dieselben Gruppen wie unter
// „Meine“, dazu „Erledigt“ (Eigenschaft des Projekts) getrennt von „Nichts offen“ (im Kreis hat keiner etwas offen).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seed } from "./seed";
import type { Bucket, CalendarEvent, MailMessage, Project, State, Task } from "./types";
import { circleGroup, openCountOf, personalGroup, personCircle } from "./selectors";
import { shareBoxId } from "./mail-share";
import { startActivity } from "./time";
import { listGroups } from "../shell/projectGroups";

const P = "p-kreis";
let s: State;
let x: string;
let p: Project;

function bucket(id: string, patch: Partial<Bucket>): Bucket {
  return { id, projectId: P, order: 0, name: id, kind: "open", ...patch };
}

function task(id: string, patch: Partial<Task> = {}): Task {
  const t: Task = { id, projectId: P, bucketId: "b-open", title: id, notes: "", assigneeIds: [], color: "default", order: 0, checklist: [], createdAt: "2026-11-01T08:00:00.000Z", ...patch };
  s.tasks.push(t);
  return t;
}

function event(id: string, patch: Partial<CalendarEvent>): CalendarEvent {
  const e: CalendarEvent = { id, ownerId: s.me, title: id, start: "", end: "", attendeeIds: [], projectId: P, ...patch };
  (s.events ??= []).push(e);
  return e;
}

const at = (days: number, hour: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};

const X = () => personCircle(x);

// feste Tageszeit (12 Uhr Ortszeit): „heute 23 Uhr“ liegt sonst ab 23 Uhr in der Vergangenheit (Rückmeldung 27.11.2026)
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 26, 12, 0, 0));
});
afterEach(() => vi.useRealTimers());

beforeEach(() => {
  s = seed();
  x = s.people.find((q) => q.id !== s.me)!.id;
  p = { ...s.projects[0]!, id: P, name: "Kreis", number: "K-1", archived: false, manualDone: undefined, ownerId: s.me, memberIds: [x], roles: [] };
  s.projects.push(p);
  s.buckets.push(
    bucket("b-open", { kind: "open", actionable: true, countsTotal: true, isDefault: true, order: 0 }),
    bucket("b-wait", { kind: "waiting", actionable: false, parksProject: true, countsTotal: true, order: 1 }),
    bucket("b-done", { kind: "done", countsDone: true, countsTotal: true, actionable: false, order: 2 }),
  );
});

describe("Drei Personenkreise", () => {
  it("Projekt ohne Aufgaben und ohne Beteiligung: unter „Alle“ „Nichts offen“, nie „Erledigt“; unter Person und „Meine“ nicht da", () => {
    expect(circleGroup(s, p, "company")).toBe("nothing");
    expect(circleGroup(s, p, X())).toBe("none");
    expect(personalGroup(s, P)).toBe("none");
  });

  it("offene Aufgabe von X: unter X und „Alle“ aktiv, unter „Meine“ nicht; Zahl folgt dem Kreis", () => {
    task("t1", { assigneeIds: [x] });
    expect(circleGroup(s, p, X())).toBe("active");
    expect(circleGroup(s, p, "company")).toBe("active");
    expect(personalGroup(s, P)).toBe("none");
    expect(openCountOf(s, P, X()).tasks).toBe(1);
    expect(openCountOf(s, P, "personal").tasks).toBe(0);
    expect(openCountOf(s, P, "company").tasks).toBe(1);
  });

  it("offene Aufgabe ohne Zuständige: zählt unter „Alle“, nicht unter einer Person (außer sie hat sie heute angelegt)", () => {
    task("t1");
    expect(circleGroup(s, p, "company")).toBe("active");
    expect(circleGroup(s, p, X())).toBe("none");
    // früher selbst angelegt (Vorlage, Planner createdBy): zählt nicht mehr (Rückmeldung 24.11., erledigt-umsortieren-0122.md)
    task("t2", { createdBy: x });
    expect(circleGroup(s, p, X())).toBe("none");
    task("t3", { createdBy: x, createdAt: new Date().toISOString() });
    expect(circleGroup(s, p, X())).toBe("active");
  });

  it("alles Offene wartet: Gruppe „Wartet“ in jedem Kreis", () => {
    task("t1", { assigneeIds: [x], bucketId: "b-wait" });
    expect(circleGroup(s, p, X())).toBe("waiting");
    expect(circleGroup(s, p, "company")).toBe("waiting");
  });

  it("„Erledigt“ ist eine Eigenschaft des Projekts: alle Aufgaben erledigt oder von Hand; „Nichts offen“ getrennt", () => {
    task("t1", { assigneeIds: [x], bucketId: "b-done", completedAt: "2026-11-02T08:00:00.000Z" });
    expect(circleGroup(s, p, "company")).toBe("done");
    expect(circleGroup(s, p, X())).toBe("done");
    // eine offene Aufgabe von jemand anderem: X hat nichts offen, das Projekt ist aber nicht erledigt
    task("t2", { assigneeIds: [s.me] });
    expect(circleGroup(s, p, X())).toBe("nothing");
    expect(circleGroup(s, p, "company")).toBe("active");
  });

  it("von Hand erledigt (#141) ohne Aufgaben: unter „Alle“ „Erledigt“, unter einer unbeteiligten Person nicht da", () => {
    p.manualDone = { on: true, at: "2026-11-20T08:00:00.000Z", by: s.me };
    expect(circleGroup(s, p, "company")).toBe("done");
    expect(circleGroup(s, p, X())).toBe("none");
  });

  it("laufende Zeit im Kreis macht das Projekt immer aktiv – auch erledigt; fremde Zeit nicht unter „Meine“", () => {
    task("t1", { assigneeIds: [x], bucketId: "b-done", completedAt: "2026-11-02T08:00:00.000Z" });
    p.manualDone = { on: true, at: "2026-11-20T08:00:00.000Z", by: s.me };
    startActivity(s, P, undefined, new Date(), x);
    expect(circleGroup(s, p, X())).toBe("active");
    expect(circleGroup(s, p, "company")).toBe("active");
    expect(personalGroup(s, P)).not.toBe("active");
  });

  it("Termine: X eingeladen, heute → aktiv, später → geplant; abgesagt zählt nicht", () => {
    const e = event("e1", { attendeeIds: [x], start: at(0, 23), end: at(0, 23) });
    expect(circleGroup(s, p, X())).toBe("active");
    expect(openCountOf(s, P, X()).events).toBe(1);
    e.start = at(3, 10);
    e.end = at(3, 11);
    expect(circleGroup(s, p, X())).toBe("planned");
    expect(circleGroup(s, p, "company")).toBe("planned");
    const mail = s.people.find((q) => q.id === x)!.email.toLowerCase();
    e.responses = { [mail]: "declined" as never };
    expect(circleGroup(s, p, X())).toBe("none");
  });

  it("Mails: geteilte Projektmail zählt für X, Mail in X' eigenem Postfach nie (bleibt privat)", () => {
    const base = { conversationId: "c-kreis", direction: "in" as const, from: { name: "Kunde", email: "kunde@extern.example" }, to: [], cc: [], subject: "Frage", body: "", date: new Date().toISOString(), read: false, done: false, flagged: false, attachments: [] };
    s.conversations["c-kreis"] = P;
    s.mailboxes.push({ id: "mb-x", kind: "personal", ownerId: x, name: "X", address: "x@firma.example" });
    s.mails.push({ ...base, id: "m-privat", mailboxId: "mb-x", folderId: "mb-x:inbox" } as MailMessage);
    expect(circleGroup(s, p, X())).toBe("none");
    expect(openCountOf(s, P, X()).mails).toBe(0);
    const box = shareBoxId(P);
    s.mails.push({ ...base, id: "m-geteilt", mailboxId: box, folderId: `${box}:inbox`, shared: { projectId: P, by: x, at: new Date().toISOString(), sourceMailId: "m-quelle", file: "m-geteilt.eml" } } as MailMessage);
    expect(circleGroup(s, p, X())).toBe("active");
    expect(openCountOf(s, P, X()).mails).toBe(1);
  });

  it("Leiste: „Alle“ hat Erledigt und Nichts offen getrennt, jedes Projekt einen Platz; Person blendet Unbeteiligte aus, Suche zeigt sie darunter", () => {
    const keys = (c: Parameters<typeof listGroups>[1], searching = false) => listGroups(s, c, () => true, searching).map((g) => g.key);
    expect(keys("company")).toEqual(["active", "planned", "waiting", "nothing", "done", "archived"]);
    const everywhere = listGroups(s, "company", () => true, false).flatMap((g) => g.projects.map((q) => q.id));
    expect(new Set(everywhere).size).toBe(s.projects.length);
    expect(keys(X())).toEqual(["active", "planned", "waiting", "nothing", "done"]);
    expect(listGroups(s, X(), () => true, false).some((g) => g.projects.some((q) => q.id === P))).toBe(false);
    const found = listGroups(s, X(), (q) => q.id === P, true);
    expect(found.find((g) => g.key === "others")?.projects.map((q) => q.id)).toEqual([P]);
    // „Meine“ unverändert
    expect(keys("personal")).toEqual(["active", "planned", "waiting", "done"]);
  });

  it("! (Rückmeldung 27.11.2026): holt ein sonst unsichtbares Projekt in den Hauptblock, ändert aber keine Reihenfolge und keine Gruppe", () => {
    const ids = (c: Parameters<typeof listGroups>[1], f?: Set<string>) => listGroups(s, c, () => true, false, f).map((g) => [g.key, g.projects.map((q) => q.id)] as const);
    // unter einer Person (X) bleibt P weg: der Kreis zeigt deren Beteiligung, nicht meine !
    expect(ids(X(), new Set([P]))).toEqual(ids(X()));
    // unter „Meine“: P (unbeteiligt) mit ! im Hauptblock, alles andere wie vorher
    const before = ids("personal");
    const after = ids("personal", new Set([P]));
    expect(before.some(([, list]) => list.includes(P))).toBe(false);
    expect(after.find(([k]) => k === "active")![1]).toContain(P);
    expect(after.map(([k, list]) => [k, list.filter((id) => id !== P)])).toEqual(before);
    // ein Projekt mit Platz bleibt in seiner Gruppe an seiner Stelle
    const placedId = before.flatMap(([, list]) => list)[0];
    if (placedId) expect(ids("personal", new Set([placedId]))).toEqual(before);
  });
});
