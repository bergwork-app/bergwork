// 0.1.12 (Florian im Bürotest): Termine gehören zur Offen-Zahl („Sachen, die ich im Projekt erledigen muss“), und
// „Mail → Termin“ hakt die Mail ab wie „Mail → Aufgabe“ – die Arbeit steht dann im Termin bzw. in der Aufgabe.
// Im echten Modus (Graph-Attrappe): Zustand nach dem ersten Abgleich, Änderungen gehen durch die Abgleich-Schicht.

import { describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { addEvent } from "../domain/calendar";
import { eventFromConversation, taskFromMail } from "../domain/dnd";
import { isOpenMail, openCountOf, openEventsOf, personalGroup } from "../domain/selectors";
import { harness } from "./testing";

const HOUR = 3_600_000;

/** Projekt mit einer offenen, eingegangenen Mail in meinem Postfach */
function projectWithOpenMail(s: State) {
  const own = s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!.id;
  const m = s.mails.find((x) => x.mailboxId === own && isOpenMail(x) && s.conversations[x.conversationId]);
  if (!m) throw new Error("keine offene zugeordnete Mail im Testzustand");
  return { mail: m, projectId: s.conversations[m.conversationId]! };
}

describe("Offen-Zahl zählt Termine (echter Modus)", () => {
  it("eigener Termin zählt an seinem Tag (läuft gerade), späterer/vergangener/abgesagter/fremder nicht (Variante B)", async () => {
    const h = await harness();
    const s0 = h.store.getState();
    const projectId = s0.projects.find((p) => !p.archived)!.id;
    const before = openCountOf(s0, projectId, "personal");
    const now = Date.now();
    await h.change((d) => {
      // läuft gerade: sein Tag ist heute (auch kurz nach Mitternacht – begonnen am Vortag, läuft noch)
      addEvent(d, { title: "Baubesprechung", start: new Date(now - 60_000).toISOString(), end: new Date(now + HOUR).toISOString(), projectId });
      addEvent(d, { title: "Übermorgen", start: new Date(now + 48 * HOUR).toISOString(), end: new Date(now + 49 * HOUR).toISOString(), projectId });
      addEvent(d, { title: "Vorbei", start: new Date(now - 25 * HOUR).toISOString(), end: new Date(now - 24 * HOUR).toISOString(), projectId });
      addEvent(d, { title: "Abgesagt", start: new Date(now + 48 * HOUR).toISOString(), end: new Date(now + 49 * HOUR).toISOString(), projectId, response: "declined" });
      const other = d.people.find((p) => p.id !== d.me);
      if (other) addEvent(d, { title: "Fremd", start: new Date(now + 24 * HOUR).toISOString(), end: new Date(now + 25 * HOUR).toISOString(), projectId }, other.id);
    });
    const after = openCountOf(h.store.getState(), projectId, "personal");
    expect(after.events).toBe(before.events + 1);
    expect(after.total).toBe(before.total + 1);
    expect(after.total).toBe(after.tasks + after.mails + after.events);
    // nach dem Ende fällt er heraus
    const later = openCountOf(h.store.getState(), projectId, "personal", new Date(now + 2 * HOUR));
    expect(later.events).toBeLessThan(after.events);
  });

  it("Projekt (nichts offen): Termin heute → „Meine“ aktiv, nur spätere → „Geplant“ (Variante B)", async () => {
    const h = await harness();
    const s0 = h.store.getState();
    const p = s0.projects.find((x) => !x.archived && ["none", "done"].includes(personalGroup(s0, x.id)));
    expect(p).toBeTruthy();
    if (!p) return;
    const now = Date.now();
    await h.change((d) => void addEvent(d, { title: "Ortstermin", start: new Date(now + 72 * HOUR).toISOString(), end: new Date(now + 73 * HOUR).toISOString(), projectId: p.id }));
    expect(personalGroup(h.store.getState(), p.id)).toBe("planned");
    await h.change((d) => void addEvent(d, { title: "Ortstermin jetzt", start: new Date(now - 60_000).toISOString(), end: new Date(now + HOUR).toISOString(), projectId: p.id }));
    expect(personalGroup(h.store.getState(), p.id)).toBe("active");
    expect(openCountOf(h.store.getState(), p.id, "personal").events).toBeGreaterThanOrEqual(1);
  });
});

describe("Mail → Termin / Mail → Aufgabe: Mail erledigt, neues Objekt offen (echter Modus)", () => {
  it("Mail → Termin", async () => {
    const h = await harness();
    const { mail, projectId } = projectWithOpenMail(h.store.getState());
    const before = openCountOf(h.store.getState(), projectId, "personal");
    let id: string | null = null;
    await h.change((d) => void (id = eventFromConversation(d, mail.conversationId, new Date(Date.now() + 24 * HOUR))));
    const s = h.store.getState();
    expect(id).toBeTruthy();
    const ev = s.events.find((e) => e.id === id)!;
    expect(ev.projectId).toBe(projectId);
    expect(ev.description).toBeTruthy(); // „Aus Mail von …“ mit Auszug: sichtbar, woher der Termin kommt
    expect(s.mails.filter((x) => x.conversationId === mail.conversationId && x.direction === "in" && !x.isDraft).every((x) => x.done)).toBe(true);
    // Termin morgen: zählt an seinem Tag (Variante B), heute ist die Mail erledigt
    const after = openCountOf(s, projectId, "personal");
    expect(after.mails).toBeLessThan(before.mails);
    const onDay = new Date(new Date(ev.start).getTime() + 60_000);
    expect(openEventsOf(s, projectId, "personal", onDay).some((e) => e.id === id)).toBe(true);
  });

  it("Mail → Aufgabe", async () => {
    const h = await harness();
    const { mail, projectId } = projectWithOpenMail(h.store.getState());
    const before = openCountOf(h.store.getState(), projectId, "personal");
    let id: string | null = null;
    await h.change((d) => void (id = taskFromMail(d, mail.id, projectId)));
    const s = h.store.getState();
    expect(id).toBeTruthy();
    expect(s.mails.find((x) => x.id === mail.id)!.done).toBe(true);
    const after = openCountOf(s, projectId, "personal");
    expect(after.mails).toBeLessThan(before.mails);
    expect(after.tasks).toBe(before.tasks + 1);
  });
});

describe("Zählregel Konversationen (echter Modus)", () => {
  it("Weiterleitung in derselben Konversation zählt nicht extra, eigener Absender nie offen", async () => {
    const h = await harness();
    const { mail, projectId } = projectWithOpenMail(h.store.getState());
    const before = openCountOf(h.store.getState(), projectId, "personal").mails;
    const now = Date.now();
    await h.change((d) => {
      // Weiterleitung von außen in derselben Konversation
      d.mails.push({ ...mail, id: "m-fw-1", subject: `WG: ${mail.subject}`, date: new Date(now).toISOString(), done: false, read: false, graph: undefined });
      // eigene Mail (Absender = eigenes Postfach), z. B. Kopie an info@ – nie offen
      const own = d.mailboxes.find((b) => b.kind === "personal" && b.ownerId === d.me)!;
      d.mails.push({ ...mail, id: "m-own-1", conversationId: "conv-own-only", from: { name: "Ich", email: own.address }, date: new Date(now).toISOString(), done: false, graph: undefined });
      d.conversations["conv-own-only"] = projectId;
    });
    const s = h.store.getState();
    expect(openCountOf(s, projectId, "personal").mails).toBe(before);
  });
});

describe("Warten abgelaufen (echter Modus)", () => {
  it("Aufgabe in wartendem Status mit Fälligkeit ≤ heute zählt offen, ohne Fälligkeit bleibt sie wartend", async () => {
    const { isActionable, waitExpired } = await import("../domain/selectors");
    const h = await harness();
    const s0 = h.store.getState();
    const wait = s0.buckets.find((b) => b.kind === "waiting" && !b.actionable);
    if (!wait) throw new Error("kein wartender Status im Testzustand");
    let id = "";
    await h.change((d) => {
      const t = d.tasks.find((x) => x.projectId === wait.projectId && !x.deleted && !x.completedAt)!;
      t.bucketId = wait.id;
      t.assigneeIds = [d.me];
      t.due = undefined;
      id = t.id;
    });
    const before = openCountOf(h.store.getState(), wait.projectId, "personal");
    let t = h.store.getState().tasks.find((x) => x.id === id)!;
    expect(isActionable(h.store.getState(), t)).toBe(false);
    const yesterday = new Date(Date.now() - 86_400_000);
    await h.change((d) => void (d.tasks.find((x) => x.id === id)!.due = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, "0")}-${String(yesterday.getDate()).padStart(2, "0")}`));
    const s = h.store.getState();
    t = s.tasks.find((x) => x.id === id)!;
    expect(waitExpired(s, t)).toBe(true);
    expect(isActionable(s, t)).toBe(true);
    const after = openCountOf(s, wait.projectId, "personal");
    expect(after.tasks).toBe(before.tasks + 1);
    expect(personalGroup(s, wait.projectId)).toBe("active");
  });
});
