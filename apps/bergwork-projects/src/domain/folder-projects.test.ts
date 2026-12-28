// Ordner ↔ Projekte, „Nummer vergeben“, Dokumentvorlagen (Zustand), Termin-Spalte.
import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { seedAgentur } from "./seed-agentur";
import { adoptFolder, adoptMainFolder, folderIndex, folderProjectProblem, importFolders, linkFolder, linkedRoots, moveLinked, unlinkFolder } from "./folder-projects";
import { produce } from "immer";
import { instantiate } from "./templates";
import { detectFolders } from "./workspace";
import { assignNumber, canAssignNumber, suggestNumber } from "./numbering";
import { renamePlan } from "./naming";
import { COMPANY_ROOT, childrenOf, rootLabel, rootsFor } from "./files";
import { companyPathOf, docTemplatesFor, documentName, setDocTemplatesFolder, tokenValueFor } from "./doc-templates";
import { dateVariables, deadlineOf, setDeadlineVariable } from "./deadline";
import type { State } from "./types";

const folder = (s: State, rootId: string, name: string, parentId: string | null = null) => childrenOf(s, rootId, parentId).find((f) => f.kind === "folder" && f.name === name)!;

describe("Ordner ohne Projekt → mehrere Projekte", () => {
  it("legt alle gewählten an, Bezeichnung = Ordnername, keine Nummer, keine still angewendete Vorlage, Inhalt bleibt", () => {
    const s = seed();
    const found = detectFolders(s);
    expect(found.length).toBeGreaterThan(1);
    const ids = importFolders(s, found.map((f) => f.candidate.id));
    expect(ids).toHaveLength(found.length);
    expect(detectFolders(s)).toHaveLength(0);
    for (const [i, f] of found.entries()) {
      const p = s.projects.find((x) => x.id === ids[i])!;
      expect([p.name, p.number, p.templateId]).toEqual([f.candidate.name, "", undefined]);
      expect(s.fileRoots.find((r) => r.id === `root:${p.id}`)?.storage).toEqual(f.candidate.storage);
    }
  });
});

describe("Beliebiger Ordner → Projekt", () => {
  it("hängt den Inhalt um, Ordner wird Projektwurzel", () => {
    const s = seed();
    const geraete = folder(s, COMPANY_ROOT, "Geräte"); // i18n-ignore
    expect(folderProjectProblem(s, geraete.id)).toBeNull();
    const before = childrenOf(s, COMPANY_ROOT, geraete.id).map((f) => f.name).sort();
    const id = instantiate(s, { templateId: null, name: "Geräte", number: "", ownerId: s.me, fromNodeId: geraete.id }); // i18n-ignore
    const root = s.fileRoots.find((r) => r.id === `root:${id}`)!;
    expect(root.storage?.path.endsWith("Geräte")).toBe(true); // i18n-ignore
    expect(childrenOf(s, root.id, null).filter((f) => f.kind === "file").map((f) => f.name).sort()).toEqual(before);
    expect(s.files.some((f) => f.id === geraete.id)).toBe(false);
    // Ordner eines Projekts sind kein neues Projekt
    const sub = s.files.find((f) => f.rootId === "root:p-sonnenhain" && f.kind === "folder")!;
    expect(folderProjectProblem(s, sub.id)).not.toBeNull();
  });

  it("übernimmt die Graph-ID als Wurzel (kein Löschen im Abgleich)", () => {
    const s = seed();
    const v = folder(s, COMPANY_ROOT, "Verwaltung"); // i18n-ignore
    v.graph = { id: "itm-1", extra: { driveId: "d" } };
    instantiate(s, { id: "p-x", templateId: null, name: "V", number: "", ownerId: s.me, noFolder: true });
    adoptFolder(s, "p-x", v.id);
    expect(s.fileRoots.find((r) => r.id === "root:p-x")?.graph?.id).toBe("itm-1");
  });
});

