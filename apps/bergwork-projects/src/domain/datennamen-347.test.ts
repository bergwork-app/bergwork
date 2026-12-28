// #347: Die Sprachkataloge laden nach; bis dahin liefert t() den Schlüssel. Auf dem Abnahmerechner stand so
// „common.projects › Dokumente“ als Hauptablage, und der Outlook-Ordner „Projekte“ wäre als „common.projects“ angelegt
// worden. Jede Funktion, die einen Namen für Microsoft 365, den gespeicherten Zustand oder das Dateisystem bildet, wird
// hier mit frischen Modulen **ohne** geladene Kataloge aufgerufen: kein Schlüssel darf als Name herauskommen.
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { State } from "./types";
import { de } from "../i18n/de";
import { en } from "../i18n/en";

const KEY = /^[a-z]+\.[a-zA-Z.]+$/;
// Schlüssel als Teil eines Musters oder Pfads (`*setup.incomingFolder*/…`)
const KEY_INSIDE = /(?:^|[^\w@.])[a-z]+\.[a-z][a-zA-Z]+(?:$|[^\w.])/;

type Mods = {
  i18n: typeof import("../i18n");
  seed: typeof import("./seed");
  workspace: typeof import("./workspace");
  onboarding: typeof import("./onboarding-setup");
  bases: typeof import("./project-bases");
  roles: typeof import("./folder-roles");
  status: typeof import("./status");
  files: typeof import("./files");
  zip: typeof import("./files-zip");
  notes: typeof import("./notes-start");
  companyStorage: typeof import("./company-storage");
  locate: typeof import("./locate");
};
let m: Mods;

beforeAll(async () => {
  // test-setup.ts hat die Kataloge geladen – hier ein frischer Modulgraph wie beim Start vor initLocale()
  vi.resetModules();
  m = {
    i18n: await import("../i18n"),
    seed: await import("./seed"),
    workspace: await import("./workspace"),
    onboarding: await import("./onboarding-setup"),
    bases: await import("./project-bases"),
    roles: await import("./folder-roles"),
    status: await import("./status"),
    files: await import("./files"),
    zip: await import("./files-zip"),
    notes: await import("./notes-start"),
    companyStorage: await import("./company-storage"),
    locate: await import("./locate"),
  };
});

const noKey = (names: Record<string, string | undefined>) => {
  const bad = Object.entries(names).filter(([, v]) => v === undefined || KEY.test(v) || KEY_INSIDE.test(v));
  expect(bad).toEqual([]);
};

