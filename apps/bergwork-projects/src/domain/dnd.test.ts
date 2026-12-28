import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { isOpenMail } from "./selectors";
import { listConversations } from "./mail-actions";
import {
  attachConversationToTask, attachFilesToTask, contactOnTask, eventFromConversation, eventFromTask, fileConversation, fileNotePage, moveToProject, taskFromConversation, taskFromFiles,
} from "./dnd";
import { addExtraRoot, extraRoots, moveExtraRoot, removeExtraRoot } from "./files-roots";
import { rootsFor } from "./files";

const firstFile = (s: ReturnType<typeof seed>, projectId: string) => s.files.find((f) => f.rootId === `root:${projectId}` && f.kind === "file" && !f.trashedAt)!;

describe("Drag & Drop: Mail → Aufgaben", () => {
  it("Mail auf Aufgabenliste: neue Aufgabe mit Verweis, Mail erledigt und aus dem Posteingang (Inbox Zero)", () => {
    const s = seed();
    const inbox = () => listConversations(s, ["mb-alex"], "mb-alex:inbox", null).map((c) => c.id);
    expect(inbox()).toContain("conv-maier-anfrage");
    const bucket = s.buckets.find((b) => b.projectId === "p-muehlenhof" && b.isDefault)!;
    const id = taskFromConversation(s, "conv-maier-anfrage", { projectId: "p-muehlenhof", bucketId: bucket.id })!;
    const t = s.tasks.find((x) => x.id === id)!;
    expect(t.title).toBe("Neue Halle – wo genau abstecken?");
    expect(t.bucketId).toBe(bucket.id);
    expect(t.attachments?.[0]?.conversationId).toBe("conv-maier-anfrage");
    expect(t.notes).toContain("Aus Mail von");
    const mails = s.mails.filter((m) => m.conversationId === "conv-maier-anfrage" && m.direction === "in");
    expect(mails.every((m) => m.done && !isOpenMail(m))).toBe(true);
    expect(s.conversations["conv-maier-anfrage"]).toBe("p-muehlenhof");
    expect(inbox()).not.toContain("conv-maier-anfrage");
  });

  it("Mail auf eine Aufgabe: als Notiz und Verweis anheften (einmal), Mail bleibt offen", () => {
    const s = seed();
    const t = s.tasks.find((x) => x.projectId === "p-sonnenhain" && !x.deleted)!;
    const before = t.notes;
    expect(attachConversationToTask(s, t.id, "conv-maier-anfrage")).toBe(true);
    expect(attachConversationToTask(s, t.id, "conv-maier-anfrage")).toBe(false);
    const after = s.tasks.find((x) => x.id === t.id)!;
    expect(after.notes.startsWith(before.trimEnd())).toBe(true);
    expect(after.notes).toContain("Neue Halle");
    expect(after.attachments?.filter((a) => a.conversationId === "conv-maier-anfrage")).toHaveLength(1);
    expect(s.mails.some((m) => m.conversationId === "conv-maier-anfrage" && isOpenMail(m))).toBe(true);
  });
});