describe("Weitere Ordner eines Projekts", () => {
  it("verknüpfen, Reihenfolge, lösen – erscheint im Dateien-Reiter des Projekts", () => {
    const s = seed();
    const a = linkFolder(s, "p-sonnenhain", { label: "CAD", location: "\\\\nas\\cad\\26-014" });
    const b = linkFolder(s, "p-sonnenhain", { label: "Scans", location: "\\\\nas\\scan" });
    expect(linkFolder(s, "p-sonnenhain", { label: "x", location: "\\\\NAS\\cad\\26-014" })).toBe(a);
    expect(rootsFor(s, "company", "p-sonnenhain").map((r) => r.id)).toEqual(["root:p-sonnenhain", a, b]);
    expect(rootLabel(s, s.fileRoots.find((r) => r.id === a))).toBe("CAD");
    moveLinked(s, b, -1);
    expect(linkedRoots(s, "p-sonnenhain").map((r) => r.id)).toEqual([b, a]);
    unlinkFolder(s, a);
    expect(linkedRoots(s, "p-sonnenhain").map((r) => r.id)).toEqual([b]);
    // Projektwurzel unverändert, andere Ansichten zeigen den verknüpften Ordner nicht als Projekt
    expect(rootsFor(s, "company", null).some((r) => r.id === b)).toBe(false);
  });
});

describe("Nummer vergeben", () => {
  it("nächste freie Nummer nach Schema; die Nummer ändert keinen Namen", () => {
    const s = seed();
    const id = instantiate(s, { templateId: "tpl-verm", name: "Ohne Nummer", number: "", ownerId: s.me });
    expect(canAssignNumber(s, id)).toBe(true);
    const before = renamePlan(s, [id]).length;
    const now = new Date("2026-11-12T10:00:00");
    const next = suggestNumber(s, "tpl-verm", now);
    expect(next).toMatch(/^26-0\d\d$/);
    const n = assignNumber(s, id, now);
    expect(n).toBe(next);
    expect(s.projects.find((p) => p.id === id)!.number).toBe(next);
    expect(canAssignNumber(s, id)).toBe(false);
    expect(assignNumber(s, id)).toBe("");
    // Bezeichnung = Ordnername: nichts heißt jetzt anders, nichts anzugleichen
    expect(renamePlan(s, [id]).length).toBe(before);
    expect(s.projects.find((p) => p.id === id)!.name).toBe("Ohne Nummer");
  });
});

describe("Dokumentvorlagen", () => {
  it("findet Vorlagen im Vorlagenordner, Name und Werte aus dem Projekt", () => {
    const s = seed();
    const list = docTemplatesFor(s, "p-sonnenhain");
    expect(list.map((d) => d.node.name)).toEqual(expect.arrayContaining(["Anschreiben Auftraggeber.docx", "Auftragsbestätigung f{projekt.nummer}.docx"])); // i18n-ignore
    const ab = list.find((d) => d.node.name.startsWith("Auftrag"))!; // i18n-ignore
    expect(documentName(s, ab.node, "p-sonnenhain")).toBe("Auftragsbestätigung 26-014.docx"); // i18n-ignore
    const v = tokenValueFor(s, "p-sonnenhain");
    expect(v("variablen.gemarkung")).toBe("Talheim");
    expect(v("rollen.auftraggeber.name")).toBe("Daniel Roth");
    expect(v("unbekannt")).toBeNull(); // i18n-ignore
    // ohne Projekt: Projektwerte fehlen
    expect(tokenValueFor(s, null)("projekt.name")).toBeNull();
    expect(companyPathOf(s, ab.node)).toBe("Vorlagen/Auftragsbestätigung f{projekt.nummer}.docx"); // i18n-ignore
  });

  it("ohne Vorlagenordner keine Vorlagen; Projektvorlage bringt eigenen Ordner mit", () => {
    const s = seed();
    setDocTemplatesFolder(s, undefined);
    expect(docTemplatesFor(s, "p-sonnenhain")).toEqual([]);
    s.templates.find((t) => t.id === "tpl-verm")!.docFolder = "Vorlagen"; // i18n-ignore
    expect(docTemplatesFor(s, "p-sonnenhain").every((d) => d.source === "template")).toBe(true);
    expect(docTemplatesFor(s, "p-kirchplatz")).toEqual([]);
  });

  it("Agentur: eigener Vorlagenordner, nichts aus dem Vermessungsbüro", () => {
    const s = seedAgentur();
    const list = docTemplatesFor(s, s.projects[0]!.id);
    expect(list.map((d) => d.node.name)).toContain("Briefing f{projekt.name}.docx");
    expect(list.every((d) => d.node.rootId === COMPANY_ROOT)).toBe(true);
  });
});

