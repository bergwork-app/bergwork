// Nice-to-have 0.1.18 (Rückmeldung 22.11.2026: alle Punkte umsetzen): eine Suchform für alle Suchen (Punkt 9),
// „Zuletzt“ für Strg K und die gemeinsame Projektwahl (Punkt 10, Projektwahl).

import { beforeEach, describe, expect, it } from "vitest";
import { seed } from "./seed";
import { searchAll, warmSearch } from "./search";
import { searchFiles } from "./files";
import { markStateCommitted } from "./indexes";
import { accountPrefs } from "./account-prefs";
import { noteFileOpen, noteProjectUse, recentFiles, recentProjectIds } from "../store/recent";
import { rankHits } from "../ui/projectPick";

describe("Suchform in der Suche über alles (Strg K)", () => {
  for (const committed of [false, true]) {
    it(`Umlaute, ß, Trennzeichen und Groß/klein${committed ? " (gemeinsamer Suchtext)" : ""}`, () => {
      const s = seed();
      if (committed) markStateCommitted(s);
      for (const q of ["muehlenhof", "muhlenhof", "MÜHLENHOF", "26027", "26-027", "absteckung 26027"]) {
        const first = searchAll(s, q, { kinds: ["project"] })[0];
        expect(first?.id, q).toBe("p-muehlenhof");
      }
    });
  }

  it("Dateinamen: „gerateliste“, „geraeteliste“ finden „Geräteliste.xlsx“", () => {
    const s = seed();
    const roots = s.fileRoots.map((r) => r.id);
    const want = searchFiles(s, roots, null, "Geräteliste", { names: true }).map((f) => f.id);
    expect(want.length).toBeGreaterThan(0);
    for (const q of ["gerateliste", "geraeteliste", "GERÄTELISTE"]) expect(searchFiles(s, roots, null, q, { names: true }).map((f) => f.id), q).toEqual(want);
  });
});

describe("Suchtexte im Leerlauf vorbauen (shell/searchWarm.ts)", () => {
  it("vorgebaut und nach einer Änderung nachgezogen: dieselben Treffer wie kalt", async () => {
    const s = seed();
    markStateCommitted(s);
    await warmSearch(s);
    const cold = (x: typeof s, q: string) => searchAll({ ...x, mails: [...x.mails], tasks: [...x.tasks] }, q).map((h) => h.id);
    expect(searchAll(s, "muehlenhof").map((h) => h.id)).toEqual(cold(s, "muehlenhof"));
    const i = s.mails.findIndex((m) => m.direction === "in");
    const s2 = { ...s, mails: s.mails.map((m, k) => (k === i ? { ...m, subject: "Zzneu Straße" } : m)) };
    markStateCommitted(s2);
    await warmSearch(s2);
    expect(searchAll(s2, "strasse zzneu", { kinds: ["mail"] }).map((h) => h.id)).toEqual([s.mails[i]!.id]);
  });

  it("bricht ab, sobald der Stand veraltet ist", async () => {
    const s = seed();
    markStateCommitted(s);
    await warmSearch(s, { isStale: () => true });
    // nichts vorgebaut: die Suche baut selbst und findet trotzdem
    expect(searchAll(s, "muehlenhof", { kinds: ["project"] })[0]?.id).toBe("p-muehlenhof");
  });
});

describe("Zuletzt verwendet (store/recent.ts)", () => {
  beforeEach(() => {
    accountPrefs().remove("recent.projects");
    accountPrefs().remove("recent.files");
    accountPrefs().remove("mail.recentProjects");
  });

  it("Projekte: zuletzt benutztes vorn, ohne Doppelte, höchstens 12", () => {
    for (let i = 0; i < 15; i += 1) noteProjectUse(`p${i}`);
    noteProjectUse("p3");
    const ids = recentProjectIds();
    expect(ids[0]).toBe("p3");
    expect(ids.length).toBe(12);
    expect(new Set(ids).size).toBe(12);
  });

  it("übernimmt die frühere Liste der Mail-Zuordnung am Handy", () => {
    accountPrefs().set("mail.recentProjects", ["p-uferbogen"]);
    expect(recentProjectIds()).toEqual(["p-uferbogen"]);
    noteProjectUse("p-muehlenhof");
    expect(recentProjectIds()).toEqual(["p-muehlenhof", "p-uferbogen"]);
  });

  it("Dateien: Pfad und Projekt gemerkt, Ordner nicht", () => {
    const s = seed();
    const file = s.files.find((f) => f.kind === "file" && f.parentId && s.fileRoots.find((r) => r.id === f.rootId)?.kind === "project")!;
    const folder = s.files.find((f) => f.kind === "folder")!;
    noteFileOpen(s, folder);
    noteFileOpen(s, file);
    const [entry, ...rest] = recentFiles();
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({ id: file.id, name: file.name, rootId: file.rootId, projectId: s.fileRoots.find((r) => r.id === file.rootId)!.projectId });
    expect(entry!.rel!.endsWith(`/${file.name}`)).toBe(true);
  });
});

describe("Projektwahl: Reihenfolge der Treffer", () => {
  it("Anfang von Name oder Nummer zuerst, dann zuletzt verwendete", () => {
    const s = seed();
    const hits = rankHits(s.projects, "26", ["p-lindenweg"]).map((p) => p.id);
    expect(hits[0]).toBe("p-lindenweg");
    const byName = rankHits(s.projects, "muehl", []).map((p) => p.id);
    expect(byName).toEqual(["p-muehlenhof"]);
    expect(rankHits(s.projects, "hof", []).map((p) => p.id)).toContain("p-muehlenhof");
  });
});
