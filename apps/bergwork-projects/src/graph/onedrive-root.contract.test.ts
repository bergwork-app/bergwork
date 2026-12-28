import { describe, expect, it } from "vitest";
import { harness } from "./testing";

// Audit Projekte P2 (20.11.2026): ganzes OneDrive als Hauptablage → Dokumente, Bilder … standen als „Ordner ohne Projekt“
describe("OneDrive-Wurzel als Hauptablage", () => {
  it("Systemordner (specialFolder) werden weder Projekt noch Vorschlag, eigene Ordner schon", async () => {
    const h = await harness({ kind: "personal" });
    await h.change((d) => void (d.setup!.projectsStorage = { ...d.setup!.projectsStorage, path: "" }));
    const me = h.store.getState().people.find((p) => p.id === h.store.getState().me)!;
    const drive = [...h.mock.tenant.drives.values()].find((d) => d.items.size && [...h.mock.tenant.userDrives.values()].includes(d.id))!;
    const now = new Date().toISOString();
    const add = (id: string, name: string, specialFolder?: string) => drive.items.set(id, { id, name, parentId: drive.rootId, folder: true, version: 1, createdDateTime: now, lastModifiedDateTime: now, specialFolder });
    add("sys-docs", "Dokumente", "documents");
    add("sys-pics", "Bilder", "photos");
    add("own-1", "Hofmann Grenzfeststellung");
    await h.pull();
    // seit 0.1.11 wird jeder Ordner der Hauptablage automatisch Projekt – Systemordner weder Projekt noch Vorschlag
    const st = h.store.getState();
    const names = [...(st.folderCandidates ?? []).map((c) => c.name), ...st.projects.map((p) => p.name)];
    expect(names).toContain("Hofmann Grenzfeststellung");
    expect(names).not.toContain("Dokumente");
    expect(names).not.toContain("Bilder");
    expect(h.mock.requests.some((r) => r.path.includes("specialFolder"))).toBe(true);
    void me;
  });
});
