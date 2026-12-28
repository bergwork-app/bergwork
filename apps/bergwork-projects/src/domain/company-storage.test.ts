// Unternehmensablage ohne eigenen Ort = Hauptablage (Rückmeldung 20.11.2026, Abnahme 0.1.15: bei Netzlaufwerk fand die
// Automation „Konfigurationsdatei“ ihre Vorlage nicht, weil „Unternehmen“ keinen Ordner hatte).
import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import type { State, StorageLocation } from "./types";
import { COMPANY_ROOT, connectLocalRoot } from "./files";
import { companyPathVariants, deriveCompanyStorage, detectedFrom, isDerivedFromMain, onFallback, suggestCompanyFolder } from "./company-storage";
import { companyFolderAt } from "./doc-templates";
import { createFile, createFolder } from "./files";
import { produce } from "../store/patches";
import { handleRest } from "../features/api/rest";
import type { OpContext } from "../features/api/ops";
import { setProjectsStorage } from "./onboarding-setup";
import { migrateState } from "./status";
import { rootLocalPath, storageLocalPath } from "../platform/localfs";

const NET: StorageLocation = { kind: "network", site: "server", library: "ablage", path: "Projekte", url: "\\\\server\\ablage" };

function realLike(): State {
  const s = seed();
  // wie im echten Modus: Unternehmensablage ohne eigenen Ort
  s.fileRoots = s.fileRoots.map((r) => (r.id === COMPANY_ROOT ? { id: COMPANY_ROOT, kind: "company", label: "Firma" } : r));
  delete s.setup!.origin;
  delete s.setup!.completedAt;
  return s;
}

describe("Unternehmensablage aus der Hauptablage", () => {
  it("Netzlaufwerk-Hauptablage: Unternehmen zeigt auf denselben Ordner, sichtbar als abgeleitet", () => {
    const s = realLike();
    setProjectsStorage(s, NET);
    const root = s.fileRoots.find((r) => r.id === COMPANY_ROOT)!;
    expect(isDerivedFromMain(root)).toBe(true);
    expect(root.storage).toEqual(NET);
    expect(root.location).toBeTruthy();
    const device = { id: "d1", userId: s.me, name: "PC", platform: "windows" as const, syncs: [], lastSeen: "" };
    expect(rootLocalPath(root, device)).toBe("\\\\server\\ablage\\Projekte");
    expect(deriveCompanyStorage(s)).toBe(false); // idempotent
  });

  it("folgt einer neuen Hauptablage, endet mit eigenem Ordner", () => {
    const s = realLike();
    setProjectsStorage(s, NET);
    setProjectsStorage(s, { ...NET, path: "Neu" });
    expect(s.fileRoots.find((r) => r.id === COMPANY_ROOT)!.storage?.path).toBe("Neu");
    connectLocalRoot(s, COMPANY_ROOT, "d1", "\\\\server\\firma");
    const root = s.fileRoots.find((r) => r.id === COMPANY_ROOT)!;
    expect(isDerivedFromMain(root)).toBe(false);
    expect(root.storage).toBeUndefined();
    setProjectsStorage(s, NET);
    expect(s.fileRoots.find((r) => r.id === COMPANY_ROOT)!.localPaths).toEqual({ d1: "\\\\server\\firma" });
    expect(isDerivedFromMain(s.fileRoots.find((r) => r.id === COMPANY_ROOT))).toBe(false);
  });

  it("nicht aus der geratenen Standard-Bibliothek; eigene Ablage (Beispieldaten) bleibt; beim Laden nachgezogen", () => {
    const guessed = realLike();
    expect(deriveCompanyStorage(guessed)).toBe(false);
    const demo = seed();
    const before = JSON.stringify(demo.fileRoots.find((r) => r.id === COMPANY_ROOT));
    deriveCompanyStorage(demo);
    expect(JSON.stringify(demo.fileRoots.find((r) => r.id === COMPANY_ROOT))).toBe(before);
    const loaded = realLike();
    loaded.setup!.projectsStorage = NET;
    loaded.fileRoots = loaded.fileRoots.filter((r) => r.id !== COMPANY_ROOT);
    migrateState(loaded);
    expect(isDerivedFromMain(loaded.fileRoots.find((r) => r.id === COMPANY_ROOT))).toBe(true);
  });
});

