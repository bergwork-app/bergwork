import { describe, expect, it } from "vitest";
import { applySnapshot, emptyState } from "./map";
import type { GraphSnapshot } from "./pull";
import { COMPANY_ROOT, connectLocalRoot } from "../domain/files";
import { localRoots } from "../platform/localfs";

// Audit Projekte P2 (20.11.2026): Unternehmensablage gab es nur in den Beispieldaten
const snap = { at: "2026-11-20T12:00:00Z", me: { id: "aad-flo", displayName: "Florian", mail: "florian@firma.example" }, organization: { displayName: "Firma", verifiedDomains: [{ name: "firma.example" }] }, mailboxes: [], calendars: [], contacts: [], docs: {} } as unknown as GraphSnapshot;

describe("Unternehmensablage im echten Betrieb", () => {
  it("wird angelegt und lässt sich je Gerät mit einem echten Ordner verbinden", () => {
    const s = emptyState();
    applySnapshot(s, snap);
    const root = s.fileRoots.find((r) => r.id === COMPANY_ROOT);
    expect(root?.kind).toBe("company");
    expect(root?.location).toBeUndefined();
    s.devices = [{ id: "dev-1", userId: s.me, name: "PC", platform: "windows", lastSeen: "2026-11-20T12:00:00Z", syncs: [] } as never];
    connectLocalRoot(s, COMPANY_ROOT, "dev-1", "\\\\nas\\firma");
    expect(localRoots(s, "dev-1").get(COMPANY_ROOT)).toBe("\\\\nas\\firma");
    // zweiter Abgleich legt keine zweite an
    applySnapshot(s, snap);
    expect(s.fileRoots.filter((r) => r.kind === "company")).toHaveLength(1);
  });

  it("persönliches Microsoft-Konto: keine Unternehmensablage", () => {
    const s = emptyState();
    applySnapshot(s, snap, { personal: true });
    expect(s.fileRoots.some((r) => r.kind === "company")).toBe(false);
  });
});
