// Verallgemeinerung Pakete 3 + 4 (docs/VERALLGEMEINERUNG.md §5): Nummernschema, Ordnerrollen, „Aufgabe aus Mail“,
// Outlook-Kategorien, sprachneutrale Platzhalter, Vorlagen ohne Rollenannahme, interne Rollen – und verlustfreie
// Migration älterer Stände.

import { afterAll, describe, expect, it } from "vitest";
import { seed } from "./seed";
import type { MailMessage, State } from "./types";
import { formatNumber, nextNumber, numberSchemeOf, parseNumber, schemeProblems, suggestNumber } from "./numbering";
import { folderByPath, roleFolderId } from "./folder-roles";
import { detectFolders, isPerMailPath, resolveRulePath, ruleExample, ruleLiterals, ruleProblems, ruleRole } from "./workspace";
import { attachmentFolder, archiveIncoming, assignConversation } from "./mail";
import { fileAttachment } from "./mail-actions";
import { isOpenMail } from "./selectors";
import { defaultDropFolder } from "./files-drop";
import { projectRootId } from "./files";
import { canonicalize, canonicalPath, defaultTemplateDraft, displayPath, folderTreeOf, instantiate, localize, resolve, roleAssignees, saveAsTemplate } from "./templates";
import { taskFromConversation, taskFromMail } from "./dnd";
import { behaviorOn, setCompanyBehavior, setPersonalBehavior, TASK_FROM_MAIL_COMPLETES_MAIL } from "./behavior";
import { categoryColor, conversationCategories, mailCategories, migrateMailCategories, presetColor } from "./mail-tools";
import { migrateState } from "./status";
import { inLang, setLangPref } from "../i18n";

afterAll(async () => {
  await setLangPref("de");
});

const NOW = new Date("2026-11-12T10:00:00Z");

describe("Nummernschema", () => {
  it("Florians Voreinstellung JJ-NNN: nächste freie Nummer je Jahr", () => {
    const s = seed();
    expect(numberSchemeOf(s)).toBe("{JJ}-{NNN}");
    expect(parseNumber("{JJ}-{NNN}", "26-014")).toMatchObject({ number: "26-014", year: 2026, counter: 14 });
    // Projekte 26-003 … 26-027 und Ordner „26-030 …“ in der Ablage → 031
    expect(suggestNumber(s, null, NOW)).toBe("26-031");
    expect(nextNumber(s, "{JJ}-{NNN}", new Date("2027-01-02T10:00:00Z"))).toBe("27-001");
  });

  it("anderes Schema mit Präfix, vierstelligem Jahr; Vorlage darf abweichen; „keine Nummer“", () => {
    const s = seed();
    s.setup!.numberScheme = "NL-{JJJJ}-{NNN}";
    expect(formatNumber("NL-{JJJJ}-{NNN}", 2026, 41)).toBe("NL-2026-041");
    expect(suggestNumber(s, null, NOW)).toBe("NL-2026-001");
    s.projects[0]!.number = "NL-2026-041";
    expect(suggestNumber(s, null, NOW)).toBe("NL-2026-042");
    // englische Schreibweise der Platzhalter gilt genauso
    expect(formatNumber("NL-{YYYY}-{NNN}", 2026, 7)).toBe("NL-2026-007");
    // ohne Jahr: fortlaufend über alle Jahre
    expect(nextNumber(s, "P{NNNN}", NOW)).toBe("P0001");
    // Vorlage mit eigenem Schema bzw. ohne Nummer
    const tpl = s.templates[0]!;
    tpl.numberScheme = "{JJJJ}/{NN}";
    expect(suggestNumber(s, tpl.id, NOW)).toBe("2026/01");
    tpl.numberScheme = "";
    expect(suggestNumber(s, tpl.id, NOW)).toBe("");
    expect(schemeProblems("{JJ}-{XYZ}")).toHaveLength(1);
    expect(schemeProblems("{NN}-{NN}")).toHaveLength(1);
    expect(schemeProblems("")).toEqual([]);
  });

  it("aus Ordnernamen wird nichts zerlegt; die nächste freie Nummer übergeht Nummern am Anfang von Bezeichnungen", () => {
    const s = seed();
    expect(detectFolders(s).every((f) => f.name === f.candidate.name && !("number" in f))).toBe(true);
    // Bezeichnung „26-099 …“ (Ordner im Explorer angelegt, Nummernfeld leer): Vorschlag trifft sie nicht
    s.projects[0]!.name = "26-099 Altbestand";
    s.projects[0]!.number = "";
    expect(nextNumber(s, "{JJ}-{NNN}", NOW)).toBe("26-100");
    // ohne Schema (Vorgabe): keine Nummer
    delete s.setup!.numberScheme;
    expect(numberSchemeOf(s)).toBe("");
    expect(suggestNumber(s, null, NOW)).toBe("");
  });
});

