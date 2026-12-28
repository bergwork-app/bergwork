// Mail #7 (Audit 0.1.8): Projektordner zeigten nur die abgeglichenen 120 Tage. Beim Öffnen werden ältere Mails des
// Ordners nachgeladen und bleiben nach dem nächsten Abgleich erhalten.
// GET …/mailFolders/{id}/messages mit $orderby ist dokumentiert, steht aber nicht in der Prüf-Teilmenge.

import { describe, expect, it } from "vitest";
import { addOlderMails } from "./map";
import { pullOlderMessages } from "./pull";
import { harness } from "./testing";

describe("ältere Mails eines Projektordners", () => {
  it("werden nachgeladen, dem Projekt zugeordnet und bleiben nach dem Abgleich", async () => {
    const h = await harness({ validate: undefined });
    const s0 = h.store.getState();
    const folder = s0.mailFolders.find((f) => f.kind === "project" && f.graph && s0.mailboxes.find((b) => b.id === f.mailboxId)?.ownerId === s0.me)!;
    expect(folder).toBeTruthy();
    const address = h.sync.status().account!.email;
    const old = h.mock.receive(address, { subject: "Bauantrag 2024", from: "amt@extern.example" });
    old.receivedDateTime = old.sentDateTime = "2024-05-02T09:00:00Z";
    old.parentFolderId = folder.graph!.id;
    await h.pull();
    expect(h.store.getState().mails.some((m) => m.graph?.id === old.id)).toBe(false);

    const before = new Date(Date.now() - 120 * 86_400_000).toISOString();
    const items = await pullOlderMessages(h.sync.transport, "me", folder.graph!.id, before);
    let added = 0;
    h.store.applyExternal((d) => void (added = addOlderMails(d, folder.mailboxId, folder.id, items)));
    expect(added).toBeGreaterThanOrEqual(1);
    const mail = h.store.getState().mails.find((m) => m.graph?.id === old.id)!;
    expect(mail.folderId).toBe(folder.id);
    expect(h.store.getState().conversations[mail.conversationId]).toBe(folder.projectId);
    // zweimal laden: keine Doppelten; Abgleich: bleibt
    h.store.applyExternal((d) => void addOlderMails(d, folder.mailboxId, folder.id, items));
    await h.pull();
    expect(h.store.getState().mails.filter((m) => m.graph?.id === old.id)).toHaveLength(1);
  });

  it("Handy auf Abruf: nur Mails vor dem Zeitpunkt, neueste zuerst, höchstens eine Seite", async () => {
    const h = await harness({ validate: undefined });
    const s0 = h.store.getState();
    const inbox = s0.mailFolders.find((f) => f.kind === "inbox" && f.graph && s0.mailboxes.find((b) => b.id === f.mailboxId)?.ownerId === s0.me)!;
    const address = h.sync.status().account!.email;
    const dates = Array.from({ length: 60 }, (_, i) => new Date(Date.UTC(2025, 0, 1 + i, 9)).toISOString());
    for (const at of dates) {
      const m = h.mock.receive(address, { subject: `Alt ${at.slice(0, 10)}`, from: "amt@extern.example" });
      m.receivedDateTime = m.sentDateTime = at;
      m.parentFolderId = inbox.graph!.id;
    }
    const before = "2025-02-15T00:00:00.000Z";
    const items = await pullOlderMessages(h.sync.transport, "me", inbox.graph!.id, before, 20);
    expect(items).toHaveLength(20);
    expect(items.every((m) => m.receivedDateTime! < before)).toBe(true);
    expect(items[0]!.receivedDateTime).toBe("2025-02-14T09:00:00.000Z");
    expect([...items.map((m) => m.receivedDateTime)]).toEqual([...items.map((m) => m.receivedDateTime)].sort().reverse());
  });
});
