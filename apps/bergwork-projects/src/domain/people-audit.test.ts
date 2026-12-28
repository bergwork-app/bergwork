import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { availableMailboxes, mailboxAccess, sharedMailboxRead } from "./onboarding-setup";

// Audit Personen P2-9 (20.11.2026): im echten Betrieb stand beim Firmenpostfach immer „Vollzugriff: niemand“, und
// sobald Teamrollen da waren, verschwand es aus der Postfachwahl
describe("Firmenpostfach-Zugriff im echten Betrieb", () => {
  function real(read: boolean) {
    const s = seed();
    s.graph = { pending: 0, account: { name: "A", email: "a@x.example", tenantId: "t" } };
    const box = s.mailboxes.find((m) => m.kind === "shared")!;
    if (read) box.graph = { id: box.address };
    else delete box.graph;
    // Teamrollen gelesen, aber keine Exchange-Rolle (die gibt Graph nicht heraus)
    for (const p of s.people) p.msRoles = ["team-member"];
    return { s, box };
  }

  it("gelesen: ich habe Zugriff, andere unbekannt; Postfach wählbar", () => {
    const { s, box } = real(true);
    expect(sharedMailboxRead(s, box)).toBe(true);
    const access = mailboxAccess(s, box);
    expect(access.people.map((p) => p.id)).toEqual([s.me]);
    expect(access.othersUnknown).toBe(true);
    expect(availableMailboxes(s).some((m) => m.id === box.id)).toBe(true);
  });

  it("nicht gelesen: niemand belegt, nicht wählbar", () => {
    const { s, box } = real(false);
    expect(mailboxAccess(s, box).people).toEqual([]);
    expect(availableMailboxes(s).some((m) => m.id === box.id)).toBe(false);
  });

  it("Beispieldaten: weiter aus den Rollen", () => {
    const s = seed();
    const box = s.mailboxes.find((m) => m.kind === "shared")!;
    expect(mailboxAccess(s, box).othersUnknown).toBe(false);
    expect(mailboxAccess(s, box).people.length).toBe(s.people.filter((p) => p.msRoles?.includes("shared-mailbox-full-access")).length);
  });
});

// Audit Projekte P3 (20.11.2026): Bibliothek im Neu-Dialog wählen verlor den Unterordner der Hauptablage
describe("Neu-Dialog: Bibliothek der Hauptablage behält den Unterordner", () => {
  it("Hauptablage mit Pfad", async () => {
    const { libraryForUrl } = await import("./onboarding-setup");
    const s = seed();
    s.setup!.projectsStorage = { ...s.setup!.projectsStorage, path: "Extern/Projekte" };
    expect(libraryForUrl(s, s.setup!.projectsStorage.url).path).toBe("Extern/Projekte");
  });
});
