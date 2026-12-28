// Edge Cases (docs/EDGECASES.md): nichts verlangen, was nicht nötig ist; ruhig mit Fehlendem umgehen.
import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { edgeSeed, emptySeed } from "./seed-edge";
import { instantiate, newProjectHints, validateNewProject } from "./templates";
import { createProjectChannel, createProjectNotes, linkProjectFolder, outlookPeople, projectFolderName } from "./workspace";
import { addTask } from "./tasks";
import { bucketsOf, openCountOf, personalGroup, projectTitle, progressOf, visibleProjects } from "./selectors";
import { inboxCount, listConversations, mailTabCount } from "./mail-actions";
import { assignConversation } from "./mail";
import { buildColumns } from "../features/tasks/model";

const NONE = { outlook: "none", sharedMailbox: false, channel: false, notes: "none" } as const;

describe("Neues Projekt: alles optional", () => {
  it("ohne Name, Nummer, Projektleitung, Team, Variablen und Rollen anlegbar", () => {
    const s = seed();
    const input = { templateId: "tpl-verm", name: "", number: "", ownerId: "" };
    expect(validateNewProject(s, input)).toEqual([]);
    expect(newProjectHints(s, input).length).toBeGreaterThan(0);
    const id = instantiate(s, input);
    const p = s.projects.find((x) => x.id === id)!;
    expect(p.name).toBe("Neues Projekt");
    expect(p.number).toBe("");
    expect(p.memberIds).toEqual([]);
    expect(s.tasks.filter((t) => t.projectId === id).every((t) => !t.assigneeIds.includes(""))).toBe(true);
    // Entwürfe der Vorlage landen beim Anlegenden statt verloren zu gehen
    expect(s.mails.some((m) => m.isDraft && s.conversations[m.conversationId] === id && m.mailboxId === "mb-alex")).toBe(true);
    expect(projectTitle(p, s)).toBe("Neues Projekt");
  });

  it("doppelte Nummer bleibt ein Fehler, leere Nummern dürfen mehrfach vorkommen", () => {
    const s = seed();
    expect(validateNewProject(s, { templateId: null, name: "X", number: "26-014", ownerId: s.me })).toContain("Projektnummer ist schon vergeben");
    instantiate(s, { templateId: null, name: "A", number: "", ownerId: s.me, links: NONE });
    expect(validateNewProject(s, { templateId: null, name: "B", number: "", ownerId: s.me })).toEqual([]);
  });

  it("Ordnername = Bezeichnung (Nummer geht nicht ein), leer → „Neues Projekt“", () => {
    expect(projectFolderName("Ölmühle Süd")).toBe("Ölmühle Süd");
    expect(projectFolderName("")).toBe("Neues Projekt");
  });

  it("ohne Ordner anlegen, später anlegen bzw. verknüpfen (idempotent)", () => {
    const s = seed();
    const id = instantiate(s, { templateId: "tpl-verm", name: "Später", number: "", ownerId: s.me, links: NONE, noFolder: true });
    expect(s.fileRoots.some((r) => r.projectId === id)).toBe(false);
    const root = linkProjectFolder(s, id)!;
    expect(s.fileRoots.find((r) => r.id === root)!.storage?.path).toContain("Später");
    expect(linkProjectFolder(s, id)).toBe(root);
    expect(s.fileRoots.filter((r) => r.projectId === id)).toHaveLength(1);
  });

  it("ohne Projektleitung: Outlook-Ordner nur für vorhandene Personen", () => {
    expect(outlookPeople({ ...NONE, outlook: "owner" }, "", ["u-a"])).toEqual([]);
    expect(outlookPeople({ ...NONE, outlook: "team" }, "", ["u-a"])).toEqual(["u-a"]);
  });

  it("Kanal und Notizbuch nachträglich anlegen", () => {
    const s = seed();
    const id = instantiate(s, { templateId: null, name: "Nackt", number: "", ownerId: "", links: NONE });
    expect(s.projects.find((p) => p.id === id)!.teamsChannelId).toBe("");
    const ch = createProjectChannel(s, id)!;
    expect(s.channels.find((c) => c.id === ch)?.projectId).toBe(id);
    const nb = createProjectNotes(s, id, "notebook")!;
    expect(s.notebooks.find((n) => n.id === nb)?.projectId).toBe(id);
  });
});

describe("Aufgaben ohne Buckets bzw. ohne Bucket", () => {
  it("erste Aufgabe in einem Projekt ohne Buckets legt das Grundgerüst an", () => {
    const s = seed();
    s.templates.push({ id: "tpl-0", name: "Leer", description: "", icon: "file", version: 1, createdAt: "", createdBy: s.me, active: true, folders: [], buckets: [], tasks: [], variables: [], roles: [], mailDrafts: [] });
    const id = instantiate(s, { templateId: "tpl-0", name: "Leer", number: "", ownerId: s.me, links: NONE });
    expect(bucketsOf(s, id)).toHaveLength(0);
    expect(progressOf(s, id).percent).toBeNull();
    const t = addTask(s, { projectId: id, title: "Erste" });
    expect(bucketsOf(s, id).length).toBeGreaterThan(0);
    const b = s.buckets.find((x) => x.id === s.tasks.find((y) => y.id === t)!.bucketId)!;
    expect(b.isDefault).toBe(true);
    expect(b.kind).toBe("open");
  });

  it("Aufgabe mit unbekanntem Bucket erscheint im ersten offenen Bucket", () => {
    const s = edgeSeed();
    const tasks = s.tasks.filter((t) => t.projectId === "p-edge-bare" && !t.deleted);
    const cols = buildColumns(s, tasks, "bucket", "p-edge-bare");
    const col = cols.find((c) => c.tasks.some((t) => t.id === "t-edge-nobucket"));
    expect(col?.bucket?.isDefault).toBe(true);
    expect(openCountOf(s, "p-edge-bare", "company").tasks).toBe(1);
  });
});

describe("Extremdaten", () => {
  it("?seed=edge: 200 Projekte, alle Selektoren laufen", () => {
    const s = edgeSeed();
    expect(s.projects).toHaveLength(200);
    for (const p of s.projects) {
      expect(p.memberIds.includes("")).toBe(false);
      openCountOf(s, p.id, "personal");
      openCountOf(s, p.id, "company");
      personalGroup(s, p.id);
      progressOf(s, p.id);
    }
    expect(visibleProjects(s).length).toBeLessThan(200);
    expect(s.people.find((p) => p.id === "u-ohne")!.email).toBe("");
  });

  it("Mail ohne Betreff bekommt einen Platzhalter; Zuordnung zu Projekt ohne Outlook-Ordner leert den Posteingang", () => {
    const s = edgeSeed();
    const convs = listConversations(s, ["mb-alex"], "mb-alex:inbox", null);
    expect(convs.find((c) => c.id === "conv-edge-nosubject")!.subject).toBe("(ohne Betreff)");
    expect(convs.some((c) => c.id === "conv-edge-proj")).toBe(false);
    const before = inboxCount(s, "mb-alex");
    assignConversation(s, "conv-edge-nosubject", "p-edge-bare");
    expect(inboxCount(s, "mb-alex")).toBe(before - 1);
  });

  it("?seed=empty: keine Projekte, Ansichten haben trotzdem Zahlen", () => {
    const s = emptySeed();
    expect(s.projects).toHaveLength(0);
    expect(Object.keys(s.conversations)).toHaveLength(0);
    expect(mailTabCount(s, { scope: "personal", projectId: null })).toBe(inboxCount(s, "mb-alex"));
    expect(s.mails.every((m) => !m.folderId.includes(":p:"))).toBe(true);
  });
});
