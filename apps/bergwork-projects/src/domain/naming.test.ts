// Bezeichnung = Ordnername (Rückmeldung 20.11.2026): ein Name je Projekt, nichts zusammengesetzt oder zerlegt. Outlook-
// Ordner, Kanal, OneNote heißen wie die Bezeichnung; Umbenennen prüft den Ordnernamen und zieht Outlook-Ordner mit;
// Angleichen bestehender Namen nur auf Wunsch; OneNote-Startseite aus der Vorlage, Projektleitung als Standardrolle.

import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { seedAgentur } from "./seed-agentur";
import type { Project, State } from "./types";
import { applyRenames, bezeichnungProblem, compareTitles, followRename, nameFor, renamePlan, renameProject, sanitizeName, siblingNames } from "./naming";
import { compareProjects, projectTitle, visibleProjects } from "./selectors";
import { instantiate, resolve, validateNewProject } from "./templates";
import { createProjectChannel, createProjectNotes, projectFolderName } from "./workspace";
import { rootLabel } from "./files";
import { migrateState } from "./status";
import { startPageOf } from "./notes-start";
import { searchAll } from "./search";

const make = (s: State, patch: Partial<Parameters<typeof instantiate>[1]> = {}) =>
  instantiate(s, { templateId: null, name: "Bauplatz Am Hang", number: "26-030", ownerId: s.me, links: { outlook: "owner", sharedMailbox: true, channel: true, notes: "notebook" }, ...patch });

describe("Namen, die das Programm annimmt", () => {
  it("Zeichen und Längen je Programm", () => {
    expect(sanitizeName("channel", "A/B: C#1 & Co?")).toBe("A B C 1 Co");
    expect(sanitizeName("channel", "x".repeat(80))).toHaveLength(50);
    expect(sanitizeName("notebook", "Kunde & Partner #2")).toBe("Kunde Partner 2");
    expect(sanitizeName("section", "y".repeat(80))).toHaveLength(50);
    expect(projectFolderName("Halle: Nord")).toBe("Halle Nord");
    expect(projectFolderName("  ")).not.toBe("");
  });

  it("Bezeichnung muss als Ordnername taugen: verbotene Zeichen, Punkt am Ende, Windows-Namen, doppelt", () => {
    expect(bezeichnungProblem("26-014 Neubau Meier")).toBeNull();
    expect(bezeichnungProblem("Projekt ohne Nummer")).toBeNull();
    expect(bezeichnungProblem("")).not.toBeNull();
    expect(bezeichnungProblem("A/B")).toContain("/");
    expect(bezeichnungProblem("Halle: Nord?")).toMatch(/: \?|\? :/);
    expect(bezeichnungProblem("Ende.")).not.toBeNull();
    expect(bezeichnungProblem("CON")).not.toBeNull();
    expect(bezeichnungProblem("neubau meier", ["Neubau Meier"])).not.toBeNull();
  });
});

describe("Alles heißt wie die Bezeichnung", () => {
  it("Titel, Ordner, Outlook-Ordner, Kanal, Notizbuch, Abschnitt – die Nummer geht in keinen Namen ein", () => {
    const s = seed();
    const id = make(s);
    const p = s.projects.find((x) => x.id === id)!;
    expect(projectTitle(p, s)).toBe("Bauplatz Am Hang");
    expect(s.fileRoots.find((r) => r.id === `root:${id}`)!.storage!.path.split("/").pop()).toBe("Bauplatz Am Hang");
    expect(rootLabel(s, s.fileRoots.find((r) => r.id === `root:${id}`))).toBe("Bauplatz Am Hang");
    expect(s.mailFolders.filter((f) => f.projectId === id).map((f) => f.name)).toEqual(["Bauplatz Am Hang", "Bauplatz Am Hang"]);
    expect(s.channels.find((c) => c.id === p.teamsChannelId)?.name).toBe("Bauplatz Am Hang");
    expect(s.notebooks.find((n) => n.id === p.notebookId)?.name).toBe("Bauplatz Am Hang");
    s.setup!.teamNotebookId = s.notebooks.find((n) => n.scope === "company")!.id;
    const id2 = make(s, { name: "Zweites", number: "26-031", links: { outlook: "none", sharedMailbox: false, channel: false, notes: "section" } });
    expect(s.sections.find((x) => x.id === s.projects.find((y) => y.id === id2)!.noteSectionId)?.name).toBe("Zweites");
  });

  it("Bezeichnung mit Nummer („26-014 Neubau Meier“, Ordner im Explorer angelegt) bleibt unzerlegt", () => {
    const s = seed();
    const id = make(s, { name: "26-099 Neubau Meier", number: "" });
    const p = s.projects.find((x) => x.id === id)!;
    expect([p.number, p.name, projectTitle(p, s), nameFor(s, "outlook", p)]).toEqual(["", "26-099 Neubau Meier", "26-099 Neubau Meier", "26-099 Neubau Meier"]);
  });

  it("nachträglich angelegter Kanal und OneNote heißen ebenfalls wie die Bezeichnung", () => {
    const s = seed();
    const id = make(s, { links: { outlook: "none", sharedMailbox: false, channel: false, notes: "none" } });
    createProjectChannel(s, id);
    createProjectNotes(s, id, "notebook");
    const p = s.projects.find((x) => x.id === id)!;
    expect(s.channels.find((c) => c.id === p.teamsChannelId)?.name).toBe("Bauplatz Am Hang");
    expect(s.notebooks.find((n) => n.id === p.notebookId)?.name).toBe("Bauplatz Am Hang");
  });

  it("neues Projekt: unbrauchbare oder doppelte Bezeichnung wird abgelehnt (vorhandener Ordner nicht)", () => {
    const s = seed();
    const base = { templateId: null, number: "", ownerId: s.me };
    expect(validateNewProject(s, { ...base, name: "A/B" })).toHaveLength(1);
    expect(validateNewProject(s, { ...base, name: s.projects[0]!.name.toUpperCase() })).toHaveLength(1);
    expect(validateNewProject(s, { ...base, name: "Ganz neu" })).toEqual([]);
  });
});

