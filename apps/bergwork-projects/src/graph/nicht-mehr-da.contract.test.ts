// Prüfung 30.11.2026 zu #288 (#291): jede Antwort 404 („gibt es nicht mehr“) wurde als „gleichzeitig anders geändert“
// mit „Neu aus Microsoft 365 laden“ gemeldet – Neuladen kann einen 404 nie klären (Rückmeldung: danach ist alles wieder
// da, der Microsoft-Fehler steht aber noch). Jetzt: erst über die berg:work- bzw. Message-ID neu suchen; nur wenn
// es den Eintrag wirklich nicht mehr gibt, ein eigener Hinweis „… gibt es nicht mehr“ ohne „Neu laden“ und ohne
// „Erneut versuchen“. Echte Konflikte (412) bleiben „gleichzeitig anders geändert“ mit „Neu laden“. Je Bereich ein Fall.

import { afterEach, describe, expect, it } from "vitest";
import { getHinweise, resetHinweise, type Hinweis } from "../platform/hinweise";
import { resetAuftragHinweise } from "./auftrag-hinweis";
import { harness } from "./testing";

type H = Awaited<ReturnType<typeof harness>>;

afterEach(() => {
  resetHinweise();
  resetAuftragHinweise();
});

const hints = (bereich: string) => getHinweise().filter((x) => x.key.startsWith(`auftrag:${bereich}:`));
const ids = (hw: Hinweis) => (hw.aktionen ?? []).map((a) => a.id ?? a.label);

/** Hinweis „gibt es nicht mehr“: eigener Grund, nie „gleichzeitig“, kein Neuladen, kein Erneut; Auftrag aus der Schlange */
function expectGone(h: H, bereich: string, warum: string, ref: string) {
  const list = hints(bereich);
  expect(list.map((x) => x.key)).toEqual([`auftrag:${bereich}:gone`]);
  const hw = list[0]!;
  expect(hw.warum).toBe(warum);
  expect(hw.warum).not.toContain("gleichzeitig");
  expect(ids(hw)).not.toContain("neuLaden");
  expect(hw.erneut).toBeUndefined();
  expect(hw.refs).toEqual([ref]);
  expect(h.sync.queue.size).toBe(0);
}

describe("404 heißt „gibt es nicht mehr“, nicht „gleichzeitig anders geändert“", () => {
  it("Mail: in Outlook gelöscht, dann als gelesen markiert", async () => {
    const h = await harness();
    const address = h.sync.status().account!.email;
    const msg = h.mock.receive(address, { subject: "Gleich gelöscht", from: "kunde@extern.example", internetMessageId: "<weg-1@extern.example>" });
    await h.pull();
    const mail = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
    h.mock.mailbox(address).messages.delete(msg.id);
    await h.change((d) => void (d.mails.find((m) => m.id === mail.id)!.read = !mail.read));
    expectGone(h, "mail", "Mail gibt es in Outlook nicht mehr", mail.id);
  });

  it("Mail: Kennung veraltet (woanders hingelegt) – neu gefunden und geändert, kein Hinweis", async () => {
    const h = await harness();
    const address = h.sync.status().account!.email;
    const mb = h.mock.mailbox(address);
    const msg = h.mock.receive(address, { subject: "Woanders hingelegt", from: "kunde@extern.example", internetMessageId: "<weg-2@extern.example>" });
    await h.pull();
    const mail = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
    // wie Exchange beim Verschieben: neue ID, Message-ID bleibt
    const old = mb.messages.get(msg.id)!;
    mb.messages.delete(msg.id);
    mb.messages.set(`${msg.id}-neu`, { ...old, id: `${msg.id}-neu` });
    await h.change((d) => void (d.mails.find((m) => m.id === mail.id)!.flagged = true));
    expect(hints("mail")).toEqual([]);
    expect(h.sync.queue.size).toBe(0);
    expect(h.store.getState().mails.find((m) => m.id === mail.id)!.graph!.id).toBe(`${msg.id}-neu`);
    expect((mb.messages.get(`${msg.id}-neu`)!.flag as { flagStatus?: string })?.flagStatus).toBe("flagged");
  });

  it("Termin: in Outlook gelöscht, dann umbenannt", async () => {
    const h = await harness();
    const s = h.store.getState();
    const ev = s.events.find((x) => x.graph?.id && x.ownerId === s.me && !x.attendeeIds.length && !x.external?.length && !x.recurrence && !x.seriesId)!;
    h.mock.mailbox(s.people.find((p) => p.id === s.me)!.email).events.delete(ev.graph!.id);
    await h.change((d) => void (d.events.find((x) => x.id === ev.id)!.title = "Umbenannt"));
    expectGone(h, "kalender", "Termin gibt es in Outlook nicht mehr", ev.id);
  });

  it("Kontakt: in Outlook gelöscht, dann geändert", async () => {
    const h = await harness();
    const s = h.store.getState();
    const c = s.contacts.find((x) => x.graph?.id && !x.graph.extra?.mailbox)!;
    expect(c).toBeDefined();
    h.mock.mailbox(s.people.find((p) => p.id === s.me)!.email).contacts.delete(c.graph!.id);
    await h.change((d) => void (d.contacts.find((x) => x.id === c.id)!.jobTitle = "Bauleitung"));
    expectGone(h, "kontakte", "Kontakt gibt es in Outlook nicht mehr", c.id);
  });

  it("Aufgabe: in Planner gelöscht, dann umbenannt", async () => {
    const h = await harness();
    const t = h.store.getState().tasks.find((x) => x.graph?.id && x.graph.extra?.planId && !x.deleted)!;
    h.mock.tenant.tasks.delete(t.graph!.id);
    await h.change((d) => void (d.tasks.find((x) => x.id === t.id)!.title = "Umbenannt"));
    expectGone(h, "aufgaben", "Aufgabe gibt es in Planner nicht mehr", t.id);
  });

  it("der Hinweis geht, sobald das vollständige Lesen den Eintrag entfernt hat", async () => {
    const h = await harness();
    const address = h.sync.status().account!.email;
    const msg = h.mock.receive(address, { subject: "Weg", from: "kunde@extern.example", internetMessageId: "<weg-3@extern.example>" });
    await h.pull();
    const mail = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
    h.mock.mailbox(address).messages.delete(msg.id);
    await h.change((d) => void (d.mails.find((m) => m.id === mail.id)!.read = !mail.read));
    expect(hints("mail").map((x) => x.key)).toEqual(["auftrag:mail:gone"]);
    // vollständig gelesen (Neuladen): Mail ist auch hier weg, der Hinweis damit erledigt
    expect(await h.sync.rebuild()).toBe("done");
    expect(h.store.getState().mails.some((m) => m.id === mail.id)).toBe(false);
    expect(hints("mail")).toEqual([]);
  });

  it("echter Konflikt (412) bleibt „gleichzeitig anders geändert“ mit „Neu laden“", async () => {
    const h = await harness();
    // Kontakte führen selbst zusammen (#417, kontakt-417.contract.test.ts); hier eine Mail
    const m = h.store.getState().mails.find((x) => x.graph?.id && !x.read)!;
    h.mock.inject({ method: "PATCH", path: /\/messages\//, status: 412, times: 5 });
    await h.change((d) => void (d.mails.find((x) => x.id === m.id)!.read = true));
    const list = hints("mail");
    expect(list.map((x) => x.key)).toEqual(["auftrag:mail:clash"]);
    expect(list[0]!.warum).toBe("gleichzeitig anders geändert");
    expect(ids(list[0]!)).toContain("neuLaden");
  });
});