describe("Datennamen vor dem Laden der Texte (#347)", () => {
  it("Vorbedingung: Kataloge nicht geladen, t() liefert den Schlüssel", () => {
    expect(m.i18n.t("common.projects")).toBe("common.projects");
  });

  it("Hauptablage, Ablagenwahl und Überordner", () => {
    const s = m.seed.seed();
    const setup = m.workspace.defaultSetup(s);
    const libs = (() => {
      const x = structuredClone(s);
      delete x.graph;
      return m.onboarding.tenantLibraries(x);
    })();
    noKey({
      seedSite: s.setup!.projectsStorage.site,
      seedLibrary: s.setup!.projectsStorage.library,
      site: setup.projectsStorage.site,
      library: setup.projectsStorage.library,
      rule: setup.attachmentRule.path,
      folderName: m.bases.folderNameOf({ kind: "sharepoint", site: "", library: "", path: "", url: "" }),
      ...Object.fromEntries(libs.flatMap((l, i) => [[`lib${i}.site`, l.site], [`lib${i}.library`, l.library]])),
    });
    expect(setup.projectsStorage.url).not.toMatch(/commonprojects/);
  });

  it("Outlook-Ordner „Projekte“", () => {
    const s = m.seed.seed();
    s.mailFolders = s.mailFolders.filter((f) => f.kind !== "projects");
    const box = s.mailboxes[0]!.id;
    const id = m.workspace.ensureProjectsParent(s, box);
    noKey({ mailFolder: s.mailFolders.find((f) => f.id === id)?.name });
  });

  it("Eingang/Ausgang, Standardablauf, neuer Ordner, Archiv, Notizen, Unternehmensablage", () => {
    const s = m.seed.seed();
    const root = s.fileRoots.find((r) => r.kind === "project")!;
    const p = s.projects.find((x) => x.id === root.projectId)!;
    const folder = m.files.createFolder(s, root.id, null);
    const noTemplate = structuredClone(p);
    delete noTemplate.templateId;
    const notebookSection = (() => {
      const x = structuredClone(s);
      const q = x.projects.find((y) => y.id === p.id)!;
      // ohne Notizbuch (nicht in s.notebooks) → legt ein eigenes an
      q.notebookId = "";
      delete q.noteSectionId;
      m.workspace.createProjectNotes(x, q.id, "notebook");
      return x.sections.find((sec) => sec.notebookId === q.notebookId)?.name;
    })();
    const company = (() => {
      const x = structuredClone(s);
      x.company.name = "";
      x.fileRoots = x.fileRoots.filter((r) => r.kind !== "company");
      m.companyStorage.deriveCompanyStorage(x);
      return x.fileRoots.find((r) => r.kind === "company")?.label;
    })();
    noKey({
      incoming: m.workspace.incomingPattern(),
      outgoing: m.workspace.outgoingPattern(),
      ...Object.fromEntries(m.roles.defaultCompanyFolders().map((f, i) => [`folder${i}`, f.name])),
      ...Object.fromEntries(m.status.defaultWorkflow().map((b, i) => [`bucket${i}`, b.name])),
      newFolder: folder.name,
      zip: m.zip.zipNameFor(s, root.id, null, [], null),
      startPage: m.notes.startPageOf(s, noTemplate)?.title,
      section: notebookSection,
      company,
    });
  });

  it("App-Pfad „Projekte\\<Projekt>“ findet das Projekt", () => {
    const s = m.seed.seed();
    const root = s.fileRoots.find((r) => r.kind === "project" && !r.linked)!;
    const p = s.projects.find((x) => x.id === root.projectId)!;
    expect(m.locate.locate(s, `Projekte\\${p.name}`)?.kind).toBe("project");
  });

  it("gespeicherter Stand mit Schlüsseln wird beim Laden repariert; Ordner in Microsoft 365 und Pfade bleiben", () => {
    const s = m.seed.seed() as State;
    const guess = m.workspace.sharePointLibrary(s, "common.projects");
    s.setup = { ...s.setup!, projectsStorage: { ...guess, path: "common.projects" }, inboxPattern: "*setup.incomingFolder*", attachmentRule: { ...s.setup!.attachmentRule, path: "*setup.incomingFolder*/{Datum}" }, folders: [{ name: "setup.incomingFolder", children: [{ name: "setup.outgoingFolder", children: [] }] }] };
    const box = s.mailboxes[0]!.id;
    s.mailFolders.push({ id: "x:local", mailboxId: box, parentId: null, name: "common.projects", kind: "projects" });
    s.mailFolders.push({ id: "x:remote", mailboxId: box, parentId: null, name: "common.projects", kind: "custom", graph: { id: "AAMk" } });
    const out = m.status.migrateState(s);
    expect(out.setup!.projectsStorage.site).toBe("Projekte");
    expect(out.setup!.projectsStorage.url).toBe(m.workspace.sharePointLibrary(s, "Projekte").url);
    expect(out.setup!.projectsStorage.path).toBe("common.projects");
    expect(out.setup!.inboxPattern).toBe("*Eingang*");
    expect(out.setup!.attachmentRule.path).toBe("*Eingang*/{Datum}");
    expect(out.setup!.folders!.map((f) => [f.name, f.children[0]!.name])).toEqual([["Eingang", "Ausgang"]]);
    expect(out.mailFolders.find((f) => f.id === "x:local")!.name).toBe("Projekte");
    expect(out.mailFolders.find((f) => f.id === "x:remote")!.name).toBe("common.projects");
    // idempotent
    expect(m.status.migrateState(structuredClone(out))).toEqual(out);
  });

  it("Rückfall hat denselben Wortlaut wie de.ts/en.ts", () => {
    const cat = (c: object, k: string) => (c as Record<string, unknown>)[k];
    for (const [key, d, e] of m.i18n.DATA_TEXTS) expect([key, cat(de, key), cat(en, key)]).toEqual([key, d, e]);
  });
});