describe("Eingangs- und Ausgangsordner nach dem Muster des Unternehmens", () => {
  it("Muster statt Rolle: Name entscheidet, Papierkorb zählt nicht", () => {
    const s = seed();
    const pid = "p-sonnenhain";
    const incoming = roleFolderId(s, pid, "incoming")!;
    expect(s.files.find((f) => f.id === incoming)!.name).toBe("01_Eingang");
    s.files.find((f) => f.id === incoming)!.name = "Posteingang Kunde";
    expect(roleFolderId(s, pid, "incoming")).toBe(incoming);
    s.files.find((f) => f.id === incoming)!.name = "Briefe";
    expect(roleFolderId(s, pid, "incoming")).toBeNull();
    s.files.find((f) => f.id === incoming)!.name = "01_Eingang";
    s.files.find((f) => f.id === incoming)!.trashedAt = NOW.toISOString();
    expect(roleFolderId(s, pid, "incoming")).toBeNull();
  });

  it("gespeicherte Rollen älterer Stände werden still ignoriert", () => {
    const s = seed();
    const pid = "p-uferbogen";
    const bilder = folderByPath(s, projectRootId(pid), ["07_Bilder"])!;
    const legacy = s.projects.find((p) => p.id === pid)! as unknown as { folderRoles: Record<string, string> };
    legacy.folderRoles = { incoming: bilder.id, outgoing: "gibt-es-nicht" };
    const tpl = s.templates.find((t) => t.id === "tpl-verm")!;
    (tpl.folders[0] as unknown as { role: string }).role = "outgoing";
    expect(() => migrateState(s)).not.toThrow();
    expect(s.files.find((f) => f.id === defaultDropFolder(s, projectRootId(pid)))?.name).toBe("01_Eingang");
    expect(s.files.find((f) => f.id === roleFolderId(s, pid, "outgoing"))?.name).toBe("02_Ausgang");
    expect(JSON.stringify(folderTreeOf(s, projectRootId(pid)))).not.toContain('"role"');
  });

  it("Eingang tief in der Struktur (Muster „Briefing/Kunde“), kein Ausgang: Ablage, manuelles Ablegen und Drop folgen dem Muster", () => {
    const s = seed();
    s.setup!.inboxPattern = "Briefing/Kunde";
    const t = s.templates[0]!;
    t.folders = [{ name: "Briefing", children: [{ name: "Kunde", children: [] }] }, { name: "Final", children: [] }];
    const pid = instantiate(s, { templateId: t.id, name: "Kampagne", number: "", ownerId: "u-alex", now: NOW });
    const rootId = projectRootId(pid);
    const kunde = folderByPath(s, rootId, ["Briefing", "Kunde"])!;
    expect(roleFolderId(s, pid, "incoming")).toBe(kunde.id);
    expect(defaultDropFolder(s, rootId)).toBe(kunde.id);
    // eingehende Mail mit Anhang → Briefing/Kunde/<Datum> - <Absender>
    const mail = s.mails.find((m) => m.direction === "in" && m.attachments.length > 0 && !m.archivedFolderId && !s.conversations[m.conversationId])!;
    assignConversation(s, mail.conversationId, pid);
    const archived = s.mails.find((m) => m.id === mail.id)!.archivedFolderId;
    const folder = s.files.find((f) => f.id === archived)!;
    expect(folder?.parentId, `${archived} ${JSON.stringify(s.projects.find((p) => p.id === pid)!.attachmentRule)}`).toBe(kunde.id);
    // manuelles Ablegen nimmt denselben Ordner (Regel), auch für einen weiteren Anhang
    const fileId = fileAttachment(s, mail.id, mail.attachments[0]!.id, pid)!;
    expect(s.files.find((f) => f.id === fileId)!.parentId).toBe(folder.id);
    // gesendete Mail: kein Ordner passt zu `*Ausgang*` → „Ausgang“ wird angelegt, darin <Datum> - <Empfänger>
    const sent = { ...mail, id: "m-sent-test", direction: "out" as const, to: [{ name: "Clara Lenz", email: "c@x.example" }], archivedFolderId: undefined };
    s.mails.push(sent);
    const sentId = attachmentFolder(s, pid, sent);
    const sentFolder = s.files.find((f) => f.id === sentId)!;
    expect(s.files.find((f) => f.id === sentFolder.parentId)?.name).toBe("Ausgang");
    expect(sentFolder.name).toMatch(/ - Clara Lenz$/);
  });

  it("manuelles Ablegen folgt der Anhangsregel auch bei abgeschalteter Automatik; Ausgang bei gesendeten Mails", () => {
    const s = seed();
    const pid = "p-sonnenhain";
    const p = s.projects.find((x) => x.id === pid)!;
    p.attachmentRule = { enabled: false, path: "{Eingang}/{Jahr}/{Betreff}", skipInlineImages: true };
    const mail = s.mails.find((m) => m.conversationId === "conv-sauter")!;
    const fileId = fileAttachment(s, mail.id, mail.attachments[0]!.id, pid)!;
    const parent = s.files.find((f) => f.id === s.files.find((f) => f.id === fileId)!.parentId)!;
    const year = s.files.find((f) => f.id === parent.parentId)!;
    expect(s.files.find((f) => f.id === year.parentId)!.id).toBe(roleFolderId(s, pid, "incoming"));
    expect(year.name).toBe(mail.date.slice(0, 4));
    const out: MailMessage = { ...mail, id: "m-out", direction: "out", to: [{ name: "Bea Neumann", email: "b@x.example" }], attachments: [{ id: "a1", name: "Plan.pdf", mime: "application/pdf", size: 1000 }] };
    s.mails.push(out);
    const outFile = fileAttachment(s, out.id, "a1", pid)!;
    const outFolder = s.files.find((f) => f.id === s.files.find((f) => f.id === outFile)!.parentId)!;
    expect(outFolder.parentId).toBe(roleFolderId(s, pid, "outgoing"));
  });

  it("Regelpfad: {Eingang} nur als erster Teil, Beispiel mit dem passenden Ordner der Struktur", () => {
    expect(ruleProblems("{Eingang}/{Datum} - {Absender}")).toEqual([]);
    expect(ruleProblems("{Incoming}/{Date} - {Sender}")).toEqual([]);
    // nicht vorn: Ordnername „Eingang“ (kein Fehler, Rückmeldung 23.11.2026)
    expect(ruleProblems("Post/{Eingang}")).toEqual([]);
    expect(ruleLiterals("Post/{Eingang}")).toEqual(["{Eingang}"]);
    expect(ruleRole("{Eingang}/{Datum}")).toBe("incoming");
    expect(isPerMailPath("{Eingang}")).toBe(false);
    expect(resolveRulePath("{Eingang}/{Jahr}", { date: "2026-11-10T09:00:00Z", from: { name: "A", email: "a@x" }, subject: "S" })).toEqual(["2026"]);
    const year = new Date().getFullYear();
    expect(ruleExample("{Eingang}/{Jahr}", [{ name: "Briefing", children: [{ name: "Kunde", children: [] }] }], "Briefing/Kunde")).toBe(`Briefing › Kunde › ${year}`);
    expect(ruleExample("{Eingang}/{Jahr}", [{ name: "01_Eingang", children: [] }], "*Eingang*")).toBe(`01_Eingang › ${year}`);
    expect(ruleExample("{Eingang}/{Jahr}", [], "*Eingang*")).toBe(`Eingang › ${year}`);
  });

  it("Vorlage aus Projekt: Mail-Ablageordner über die Herkunft erkannt (nicht am Namen)", () => {
    const s = seed();
    const pid = "p-sonnenhain";
    const rootId = projectRootId(pid);
    // Mail-Ablage mit beliebigem Namen; ein normaler Ordner mit Datumsnamen bleibt
    s.files.push({ id: "f-mailx", rootId, parentId: null, name: "Briefing Kunde", kind: "folder", createdAt: "", modifiedAt: "", modifiedBy: "u-alex", sourceMailId: "m-x" });
    s.files.push({ id: "f-datum", rootId, parentId: null, name: "2026-01-01 - Bestand", kind: "folder", createdAt: "", modifiedAt: "", modifiedBy: "u-alex" });
    const tree = folderTreeOf(s, rootId);
    expect(tree.map((f) => f.name)).not.toContain("Briefing Kunde");
    expect(tree.map((f) => f.name)).toContain("2026-01-01 - Bestand");
    const tplId = saveAsTemplate(s, { projectId: pid, name: "Aus Projekt", description: "", include: { folders: true, buckets: true, tasks: true, variables: true, roles: true }, draftMailIds: [] });
    expect(s.templates.find((t) => t.id === tplId)!.folders.map((f) => f.name)).toContain("02_Ausgang");
  });

  it("anderes Muster des Unternehmens: Drop sucht danach, fehlt der Ordner, gilt die Wurzel", () => {
    const s = seed();
    const pid = "p-uferbogen";
    expect(s.files.find((f) => f.id === defaultDropFolder(s, projectRootId(pid)))?.name).toBe("01_Eingang");
    s.setup!.inboxPattern = "*Bilder*";
    expect(s.files.find((f) => f.id === defaultDropFolder(s, projectRootId(pid)))?.name).toBe("07_Bilder");
    s.setup!.inboxPattern = "*Posteingang*";
    expect(defaultDropFolder(s, projectRootId(pid))).toBeNull();
  });
});