describe("Termin in der Projekttabelle (N13)", () => {
  it("erste Datums-Eigenschaft oder die eingestellte", () => {
    const s = seed();
    const p = s.projects.find((x) => x.id === "p-sonnenhain")!;
    expect(deadlineOf(s, p)).toBe(p.variables.find((v) => v.key === "abgabe")!.value);
    expect(dateVariables(s).map((v) => v.key)).toContain("abgabe");
    p.variables.push({ key: "freigabe", label: "Freigabe", type: "date", value: "2027-01-05" }); // i18n-ignore
    setDeadlineVariable(s, "freigabe");
    expect(deadlineOf(s, p)).toBe("2027-01-05");
    expect(deadlineOf(s, s.projects.find((x) => x.id === "p-kirchplatz")!)).toBe("");
    const a = seedAgentur();
    expect(a.projects.some((x) => deadlineOf(a, x))).toBe(dateVariables(a).length > 0);
  });
});

describe("Griffe auf Projekte und Wurzeln (Abgleich vieler Ordner)", () => {
  const base = { kind: "sharepoint" as const, site: "Firma", library: "Projekte", path: "", url: "https://firma.sharepoint.com/sites/Firma/Projekte" };
  const main = (i: number) => ({ projectId: `pf-${i}`, name: `Projekt ${i}`, modifiedAt: "2026-11-23T10:00:00Z", graph: { folderId: `f${i}`, driveId: "d1", parentId: "main" } });

  it("legt im Entwurf dasselbe an wie ohne Griffe und findet Projekt und Wurzel als bearbeitbare Einträge", () => {
    const plain = seed();
    for (let i = 0; i < 3; i += 1) adoptMainFolder(plain, base, main(i));
    const next = produce(seed(), (d) => {
      const index = folderIndex(d);
      for (let i = 0; i < 3; i += 1) adoptMainFolder(d, base, main(i), undefined, index);
      // schon da: dasselbe Projekt, nichts doppelt
      expect(adoptMainFolder(d, base, main(1), undefined, index)).toBe(index.project("pf-1"));
      expect(index.byFolder("f2")?.id).toBe("pf-2");
      index.root("root:pf-0")!.label = "umbenannt";
    });
    expect(next.projects.map((p) => p.id)).toEqual(plain.projects.map((p) => p.id));
    expect(next.fileRoots.filter((r) => r.id !== "root:pf-0")).toEqual(plain.fileRoots.filter((r) => r.id !== "root:pf-0"));
    expect(next.fileRoots.find((r) => r.id === "root:pf-0")?.label).toBe("umbenannt");
  });

  it("antwortet nach Umhängen und Entfernen wie eine Suche über alle Projekte", () => {
    const s = seed();
    for (let i = 0; i < 3; i += 1) adoptMainFolder(s, base, main(i));
    produce(s, (d) => {
      const index = folderIndex(d);
      // Projekt 0 liegt jetzt in Ordner f9: f0 hat kein Projekt mehr, f9 findet es
      const p0 = index.byFolder("f0")!;
      p0.graph = { ...p0.graph!, extra: { ...p0.graph!.extra, folderId: "f9" } };
      index.addProject(p0);
      expect(index.byFolder("f0")).toBeUndefined();
      expect(index.byFolder("f9")?.id).toBe("pf-0");
      // Projekt 1 auf den schon vergebenen Ordner f2 umgehängt: f2 bleibt beim erfassten Projekt 2
      const p1 = index.project("pf-1")!;
      p1.graph = { ...p1.graph!, extra: { ...p1.graph!.extra, folderId: "f2" } };
      index.addProject(p1);
      expect(index.byFolder("f1")).toBeUndefined();
      expect(index.byFolder("f2")?.id).toBe("pf-2");
      index.drop(["pf-2"]);
      expect([index.project("pf-2"), index.root("root:pf-2")]).toEqual([undefined, undefined]);
    });
  });
});