// Rückmeldung 23.11.2026: der Begriff „Unternehmensablage“ ist unklar – statt sie zu erkennen, bot die
// App „Ordner im Explorer wählen“ an. Seine Einrichtung stammt von vor dem Stempel `origin`; die Hauptablage liegt in der
// SharePoint-Bibliothek („Büro Muster - Dokumente“, darin `Extern/Projekte`).
describe("Unternehmensablage automatisch erkennen (0.1.19)", () => {
  const LIB = "https://firma.sharepoint.com/sites/Buero/Shared%20Documents";
  const SP: StorageLocation = { kind: "sharepoint", site: "Büro", library: "Dokumente", path: "Extern/Projekte", url: LIB, driveId: "b!drive", itemId: "item-projekte", crumbs: ["Büro", "Dokumente", "Extern", "Projekte"] };
  const PC = { id: "pc-1", userId: "u", name: "BUERO-PC", platform: "windows" as const, lastSeen: "", syncs: [
    { url: "https://firma-my.sharepoint.com/personal/anna_firma_de/Documents", localPath: "C:\\Users\\anna\\OneDrive - Firma" },
    { url: `${LIB}/`, localPath: "C:\\Users\\anna\\Firma\\Büro Muster - Dokumente" },
  ] };

  function oldSetup(): State {
    const s = realLike();
    s.setup!.projectsStorage = SP;
    s.setup!.completedAt = "2026-11-12T10:00:00Z"; // abgeschlossen, aber ohne Stempel `origin`
    return s;
  }

  it("Einrichtung ohne Stempel: erkannt als Wurzel der Bibliothek, auf dem PC der OneDrive-Sync-Ordner", () => {
    const s = oldSetup();
    expect(deriveCompanyStorage(s)).toBe(true);
    const root = s.fileRoots.find((r) => r.id === COMPANY_ROOT)!;
    expect(isDerivedFromMain(root)).toBe(true);
    expect(root.storage).toMatchObject({ kind: "sharepoint", url: LIB, path: "", driveId: "b!drive", crumbs: ["Büro", "Dokumente"] });
    expect(root.storage?.itemId).toBeUndefined();
    expect(root.location).toBeTruthy();
    const local = rootLocalPath(root, PC);
    expect(local).toBe("C:\\Users\\anna\\Firma\\Büro Muster - Dokumente");
    expect(detectedFrom(root, local)).toBe("Büro Muster - Dokumente");
    expect(detectedFrom(root, null)).toBe("Büro › Dokumente");
    // die Hauptablage liegt darin
    const main = { ...root, storage: s.setup!.projectsStorage, localPaths: undefined, storageFrom: undefined };
    expect(rootLocalPath(main, PC)).toBe("C:\\Users\\anna\\Firma\\Büro Muster - Dokumente\\Extern\\Projekte");
    expect(deriveCompanyStorage(s)).toBe(false); // idempotent
  });

  it("auch nur mit der Einrichtungsdatei in Microsoft 365; beim Laden nachgezogen", () => {
    const s = oldSetup();
    delete s.setup!.completedAt;
    expect(deriveCompanyStorage(s)).toBe(false);
    s.graph = { pending: 0, docs: { setup: { id: "setup-json" } } };
    migrateState(s);
    expect(isDerivedFromMain(s.fileRoots.find((r) => r.id === COMPANY_ROOT))).toBe(true);
  });

  it("schon so erkannte Unternehmensablage (= Hauptablage, 0.1.15) zieht auf die Bibliothek nach", () => {
    const s = oldSetup();
    const root = s.fileRoots.find((r) => r.id === COMPANY_ROOT)!;
    Object.assign(root, { storage: { ...SP }, location: "alt", storageFrom: "main" });
    expect(deriveCompanyStorage(s)).toBe(true);
    expect(root.storage?.path).toBe("");
  });

  it("selbst verbundener Ordner bleibt", () => {
    const s = oldSetup();
    connectLocalRoot(s, COMPANY_ROOT, "pc-1", "D:\\Firma");
    deriveCompanyStorage(s);
    const root = s.fileRoots.find((r) => r.id === COMPANY_ROOT)!;
    expect(isDerivedFromMain(root)).toBe(false);
    expect(root.localPaths).toEqual({ "pc-1": "D:\\Firma" });
  });

  it("nichts erkannt: Vorschlag ist der Sync-Ordner der Bibliothek der Hauptablage, nie das eigene OneDrive", () => {
    const s = realLike();
    s.setup!.projectsStorage = SP;
    expect(suggestCompanyFolder(s, PC)).toBe("C:\\Users\\anna\\Firma\\Büro Muster - Dokumente");
    const other = { ...PC, syncs: [PC.syncs[0]!, { url: "https://firma.sharepoint.com/sites/Andere/Dokumente", localPath: "C:\\X\\Andere - Dokumente" }, PC.syncs[1]!] };
    expect(suggestCompanyFolder(s, other)).toBe("C:\\Users\\anna\\Firma\\Büro Muster - Dokumente");
    s.setup!.projectsStorage = NET;
    expect(suggestCompanyFolder(s, other)).toBe("C:\\X\\Andere - Dokumente");
    expect(suggestCompanyFolder(s, { ...PC, syncs: [PC.syncs[0]!] })).toBeNull();
    expect(suggestCompanyFolder(s, undefined)).toBeNull();
  });
});