describe("Aufgabe aus Mail – überall gleich, eine Einstellung", () => {
  const ways = (s: State, conv: string, projectId: string) => {
    const mail = s.mails.filter((m) => m.conversationId === conv && m.direction === "in").at(-1)!;
    return {
      drag: () => taskFromConversation(s, conv, { projectId }),
      menu: () => taskFromMail(s, mail.id, projectId),
    };
  };

  it("Voreinstellung an: Ziehen und Menü/Einfügen/API erledigen die Mail gleich", () => {
    for (const way of ["drag", "menu"] as const) {
      const s = seed();
      expect(behaviorOn(s, TASK_FROM_MAIL_COMPLETES_MAIL)).toBe(true);
      const id = ways(s, "conv-maier-anfrage", "p-muehlenhof")[way]()!;
      const task = s.tasks.find((t) => t.id === id)!;
      expect(task.attachments?.[0]?.conversationId).toBe("conv-maier-anfrage");
      expect(s.mails.filter((m) => m.conversationId === "conv-maier-anfrage" && m.direction === "in").every((m) => !isOpenMail(m))).toBe(true);
    }
  });

  it("Unternehmen aus, Person überschreibt; beide Wege folgen", () => {
    for (const way of ["drag", "menu"] as const) {
      const s = seed();
      setCompanyBehavior(s, TASK_FROM_MAIL_COMPLETES_MAIL, false);
      ways(s, "conv-maier-anfrage", "p-muehlenhof")[way]();
      expect(s.mails.filter((m) => m.conversationId === "conv-maier-anfrage" && m.direction === "in").some((m) => isOpenMail(m))).toBe(true);
      setPersonalBehavior(s, TASK_FROM_MAIL_COMPLETES_MAIL, true);
      expect(behaviorOn(s, TASK_FROM_MAIL_COMPLETES_MAIL)).toBe(true);
      expect(behaviorOn(s, TASK_FROM_MAIL_COMPLETES_MAIL, "u-jana")).toBe(false);
      setPersonalBehavior(s, TASK_FROM_MAIL_COMPLETES_MAIL, null);
      expect(s.personalSetup![s.me]!.behavior).toBeUndefined();
      setCompanyBehavior(s, TASK_FROM_MAIL_COMPLETES_MAIL, null);
      expect(behaviorOn(s, TASK_FROM_MAIL_COMPLETES_MAIL)).toBe(true);
    }
  });
});

