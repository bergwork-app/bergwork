import { describe, expect, it } from "vitest";
import { applySnapshot, emptyState } from "./map";
import type { GraphSnapshot } from "./pull";

// Bürotest 20.11.2026: ohne TeamMember.Read.All (bzw. ohne gemeinsames Team) stand unter „Mitarbeiter“ nur man selbst
const mail = (address: string, name: string) => ({ emailAddress: { address, name } });

function snapshot(extra: Partial<GraphSnapshot> = {}): GraphSnapshot {
  return {
    at: "2026-11-20T10:00:00Z",
    me: { id: "aad-flo", displayName: "Florian", mail: "florian@contoso.onmicrosoft.com" },
    organization: { displayName: "Contoso", verifiedDomains: [{ name: "contoso.onmicrosoft.com", isDefault: true }] },
    mailboxes: [],
    calendars: [],
    contacts: [],
    docs: {},
    ...extra,
  } as GraphSnapshot;
}

describe("Kollegen ohne Admin-Freigabe", () => {
  it("aus Chats (mit Entra-ID), Terminen und Mails mit Firmendomäne – ohne Fremde, Räume, Systemadressen", () => {
    const s = emptyState();
    applySnapshot(
      s,
      snapshot({
        chats: [{ id: "c1", chatType: "oneOnOne", members: [{ userId: "aad-flo", displayName: "Florian", email: "florian@contoso.onmicrosoft.com" }, { userId: "aad-jonas", displayName: "Jonas Muster", email: "jonas@contoso.onmicrosoft.com" }] }],
        calendars: [{ ownerEmail: "florian@contoso.onmicrosoft.com", from: "", to: "", masters: [], instances: [{ id: "e1", start: { dateTime: "2026-11-20T09:00:00", timeZone: "UTC" }, end: { dateTime: "2026-11-20T10:00:00", timeZone: "UTC" }, organizer: mail("anna@contoso.onmicrosoft.com", "Anna"), attendees: [{ ...mail("raum1@contoso.onmicrosoft.com", "Raum 1"), type: "resource" }, mail("kunde@extern.de", "Kunde")] }] }],
        mailboxes: [{ kind: "personal", address: "florian@contoso.onmicrosoft.com", displayName: "Florian", folders: [], windowStart: "", messages: { inbox: { items: [{ id: "m1", conversationId: "x", parentFolderId: "inbox", from: mail("JONAS@contoso.onmicrosoft.com", "Jonas"), toRecipients: [mail("noreply@contoso.onmicrosoft.com", "System"), mail("ben@contoso.onmicrosoft.com", "Ben")] }], removed: [], deltaLink: "", full: true } } }],
      }),
    );
    const names = s.people.map((p) => p.name).sort();
    expect(names).toEqual(["Anna", "Ben", "Florian", "Jonas Muster"]);
    expect(s.people.find((p) => p.name === "Jonas Muster")?.graph?.id).toBe("aad-jonas");
  });

  it("nicht bei persönlichen Konten und nicht, wenn die Teammitglieder gelesen sind", () => {
    const s = emptyState();
    applySnapshot(s, snapshot({ members: [{ id: "m1", userId: "aad-jonas", displayName: "Jonas Muster", email: "jonas@contoso.onmicrosoft.com", roles: ["owner"] }], chats: [{ id: "c1", chatType: "oneOnOne", members: [{ userId: "aad-x", displayName: "X", email: "x@contoso.onmicrosoft.com" }] }] }));
    expect(s.people.map((p) => p.name).sort()).toEqual(["Florian", "Jonas Muster"]);
    const p = emptyState();
    applySnapshot(p, snapshot({ organization: undefined, chats: [{ id: "c1", chatType: "oneOnOne", members: [{ userId: "aad-x", displayName: "X", email: "x@contoso.onmicrosoft.com" }] }] }), { personal: true });
    expect(p.people).toHaveLength(1);
  });
});
