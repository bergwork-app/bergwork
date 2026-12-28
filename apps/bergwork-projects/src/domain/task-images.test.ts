// Bilder an Aufgaben: wann „zuerst in Microsoft 365“ (#308) und was dann auf die Platte kommt (platform/localfs `planOps`).
// Rückmeldung 04.12.2026: nur bei einer Bibliothek in Microsoft 365; endgültig gescheitert → doch auf die Platte; ein
// danach auf dieselbe Aufgabe gezogener Ordner legt den (noch nicht lokalen) Eingangsordner an.

import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { createFile, createFolder, projectRootId } from "./files";
import { placeTaskImage, type IncomingImage } from "./task-images";
import type { State, StorageLocation } from "./types";
import { planOps, type PlanContext } from "../platform/localfs";

const P = "p-uferbogen";
const ROOT = projectRootId(P);
const img: IncomingImage = { name: "image.png", mime: "image/png", size: 3, sha: "ab".repeat(32), content: { type: "blob", key: "img-ab" } };

function stateWith(storage: StorageLocation | undefined): { s: State; taskId: string } {
  const s = seed();
  const root = s.fileRoots.find((r) => r.id === ROOT)!;
  root.storage = storage;
  // ohne Eingangsordner: placeTaskImage legt ihn an
  s.files = s.files.filter((f) => f.rootId !== ROOT);
  const taskId = s.tasks.find((t) => t.projectId === P && !t.deleted)!.id;
  return { s, taskId };
}
const step = (s: State, fn: (d: State) => void): State => {
  const d = structuredClone(s);
  fn(d);
  return d;
};
const ctx = (): PlanContext => ({ roots: new Map([[ROOT, "/p"]]), sep: "/", trashed: new Map(), source: "mutate" });
const sharepoint: StorageLocation = { kind: "sharepoint", site: "https://contoso.sharepoint.com/sites/Projekte", library: "Dokumente", path: "Uferbogen" } as StorageLocation;
const network: StorageLocation = { kind: "network", site: "\\\\server", library: "projekte", path: "Uferbogen" } as StorageLocation;
const ops = (a: State, b: State) => planOps(a, b, ctx()).ops.map((o) => `${o.op} ${"path" in o ? o.path : "to" in o ? o.to : ""}`);

describe("Bild an Aufgabe: Platte oder zuerst Microsoft 365", () => {
  it("Netzlaufwerk-Ablage: kein „zuerst in Microsoft 365“, das Bild liegt danach im Eingangsordner auf der Platte", () => {
    const { s, taskId } = stateWith(network);
    const b = step(s, (d) => void placeTaskImage(d, taskId, img, "paste", "Bild"));
    expect(b.files.filter((f) => f.cloudFirst)).toEqual([]);
    expect(ops(s, b)).toEqual([expect.stringMatching(/^mkdir \/p\/Eingang$/), expect.stringMatching(/^create \/p\/Eingang\/.+ 1\.png$/)]);
  });

  it("SharePoint-Ablage: nichts auf die Platte (OneDrive bringt es); endgültig gescheitert → Eingangsordner und Datei auf die Platte", () => {
    const { s, taskId } = stateWith(sharepoint);
    const b = step(s, (d) => void placeTaskImage(d, taskId, img, "paste", "Bild"));
    expect(b.files.filter((f) => f.cloudFirst).map((f) => f.kind).sort()).toEqual(["file", "folder"]);
    expect(ops(s, b)).toEqual([]);
    // Upload endgültig abgelehnt (graph/exec-dateien.ts `failedHere`)
    const c = step(b, (d) => void (d.files.find((f) => f.cloudFirst && f.kind === "file")!.cloudFailed = true));
    expect(ops(b, c)).toEqual([expect.stringMatching(/^mkdir \/p\/Eingang$/), expect.stringMatching(/^create \/p\/Eingang\/.+ 1\.png$/)]);
  });

  it("Bild einfügen, dann sofort einen Ordner auf dieselbe Aufgabe ziehen: der Plattenweg legt den Eingangsordner an", () => {
    const { s, taskId } = stateWith(sharepoint);
    const b = step(s, (d) => void placeTaskImage(d, taskId, img, "paste", "Bild"));
    const inbox = b.files.find((f) => f.kind === "folder" && f.cloudFirst)!;
    // gezogener Ordner (über die Platte, kein cloudFirst) in den Eingangsordner
    const c = step(b, (d) => {
      const dir = createFolder(d, ROOT, inbox.id, "Fotos Ortstermin");
      createFile(d, { rootId: ROOT, parentId: dir.id, name: "a.txt", content: { type: "text", text: "a" } });
    });
    expect(ops(b, c)).toEqual(["mkdir /p/Eingang", "mkdir /p/Eingang/Fotos Ortstermin", "create /p/Eingang/Fotos Ortstermin/a.txt"]);
    // das Bild selbst bleibt dabei in Microsoft 365 (kein zweites Schreiben, keine Konfliktkopie)
    expect(ops(b, c).some((o) => o.endsWith(".png"))).toBe(false);
  });
});
