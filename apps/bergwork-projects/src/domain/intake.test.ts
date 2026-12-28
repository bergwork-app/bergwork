import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { markStateCommitted } from "./indexes";
import type { State } from "./types";
import { assignConversation } from "./mail";
import { archiveConversation, contextMailboxes, inboxCount, setConversationDone } from "./mail-actions";
import { areaCountMode, companyIntakeCount, intakeFileCount, intakeFolderIds, isIntakeFolder, migratedIntakeRefs, personalIntakeCount, resolveIntake, setIntakeFolder, setIntakeIndexSource, unsortedMailCount } from "./intake";
import { countsFor, LEAD_ROLE, roleHolders, unassignedRoleOptions } from "./responsibility";
import { seesMailbox, setMailboxAccess, visibleCompanyMailbox } from "./mailbox-access";
import { myMailboxIds, openCountOf, personalGroup } from "./selectors";
import { scopeTasks } from "../features/tasks/model";

const folder = (s: State, rootId: string, name: string) => {
  const id = `f-${name}`;
  s.files.push({ id, rootId, parentId: null, name, kind: "folder", createdAt: "2026-11-01T08:00:00Z", modifiedAt: "2026-11-01T08:00:00Z", modifiedBy: s.me });
  for (let i = 0; i < 3; i += 1) s.files.push({ id: `${id}-${i}`, rootId, parentId: id, name: `Scan ${i}.pdf`, kind: "file", mime: "application/pdf", size: 1000, createdAt: "2026-11-01T08:00:00Z", modifiedAt: "2026-11-01T08:00:00Z", modifiedBy: s.me });
  return id;
};

