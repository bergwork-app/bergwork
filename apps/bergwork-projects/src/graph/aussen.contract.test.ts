// Außenwirkung (domain/aussen.ts): Rückmeldung 24.11.2026 mit 0.1.22 – Termin aus einer Mail angelegt, CC als Teilnehmer
// übernommen, beim Erstellen schon nach Outlook (Einladungen), Entfernen der Leute schickte ihnen Absagen.
// Geprüft gegen den Mock-Graph: `mock.post()` zählt, was Exchange laut Doku an andere verschicken würde (nur
// Nachbildung, nicht gegen echtes Microsoft 365).

import { afterEach, describe, expect, it } from "vitest";
import { harness } from "./testing";
import { aussenFreigeben, vergissAussenFreigaben } from "../domain/aussen";
import { eventFromConversation } from "../domain/dnd";
import { addAddress, removeAttendee } from "../domain/attendees";
import { deleteEvent } from "../domain/calendar";
import type { State } from "../domain/types";

afterEach(() => vergissAussenFreigaben());

const tomorrow = (h: number) => {
  const d = new Date(Date.now() + 86_400_000);
  d.setHours(h, 0, 0, 0);
  return d;
};
type H = Awaited<ReturnType<typeof harness>>;
const eventWrites = (h: H) => h.mock.requests.filter((r) => /\/events/.test(r.path) && r.method !== "GET");
const ev = (h: H, id: string) => h.store.getState().events.find((e) => e.id === id);

/** gesendete Besprechung mit zwei externen Teilnehmern (ausdrücklich „Einladung senden“) */
async function meeting(h: H, id = "ev-runde") {
  await h.change((d) => {
    d.events.push({ id, ownerId: d.me, title: "Baubesprechung", start: tomorrow(9).toISOString(), end: tomorrow(10).toISOString(), attendeeIds: [], external: [{ name: "Max Kunde", email: "max@kunde.example" }, { name: "Eva Statik", email: "eva@statik.example" }] });
    aussenFreigeben(id);
  });
  expect(ev(h, id)?.graph?.id).toBeTruthy();
  h.mock.clearRequests();
  h.mock.clearPost();
}

