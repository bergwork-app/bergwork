// Rückmeldung 24.11.2026: die einzige offene Aufgabe eines Projekts wurde abgehakt, das Projekt rückte in der linken
// Leiste aber nicht um. Alle Varianten des Abhakens der einzigen
// eigenen Aufgabe, mit übernommenen Zuständen wie im Store (Indexe und Merker aktiv): Die Gruppe unter „Meine“ folgt
// sofort, und der Grund (`personalWhy`) nennt, was das Projekt sonst hält.

import { afterEach, describe, expect, it } from "vitest";
import { seed } from "./seed";
import type { ID, State, Task } from "./types";
import { markStateCommitted } from "./indexes";
import { produce } from "../store/patches";
import { completeTask } from "./tasks";
import { startActivity } from "./time";
import { personalGroup, personalGroupBase, personalMailboxId, personalWhy } from "./selectors";
import { whyLog, whyTarget, whyText } from "./group-why";
import { MAILS_COUNT_AS_OPEN, setPersonalBehavior } from "./behavior";
import { folderId } from "./mail";
import { DIGEST_VERSION, digestKey, setBootDigest } from "./digest";
import { LEAD_ROLE } from "./responsibility";

const P = "p-sonnenhain";
/** jemand anderes als ich (im Beispielbestand ist „ich“ eine der Personen) */
const other = (s: State): ID => s.people.find((p) => p.id !== s.me)!.id;
const DAY = 86_400_000;

/** Übernommener Zustand (wie der Store nach jedem Commit) */
function commit(s: State): State {
  markStateCommitted(s);
  return s;
}
const change = (s: State, fn: (d: State) => unknown) => commit(produce(s, fn).next);

/**
 * Projekt P mit genau einer offenen Aufgabe für mich („Mine“), alles andere fremd zugewiesen bzw. erledigt, keine
 * Mails, Termine oder laufende Zeit von mir dort.
 */
function only(fn?: (d: State, mine: Task) => void): { s: State; mine: ID } {
  let mine = "";
  const s = change(seed(), (d) => {
    const now = new Date().toISOString();
    for (const t of d.tasks) if (t.projectId === P) t.assigneeIds = t.assigneeIds.filter((a) => a !== d.me).concat(t.assigneeIds.includes(d.me) || !t.assigneeIds.length ? [other(d)] : []);
    for (const t of d.tasks) if (t.projectId === P && t.createdBy === d.me) delete t.createdBy;
    for (const t of d.tasks) if (t.projectId === P) delete t.history;
    for (const m of d.mails) if (d.conversations[m.conversationId] === P) m.done = true;
    d.events = (d.events ?? []).filter((e) => e.projectId !== P);
    d.activities = d.activities.filter((a) => !(a.userId === d.me && !a.end));
    const t = d.tasks.find((x) => x.projectId === P && !x.deleted && !x.completedAt && d.buckets.find((b) => b.id === x.bucketId)?.kind === "open")!;
    t.assigneeIds = [d.me];
    t.createdAt = now;
    mine = t.id;
    fn?.(d, t);
  });
  return { s, mine };
}

const done = (s: State, id: ID) => change(s, (d) => void completeTask(d, id));

afterEach(() => setBootDigest({}, null, () => false));