describe("Eingang: Zahl am eigenen Namen und am Unternehmen", () => {
  it("eigener Name = offene unsortierte eigene Mails; Zuordnen, Abhaken oder Archivieren lässt die Zahl sinken", () => {
    const s = seed();
    expect(areaCountMode(s)).toBe("intake");
    const n = personalIntakeCount(s);
    expect(n).toBe(unsortedMailCount(s, "mb-alex"));
    expect(n).toBeGreaterThan(0);
    // Mail-Reiter (Inbox Zero) zeigt dieselbe Zahl
    expect(inboxCount(s, "mb-alex")).toBe(n);
    assignConversation(s, "conv-maier-anfrage", "p-muehlenhof");
    expect(personalIntakeCount(s)).toBe(n - 1);
    const other = s.mails.find((m) => m.mailboxId === "mb-alex" && m.folderId === "mb-alex:inbox" && m.direction === "in" && !m.done && !s.conversations[m.conversationId]);
    if (other) {
      // Rückmeldung 20.11.: eine abgehakte Mail ändert die Zahl der offenen nicht –
      // abgehakt zählt nicht mehr als offen (vorher zählte nur Zuordnen/Archivieren/Löschen)
      setConversationDone(s, other.conversationId, ["mb-alex"], true);
      expect(personalIntakeCount(s)).toBe(n - 2);
      setConversationDone(s, other.conversationId, ["mb-alex"], false);
      expect(personalIntakeCount(s)).toBe(n - 1);
      archiveConversation(s, other.conversationId, ["mb-alex"]);
      expect(personalIntakeCount(s)).toBe(n - 2);
    }
  });

  it("Ordner „Einzusortieren“: Dateien darin zählen – eigene am Namen, gemeinsame am Unternehmen; Projektordner nicht", () => {
    const s = seed();
    const own = folder(s, "root:personal:u-alex", "Scans privat");
    const before = personalIntakeCount(s);
    setIntakeFolder(s, own, true);
    expect(intakeFolderIds(s, "personal")).toEqual(["path:personal:/Scans privat"]);
    expect(isIntakeFolder(s, own)).toBe(true);
    expect(personalIntakeCount(s)).toBe(before + 3);
    const company = s.fileRoots.find((r) => r.kind === "company");
    if (company) {
      const shared = folder(s, company.id, "Posteingang Papier");
      const c = companyIntakeCount(s);
      setIntakeFolder(s, shared, true);
      expect(intakeFolderIds(s, "company")).toContain("path:company:/Posteingang Papier");
      expect(companyIntakeCount(s)).toBe(c + 3);
    }
    const inProject = folder(s, "root:p-sonnenhain", "Lose");
    setIntakeFolder(s, inProject, true);
    expect(isIntakeFolder(s, inProject)).toBe(false);
    // Datei in den Papierkorb → zählt nicht mehr
    s.files.find((f) => f.id === `${own}-0`)!.trashedAt = "2026-11-02T08:00:00Z";
    expect(intakeFileCount(s, [own])).toBe(2);
    setIntakeFolder(s, own, false);
    expect(s.personalSetup?.["u-alex"]?.intakeFolders).toBeUndefined();
  });

  it("Pfad statt Geräte-ID: ein anderes Gerät mit eigenen Knoten-IDs zählt denselben Ordner (Wahrheitsquellen #21)", () => {
    const pc = seed();
    const company = pc.fileRoots.find((r) => r.kind === "company")!;
    const scans = folder(pc, company.id, "Posteingang Scan");
    setIntakeFolder(pc, scans, true);
    expect(pc.setup!.intakeFolders).toContain("path:company:/Posteingang Scan");
    // Laptop: derselbe Ordner, andere Knoten-IDs (am Desktop erzeugt jedes Gerät sie selbst)
    const laptop = seed();
    laptop.setup!.intakeFolders = [...pc.setup!.intakeFolders!];
    const before = companyIntakeCount(laptop);
    const id = "f-laptop-eigen";
    laptop.files.push({ id, rootId: company.id, parentId: null, name: "Posteingang Scan", kind: "folder", createdAt: "2026-11-01T08:00:00Z", modifiedAt: "2026-11-01T08:00:00Z", modifiedBy: laptop.me });
    for (let i = 0; i < 4; i += 1) laptop.files.push({ id: `${id}-${i}`, rootId: company.id, parentId: id, name: `S${i}.pdf`, kind: "file", createdAt: "2026-11-01T08:00:00Z", modifiedAt: "2026-11-01T08:00:00Z", modifiedBy: laptop.me });
    expect(companyIntakeCount(laptop)).toBe(before + 4);
    expect(isIntakeFolder(laptop, id)).toBe(true);
    // versteckte Dateien zählen nicht
    laptop.files.push({ id: `${id}-h`, rootId: company.id, parentId: id, name: "desktop.ini", kind: "file", hidden: true, createdAt: "2026-11-01T08:00:00Z", modifiedAt: "2026-11-01T08:00:00Z", modifiedBy: laptop.me });
    expect(companyIntakeCount(laptop)).toBe(before + 4);
    // Abwählen auf dem Laptop trifft den Pfad, auch wenn er ihn mit eigener ID nie gesetzt hat
    setIntakeFolder(laptop, id, false);
    expect(laptop.setup!.intakeFolders ?? []).not.toContain("path:company:/Posteingang Scan");
  });

  it("nie geöffneter Ordner: Zählung über den Datei-Index, ohne Index aus dem Zustand", () => {
    const s = seed();
    s.setup!.intakeFolders = ["path:company:/Scan-Eingang/Unterordner"];
    // Ordner steht nicht im Zustand: ohne Index 0, aber auflösbar (Ablage + Pfad)
    expect(resolveIntake(s, "path:company:/Scan-Eingang/Unterordner")).toMatchObject({ rel: "Scan-Eingang/Unterordner" });
    const without = companyIntakeCount(s);
    let version = 1;
    setIntakeIndexSource({ count: (rootId, rel) => (rel === "Scan-Eingang/Unterordner" && rootId === s.fileRoots.find((r) => r.kind === "company")!.id ? 7 : undefined), version: () => version });
    try {
      expect(companyIntakeCount(s)).toBe(without + 7);
      version += 1;
    } finally {
      setIntakeIndexSource(null);
    }
    expect(companyIntakeCount(s)).toBe(without);
  });

  it("übernommener Zustand (Zwischenspeicher aktiv): Kennzeichen im Dateibaum und Zahl rechnen nebeneinander", () => {
    const s = seed();
    markStateCommitted(s);
    const scan = s.setup!.intakeFolders![0]!;
    expect(isIntakeFolder(s, scan)).toBe(true);
    expect(companyIntakeCount(s)).toBeGreaterThan(0);
    expect(isIntakeFolder(s, scan)).toBe(true);
    expect(companyIntakeCount(s)).toBe(companyIntakeCount(s));
  });

  it("Umschreiben: IDs, die dieses Gerät auflöst, werden Pfade; fremde IDs bleiben stehen", () => {
    const s = seed();
    const own = folder(s, "root:personal:u-alex", "Scans privat");
    s.personalSetup!["u-alex"] = { ...(s.personalSetup!["u-alex"] ?? {}), intakeFolders: [own, "f-anderes-geraet", "path:personal:/Scans privat"] } as never;
    expect(migratedIntakeRefs(s, "personal")).toEqual(["path:personal:/Scans privat", "f-anderes-geraet"]);
    s.personalSetup!["u-alex"]!.intakeFolders = ["path:personal:/Scans privat"];
    expect(migratedIntakeRefs(s, "personal")).toBeNull();
    // Unternehmen: die Seed-Einrichtung trägt noch eine Knoten-ID
    const company = migratedIntakeRefs(s, "company");
    expect(company).toEqual(["path:company:/Scan-Eingang"]);
  });

  it("Unternehmen = unsortierte Mails im Firmenpostfach, nur wenn man es in Bergwork sieht", () => {
    const s = seed();
    const shared = unsortedMailCount(s, "mb-info");
    const scans = intakeFileCount(s, intakeFolderIds(s, "company"));
    expect(scans).toBe(2);
    expect(companyIntakeCount(s)).toBe(shared + scans);
    setMailboxAccess(s, "mb-info", { policy: "selected", personIds: ["u-tobias"] });
    expect(seesMailbox(s, "mb-info")).toBe(false);
    expect(visibleCompanyMailbox(s)).toBeUndefined();
    expect(companyIntakeCount(s)).toBe(scans);
    expect(contextMailboxes(s, { scope: "company", projectId: null })).toEqual([]);
    expect(contextMailboxes(s, { scope: "personal", projectId: "p-sonnenhain" })).not.toContain("mb-info");
    expect(myMailboxIds(s)).toEqual(["mb-alex"]);
    expect(seesMailbox(s, "mb-info", "u-tobias")).toBe(true);
    setMailboxAccess(s, "mb-info", { policy: "all", personIds: [] });
    expect(s.setup?.mailboxAccess).toBeUndefined();
  });
});

