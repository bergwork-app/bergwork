// Mail #4/#5 (Audit 0.1.8): Senden, das in Microsoft 365 scheitert, steht nicht mehr still als „gesendet“ da, sondern
// liegt mit Grund wieder in Entwürfe; Senden wartet 10 s und „Rückgängig“ bricht es in dieser Zeit wirklich ab.

import { describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { sendMail, unsendMail } from "../domain/mail-actions";
import { LARGE_ATTACHMENT_MAX } from "./exec-mail";
import { harness } from "./testing";
import { getTransfers } from "../platform/transfers";

const ownBox = (s: State) => s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
const input = (s: State, extra: Partial<Parameters<typeof sendMail>[1]> = {}) => ({ mailboxId: ownBox(s).id, to: [{ name: "Jana", email: "jana.hoffmann@kerbler-vermessung.example" }], cc: [], bcc: [], subject: "Messprotokoll", body: "Hallo Jana,\n\nanbei.", attachments: [], ...extra });
const sendCalls = (h: Awaited<ReturnType<typeof harness>>) => h.mock.requests.filter((r) => r.method === "POST" && /\/send$/.test(r.path));

describe("Senden scheitert sichtbar (#4)", () => {
  it("Anhang über 150 MB: nicht gesendet, wieder Entwurf mit Grund, Outlook-Entwurf übernommen", async () => {
    const h = await harness();
    const s = h.store.getState();
    h.mock.clearRequests();
    let id = "";
    await h.change((d) => void (id = sendMail(d, input(s, { attachments: [{ id: "att-big", name: "Plan.pdf", mime: "application/pdf", size: LARGE_ATTACHMENT_MAX + 1, content: { type: "text", text: "x" } }] }))));
    expect(sendCalls(h)).toHaveLength(0);
    const m = h.store.getState().mails.find((x) => x.id === id)!;
    expect(m.isDraft).toBe(true);
    expect(m.folderId).toBe(`${m.mailboxId}:drafts`);
    expect(m.sendError?.text).toContain("Plan.pdf");
    expect(m.graph?.id).toBeTruthy();
    // erneut senden (Anhang entfernt) → geht raus, Marke weg
    await h.change((d) => void sendMail(d, { ...input(s), id, attachments: [] } as Parameters<typeof sendMail>[1]));
    expect(sendCalls(h)).toHaveLength(1);
    expect(h.store.getState().mails.find((x) => x.id === id)!.sendError).toBeUndefined();
  });
});

describe("Große Anhänge über Upload-Sitzung (#4)", () => {
  it("7 MB: Sitzung, Stücke ohne Token mit Content-Range, Empfänger bekommt die ganze Datei", async () => {
    // createUploadSession ist dokumentiert, aber nicht in der Prüf-Teilmenge der OpenAPI-Metadaten
    const h = await harness({ validate: undefined });
    const s = h.store.getState();
    const text = "0123456789abcdef".repeat((7 * 1024 * 1024) / 16);
    let id = "";
    await h.change((d) => void (id = sendMail(d, input(s, { subject: "Großer Plan", attachments: [{ id: "att-7mb", name: "Plan.txt", mime: "text/plain", size: text.length, content: { type: "text", text } }] }))));
    expect(sendCalls(h)).toHaveLength(1);
    expect(h.mock.uploadLog.map((u) => u.range)).toEqual(["bytes 0-3276799/7340032", "bytes 3276800-6553599/7340032", "bytes 6553600-7340031/7340032"]);
    const got = [...h.mock.mailbox("jana.hoffmann@kerbler-vermessung.example").messages.values()].find((m) => m.subject === "Großer Plan")!;
    expect(got._attachments).toHaveLength(1);
    expect(atob(got._attachments[0]._content).length).toBe(text.length);
    const m = h.store.getState().mails.find((x) => x.id === id)!;
    expect(m.sendError).toBeUndefined();
    expect(m.attachments[0]!.graph?.id).toMatch(/^AAMkAD-att-/);
    // sichtbar in der Übertragungsliste: Hochladen, fertig, ganze Größe (Rückmeldung 20.11.)
    const up = getTransfers().find((x) => x.kind === "upload" && x.name === "Plan.txt");
    expect(up).toMatchObject({ state: "done", total: text.length, loaded: text.length });
  });
});

describe("Senden verzögert und abbrechbar (#5)", () => {
  it("geht erst nach der Wartezeit raus; Abbrechen davor sendet nichts und lässt einen Entwurf", async () => {
    const h = await harness({ sendDelayMs: 60_000 });
    const s = h.store.getState();
    h.mock.clearRequests();
    let id = "";
    await h.change((d) => void (id = sendMail(d, input(s))));
    expect(sendCalls(h)).toHaveLength(0);
    expect(h.sync.queue.sendPending(id)).toBe(true);
    await h.change((d) => void unsendMail(d, id));
    expect(h.sync.queue.sendPending(id)).toBe(false);
    expect(sendCalls(h)).toHaveLength(0);
    const m = h.store.getState().mails.find((x) => x.id === id)!;
    expect(m.isDraft).toBe(true);
    // als Entwurf in Outlook gesichert, nicht gesendet
    expect(m.graph?.id).toBeTruthy();
    const jana = h.mock.mailbox("jana.hoffmann@kerbler-vermessung.example");
    expect([...jana.messages.values()].some((x) => x.subject === "Messprotokoll")).toBe(false);
  });

  it("ohne Abbrechen wird nach der Wartezeit gesendet", async () => {
    const h = await harness({ sendDelayMs: 1 });
    const s = h.store.getState();
    h.mock.clearRequests();
    await h.change((d) => void sendMail(d, input(s)));
    await new Promise((r) => setTimeout(r, 5));
    await h.sync.flush();
    expect(sendCalls(h)).toHaveLength(1);
  });
});