describe("Umbenennen (App → Ordner, Outlook-Ordner ziehen mit)", () => {
  it("prüft, benennt den Pfad der Projektablage um und zieht gleichnamige Outlook-Ordner nach; von Hand benannte bleiben", () => {
    const s = seed();
    const id = make(s);
    const folders = s.mailFolders.filter((f) => f.projectId === id);
    folders[1]!.name = "Eigener Name";
    expect(renameProject(s, id, "Bau/Hang")).not.toBeNull();
    expect(s.projects.find((p) => p.id === id)!.name).toBe("Bauplatz Am Hang");
    expect(renameProject(s, id, s.projects.find((p) => p.id !== id)!.name)).not.toBeNull();
    expect(renameProject(s, id, "  Bauplatz   Am Südhang ")).toBeNull();
    const p = s.projects.find((x) => x.id === id)!;
    expect(p.name).toBe("Bauplatz Am Südhang");
    const root = s.fileRoots.find((r) => r.id === `root:${id}`)!;
    expect([root.label, root.storage!.path.split("/").pop()]).toEqual(["Bauplatz Am Südhang", "Bauplatz Am Südhang"]);
    expect(folders.map((f) => f.name)).toEqual(["Bauplatz Am Südhang", "Eigener Name"]);
    // Kanal kann berg:work nicht umbenennen → „angleichen“ zeigt ihn mit Link; der Ordner steht nie im Plan
    const plan = renamePlan(s, [id]);
    expect(plan.find((x) => x.target === "channel")).toMatchObject({ renamable: false, from: "Bauplatz Am Hang", to: "Bauplatz Am Südhang" });
    expect(plan.some((x) => (x.target as string) === "folder")).toBe(false);
    expect(siblingNames(s, id)).not.toContain("Bauplatz Am Südhang");
  });

  it("Umbenennung von außen (Explorer): followRename zieht nur Ordner mit dem alten Namen nach", () => {
    const s = seed();
    const id = make(s);
    s.projects.find((p) => p.id === id)!.name = "Neu im Explorer";
    expect(followRename(s, id, "Bauplatz Am Hang")).toBe(2);
    expect(s.mailFolders.filter((f) => f.projectId === id).every((f) => f.name === "Neu im Explorer")).toBe(true);
    expect(followRename(s, id, "Bauplatz Am Hang")).toBe(0);
  });
});

describe("Bestehende angleichen (nur auf Wunsch, mit Vorschau)", () => {
  it("Vorschau listet alt → neu, nur Outlook-Ordner sind umbenennbar", () => {
    const s = seed();
    const p = s.projects.find((x) => x.id === "p-sonnenhain")!;
    for (const f of s.mailFolders) if (f.projectId === p.id) f.name = `${p.number} ${p.name}`;
    const plan = renamePlan(s, [p.id]);
    const outlook = plan.filter((x) => x.target === "outlook");
    expect(outlook.length).toBeGreaterThan(0);
    expect(outlook.every((x) => x.renamable && x.from === `${p.number} ${p.name}` && x.to === p.name)).toBe(true);
    const n = applyRenames(s, plan.map((x) => x.key));
    expect(n).toBe(outlook.length);
    expect(s.mailFolders.filter((f) => f.projectId === p.id).every((f) => f.name === p.name)).toBe(true);
    expect(renamePlan(s, [p.id]).filter((x) => x.renamable)).toEqual([]);
  });
});

