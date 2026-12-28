import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { archiveIncoming, assignConversation, receiveMail } from "./mail";
import { instantiate, saveAsTemplate, validateNewProject } from "./templates";
import {
  childStorage,
  chooseLocalPath,
  createProjectChannel,
  createProjectNotes,
  detectFolders,
  ignoreFolder,
  isPerMailPath,
  localPathOf,
  projectSectionIds,
  resolveRulePath,
  ruleLiterals,
  ruleProblems,
  setAttachmentRule,
  setOutlookFolder,
  storageLabel,
  storageUrl,
  suggestTemplate,
  syncLibrary,
  syncState,
} from "./workspace";
import type { MailMessage, State } from "./types";

const mail = (s: State, patch: Partial<MailMessage>): MailMessage => ({
  id: `m-test-${Math.random().toString(36).slice(2)}`,
  mailboxId: "mb-alex",
  folderId: "mb-alex:inbox",
  conversationId: "conv-test",
  direction: "in",
  from: { name: "Clara Lenz", email: "c.lenz@studio-lenz.example" },
  to: [{ name: "Alex Weber", email: s.people[0]!.email }],
  cc: [],
  subject: "AW: Lageplan",
  body: "",
  date: "2026-11-10T09:00:00.000Z",
  read: false,
  done: false,
  flagged: false,
  attachments: [
    { id: "a1", name: "Plan.pdf", mime: "application/pdf", size: 120_000 },
    { id: "a2", name: "logo.png", mime: "image/png", size: 4_000 },
  ],
  ...patch,
});

const children = (s: State, parentId: string | null, rootId: string) => s.files.filter((f) => f.rootId === rootId && f.parentId === parentId && !f.trashedAt);
const byPath = (s: State, rootId: string, path: string) => {
  let parent: string | null = null;
  for (const name of path.split("/")) {
    const node: State["files"][number] | undefined = children(s, parent, rootId).find((f) => f.name === name);
    if (!node) return undefined;
    parent = node.id;
  }
  return s.files.find((f) => f.id === parent);
};

describe("Projekt = Ordner", () => {
  it("jedes Beispielprojekt hat einen Ordner in der Hauptablage", () => {
    const s = seed();
    const root = s.fileRoots.find((r) => r.id === "root:p-sonnenhain")!;
    // Ordnername = Bezeichnung (die Nummer ist nur ein Feld)
    expect(root.storage?.path).toBe("Neubau Sonnenhain");
    expect(root.storage?.url).toBe(s.setup!.projectsStorage.url);
    expect(root.location).toBe(storageLabel(root.storage!));
    expect(storageUrl(root.storage!)).toMatch(/\/Neubau%20Sonnenhain$/);
  });

  it("Desktop leitet den lokalen Ordner aus der Synchronisierung ab, mobil arbeitet online", () => {
    const s = seed();
    expect(localPathOf(s, "root:p-sonnenhain", "dev-alex-pc")).toEqual({ path: "C:\\Users\\alex.weber\\Kerbler Vermessung\\Projekte - Dokumente\\Neubau Sonnenhain", source: "sync" });
    expect(localPathOf(s, "root:p-sonnenhain", "dev-alex-phone")).toBeNull();
    // Laptop: nicht synchronisiert, aber für Uferbogen einmal gewählt
    expect(localPathOf(s, "root:p-sonnenhain", "dev-alex-laptop")).toBeNull();
    expect(localPathOf(s, "root:p-uferbogen", "dev-alex-laptop")?.source).toBe("chosen");
    const laptop = s.devices!.find((d) => d.id === "dev-alex-laptop")!;
    expect(syncState(laptop, s.setup!.projectsStorage)).toBe("missing");
    syncLibrary(s, "dev-alex-laptop", s.setup!.projectsStorage);
    expect(syncState(laptop, s.setup!.projectsStorage)).toBe("synced");
    expect(localPathOf(s, "root:p-sonnenhain", "dev-alex-laptop")?.path).toMatch(/Projekte - Dokumente\\Neubau Sonnenhain$/);
    chooseLocalPath(s, "root:p-uferbogen", "dev-alex-laptop", null);
    expect(localPathOf(s, "root:p-uferbogen", "dev-alex-laptop")?.source).toBe("sync");
  });

  it("neues Projekt bekommt einen Ordner mit der Bezeichnung als Namen, Ordner darf nicht doppelt verknüpft werden", () => {
    const s = seed();
    const id = instantiate(s, { templateId: null, name: "26-100_Feldweg", number: "26-100", ownerId: "u-alex" });
    const root = s.fileRoots.find((r) => r.projectId === id)!;
    expect(root.storage?.path).toBe("26-100_Feldweg");
    expect(validateNewProject(s, { templateId: null, name: "X", number: "26-101", ownerId: "u-alex", storage: root.storage })).toContain("Ordner gehört schon zu einem Projekt");
  });
});

