// Mail-Vorschau wie Outlook im echten Modus (Mock-Graph, Anfragen gegen die Graph-API-Beschreibung geprüft).
// Rückmeldung 20.11.2026: in der Mailvorschau fehlen Termine, Teams-Links, Kontakte und eingebettete Bilder; Abhaken
// ändert die Zahl der offenen Mails nicht.

import { describe, expect, it } from "vitest";
import { harness } from "./testing";
import { loadMailView, respondToMeeting } from "./mail-view";
import { sanitizeMailHtml } from "../domain/mail-html";
import { personalIntakeCount, unsortedMailCount } from "../domain/intake";
import { inboxCount, setConversationDone } from "../domain/mail-actions";
import { respondEvent, addEvent } from "../domain/calendar";
import { parseIcs } from "../domain/ics";
import { importVCards } from "../domain/vcard";
import type { State } from "../domain/types";
import type { GraphTransport } from "./types";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** Wege übers Netz zählen (ein $batch = ein Weg; der Mock zeichnet auch die Teilanfragen auf) */
function counting(t: GraphTransport) {
  const paths: string[] = [];
  const wrapped: GraphTransport = Object.assign(Object.create(t) as GraphTransport, { request: (r: Parameters<GraphTransport["request"]>[0]) => (paths.push(r.path), t.request(r)) });
  return { t: wrapped, paths };
}

function ownBox(s: State) {
  return s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!.id;
}

