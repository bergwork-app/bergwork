// Bezeichnung = Ordnername (Rückmeldung 20.11.2026), Randfälle des Abgleichs: Ordner-Projekt (ohne projekt.json) in der
// App umbenannt → Ordner wird umbenannt; eigene Umbenennung unterwegs → der Abgleich dreht sie nicht zurück;
// Explorer-Umbenennung meldet die bisherige Bezeichnung (für Outlook-Ordner/Plan), auch mit projekt.json.

import { describe, expect, it } from "vitest";
import { applySnapshot, emptyState } from "./map";
import { diffToOps, isCancel } from "./ops";
import type { GraphSnapshot } from "./pull";
import { localId } from "./util";
import type { State } from "../domain/types";
import { renameProject } from "../domain/naming";

const snap = (folders: { id: string; name: string }[], metas: Record<string, unknown> = {}): GraphSnapshot =>
  ({
    at: "2026-11-20T12:00:00Z",
    me: { id: "aad-flo", displayName: "Florian", mail: "florian@firma.example" },
    organization: { displayName: "Firma", verifiedDomains: [{ name: "firma.example" }] },
    mailboxes: [],
    calendars: [],
    contacts: [],
    docs: {},
    projectsDrive: { driveId: "drv", folderId: "root-a", folders: folders.map((f) => ({ ...f, folder: {}, webUrl: `https://x/${f.id}` })), metas },
  }) as unknown as GraphSnapshot;

const ops = (prev: State, next: State) => diffToOps(prev, next).filter((o) => !isCancel(o)).map((o) => (isCancel(o) ? "" : `${o.kind}:${JSON.stringify(o.fields ?? {})}`));

describe("Bezeichnung = Ordnername im Abgleich", () => {
  it("Ordner-Projekt in der App umbenannt: project.rename mit neuem Namen (benennt den Ordner um), Ablagepfad zieht mit", () => {
    const s = emptyState();
    applySnapshot(s, snap([{ id: "f-1", name: "Alt" }]));
    const id = localId("pf", "f-1");
    const prev = structuredClone(s);
    expect(renameProject(s, id, "Neu")).toBeNull();
    expect(ops(prev, s)).toContain(`project.rename:${JSON.stringify({ name: "Neu" })}`);
    expect(s.fileRoots.find((r) => r.projectId === id)!.storage!.path.split("/").pop()).toBe("Neu");
  });

  it("eigene Umbenennung noch unterwegs: der Abgleich mit dem alten Ordnernamen dreht sie nicht zurück", () => {
    const s = emptyState();
    const doc = { format: 1, id: "p-doc", number: "7", name: "Alt", icon: "x", createdAt: "", ownerId: "", memberIds: [], archived: false, variables: [], roles: [], lastActivity: "", m365: {} };
    const metas = { "f-1": { item: { id: "doc-item", name: "projekt.json" }, json: doc } };
    applySnapshot(s, snap([{ id: "f-1", name: "Alt" }], metas));
    expect(s.projects.find((p) => p.id === "p-doc")!.name).toBe("Alt");
    renameProject(s, "p-doc", "Neu");
    const r = applySnapshot(s, snap([{ id: "f-1", name: "Alt" }], metas), { pending: new Set(["p-doc"]) });
    expect(s.projects.find((p) => p.id === "p-doc")!.name).toBe("Neu");
    expect(r.renamed ?? []).toEqual([]);
  });

  it("im Explorer umbenannt (mit projekt.json): Ordnername gewinnt gegen die ältere Datei, bisherige Bezeichnung wird gemeldet", () => {
    const s = emptyState();
    const doc = { format: 1, id: "p-doc", number: "7", name: "Alt", icon: "x", createdAt: "", ownerId: "", memberIds: [], archived: false, variables: [], roles: [], lastActivity: "", m365: {} };
    const metas = { "f-1": { item: { id: "doc-item", name: "projekt.json" }, json: doc } };
    applySnapshot(s, snap([{ id: "f-1", name: "Alt" }], metas));
    const r = applySnapshot(s, snap([{ id: "f-1", name: "Neu im Explorer" }], metas));
    const p = s.projects.find((x) => x.id === "p-doc")!;
    expect([p.name, p.number]).toEqual(["Neu im Explorer", "7"]);
    expect(r.renamed).toEqual([{ projectId: "p-doc", from: "Alt" }]);
    // nächster Abgleich: nichts mehr zu melden
    expect(applySnapshot(s, snap([{ id: "f-1", name: "Neu im Explorer" }], metas)).renamed ?? []).toEqual([]);
  });
});