describe("Vorhandene Ordner", () => {
  it("Ordner ohne Projekt: Bezeichnung = Ordnername 1:1 (nichts zerlegt), Vorlage nur als Vorschlag", () => {
    const s = seed();
    const found = detectFolders(s);
    expect(found.map((f) => f.candidate.id).sort()).toEqual(["fc-angebote", "fc-hang", "fc-ried"]);
    const hang = found.find((f) => f.candidate.id === "fc-hang")!;
    expect(hang).toMatchObject({ name: hang.candidate.name, suggestedTemplateId: "tpl-verm" });
    expect(hang.name).toMatch(/^26-030 /);
    expect(found.find((f) => f.candidate.id === "fc-ried")!.suggestedTemplateId).toBe("tpl-gebaeude");
    expect(Object.keys(hang)).not.toContain("number");
    expect(suggestTemplate(s, [])).toBeNull();
    ignoreFolder(s, "fc-angebote");
    expect(detectFolders(s).length).toBe(2);
    expect(detectFolders(s, { includeIgnored: true }).length).toBe(3);
  });

  it("übernimmt einen vorhandenen Ordner mit Inhalt und ergänzt fehlende Vorlagenordner", () => {
    const s = seed();
    const id = instantiate(s, { templateId: "tpl-verm", name: "Bauplatz Am Hang", number: "26-030", ownerId: "u-alex", fromFolderId: "fc-hang", variables: { gemarkung: "Talheim", flurstueck: "9" }, roleContacts: { auftraggeber: ["c-roth"] } });
    const rootId = `root:${id}`;
    const root = s.fileRoots.find((r) => r.id === rootId)!;
    expect(root.storage?.path).toBe("26-030 Bauplatz Am Hang");
    expect(byPath(s, rootId, "11_Dokumente/Auftrag_Bauplatz_Am_Hang.pdf")?.kind).toBe("file");
    expect(byPath(s, rootId, "04_Planung/Lageplan/Lageplan_Vorentwurf.pdf")).toBeTruthy();
    // vorhandene Ordner nicht doppelt, fehlende ergänzt
    expect(children(s, null, rootId).filter((f) => f.name === "01_Eingang").length).toBe(1);
    expect(byPath(s, rootId, "09_Software/VermCAD/Export")).toBeTruthy();
    expect(s.folderCandidates!.some((c) => c.id === "fc-hang")).toBe(false);
    expect(detectFolders(s).some((f) => f.candidate.id === "fc-hang")).toBe(false);
  });

  it("übernimmt ohne Vorlagenordner nur den Inhalt", () => {
    const s = seed();
    const id = instantiate(s, { templateId: "tpl-verm", name: "Riedweg", number: "25-118", ownerId: "u-alex", fromFolderId: "fc-ried", addTemplateFolders: false });
    expect(children(s, null, `root:${id}`).map((f) => f.name).sort()).toEqual(["01_Eingang", "02_Ausgang", "03_Messung", "07_Bilder"]);
  });
});