describe("Rückgriff je PC und Umzug der Wurzel (0.1.20)", () => {
  const LIB = "https://firma.sharepoint.com/sites/Buero/Shared%20Documents";
  const SP: StorageLocation = { kind: "sharepoint", site: "Büro", library: "Dokumente", path: "Extern/Projekte", url: LIB };

  function derived(): State {
    const s = realLike();
    s.setup!.projectsStorage = SP;
    s.setup!.completedAt = "2026-11-12T10:00:00Z";
    deriveCompanyStorage(s);
    return s;
  }

  it("nur ein Unterordner der Bibliothek synchronisiert: der lokale Ordner der Hauptablage, Rest online", () => {
    const s = derived();
    const root = s.fileRoots.find((r) => r.id === COMPANY_ROOT)!;
    expect(root.storageFallback).toMatchObject({ path: "Extern/Projekte" });
    const pc = { id: "pc-2", userId: "u", name: "LAPTOP", platform: "windows" as const, lastSeen: "", syncs: [{ url: `${LIB}/Extern`, localPath: "C:\\Users\\anna\\Firma\\Dokumente - Extern" }] };
    expect(rootLocalPath(root, pc)).toBe("C:\\Users\\anna\\Firma\\Dokumente - Extern\\Projekte");
    expect(onFallback(root, pc, storageLocalPath)).toBe(true);
    // ganze Bibliothek synchronisiert: kein Rückgriff
    const full = { ...pc, syncs: [{ url: LIB, localPath: "C:\\Firma - Dokumente" }] };
    expect(rootLocalPath(root, full)).toBe("C:\\Firma - Dokumente");
    expect(onFallback(root, full, storageLocalPath)).toBe(false);
    // nichts synchronisiert: online
    expect(rootLocalPath(root, { ...pc, syncs: [] })).toBeNull();
    // eigener Ordner beendet auch den Rückgriff
    connectLocalRoot(s, COMPANY_ROOT, "pc-2", "D:\\Firma");
    expect(root.storageFallback).toBeUndefined();
  });

  it("Projektordner auf einem PC mit synchronisiertem Unterordner werden gefunden", () => {
    const pc = { id: "pc-2", userId: "u", name: "LAPTOP", platform: "windows" as const, lastSeen: "", syncs: [{ url: `${LIB}/Extern/`, localPath: "C:\\Extern" }] };
    expect(storageLocalPath({ ...SP, path: "Extern/Projekte/26-014 Neubau" }, pc)).toBe("C:\\Extern\\Projekte\\26-014 Neubau");
    expect(storageLocalPath({ ...SP, path: "Externes/Alt" }, pc)).toBeNull();
  });

  it("Pfade gegen beide Wurzeln: wie angegeben, als alter Pfad in der Hauptablage, auf dem Rückgriff ohne Vorsatz", () => {
    const s = derived();
    expect(companyPathVariants(s, "Vorlagen/Programm/Projekt.xml")).toEqual(["Vorlagen/Programm/Projekt.xml", "Extern/Projekte/Vorlagen/Programm/Projekt.xml"]);
    expect(companyPathVariants(s, "extern/projekte/Vorlagen")).toEqual(["extern/projekte/Vorlagen", "Extern/Projekte/extern/projekte/Vorlagen", "Vorlagen"]);
    const net = realLike();
    setProjectsStorage(net, NET);
    expect(companyPathVariants(net, "Vorlagen")).toEqual(["Vorlagen"]);
  });

  it("Umzug: Dokumentvorlagen und Automationsvorlage aus 0.1.15–0.1.19 (relativ zur Hauptablage) bleiben erreichbar", async () => {
    let s = derived();
    s.signedIn = true;
    // wie im echten Betrieb: die Bibliothek ohne die Ordner der Beispieldaten
    s.files = s.files.filter((f) => f.rootId !== COMPANY_ROOT);
    // Bibliothek: Extern/Projekte/Vorlagen/… (eingestellt war „Vorlagen“ relativ zur Hauptablage)
    const extern = createFolder(s, COMPANY_ROOT, null, "Extern").id;
    const projekte = createFolder(s, COMPANY_ROOT, extern, "Projekte").id;
    const vorlagen = createFolder(s, COMPANY_ROOT, projekte, "Vorlagen").id;
    const programm = createFolder(s, COMPANY_ROOT, vorlagen, "Programm").id;
    createFile(s, { rootId: COMPANY_ROOT, parentId: programm, name: "Projekt.xml", content: { type: "text", text: "<p/>" } });
    const intern = createFolder(s, COMPANY_ROOT, null, "Intern").id;
    s.setup!.docTemplatesFolder = "Vorlagen";
    expect(companyFolderAt(s, s.setup!.docTemplatesFolder)?.id).toBe(vorlagen);
    expect(companyFolderAt(s, "Intern")?.id).toBe(intern);
    expect(companyFolderAt(s, "Extern/Projekte/Vorlagen")?.id).toBe(vorlagen);
    expect(companyFolderAt(s, "Gibts/Nicht")).toBeUndefined();
    const ctx: OpContext = {
      client: { id: "c1", name: "Test", scopes: ["read", "write"], confirm: "none" },
      state: () => s,
      mutate: (_label, fn) => void (s = produce(s, fn).next),
      confirm: async () => true,
      now: () => new Date("2026-11-23T10:00:00"),
    };
    const get = (path: string) => handleRest(ctx, { method: "GET", path: "/api/v1/files/content", query: `area=company&path=${encodeURIComponent(path)}`, headers: {}, body: "" });
    // Vorgabe der Automation „Konfigurationsdatei“, eingestellt relativ zur Hauptablage
    const old = await get("Vorlagen/Programm/Projekt.xml");
    expect(old.status).toBe(200);
    expect(JSON.parse(old.body).text).toBe("<p/>");
    expect((await get("Extern/Projekte/Vorlagen/Programm/Projekt.xml")).status).toBe(200);
    expect((await get("Vorlagen/Programm/Fehlt.xml")).status).toBe(404);
  });
});