describe("Nicht zugewiesene Aufgaben → Rolle (Opt-in)", () => {
  const unassigned = (s: State, projectId: string) => {
    const bucket = s.buckets.find((b) => b.projectId === projectId && b.isDefault)!;
    s.tasks.push({ id: `t-free-${projectId}`, projectId, bucketId: bucket.id, title: "Niemand zuständig", notes: "", assigneeIds: [], due: undefined, color: "default", order: 999, checklist: [], createdAt: "2026-11-01T08:00:00Z" });
    return s.tasks.at(-1)!;
  };

  it("Standard: zählt für niemanden; mit Projektleitung: für die Leitung in Zahl, Persönlich-Filter und Meine Aufgaben", () => {
    const s = seed();
    const t = unassigned(s, "p-sonnenhain");
    const before = openCountOf(s, "p-sonnenhain", "personal").tasks;
    expect(countsFor(s, t)).toBe(false);
    expect(scopeTasks(s, "personal", null).some((x) => x.id === t.id)).toBe(false);
    s.setup!.unassignedTasksFor = LEAD_ROLE;
    expect(roleHolders(s, "p-sonnenhain", LEAD_ROLE)).toEqual(["u-alex"]);
    expect(countsFor(s, t)).toBe(true);
    expect(openCountOf(s, "p-sonnenhain", "personal").tasks).toBe(before + 1);
    expect(scopeTasks(s, "personal", null).some((x) => x.id === t.id)).toBe(true);
    // Projekt einer anderen Leitung: nicht für mich
    const foreign = unassigned(s, "p-muehlenhof");
    expect(countsFor(s, foreign)).toBe(false);
    expect(countsFor(s, foreign, "u-lukas")).toBe(true);
    // extern vergeben = nicht „nicht zugewiesen“
    t.externalIds = ["c-roth"];
    expect(countsFor(s, t)).toBe(false);
  });

  it("Interne Rolle statt Leitung; unbesetzt = niemand; Projekt wird für den Rolleninhaber persönlich relevant", () => {
    const s = seed();
    const p = s.projects.find((x) => x.id === "p-lindenweg")!;
    p.roles.push({ key: "innendienst", label: "Innendienst", kind: "person", contactIds: [], personIds: [] });
    unassigned(s, "p-lindenweg");
    s.setup!.unassignedTasksFor = "innendienst";
    expect(unassignedRoleOptions(s).map((o) => o.key)).toEqual(expect.arrayContaining([LEAD_ROLE, "innendienst"]));
    const t = s.tasks.at(-1)!;
    expect(countsFor(s, t)).toBe(false);
    p.roles.at(-1)!.personIds = ["u-alex"];
    expect(countsFor(s, t)).toBe(true);
    expect(personalGroup(s, "p-lindenweg")).toBe("active");
  });
});
