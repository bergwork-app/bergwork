// #302: In den Aktivitäten stand „Projekte werden eingelesen · files.documents“. t() gibt den Schlüssel zurück, solange
// die Texte noch nicht geladen sind; ein Abgleich beim Start schrieb so „files.documents“ als Namen der Bibliothek in den
// Zustand. Der Name kommt jetzt nie als Schlüssel in die Daten, gespeicherte Stände werden beim Laden repariert.
import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { migrateState } from "./status";
import { documentsLibrary } from "../i18n";

describe("Name der Dokumentbibliothek (#302)", () => {
  it("nie der Schlüssel, auch ohne geladene Texte", () => {
    expect(documentsLibrary()).not.toBe("files.documents");
    expect(["Dokumente", "Documents"]).toContain(documentsLibrary());
  });

  it("gespeicherter Stand mit „files.documents“ wird beim Laden repariert", () => {
    const s = seed();
    s.setup!.projectsStorage = { ...s.setup!.projectsStorage, library: "files.documents" };
    const root = s.fileRoots.find((r) => r.storage)!;
    root.storage = { ...root.storage!, library: "files.documents" };
    const out = migrateState(s);
    expect(out.setup!.projectsStorage.library).toBe(documentsLibrary());
    expect(out.fileRoots.find((r) => r.id === root.id)!.storage!.library).toBe(documentsLibrary());
  });
});
