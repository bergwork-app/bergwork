// Mail #7 (Audit 0.1.8): Suche nur in den abgeglichenen 120 Tagen, ohne Hinweis. Jetzt: auf Wunsch Suche im ganzen
// Postfach über `$search` (nur Kopfdaten zum Öffnen in Outlook, nichts in den Zustand).
// GET /me/messages (List messages) ist dokumentiert, aber nicht in der Prüf-Teilmenge – daher ohne Schemaprüfung.

import { describe, expect, it } from "vitest";
import { searchMailbox } from "./pull";
import { harness } from "./testing";

describe("Suche in Microsoft 365", () => {
  it("findet auch Mails außerhalb des Zustands und ändert ihn nicht", async () => {
    const h = await harness({ validate: undefined });
    const address = h.sync.status().account!.email;
    const old = h.mock.receive(address, { subject: "Altes Aufmaß Halle 7", from: "archiv@extern.example", body: "Stand 2019" });
    old.receivedDateTime = "2019-03-01T08:00:00Z";
    const before = h.store.getState();
    const hits = await searchMailbox(h.sync.transport, "me", "aufmaß halle");
    expect(hits.map((x) => x.subject)).toContain("Altes Aufmaß Halle 7");
    expect(hits.find((x) => x.id === old.id)).toMatchObject({ from: "archiv@extern.example", date: "2019-03-01T08:00:00Z" });
    expect(h.store.getState()).toBe(before);
    const req = h.mock.requests.at(-1)!;
    expect(decodeURIComponent(req.path)).toContain('$search="aufmaß halle"');
  });

  it("leere Suche fragt nicht an", async () => {
    const h = await harness({ validate: undefined });
    h.mock.clearRequests();
    expect(await searchMailbox(h.sync.transport, "me", '  "  ')).toEqual([]);
    expect(h.mock.requests).toHaveLength(0);
  });
});