describe("Mail-Kategorien aus Outlook", () => {
  it("Hauptliste je Postfach, Farbe aus Outlook-Voreinstellung, gespeichert als Outlook-Name", () => {
    const s = seed();
    const box = s.mailboxes.find((m) => m.id === "mb-alex")!;
    box.categories = [{ displayName: "Freigabe Kunde", color: "preset9" }, { displayName: "Druck", color: "preset2" }];
    expect(mailCategories(s, ["mb-alex"]).map((c) => c.displayName)).toEqual(["Freigabe Kunde", "Druck"]);
    expect(categoryColor(s, "Freigabe Kunde", ["mb-alex"])).toBe("pink");
    expect(categoryColor(s, "Unbekannt", ["mb-alex"])).toBe("grey");
    expect(presetColor("none")).toBe("grey");
    const mails = [{ categories: ["Druck", "Fremd", "Freigabe Kunde"] }] as MailMessage[];
    expect(conversationCategories(mails, box.categories)).toEqual(["Freigabe Kunde", "Druck", "Fremd"]);
  });

  it("Migration: alte feste Liste wird Hauptliste, englisch gespeicherte Namen werden Outlook-Namen", () => {
    const s = seed();
    for (const b of s.mailboxes) delete b.categories;
    const m = s.mails.find((x) => x.mailboxId === "mb-alex")!;
    m.categories = ["Invoice", "Wichtig", "Eigene"];
    migrateMailCategories(s);
    expect(s.mailboxes.find((b) => b.id === "mb-alex")!.categories!.map((c) => c.displayName)).toContain("Rechnung");
    expect(m.categories).toEqual(["Rechnung", "Wichtig", "Eigene"]);
    // idempotent
    migrateMailCategories(s);
    expect(m.categories).toEqual(["Rechnung", "Wichtig", "Eigene"]);
  });
});