describe("Verknüpfungen bei der Anlage", () => {
  it("Standard: Outlook-Ordner bei Projektleitung und Firmenpostfach, Kanal, eigenes Notizbuch", () => {
    const s = seed();
    const p = s.projects.find((x) => x.id === "p-sonnenhain")!;
    expect(p.outlookFolderIds.sort()).toEqual(["mb-alex:p:p-sonnenhain", "mb-info:p:p-sonnenhain"]);
    expect(s.channels.some((c) => c.id === p.teamsChannelId)).toBe(true);
    expect(s.notebooks.find((n) => n.id === p.notebookId)?.scope).toBe("project");
  });

  it("ganzes Team, ohne Kanal, ohne OneNote", () => {
    const s = seed();
    const id = instantiate(s, { templateId: null, name: "Ohne", number: "26-200", ownerId: "u-alex", memberIds: ["u-jana"], links: { outlook: "team", sharedMailbox: false, channel: false, notes: "none" } });
    const p = s.projects.find((x) => x.id === id)!;
    expect(p.outlookFolderIds.sort()).toEqual([`mb-alex:p:${id}`, `mb-jana:p:${id}`]);
    expect(p.teamsChannelId).toBe("");
    expect(s.channels.some((c) => c.projectId === id)).toBe(false);
    expect(p.notebookId).toBe("");
    // später nachrüsten
    createProjectChannel(s, id);
    expect(s.channels.find((c) => c.id === p.teamsChannelId)?.projectId).toBe(id);
    createProjectNotes(s, id, "section");
    expect(p.notebookId).toBe("nb-company");
    expect(projectSectionIds(s, id)).toEqual([p.noteSectionId]);
    setOutlookFolder(s, id, "mb-info", true);
    expect(p.outlookFolderIds).toContain(`mb-info:p:${id}`);
    setOutlookFolder(s, id, "mb-jana", false);
    expect(s.mailFolders.some((f) => f.id === `mb-jana:p:${id}`)).toBe(false);
  });

  it("OneNote-Abschnitt im Team-Notizbuch statt eigenem Notizbuch (Vorgabe der Gebäude-Vorlage)", () => {
    const s = seed();
    const id = instantiate(s, { templateId: "tpl-gebaeude", name: "Hallenbad", number: "26-300", ownerId: "u-alex", memberIds: ["u-lukas"], variables: { gemarkung: "A", flurstueck: "1" }, roleContacts: { auftraggeber: ["c-huber"] } });
    const p = s.projects.find((x) => x.id === id)!;
    expect(p.notebookId).toBe("nb-company");
    expect(s.sections.find((x) => x.id === p.noteSectionId)?.name).toBe("Hallenbad");
    expect(p.outlookFolderIds).toContain(`mb-lukas:p:${id}`);
    expect(p.attachmentRule?.path).toBe("{Eingang}/{Datum} {Betreff}");
  });
});

describe("Mailanhänge nach Regel", () => {
  it("prüft und löst Platzhalter auf", () => {
    const m = { date: "2026-11-10T09:00:00.000Z", from: { name: "Bau: Huber/GmbH", email: "x@y.example" }, subject: "AW: WG: Rechnung 12" };
    expect(ruleProblems("01_Eingang/{Datum} - {Absender}")).toEqual([]);
    // kein Platzhalter: Ordnername ohne Klammern, kein Fehler (Rückmeldung 23.11.2026)
    expect(ruleProblems("{Kunde}")).toEqual([]);
    expect(ruleLiterals("{03_Eingang}/{Datum} - {Absender}")).toEqual(["{03_Eingang}"]);
    expect(resolveRulePath("{03_Eingang}/{Datum} - {Absender}", m)).toEqual(["03_Eingang", "2026-11-10 - Bau Huber GmbH"]);
    expect(isPerMailPath("{03_Eingang}")).toBe(false);
    expect(ruleProblems(" / ")).toEqual(["Pfad fehlt"]);
    expect(isPerMailPath("01_Eingang/{Datum}")).toBe(true);
    expect(isPerMailPath("01_Eingang/{Jahr}/Anhänge")).toBe(false);
    expect(resolveRulePath("01_Eingang/{Jahr}/{Datum} - {Absender} - {Betreff}", m)).toEqual(["01_Eingang", "2026", "2026-11-10 - Bau Huber GmbH - Rechnung 12"]);
  });

  it("Standardregel: je Mail ein Ordner, Signaturbilder bleiben draußen, genau einmal", () => {
    const s = seed();
    s.conversations["conv-test"] = "p-muehlenhof";
    const m = mail(s, {});
    s.mails.push(m);
    archiveIncoming(s, m);
    const folder = byPath(s, "root:p-muehlenhof", "01_Eingang/2026-11-10 - Clara Lenz")!;
    expect(m.archivedFolderId).toBe(folder.id);
    expect(children(s, folder.id, "root:p-muehlenhof").map((f) => f.name)).toEqual(["Plan.pdf"]);
    const count = s.files.length;
    archiveIncoming(s, m);
    expect(s.files.length).toBe(count);
  });

  it("Unterhaltung in ein anderes Projekt umgezogen: Anhänge auch dort abgelegt, im ersten nicht doppelt (#276)", () => {
    const s = seed();
    s.conversations["conv-test"] = "p-muehlenhof";
    const m = mail(s, {});
    s.mails.push(m);
    archiveIncoming(s, m);
    const first = byPath(s, "root:p-muehlenhof", "01_Eingang/2026-11-10 - Clara Lenz")!;
    expect(m.archivedFolderId).toBe(first.id);
    s.conversations["conv-test"] = "p-uferbogen";
    archiveIncoming(s, m);
    const second = byPath(s, "root:p-uferbogen", "01_Eingang/2026-11-10 - Clara Lenz");
    expect(second).toBeTruthy();
    expect(m.archivedFolderId).toBe(second!.id);
    expect(children(s, second!.id, "root:p-uferbogen").map((f) => f.name)).toEqual(["Plan.pdf"]);
    const count = s.files.length;
    archiveIncoming(s, m);
    expect(s.files.length).toBe(count);
    expect(children(s, first.id, "root:p-muehlenhof").map((f) => f.name)).toEqual(["Plan.pdf"]);
  });

  it("Projektregel ohne Platzhalter am Ende: alle Anhänge in denselben Ordner, Namen eindeutig", () => {
    const s = seed();
    setAttachmentRule(s, "p-muehlenhof", { enabled: true, path: "\\Eingang\\{Jahr}\\Anhänge\\", skipInlineImages: false });
    expect(s.projects.find((p) => p.id === "p-muehlenhof")!.attachmentRule!.path).toBe("Eingang/{Jahr}/Anhänge");
    s.conversations["conv-test"] = "p-muehlenhof";
    const a = mail(s, {});
    const b = mail(s, { date: "2026-11-11T09:00:00.000Z" });
    receiveMail(s, a);
    receiveMail(s, b);
    const folder = byPath(s, "root:p-muehlenhof", "Eingang/2026/Anhänge")!;
    expect(children(s, folder.id, "root:p-muehlenhof").map((f) => f.name).sort()).toEqual(["Plan (2).pdf", "Plan.pdf", "logo (2).png", "logo.png"]);
    expect(a.archivedFolderId).toBe(folder.id);
  });

  it("abgeschaltete Regel legt nichts ab; Zuordnung nutzt die Regel des Projekts", () => {
    const s = seed();
    setAttachmentRule(s, "p-muehlenhof", { enabled: false, path: "01_Eingang", skipInlineImages: true });
    const before = s.files.length;
    assignConversation(s, "conv-maier-anfrage", "p-muehlenhof");
    expect(s.files.length).toBe(before);
    expect(s.mails.filter((m) => m.conversationId === "conv-maier-anfrage").every((m) => !m.archivedFolderId)).toBe(true);
    // wieder Standard (Unternehmensregel)
    setAttachmentRule(s, "p-muehlenhof", null);
    s.setup!.attachmentRule = { enabled: true, path: "Mail/{Absender}", skipInlineImages: true };
    for (const m of s.mails.filter((x) => x.conversationId === "conv-maier-anfrage")) archiveIncoming(s, m);
    expect(byPath(s, "root:p-muehlenhof", "Mail")).toBeTruthy();
  });
});