describe("Mail-Vorschau (echter Modus)", () => {
  it("lädt HTML beim Öffnen und ersetzt eingebettete Bilder (auch ohne hasAttachments)", async () => {
    const h = await harness();
    const address = h.sync.status().account!.email;
    const msg = h.mock.receive(address, { subject: "Mit Logo", from: "kunde@extern.example" });
    msg.body = { contentType: "html", content: `<html><head><style>p{color:#333}</style></head><body><p>Grüße</p><img src="cid:image001.png@01DA0001.00000000"><img src="https://tracker.example/pixel.gif"><script>alert(1)</script></body></html>` };
    // Outlook: rein eingebettete Bilder → hasAttachments false
    msg.hasAttachments = false;
    msg._attachments.push({ id: "AAMkAD-att-inl", name: "image001.png", contentType: "image/png", size: 68, isInline: true, contentId: "image001.png@01DA0001.00000000", _content: PNG });
    await h.pull();
    const mail = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
    // Der Abgleich bleibt schlank: im Zustand nur Text
    expect(mail.body).toContain("Grüße");
    expect(mail.body).not.toContain("<p>");
    expect(JSON.stringify(h.store.getState())).not.toContain(PNG);

    const view = await loadMailView(h.sync.transport, "me", msg.id);
    expect(view.contentType).toBe("html");
    expect(view.meeting).toBeUndefined();
    expect(view.inline["image001.png@01da0001.00000000"]).toBe(`data:image/png;base64,${PNG}`);
    const clean = sanitizeMailHtml(view.content, { inline: new Map(Object.entries(view.inline)) });
    expect(clean.html).toContain(`src="data:image/png;base64,${PNG}"`);
    expect(clean.html).not.toContain("<script");
    expect(clean.blocked).toBe(1);
    expect(clean.missing).toEqual([]);
    expect(h.mock.violations).toEqual([]);
  });

  it("Mail ohne cid holt keine Anhänge (nur ein Abruf)", async () => {
    const h = await harness();
    const address = h.sync.status().account!.email;
    const msg = h.mock.receive(address, { subject: "Nur Text", from: "kunde@extern.example", body: "Hallo" });
    await h.pull();
    const net = counting(h.sync.transport);
    const view = await loadMailView(net.t, "me", msg.id);
    expect(view.contentType).toBe("text");
    expect(view.content).toBe("Hallo");
    // ein Weg: Inhalt und Anhangliste zusammen in einem $batch
    expect(net.paths).toEqual(["/$batch"]);
  });

  it("Mail mit eingebetteten Bildern: zwei Wege statt drei, Inhalt schon nach dem ersten (Rückmeldung 24.11.)", async () => {
    const h = await harness();
    const address = h.sync.status().account!.email;
    const msg = h.mock.receive(address, { subject: "Aufgabe zugewiesen", from: "noreply@planner.example" });
    msg.body = { contentType: "html", content: `<p>Ihnen wurde eine Aufgabe zugewiesen</p><img src="cid:logo@planner"><img src="cid:avatar@planner">` };
    msg.hasAttachments = false;
    msg._attachments.push({ id: "AAMkAD-att-logo", name: "logo.png", contentType: "image/png", size: 68, isInline: true, contentId: "logo@planner", _content: PNG });
    msg._attachments.push({ id: "AAMkAD-att-avatar", name: "avatar.png", contentType: "image/png", size: 68, isInline: true, contentId: "avatar@planner", _content: PNG });
    await h.pull();
    const net = counting(h.sync.transport);
    const early: { inline: number; requests: number }[] = [];
    const view = await loadMailView(net.t, "me", msg.id, (v) => early.push({ inline: Object.keys(v.inline).length, requests: net.paths.length }));
    // Inhalt nach dem ersten Weg, noch ohne Bilder
    expect(early).toEqual([{ inline: 0, requests: 1 }]);
    expect(view.inline["logo@planner"]).toBe(`data:image/png;base64,${PNG}`);
    expect(view.inline["avatar@planner"]).toBe(`data:image/png;base64,${PNG}`);
    expect(net.paths).toEqual(["/$batch", "/$batch"]);
    expect(h.mock.violations).toEqual([]);
  });

  it("Termineinladung: Zusagen über den Kalender, gleicher Status in Mail und Kalender", async () => {
    const h = await harness();
    const address = h.sync.status().account!.email;
    const mb = h.mock.mailbox(address);
    const start = new Date(Date.now() + 2 * 86_400_000);
    start.setUTCHours(9, 0, 0, 0);
    const end = new Date(start.getTime() + 3_600_000);
    const g = (d: Date) => ({ dateTime: d.toISOString().replace("Z", ""), timeZone: "UTC" });
    const join = "https://teams.microsoft.com/l/meetup-join/19%3ameeting_test%40thread.v2/0";
    // Outlook legt den Termin bei Eingang vorläufig an (noch nicht beantwortet)
    const event = { id: "AAMkAD-evt-invite", subject: "Abstimmung Vermessung", start: g(start), end: g(end), isAllDay: false, attendees: [], location: { displayName: "Besprechungsraum" }, type: "singleInstance", changeKey: "Dw1", webLink: "https://outlook.office365.com/calendar/item/x", responseStatus: { response: "notResponded" }, isOrganizer: false, isCancelled: false, isOnlineMeeting: true, onlineMeeting: { joinUrl: join }, responseRequested: true, organizer: { emailAddress: { address: "kunde@extern.example", name: "Kunde" } }, _cancelled: [] };
    mb.events.set(event.id, event);
    const msg = h.mock.receive(address, { subject: "Abstimmung Vermessung", from: "kunde@extern.example" });
    Object.assign(msg, { "@odata.type": "#microsoft.graph.eventMessageRequest", meetingMessageType: "meetingRequest", startDateTime: g(start), endDateTime: g(end), location: { displayName: "Besprechungsraum" }, isAllDay: false, isOutOfDate: false, _eventId: event.id });
    msg.body = { contentType: "html", content: `<p>Einladung</p><a href="${join}">Jetzt an der Besprechung teilnehmen</a>` };
    await h.pull();

    const view = await loadMailView(h.sync.transport, "me", msg.id);
    expect(view.meeting?.type).toBe("meetingRequest");
    expect(view.meeting?.event?.id).toBe(event.id);
    expect(view.meeting?.event?.onlineMeeting?.joinUrl).toBe(join);
    expect(view.meeting?.event?.responseStatus?.response).toBe("notResponded");

    // Der Termin steht im abgeglichenen Kalender – die Mail-Vorschau antwortet über ihn (wie der Kalender selbst)
    const local = h.store.getState().events.find((e) => e.graph?.id === event.id)!;
    expect(local).toBeTruthy();
    await h.change((d) => respondEvent(d, local.id, "accepted"));
    expect(mb.events.get(event.id)!.responseStatus.response).toBe("accepted");
    await h.pull();
    expect(h.store.getState().events.find((e) => e.graph?.id === event.id)!.response).toBe("accepted");
    const again = await loadMailView(h.sync.transport, "me", msg.id);
    expect(again.meeting?.event?.responseStatus?.response).toBe("accepted");

    // Termin nicht im abgeglichenen Kalender (z. B. außerhalb des Fensters): direkt an Outlook
    // „Antwort senden?“ → Nicht senden: absagen ohne Mail an den Organisator (domain/aussen.ts)
    await respondToMeeting(h.sync.transport, "me", event.id, "decline", false);
    expect(h.mock.requests.filter((r) => r.path.endsWith("/decline")).at(-1)!.body).toEqual({ sendResponse: false });
    expect(mb.events.get(event.id)!.responseStatus.response).toBe("declined");
    await h.pull();
    expect(h.store.getState().events.find((e) => e.graph?.id === event.id)!.response).toBe("declined");
    expect(h.mock.violations).toEqual([]);
  });

  it("Abhaken senkt die Offen-Zahl am eigenen Postfach sofort und bleibt nach dem Abgleich", async () => {
    const h = await harness();
    const address = h.sync.status().account!.email;
    h.mock.receive(address, { subject: "Anfrage A", from: "a@extern.example" });
    const b = h.mock.receive(address, { subject: "Anfrage B", from: "b@extern.example" });
    await h.pull();
    const s0 = h.store.getState();
    const box = ownBox(s0);
    const open0 = unsortedMailCount(s0, box);
    expect(open0).toBeGreaterThanOrEqual(2);
    expect(personalIntakeCount(s0)).toBe(open0);
    expect(inboxCount(s0, box)).toBe(open0);

    const conv = s0.mails.find((m) => m.graph?.id === b.id)!.conversationId;
    h.store.mutate("Abhaken", (d) => setConversationDone(d, conv, [box], true));
    // sofort (vor dem Senden an Outlook)
    expect(unsortedMailCount(h.store.getState(), box)).toBe(open0 - 1);
    expect(personalIntakeCount(h.store.getState())).toBe(open0 - 1);
    await h.sync.flush();
    // In Outlook als „Erledigt“ gekennzeichnet …
    expect(h.mock.mailbox(address).messages.get(b.id)!.flag.flagStatus).toBe("complete");
    // … und nach dem Abgleich weiter abgehakt
    await h.pull();
    const s1 = h.store.getState();
    expect(s1.mails.find((m) => m.graph?.id === b.id)!.done).toBe(true);
    expect(unsortedMailCount(s1, box)).toBe(open0 - 1);
    // Wieder öffnen zählt wieder
    h.store.mutate("Öffnen", (d) => setConversationDone(d, conv, [box], false));
    expect(unsortedMailCount(h.store.getState(), box)).toBe(open0);
  });

  it(".ics → In Kalender übernehmen legt den Termin in Outlook an; .vcf → Kontakt in Outlook", async () => {
    const h = await harness();
    const address = h.sync.status().account!.email;
    const [e] = parseIcs(["BEGIN:VCALENDAR", "BEGIN:VEVENT", "SUMMARY:Grenztermin", "DTSTART:20261203T080000Z", "DTEND:20261203T093000Z", "LOCATION:Flurstück 12", "END:VEVENT", "END:VCALENDAR"].join("\r\n"));
    await h.change((d) => void addEvent(d, { title: e!.title, start: e!.start, end: e!.end, location: e!.location, response: "accepted" }));
    const created = [...h.mock.mailbox(address).events.values()].find((x) => x.subject === "Grenztermin");
    expect(created).toBeTruthy();
    expect(created!.start.dateTime.startsWith("2026-12-03T08:00")).toBe(true);

    const vcf = ["BEGIN:VCARD", "VERSION:3.0", "N:Meier;Anna;;;", "FN:Anna Meier", "ORG:Meier Bau", "EMAIL;TYPE=WORK:anna.meier@meierbau.example", "TEL;TYPE=WORK:+49 89 123456", "END:VCARD"].join("\r\n");
    await h.change((d) => void importVCards(d, vcf, { ownerId: d.me }));
    const contact = [...h.mock.mailbox(address).contacts.values()].find((c) => c.displayName === "Anna Meier" || c.givenName === "Anna");
    expect(contact).toBeTruthy();
    expect(h.mock.violations).toEqual([]);
  });
});