describe("Sprachneutrale Platzhalter", () => {
  it("kanonische Schlüssel, deutsche und englische Schreibweise werden verstanden", () => {
    expect(canonicalPath("projekt.nummer")).toBe("project.number");
    expect(canonicalPath("rollen.auftraggeber.anschrift")).toBe("roles.auftraggeber.address");
    expect(canonicalPath("variablen.gemarkung")).toBe("variables.gemarkung");
    expect(canonicalPath("heute")).toBe("today");
    expect(canonicalPath("etwas.anderes")).toBe("etwas.anderes");
    expect(displayPath("roles.x.phone", "de")).toBe("rollen.x.telefon");
    expect(displayPath("rollen.x.telefon", "en")).toBe("roles.x.phone");
    const text = "f{projekt.name} \\f{literal} f{rollen.a.email}";
    expect(canonicalize(text)).toBe("f{project.name} \\f{literal} f{roles.a.email}");
    expect(localize(canonicalize(text), "de")).toBe(text);
    const s = seed();
    const p = s.projects.find((x) => x.id === "p-sonnenhain")!;
    const de = resolve("f{projekt.titel} f{rollen.auftraggeber.name} f{variablen.gemarkung}", { project: p, state: s }).text;
    const en = resolve("f{project.title} f{roles.auftraggeber.name} f{variables.gemarkung}", { project: p, state: s }).text;
    expect(de).toBe(en);
    // Projekttitel = Bezeichnung (die Nummer ist ein eigenes Feld, f{projekt.nummer})
    expect(de).toMatch(/^Neubau Sonnenhain \S+ Roth Talheim$/);
  });

  it("Sprach-Invarianz: Vorlage deutsch angelegt, Oberfläche englisch → gleiche Texte, Ablagepfade, Kategorien", async () => {
    const make = () => {
      const s = seed();
      const id = instantiate(s, { templateId: "tpl-verm", name: "Testprojekt", number: "26-099", ownerId: "u-alex", roleContacts: { auftraggeber: ["c-roth"] }, now: NOW });
      const drafts = s.mails.filter((m) => m.isDraft && s.conversations[m.conversationId] === id).map((m) => [m.to[0]?.email, m.subject, m.body]);
      const titles = s.tasks.filter((t) => t.projectId === id).map((t) => [t.title, t.assigneeIds.join()]);
      const mail = s.mails.find((m) => m.direction === "in" && m.attachments.length && !s.conversations[m.conversationId])!;
      assignConversation(s, mail.conversationId, id);
      const target = s.files.find((f) => f.id === s.mails.find((m) => m.id === mail.id)!.archivedFolderId)!;
      const parent = s.files.find((f) => f.id === target.parentId)!;
      return { drafts, titles, path: [parent.name, target.name], cats: mailCategories(s, ["mb-alex"]).map((c) => c.displayName), drop: defaultDropFolder(s, projectRootId(id)) !== null };
    };
    const german = make();
    await setLangPref("en");
    const english = make();
    await setLangPref("de");
    expect(english).toEqual(german);
    expect(german.drafts[0]![1]).toContain("26-099 – Testprojekt");
  });
});