describe("Vorlagen speichern die Regeln mit", () => {
  it("Als Vorlage speichern übernimmt Anhangregel und Verknüpfungen", () => {
    const s = seed();
    setAttachmentRule(s, "p-uferbogen", { enabled: true, path: "05_Prüfung/{Datum}", skipInlineImages: true });
    s.projects.find((p) => p.id === "p-uferbogen")!.links = { outlook: "team", sharedMailbox: false, channel: true, notes: "section" };
    const id = saveAsTemplate(s, { projectId: "p-uferbogen", name: "Teilung", description: "", include: { folders: true, buckets: true, tasks: true, variables: true, roles: true }, draftMailIds: [] });
    const t = s.templates.find((x) => x.id === id)!;
    expect(t.attachmentRule?.path).toBe("05_Prüfung/{Datum}");
    expect(t.links).toEqual({ outlook: "team", sharedMailbox: false, channel: true, notes: "section" });
    const without = saveAsTemplate(s, { projectId: "p-sonnenhain", name: "Ohne Regeln", description: "", include: { folders: false, buckets: false, tasks: false, variables: false, roles: false, rules: false }, draftMailIds: [] });
    expect(s.templates.find((x) => x.id === without)!.attachmentRule).toBeUndefined();
  });

  it("childStorage hängt sicher an", () => {
    const s = seed();
    expect(childStorage(s.setup!.projectsStorage, "A/B: C").path).toBe("A B C");
  });

  it("childStorage vererbt die feste Item-ID der Hauptablage nicht (sonst wäre jeder Projektordner die Hauptablage)", () => {
    const main = { kind: "sharepoint" as const, site: "VBP", library: "Dokumente", url: "https://x.sharepoint.com/sites/VBP/Freigegebene Dokumente", path: "Extern/Projekte", driveId: "b!d", itemId: "haupt", crumbs: ["VBP", "Dokumente", "Extern", "Projekte"] };
    const child = childStorage(main, "26-001 Neubau");
    expect(child).toMatchObject({ driveId: "b!d", path: "Extern/Projekte/26-001 Neubau", crumbs: ["VBP", "Dokumente", "Extern", "Projekte", "26-001 Neubau"] });
    expect(child.itemId).toBeUndefined();
  });
});