describe("Termin aus Mail: nichts an Graph vor „Speichern“, keine Teilnehmer", () => {
  it("Mail mit CC → lokaler Entwurf ohne Teilnehmer; Speichern legt eigenen Termin ohne Einladung an", async () => {
    const asked: { an: { email: string; art: string }[] }[] = [];
    const h = await harness({ asked });
    const me = h.store.getState().people.find((p) => p.id === h.store.getState().me)!;
    h.mock.receive(me.email, { subject: "Absteckung Halle", from: "georg@maier.example", to: [me.email, "kollege@kunde.example"], cc: ["chef@kunde.example", "statik@buero.example"] });
    await h.pull();
    const mail = h.store.getState().mails.find((m) => m.subject === "Absteckung Halle")!;
    expect(mail).toBeTruthy();
    h.mock.clearRequests();
    h.mock.clearPost();
    let id: string | null = null;
    await h.change((d: State) => void (id = eventFromConversation(d, mail.conversationId, tomorrow(14), 60, false, true)));
    const draft = ev(h, id!)!;
    expect(draft.draft).toBe(true);
    expect(draft.attendeeIds).toEqual([]);
    expect(draft.external ?? []).toEqual([]);
    expect(draft.suggestedAttendees?.map((a) => a.email).sort()).toEqual(["chef@kunde.example", "georg@maier.example", "kollege@kunde.example", "statik@buero.example"]);
    // Bearbeiten des Entwurfs (Titel, Teilnehmer dazu und wieder weg): nichts geht an Graph
    await h.change((d) => {
      const e = d.events.find((x) => x.id === id)!;
      e.title = "Absteckung Halle (eigener Termin)";
      Object.assign(e, addAddress(d, e, { name: "Chef", email: "chef@kunde.example" }));
    });
    await h.change((d) => {
      const e = d.events.find((x) => x.id === id)!;
      Object.assign(e, removeAttendee(d, e, "chef@kunde.example"));
    });
    await h.pull();
    expect(eventWrites(h)).toEqual([]);
    expect(h.mock.post()).toEqual([]);
    expect(ev(h, id!)?.draft).toBe(true);
    // „Speichern“: jetzt erst nach Outlook – ohne Teilnehmer, also ohne Post an andere, ohne Rückfrage
    await h.change((d) => {
      const e = d.events.find((x) => x.id === id)!;
      delete e.draft;
      delete e.suggestedAttendees;
    });
    const posts = eventWrites(h).filter((r) => r.method === "POST");
    expect(posts).toHaveLength(1);
    expect((posts[0]!.body as { attendees?: unknown[] }).attendees ?? []).toEqual([]);
    expect(h.mock.post()).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("Entwurf mit Teilnehmer: „Einladung senden“ (Freigabe) schickt genau eine Einladung, ohne Freigabe nichts", async () => {
    const asked: { an: { email: string; art: string }[] }[] = [];
    const h = await harness({ asked });
    h.mock.clearRequests();
    // ohne ausdrückliche Freigabe (z. B. Automation, Rückgängig): Rückfrage, „Nicht senden“ → bleibt Entwurf
    await h.change((d) => void d.events.push({ id: "ev-a", ownerId: d.me, title: "Abnahme", start: tomorrow(11).toISOString(), end: tomorrow(12).toISOString(), attendeeIds: [], external: [{ name: "Max Kunde", email: "max@kunde.example" }] }));
    expect(asked).toHaveLength(1);
    expect(eventWrites(h)).toEqual([]);
    expect(ev(h, "ev-a")?.draft).toBe(true);
    expect(h.mock.post()).toEqual([]);
    // Knopf „Einladung senden“
    await h.change((d) => {
      aussenFreigeben("ev-a");
      delete d.events.find((x) => x.id === "ev-a")!.draft;
    });
    expect(asked).toHaveLength(1);
    expect(h.mock.post()).toEqual([expect.objectContaining({ art: "invite", an: "max@kunde.example" })]);
  });
});

describe("Gesendeter Termin: Absage/Aktualisierung nur nach Rückfrage", () => {
  it("Teilnehmer entfernen → Rückfrage; „Nicht senden“ nimmt die Änderung zurück, keine Absage", async () => {
    const asked: { an: { email: string; art: string }[] }[] = [];
    const h = await harness({ asked });
    await meeting(h);
    await h.change((d) => {
      const e = d.events.find((x) => x.id === "ev-runde")!;
      Object.assign(e, removeAttendee(d, e, "eva@statik.example"));
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.an).toEqual([expect.objectContaining({ email: "eva@statik.example", art: "cancel" })]);
    expect(eventWrites(h)).toEqual([]);
    expect(h.mock.post()).toEqual([]);
    expect(ev(h, "ev-runde")!.external?.map((a) => a.email)).toEqual(["max@kunde.example", "eva@statik.example"]);
  });

  it("„Senden“ bestätigt: genau die angekündigte Absage geht raus", async () => {
    const asked: { an: { email: string; art: string }[] }[] = [];
    const h = await harness({ asked, aussen: "send" });
    await meeting(h);
    await h.change((d) => {
      const e = d.events.find((x) => x.id === "ev-runde")!;
      Object.assign(e, removeAttendee(d, e, "eva@statik.example"));
    });
    expect(asked).toHaveLength(1);
    expect(eventWrites(h).filter((r) => r.method === "PATCH")).toHaveLength(1);
    expect(h.mock.post()).toEqual([expect.objectContaining({ art: "cancel", an: "eva@statik.example" })]);
  });

  it("Löschen und Verschieben → Rückfrage; „Nicht senden“ = Termin bleibt, wie er war", async () => {
    const asked: { an: { email: string; art: string }[] }[] = [];
    const h = await harness({ asked });
    await meeting(h);
    const before = ev(h, "ev-runde")!;
    await h.change((d) => void deleteEvent(d, "ev-runde"));
    expect(asked).toHaveLength(1);
    expect(asked[0]!.an.map((x) => x.art)).toEqual(["cancel", "cancel"]);
    expect(ev(h, "ev-runde")).toBeTruthy();
    await h.change((d) => {
      const e = d.events.find((x) => x.id === "ev-runde")!;
      e.start = tomorrow(15).toISOString();
      e.end = tomorrow(16).toISOString();
    });
    expect(asked).toHaveLength(2);
    expect(asked[1]!.an.map((x) => x.art)).toEqual(["update", "update"]);
    expect(ev(h, "ev-runde")!.start).toBe(before.start);
    expect(eventWrites(h)).toEqual([]);
    expect(h.mock.post()).toEqual([]);
  });

  it("Änderung ohne Außenwirkung (Erinnerung) geht ohne Rückfrage; Termin ohne Teilnehmer nie gefragt", async () => {
    const asked: { an: { email: string; art: string }[] }[] = [];
    const h = await harness({ asked });
    await meeting(h);
    await h.change((d) => void (d.events.find((x) => x.id === "ev-runde")!.reminderMin = 30));
    expect(eventWrites(h).filter((r) => r.method === "PATCH")).toHaveLength(1);
    await h.change((d) => void d.events.push({ id: "ev-solo", ownerId: d.me, title: "Nur ich", start: tomorrow(7).toISOString(), end: tomorrow(8).toISOString(), attendeeIds: [] }));
    await h.change((d) => {
      const e = d.events.find((x) => x.id === "ev-solo")!;
      e.title = "Nur ich (verschoben)";
      e.start = tomorrow(8).toISOString();
      e.end = tomorrow(9).toISOString();
    });
    await h.change((d) => void deleteEvent(d, "ev-solo"));
    expect(asked).toEqual([]);
    expect(h.mock.post()).toEqual([]);
  });
});

describe("Alte Aufträge ohne Kennzeichnung (z. B. aus 0.1.22/0.1.23 in der Warteschlange)", () => {
  it("Löschen einer Besprechung ohne `aussen` wird zurückgehalten, Rückfrage erscheint; „Nicht senden“ = keine Absage", async () => {
    const asked: { an: { email: string; art: string }[] }[] = [];
    const h = await harness({ asked });
    await meeting(h);
    const e = ev(h, "ev-runde")!;
    // wie ein Auftrag aus der alten Fassung: ohne Empfänger, ohne Freigabe; der Termin ist lokal schon weg
    h.store.applyExternal((d) => void (d.events = d.events.filter((x) => x.id !== "ev-runde")));
    h.sync.queue.enqueue([{ key: "event.delete:ev-runde", kind: "event.delete", ref: "ev-runde", data: { graphId: e.graph!.id, ownerId: e.ownerId } }], Date.now());
    await h.sync.flush();
    await h.sync.flush();
    expect(asked).toHaveLength(1);
    expect(asked[0]!.an.map((x) => `${x.art}:${x.email}`).sort()).toEqual(["cancel:eva@statik.example", "cancel:max@kunde.example"]);
    expect(eventWrites(h).filter((r) => r.method === "DELETE")).toEqual([]);
    expect(h.mock.post()).toEqual([]);
    expect(h.sync.queue.size).toBe(0);
    // der nächste Abgleich bringt den Termin aus Outlook zurück
    await h.pull();
    expect(h.store.getState().events.some((x) => x.graph?.id === e.graph!.id)).toBe(true);
  });

  it("alte Änderung (Teilnehmer entfernt) ohne `aussen`: Rückfrage; „Senden“ schickt genau die Absage", async () => {
    const asked: { an: { email: string; art: string }[] }[] = [];
    const h = await harness({ asked, aussen: "send" });
    await meeting(h);
    h.store.applyExternal((d) => void (d.events.find((x) => x.id === "ev-runde")!.external = [{ name: "Max Kunde", email: "max@kunde.example" }]));
    h.sync.queue.enqueue([{ key: "event.patch:ev-runde", kind: "event.patch", ref: "ev-runde", fields: { external: [{ name: "Max Kunde", email: "max@kunde.example" }] }, base: { external: [{ name: "Max Kunde", email: "max@kunde.example" }, { name: "Eva Statik", email: "eva@statik.example" }] } }], Date.now());
    await h.sync.flush();
    await h.sync.flush();
    expect(asked).toHaveLength(1);
    expect(asked[0]!.an).toEqual([expect.objectContaining({ email: "eva@statik.example", art: "cancel" })]);
    expect(h.mock.post()).toEqual([expect.objectContaining({ art: "cancel", an: "eva@statik.example" })]);
  });
});