describe("Vorlagen ohne Rollenannahme, interne Rollen", () => {
  it("neuer Entwurf geht an die erste Kontaktrolle der Vorlage – ohne Rollen an niemanden", () => {
    expect(defaultTemplateDraft({ roles: [] })).toMatchObject({ to: "", subject: "f{project.title}" });
    expect(defaultTemplateDraft({ roles: [] }).body).not.toContain("roles.");
    const d = defaultTemplateDraft({ roles: [{ key: "ad", label: "Art Direction", kind: "person" }, { key: "kunde", label: "Kunde" }] });
    expect(d.to).toBe("f{roles.kunde.email}");
    expect(d.body).toContain("f{roles.kunde.name}");
    expect(inLang("de", () => localize(d.to))).toBe("f{rollen.kunde.email}");
  });

  it("interne Rolle: Vorlagenaufgabe geht an deren Mitarbeiter, Kontaktrolle an externe Zuständige, f{} liefert die Person", () => {
    const s = seed();
    const t = s.templates[0]!;
    t.roles.push({ key: "ad", label: "Art Direction", kind: "person" });
    t.tasks = [
      { title: "Konzept", bucket: 0, color: "default", notes: "", assigneeRole: "ad" },
      { title: "Freigabe holen", bucket: 0, color: "default", notes: "", assigneeRole: "auftraggeber" },
      { title: "Planen", bucket: 0, color: "default", notes: "", assigneeRole: "lead" },
      { title: "Alt", bucket: 0, color: "default", notes: "", assigneeRole: "projektleitung" },
    ];
    const id = instantiate(s, { templateId: t.id, name: "X", number: "", ownerId: "u-alex", roleContacts: { auftraggeber: ["c-roth"] }, rolePeople: { ad: ["u-mira"] }, now: NOW });
    const p = s.projects.find((x) => x.id === id)!;
    const tasks = s.tasks.filter((x) => x.projectId === id);
    expect(tasks.find((x) => x.title === "Konzept")!.assigneeIds).toEqual(["u-mira"]);
    expect(tasks.find((x) => x.title === "Freigabe holen")!.externalIds).toEqual(["c-roth"]);
    expect(tasks.find((x) => x.title === "Planen")!.assigneeIds).toEqual(["u-alex"]);
    expect(tasks.find((x) => x.title === "Alt")!.assigneeIds).toEqual(["u-alex"]);
    expect(p.memberIds).toContain("u-mira");
    expect(resolve("f{roles.ad.name}", { project: p, state: s }).text).toBe(s.people.find((x) => x.id === "u-mira")!.name);
    expect(roleAssignees(p, undefined)).toEqual({ people: [], contacts: [] });
    // Vorlage aus Projekt: Rolle der Mitarbeiter geht wieder als interne Rolle mit
    const tplId = saveAsTemplate(s, { projectId: id, name: "Rund", description: "", include: { folders: false, buckets: true, tasks: true, variables: false, roles: true }, draftMailIds: [] });
    const back = s.templates.find((x) => x.id === tplId)!;
    expect(back.roles.find((r) => r.key === "ad")!.kind).toBe("person");
    expect(back.tasks.find((x) => x.title === "Konzept")!.assigneeRole).toBe("ad");
    expect(back.tasks.find((x) => x.title === "Planen")!.assigneeRole).toBe("lead");
  });
});

