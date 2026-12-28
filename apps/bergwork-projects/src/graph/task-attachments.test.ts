// Rückmeldung 25.11.2026: ein Teammitglied konnte die angehängte Datei einer Aufgabe nicht öffnen („nicht mehr
// vorhanden“), beim Ersteller ging es – Datei-IDs vergibt jedes Gerät selbst; die ID aus
// projekt.json (Gerät des Kollegen) darf die Adresse aus Planner nicht verdrängen.
import { describe, expect, it } from "vitest";
import type { FileNode } from "../domain/types";
import { mergeAttachments, remoteId } from "./task-attachments";

const URL = "https://firma.sharepoint.com/sites/Team/Freigegebene%20Dokumente/Projekt/Plan.pdf";
const file = (id: string, webUrl?: string): FileNode => ({ id, rootId: "root:p1", parentId: null, name: "Plan.pdf", kind: "file", createdAt: "", modifiedAt: "", modifiedBy: "", ...(webUrl ? { graph: { id: "g", webUrl } } : {}) }) as FileNode;

describe("Aufgaben-Anlage aus Planner auf dem Gerät eines Kollegen", () => {
  const remote = [{ name: "Plan.pdf", url: URL }];
  const fromColleague = [{ id: remoteId(remote[0]!), name: "Plan.pdf", fileId: "f-florian-geraet" }];

  it("Datei-ID eines anderen Geräts: Adresse bleibt, keine fremde ID", () => {
    const out = mergeAttachments({ files: [file("f-martin-eigene")] }, undefined, remote, fromColleague)!;
    expect(out).toHaveLength(1);
    expect(out[0]!.fileId).toBeUndefined();
    expect(out[0]!.url).toBe(URL);
    expect(out[0]!.ref).toBe(URL);
  });

  it("Datei hier per Adresse bekannt: deren ID", () => {
    const out = mergeAttachments({ files: [file("f-hier", URL)] }, undefined, remote, fromColleague)!;
    expect(out[0]!.fileId).toBe("f-hier");
  });

  it("eigene ID, die es hier gibt, bleibt", () => {
    const out = mergeAttachments({ files: [file("f-florian-geraet")] }, undefined, remote, fromColleague)!;
    expect(out[0]!.fileId).toBe("f-florian-geraet");
  });
});
