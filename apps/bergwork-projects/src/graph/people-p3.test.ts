import { describe, expect, it } from "vitest";
import { applySnapshot, emptyState, personId } from "./map";
import type { GraphSnapshot } from "./pull";
import { harness } from "./testing";

// Audit Personen P3 (20.11.2026)
const snap = (members: { userId: string; displayName: string; roles?: string[] }[]): GraphSnapshot =>
  ({
    at: "2026-11-20T12:00:00Z",
    me: { id: "aad-flo", displayName: "Florian", mail: "florian@firma.example" },
    organization: { displayName: "Firma", verifiedDomains: [{ name: "firma.example" }] },
    team: { id: "team-1", displayName: "Büro" },
    members: members.map((m) => ({ ...m, email: `${m.userId}@firma.example` })),
    mailboxes: [],
    calendars: [],
    contacts: [],
    docs: {},
  }) as unknown as GraphSnapshot;

describe("Personen P3", () => {
  it("ausgetretene Teammitglieder verlieren die Teamrolle, bleiben aber erhalten", () => {
    const s = emptyState();
    applySnapshot(s, snap([{ userId: "aad-flo", displayName: "Florian", roles: ["owner"] }, { userId: "aad-ex", displayName: "Ex Kollege" }]));
    const ex = s.people.find((p) => p.id === personId("aad-ex"))!;
    expect(ex.msRoles).toContain("team-member");
    applySnapshot(s, snap([{ userId: "aad-flo", displayName: "Florian", roles: ["owner"] }]));
    expect(s.people.find((p) => p.id === ex.id)?.msRoles).toEqual([]);
    expect(s.people.find((p) => p.id === personId("aad-flo"))?.msRoles).toContain("team-owner");
  });

  it("mehr als 50 Chats werden weitergeblättert", async () => {
    const h = await harness();
    const sample = [...h.mock.tenant.chats.values()].find((c) => c.chatType !== "meeting")!;
    for (let i = 0; i < 70; i += 1) {
      const id = `19:viele-${i}@unq.gbl.spaces`;
      h.mock.tenant.chats.set(id, { ...structuredClone(sample), id, topic: `Chat ${i}`, messages: new Map() });
    }
    await h.pull();
    const s = h.store.getState();
    expect(s.channels.filter((c) => c.kind === "chat" && c.name.startsWith("Chat ")).length).toBe(70);
    expect(h.mock.requests.some((r) => r.method === "GET" && r.path.startsWith("/me/chats") && r.path.includes("skiptoken"))).toBe(true);
  });
});