describe("Drag & Drop: Dateien, Kontakte, Kalender, Ablage, Projekt", () => {
  it("Datei auf Aufgabe = Anhang (keine Dubletten); Dateien auf Liste = neue Aufgabe mit Anhang", () => {
    const s = seed();
    const f = firstFile(s, "p-sonnenhain");
    const t = s.tasks.find((x) => x.projectId === "p-sonnenhain" && !x.deleted)!;
    expect(attachFilesToTask(s, t.id, [f.id, f.id])).toBe(1);
    expect(attachFilesToTask(s, t.id, [f.id])).toBe(0);
    const id = taskFromFiles(s, [f.id], { projectId: "p-sonnenhain" })!;
    expect(s.tasks.find((x) => x.id === id)!.attachments?.[0]?.fileId).toBe(f.id);
  });

  it("Kontakt auf Aufgabe = extern zuständig", () => {
    const s = seed();
    const t = s.tasks.find((x) => !x.deleted && !(x.externalIds ?? []).length)!;
    const c = s.contacts[0]!;
    expect(contactOnTask(s, t.id, c.id)).toBe(true);
    expect(s.tasks.find((x) => x.id === t.id)!.externalIds).toContain(c.id);
    expect(contactOnTask(s, t.id, c.id)).toBe(false);
  });

  it("Aufgabe/Mail auf den Kalender = Termin zur gewählten Zeit (Projekt bleibt; Mail-Personen nur Vorschlag, nie Teilnehmer)", () => {
    const s = seed();
    const t = s.tasks.find((x) => x.projectId === "p-sonnenhain" && !x.deleted)!;
    const start = new Date(2026, 10, 12, 10, 15);
    const evId = eventFromTask(s, t.id, start);
    const ev = s.events.find((e) => e.id === evId)!;
    expect(ev.title).toBe(t.title);
    expect(new Date(ev.start).getTime()).toBe(start.getTime());
    expect(new Date(ev.end).getTime() - start.getTime()).toBe(3600_000);
    expect(ev.projectId).toBe("p-sonnenhain");
    const ev2Id = eventFromConversation(s, "conv-maier-anfrage", start);
    const ev2 = s.events.find((e) => e.id === ev2Id)!;
    expect(ev2.title).toBe("Neue Halle – wo genau abstecken?");
    // Rückmeldung 24.11.2026: CC als Teilnehmer übernommen → Absagen beim Entfernen. Jetzt: eigener Termin, Personen nur Vorschlag
    expect(ev2.attendeeIds).toEqual([]);
    expect(ev2.external ?? []).toEqual([]);
    expect(ev2.suggestedAttendees?.length).toBeGreaterThan(0);
    expect(ev2.draft).toBeUndefined();
    const ev3Id = eventFromConversation(s, "conv-maier-anfrage", start, 60, false, true);
    const ev3 = s.events.find((e) => e.id === ev3Id)!;
    expect(ev3.draft).toBe(true);
  });

  it("Mail in einen Ordner = .eml plus Anhänge; Notizseite = .md", () => {
    const s = seed();
    const conv = s.mails.find((m) => m.attachments.length && !m.isDraft)!.conversationId;
    const target = { rootId: "root:p-sonnenhain", parentId: null };
    const created = fileConversation(s, conv, target);
    expect(created.length).toBeGreaterThanOrEqual(2);
    const files = created.map((id) => s.files.find((f) => f.id === id)!);
    expect(files[0]!.name.endsWith(".eml")).toBe(true);
    const page = s.pages[0]!;
    const mdId = fileNotePage(s, page.id, target);
    const md = s.files.find((f) => f.id === mdId)!;
    expect(md.name.endsWith(".md")).toBe(true);
    expect(md.content?.type === "text" && md.content.text.startsWith(`# ${page.title}`)).toBe(true);
  });

  it("Objekt auf anderes Projekt (Seitenleiste) = umhängen", () => {
    const s = seed();
    const t = s.tasks.find((x) => x.projectId === "p-sonnenhain" && !x.deleted)!;
    const count = (pid: string) => s.tasks.filter((x) => !x.deleted && x.title === t.title && x.projectId === pid).length;
    const [a, b] = [count("p-sonnenhain"), count("p-uferbogen")];
    expect(moveToProject(s, "task", t.id, "p-uferbogen")).toBe(true);
    expect([count("p-sonnenhain"), count("p-uferbogen")]).toEqual([a - 1, b + 1]);
    const ev = s.events.find((e) => e.projectId === "p-sonnenhain")!;
    expect(moveToProject(s, "event", ev.id, "p-uferbogen")).toBe(true);
    expect(s.events.find((e) => e.id === ev.id)!.projectId).toBe("p-uferbogen");
    const c = s.contacts.find((x) => !x.projectIds.includes("p-uferbogen"))!;
    expect(moveToProject(s, "contact", c.id, "p-uferbogen")).toBe(true);
    expect(moveToProject(s, "contact", c.id, "p-uferbogen")).toBe(false);
    expect(moveToProject(s, "mail", "conv-maier-anfrage", "p-uferbogen")).toBe(true);
    expect(s.conversations["conv-maier-anfrage"]).toBe("p-uferbogen");
  });
});

describe("Meine Dateien: weitere Ordner (Rechtsklick → Ordner hinzufügen)", () => {
  it("Hinzufügen (ohne Dubletten), Reihenfolge, Entfernen; Inhalt im Web simuliert, am Desktop echter Pfad", () => {
    const s = seed();
    const dl = addExtraRoot(s, { preset: "downloads", simulate: true });
    expect(addExtraRoot(s, { preset: "downloads", simulate: true })).toBe(dl);
    expect(s.files.filter((f) => f.rootId === dl).length).toBeGreaterThan(0);
    const custom = addExtraRoot(s, { preset: "custom", label: "Scans", device: { id: "dev-1", path: "C:\\Scans" } });
    expect(s.fileRoots.find((r) => r.id === custom)!.localPaths).toEqual({ "dev-1": "C:\\Scans" });
    expect(extraRoots(s).map((r) => r.id)).toEqual([dl, custom]);
    // „Meine Dateien“ zeigt die Wurzeln nach der persönlichen Ablage
    expect(rootsFor(s, "personal", null).map((r) => r.id).slice(1)).toEqual([dl, custom]);
    moveExtraRoot(s, custom, -1);
    expect(extraRoots(s).map((r) => r.id)).toEqual([custom, dl]);
    removeExtraRoot(s, dl);
    expect(s.fileRoots.some((r) => r.id === dl)).toBe(false);
    expect(s.files.some((f) => f.rootId === dl)).toBe(false);
    // die persönliche Hauptablage lässt sich so nicht entfernen
    const main = s.fileRoots.find((r) => r.id === `root:personal:${s.me}`)!;
    removeExtraRoot(s, main.id);
    expect(s.fileRoots.some((r) => r.id === main.id)).toBe(true);
  });
});
