import { describe, expect, it } from "vitest";
import { harness } from "./testing";
import { notebookSections, type GNotebook } from "./pull";

// Audit Aufgaben P2 #8 (20.11.2026): Abschnittsgruppen wurden ignoriert, mehr als 100 Seiten je Abschnitt fehlten
describe("OneNote lesen", () => {
  it("Abschnitte aus (verschachtelten) Abschnittsgruppen mit Pfad im Namen", () => {
    const nb: GNotebook = {
      id: "nb",
      displayName: "Projekt",
      sections: [{ id: "s1", displayName: "Allgemein" }],
      sectionGroups: [{ id: "g1", displayName: "Baustelle", sections: [{ id: "s2", displayName: "Fotos" }], sectionGroups: [{ id: "g2", displayName: "2026", sections: [{ id: "s3", displayName: "März" }] }] }],
    };
    expect(notebookSections(nb).map((s) => [s.id, s.displayName])).toEqual([
      ["s1", "Allgemein"],
      ["s2", "Baustelle › Fotos"],
      ["s3", "Baustelle › 2026 › März"],
    ]);
  });

  it("mehr als 100 Seiten je Abschnitt werden weitergeblättert", async () => {
    const h = await harness();
    const store = [...h.mock.tenant.onenote.values()].find((x) => x.sections.size)!;
    const section = [...store.sections.values()][0]!;
    for (let i = 0; i < 130; i += 1) {
      const id = `1-viel-${i}!1-${section.id}`;
      store.pages.set(id, { id, title: `Seite ${i}`, createdDateTime: "2026-11-01T10:00:00Z", lastModifiedDateTime: "2026-11-01T10:00:00Z", order: i, _section: section.id, _html: `<html><head><title>Seite ${i}</title></head><body><p>x</p></body></html>`, links: { oneNoteWebUrl: { href: `https://onenote.mock/pg/${id}` } } });
    }
    await h.sync.syncNow();
    // Notizen geöffnet (#307): erst jetzt wird OneNote gelesen
    await h.sync.readNotes!(null);
    const s = h.store.getState();
    const local = s.sections.find((x) => x.graph?.id === section.id)!;
    expect(s.pages.filter((p) => p.sectionId === local.id && p.title.startsWith("Seite ")).length).toBe(130);
    const paged = h.mock.requests.filter((r) => r.method === "GET" && r.path.includes(`/sections/${section.id}/pages`) && r.path.includes("skiptoken"));
    expect(paged.length).toBeGreaterThan(0);
  });
});