describe("Einzige eigene Aufgabe erledigt: „Meine“ sortiert sofort um", () => {
  it("ohne alles andere: aktiv → Nichts offen", () => {
    const { s, mine } = only();
    expect(personalGroup(s, P)).toBe("active");
    expect(personalWhy(s, P)).toMatchObject({ group: "active", why: "tasks", n: 1, taskId: mine });
    const after = done(s, mine);
    expect(personalGroup(after, P)).toBe("done");
    expect(personalWhy(after, P)).toMatchObject({ group: "done", why: "nothing" });
  });

  it("mehrere Zuständige: Haken gilt für alle (Planner), Projekt nichts offen", () => {
    const { s, mine } = only((d, t) => void (t.assigneeIds = [d.me, other(d)]));
    expect(personalGroup(done(s, mine), P)).toBe("done");
  });

  it("über die Rolle (ohne Zuständige, Projektleitung): wie zugewiesen", () => {
    const { s, mine } = only((d, t) => {
      t.assigneeIds = [];
      d.setup = { ...d.setup!, unassignedTasksFor: LEAD_ROLE };
      d.projects.find((p) => p.id === P)!.ownerId = d.me;
      // andere Aufgaben ohne Zuständige gäbe es über die Rolle auch – hier sind alle fremd zugewiesen
    });
    expect(personalWhy(s, P)).toMatchObject({ group: "active", why: "tasks" });
    expect(personalGroup(done(s, mine), P)).toBe("done");
  });

  it("Haken ohne Erledigt-Status (Teams-Standardplan) zählt erledigt", () => {
    const { s, mine } = only((d) => {
      for (const b of d.buckets) if (b.projectId === P && b.kind === "done") b.kind = "canceled";
    });
    const after = done(s, mine);
    expect(after.tasks.find((t) => t.id === mine)?.completedAt).toBeTruthy();
    expect(personalGroup(after, P)).toBe("done");
  });

  it("in Planner in den Erledigt-Bucket gezogen, Haken nicht gesetzt – und umgekehrt", () => {
    const { s, mine } = only();
    const doneBucket = s.buckets.find((b) => b.projectId === P && b.kind === "done")!.id;
    expect(personalGroup(change(s, (d) => void (d.tasks.find((t) => t.id === mine)!.bucketId = doneBucket)), P)).toBe("done");
    expect(personalGroup(change(s, (d) => void (d.tasks.find((t) => t.id === mine)!.completedAt = new Date().toISOString())), P)).toBe("done");
  });

  it("eigene Uhr läuft am Projekt (ohne Aufgabe): bleibt aktiv, Grund Uhr", () => {
    const { s, mine } = only((d) => startActivity(d, P));
    const after = done(s, mine);
    expect(personalGroup(after, P)).toBe("active");
    expect(personalWhy(after, P)).toMatchObject({ group: "active", why: "clock" });
  });

  it("eigene Uhr läuft an der Aufgabe: Erledigen beendet sie, Projekt nichts offen", () => {
    const { s, mine } = only((d, t) => startActivity(d, P, t.id));
    expect(personalWhy(s, P)).toMatchObject({ why: "clock", taskId: mine });
    expect(personalGroup(done(s, mine), P)).toBe("done");
  });

  it("eigene Uhr an der Aufgabe, Projekt ohne Erledigt-Status: Erledigen beendet sie auch", () => {
    const { s, mine } = only((d, t) => {
      for (const b of d.buckets) if (b.projectId === P && b.kind === "done") b.kind = "canceled";
      startActivity(d, P, t.id);
    });
    const after = done(s, mine);
    expect(after.activities.some((a) => a.taskId === mine && !a.end), "Uhr an erledigter Aufgabe").toBe(false);
    expect(personalGroup(after, P)).toBe("done");
  });

  it("offene Mail im eigenen Postfach (Mails zählen): bleibt aktiv, Grund Mail", () => {
    const { s, mine } = only((d) => {
      setPersonalBehavior(d, MAILS_COUNT_AS_OPEN, true);
      d.personalSetup![d.me] = { ...d.personalSetup![d.me]!, since: new Date(Date.now() - 30 * DAY).toISOString() };
      const box = personalMailboxId(d);
      d.conversations["conv-offen"] = P;
      d.mails.push({ id: "m-offen", mailboxId: box, folderId: folderId(box, "inbox"), conversationId: "conv-offen", direction: "in", from: { name: "Kunde", email: "kunde@kunde.example" }, to: [], cc: [], subject: "Frage", body: "", date: new Date().toISOString(), read: false, done: false, flagged: false, attachments: [] });
    });
    const after = done(s, mine);
    expect(personalGroup(after, P)).toBe("active");
    expect(personalWhy(after, P)).toMatchObject({ group: "active", why: "mails", n: 1, conversationId: "conv-offen" });
    // Mail abgehakt: jetzt nichts offen
    expect(personalGroup(change(after, (d) => void (d.mails.find((m) => m.id === "m-offen")!.done = true)), P)).toBe("done");
  });

  it("eigener Termin heute: bleibt aktiv, Grund Termin", () => {
    // läuft gerade (begann vor 10 min, endet in 1 h): zählt zu jeder Tageszeit
    const at = new Date(Date.now() - 10 * 60_000);
    const { s, mine } = only((d) => {
      d.events = [...(d.events ?? []), { id: "ev-heute", ownerId: d.me, title: "Abstimmung", start: at.toISOString(), end: new Date(at.getTime() + 70 * 60_000).toISOString(), attendeeIds: [], projectId: P }];
    });
    const after = done(s, mine);
    expect(personalGroup(after, P)).toBe("active");
    expect(personalWhy(after, P)).toMatchObject({ group: "active", why: "event" });
  });

  it("selbst angelegte Aufgabe ohne Zuständige von früher (Vorlage, Planner createdBy) hält das Projekt nicht", () => {
    const { s, mine } = only((d) => {
      const old = d.tasks.find((t) => t.projectId === P && t.id !== d.tasks.find((x) => x.assigneeIds.includes(d.me) && x.projectId === P)!.id && !t.deleted && !t.completedAt)!;
      old.assigneeIds = [];
      old.createdBy = d.me;
      old.createdAt = new Date(Date.now() - 7 * DAY).toISOString();
    });
    const after = done(s, mine);
    expect(personalGroup(after, P)).toBe("done");
  });

  it("heute selbst angelegte Aufgabe ohne Zuständige hält das Projekt (Rückmeldung 23.11.), Grund genannt", () => {
    let fresh = "";
    const { s, mine } = only((d) => {
      const t = d.tasks.find((x) => x.projectId === P && !x.assigneeIds.includes(d.me) && !x.deleted && !x.completedAt)!;
      t.assigneeIds = [];
      t.createdBy = d.me;
      t.createdAt = new Date().toISOString();
      fresh = t.id;
    });
    const after = done(s, mine);
    expect(personalGroup(after, P)).toBe("active");
    expect(personalWhy(after, P)).toMatchObject({ group: "active", why: "new", n: 1, taskId: fresh });
  });

  it("Merker: dieselben Listen vorher gemerkt, nach dem Erledigen neu gerechnet", () => {
    const { s, mine } = only();
    // mehrfach fragen (Merker gefüllt), dann ändern
    for (let i = 0; i < 3; i += 1) expect(personalGroupBase(s, P)).toBe("active");
    const after = done(s, mine);
    expect(personalGroupBase(after, P)).toBe("done");
    // anderes Projekt geändert: P bleibt richtig
    const other = change(after, (d) => void (d.tasks.find((t) => t.projectId !== P && !t.deleted)!.title += " x"));
    expect(personalGroup(other, P)).toBe("done");
  });

  it("Auszug vom Start (aktiv) gilt nur für den geladenen Zustand: nach dem Erledigen zählt die Rechnung", () => {
    const { s, mine } = only();
    setBootDigest(s, { v: DIGEST_VERSION, [digestKey.personalGroup(P)]: "active" }, () => true);
    expect(personalWhy(s, P)).toMatchObject({ group: "active", why: "start" });
    const after = done(s, mine);
    expect(personalGroup(after, P)).toBe("done");
  });

  it("Tooltip, Ziel und Protokoll aus demselben Grund", () => {
    const { s, mine } = only();
    const title = s.tasks.find((t) => t.id === mine)!.title;
    expect(whyText(s, P)).toBe(`Aktiv: 1 offene Aufgabe für dich – „${title}“`);
    expect(whyTarget(personalWhy(s, P))).toEqual({ tab: "tasks", item: mine });
    const after = done(s, mine);
    expect(whyText(after, P)).toBe("Nichts offen für dich");
    expect(whyTarget(personalWhy(after, P))).toBeNull();
    expect(whyLog(personalWhy(after, P), (id) => `#${id}`)).toBe("nichts offen");
    const clock = change(after, (d) => startActivity(d, P));
    expect(whyText(clock, P)).toBe("Aktiv: deine Uhr läuft");
    const parked = change(s, (d) => {
      const b = d.buckets.find((x) => x.projectId === P && x.kind === "waiting")!;
      d.tasks.find((t) => t.id === mine)!.bucketId = b.id;
    });
    expect(personalGroup(parked, P)).toBe("waiting");
    expect(whyText(parked, P)).toBe(`Wartet: alles für dich Offene liegt in „${parked.buckets.find((x) => x.projectId === P && x.kind === "waiting")!.name}“`);
  });

  it("Tooltip bei offener Mail und Termin heute nennt Zahl bzw. Uhrzeit, Ziel ist die Mail", () => {
    // läuft gerade (begann vor 10 min, endet in 1 h): zählt zu jeder Tageszeit
    const at = new Date(Date.now() - 10 * 60_000);
    const { s, mine } = only((d) => {
      setPersonalBehavior(d, MAILS_COUNT_AS_OPEN, true);
      d.personalSetup![d.me] = { ...d.personalSetup![d.me]!, since: new Date(Date.now() - 30 * DAY).toISOString() };
      const box = personalMailboxId(d);
      d.conversations["conv-offen"] = P;
      d.mails.push({ id: "m-offen", mailboxId: box, folderId: folderId(box, "inbox"), conversationId: "conv-offen", direction: "in", from: { name: "Kunde", email: "kunde@kunde.example" }, to: [], cc: [], subject: "Frage", body: "", date: new Date().toISOString(), read: false, done: false, flagged: false, attachments: [] });
      d.events = [...(d.events ?? []), { id: "ev-heute", ownerId: d.me, title: "Abstimmung", start: at.toISOString(), end: new Date(at.getTime() + 70 * 60_000).toISOString(), attendeeIds: [], projectId: P }];
    });
    const after = done(s, mine);
    expect(whyText(after, P)).toBe("Aktiv: 1 offene Mail");
    expect(whyTarget(personalWhy(after, P))).toEqual({ tab: "mail", item: "conv-offen" });
    const noMail = change(after, (d) => void (d.mails.find((m) => m.id === "m-offen")!.done = true));
    expect(whyText(noMail, P)).toMatch(/^Aktiv: Termin .+ – Abstimmung$/);
    expect(whyTarget(personalWhy(noMail, P))).toEqual({ tab: "calendar", item: null });
  });

  it("von Hand erledigt (#141): Nichts offen mit eigenem Grund, auch mit offener eigener Aufgabe", () => {
    const { s } = only((d) => void (d.projects.find((p) => p.id === P)!.manualDone = { on: true, at: new Date().toISOString(), by: d.me }));
    expect(personalWhy(s, P)).toMatchObject({ group: "done", why: "manual" });
    expect(whyText(s, P)).toBe("Nichts offen: das Projekt ist von Hand erledigt");
  });
});