describe("Projekttitel, Sortierung", () => {
  it("Titel = Bezeichnung (auch nach der Migration)", () => {
    const s = migrateState(seed());
    for (const p of s.projects) expect(projectTitle(p, s)).toBe(p.name);
    expect(projectTitle({ number: "", name: "Ohne" }, null)).toBe("Ohne");
  });

  it("alphabetisch nach Bezeichnung (natürliche Reihenfolge), Nummer nur bei Gleichstand", () => {
    const s = seed();
    make(s, { name: "Ablage intern", number: "" });
    const list = visibleProjects(s).map((p) => p.name);
    expect(list).toEqual([...list].sort((x, y) => x.localeCompare(y, "de", { numeric: true, sensitivity: "base" })));
    const a = seedAgentur();
    const titles = visibleProjects(a).map((p) => projectTitle(p, a));
    expect(titles).toEqual([...titles].sort((x, y) => x.localeCompare(y, "de", { numeric: true, sensitivity: "base" })));
    const cmp = compareTitles(s);
    expect(cmp({ number: "", name: "26-9 A" }, { number: "", name: "26-10 A" })).toBeLessThan(0);
    expect(cmp({ number: "1", name: "A" }, { number: "2", name: "A" })).toBeLessThan(0);
    expect([...s.projects].sort(compareProjects(s)).map((p) => p.id)).toEqual(visibleProjects(s).concat(s.projects.filter((p) => p.archived)).sort(compareProjects(s)).map((p) => p.id));
    expect(searchAll(s, "").map((h) => h.id)).toEqual([...s.projects].sort(compareProjects(s)).map((p) => p.id).slice(0, 60));
  });
});

describe("OneNote-Startseite aus der Vorlage", () => {
  it("Standard (Eckdaten), eigene Seite mit Platzhaltern (Lücken sichtbar) oder keine", () => {
    const s = seed();
    const t = s.templates.find((x) => x.id === "tpl-verm")!;
    const pageOf = (id: string) => {
      const p = s.projects.find((x) => x.id === id)!;
      return s.pages.filter((pg) => s.sections.some((sec) => sec.id === pg.sectionId && sec.notebookId === p.notebookId));
    };
    const std = make(s, { templateId: t.id, number: "26-040" });
    expect(pageOf(std)).toHaveLength(1);
    expect(pageOf(std)[0]!.blocks[0]).toMatchObject({ type: "h2" });

    t.notesPage = { title: "Start f{project.name}", text: "# Überblick\n- Leitung: f{roles.lead.name}\n- Unbekannt: f{variables.gibtsnicht}\n[ ] Ablage prüfen\nFreitext" };
    const own = make(s, { templateId: t.id, number: "26-041", name: "Eigene Seite" });
    const page = pageOf(own)[0]!;
    expect(page.title).toBe("Start Eigene Seite");
    expect(page.blocks.map((b) => [b.type, b.text])).toEqual([
      ["h2", "Überblick"],
      ["bullet", `Leitung: ${s.people.find((p) => p.id === s.me)!.name}`],
      // Rückmeldung 20.11.: fehlende Werte sichtbar statt still weglassen
      ["bullet", "Unbekannt: [fehlt: variables.gibtsnicht]"],
      ["todo", "Ablage prüfen"],
      ["p", "Freitext"],
    ]);

    t.notesPage = null;
    const none = make(s, { templateId: t.id, number: "26-042", name: "Ohne Seite" });
    expect(pageOf(none)).toHaveLength(0);
    expect(startPageOf(s, s.projects.find((p) => p.id === none)!)).toBeNull();
  });
});

describe("Projektleitung als Standardrolle", () => {
  it("f{roles.lead.…} (auch deutsch f{rollen.lead.…}) löst auf die Projektleitung auf", () => {
    const s = seed();
    const p = s.projects.find((x) => x.id === "p-waldterrassen")! as Project;
    const lead = s.people.find((x) => x.id === p.ownerId)!;
    expect(resolve("f{roles.lead.name} <f{rollen.lead.email}>", { project: p, state: s }).text).toBe(`${lead.name} <${lead.email}>`);
  });
});

describe("Agentur-Mandant", () => {
  it("Kanal, Outlook-Ordner und Titel heißen wie die Bezeichnung, die Nummer steht nur im Feld", () => {
    const a = seedAgentur();
    const p = a.projects.find((x) => x.number && a.channels.some((c) => c.id === x.teamsChannelId))!;
    expect([nameFor(a, "channel", p), projectTitle(p, a), nameFor(a, "outlook", p)]).toEqual([p.name, p.name, p.name]);
  });
});