describe("Migration älterer Stände (verlustfrei)", () => {
  /** Stand vor Paket 3/4: keine Hauptkategorien, Regeln mit festem Ordnernamen */
  const legacy = () => {
    const s = seed();
    delete s.setup!.folders;
    delete s.setup!.numberScheme;
    for (const b of s.mailboxes) delete b.categories;
    s.setup!.attachmentRule.path = "01_Eingang/{Datum} - {Absender}";
    s.templates.find((t) => t.id === "tpl-gebaeude")!.attachmentRule!.path = "01_Eingang/{Datum} {Betreff}";
    for (const p of s.projects) if (p.attachmentRule) p.attachmentRule.path = p.attachmentRule.path.replace("{Eingang}", "01_Eingang");
    return s;
  };

  it("gleiche Ziele für Drop und Anhangsablage wie vorher, wörtliche Regeln bleiben, idempotent", () => {
    const before = seed();
    const s = migrateState(legacy());
    const nameOf = (st: State, id: string | null) => st.files.find((f) => f.id === id)?.name;
    for (const p of s.projects) {
      const rootId = projectRootId(p.id);
      expect(nameOf(s, defaultDropFolder(s, rootId))).toBe(nameOf(before, defaultDropFolder(before, rootId)));
      expect(nameOf(s, roleFolderId(s, p.id, "outgoing"))).toBe(nameOf(before, roleFolderId(before, p.id, "outgoing")));
    }
    expect(s.setup!.attachmentRule.path).toBe("01_Eingang/{Datum} - {Absender}");
    // neue Mail landet genau dort, wo sie vorher gelandet wäre
    const mail = s.mails.find((m) => m.direction === "in" && m.attachments.length && !s.conversations[m.conversationId])!;
    const mail2 = before.mails.find((m) => m.id === mail.id)!;
    assignConversation(s, mail.conversationId, "p-uferbogen");
    assignConversation(before, mail2.conversationId, "p-uferbogen");
    const path = (st: State, id: string) => {
      const out: string[] = [];
      for (let n = st.files.find((f) => f.id === id); n; n = st.files.find((f) => f.id === n!.parentId)) out.unshift(n.name);
      return out;
    };
    expect(path(s, s.mails.find((m) => m.id === mail.id)!.archivedFolderId!)).toEqual(path(before, before.mails.find((m) => m.id === mail.id)!.archivedFolderId!));
    expect(s.mailboxes.every((b) => b.categories?.length === 6)).toBe(true);
    const again = structuredClone(s);
    expect(migrateState(again)).toEqual(s);
  });
});
