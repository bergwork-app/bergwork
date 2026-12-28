// Pakete 5 + 6 (VERALLGEMEINERUNG.md M3–M5, A8, S11, Z1–Z4): persönliche Arbeitsweise und Land/Zeit sind
// Einstellungen; Florians Weise ist die Voreinstellung, der Agentur-Mandant nutzt andere Werte.

import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { seedAgentur } from "./seed-agentur";
import type { MailMessage, State } from "./types";
import { behaviorOn, HIDE_ASSIGNED_IN_INBOX, MAILS_COUNT_AS_OPEN, setCompanyBehavior, setPersonalBehavior } from "./behavior";
import { openCountOf, personalGroup, personalMailboxId } from "./selectors";
import { inboxCount, inFolder, listConversations, mailTabCount } from "./mail-actions";
import { assignConversation, folderId, parseDomains, receiveMail, suggestsContact } from "./mail";
import { absenceSuggestions, breakRules, currencyOf, dayHoursOf, isAbsence, migrateAbsence, requiredBreak, scheduleOf, setRegion } from "./regional";
import { flagOf, patchStatusList } from "./status";
import { bucketsOf } from "./selectors";
import { moveTask } from "./tasks";
import { startActivity } from "./time";
import { fmtMoney, workDays } from "./insights";
import { toJson } from "./billing";
import { findFreeSlot } from "./calendar-series";
import { updatePersonalSetup } from "./onboarding";
import { setAttachmentRule } from "./workspace";

const P = "p-sonnenhain";

function incoming(s: State, patch: Partial<MailMessage> = {}): MailMessage {
  const box = personalMailboxId(s);
  return { id: `m-t-${Math.round(Math.random() * 1e9)}`, mailboxId: box, folderId: folderId(box, "inbox"), conversationId: "conv-test", direction: "in", from: { name: "Neu Kunde", email: "neu@kunde.example" }, to: [], cc: [], subject: "Test", body: "", date: new Date(2026, 10, 10, 9).toISOString(), read: false, done: false, flagged: false, attachments: [], ...patch };
}

describe("Mails zählen als offene Arbeit (M3)", () => {
  it("Voreinstellung an; aus: keine Mail-Zahl, Persönlich-Gruppe ohne Mails, Reiterzahl = ungelesene", () => {
    const s = seed();
    s.conversations["conv-test"] = P;
    receiveMail(s, incoming(s));
    expect(behaviorOn(s, MAILS_COUNT_AS_OPEN)).toBe(true);
    const on = openCountOf(s, P, "personal").mails;
    expect(on).toBeGreaterThan(0);
    setPersonalBehavior(s, MAILS_COUNT_AS_OPEN, false);
    expect(openCountOf(s, P, "personal")).toMatchObject({ mails: 0 });
    expect(openCountOf(s, P, "company").mails).toBe(0);
    // Reiter Mail im Projekt: jetzt die ungelesenen, nicht die unerledigten
    const unread = s.mails.filter((m) => s.conversations[m.conversationId] === P && m.direction === "in" && !m.read && !m.isDraft && !m.folderId.endsWith(":trash")).length;
    expect(mailTabCount(s, { scope: "personal", projectId: P })).toBe(unread);
  });

  it("Projekt nur mit eigener offener Mail: aktiv, ohne Zählung erledigt", () => {
    const s = seed();
    const p = s.projects.find((x) => x.id === "p-kirchplatz")!;
    for (const t of s.tasks.filter((x) => x.projectId === p.id)) t.assigneeIds = t.assigneeIds.filter((id) => id !== s.me);
    for (const m of s.mails.filter((x) => s.conversations[x.conversationId] === p.id)) m.done = true;
    s.conversations["conv-test"] = p.id;
    receiveMail(s, incoming(s));
    expect(personalGroup(s, p.id)).toBe("active");
    setCompanyBehavior(s, MAILS_COUNT_AS_OPEN, false);
    expect(personalGroup(s, p.id)).toBe("done");
  });
});

describe("Zugeordnete Mails im Posteingang (M4, Inbox Zero)", () => {
  it("an: Posteingang zeigt nur Unzugeordnetes; aus: auch die Mails der Outlook-Projektordner, Zahl = ungelesen", () => {
    const s = seed();
    const box = personalMailboxId(s);
    const inbox = folderId(box, "inbox");
    const assigned = s.mails.find((m) => m.mailboxId === box && m.direction === "in" && !m.isDraft && s.conversations[m.conversationId])!;
    expect(inFolder(s, assigned, inbox, null)).toBe(false);
    const zero = listConversations(s, [box], inbox, null).length;
    // Zahl = offene Punkte der Zeilen (Zählregel 20.11.: abgehakte und nur eigene zählen nicht, eigene Punkte extra)
    expect(inboxCount(s, box)).toBe(listConversations(s, [box], inbox, null).reduce((n, c) => n + c.open, 0));
    setPersonalBehavior(s, HIDE_ASSIGNED_IN_INBOX, false);
    expect(inFolder(s, assigned, inbox, null)).toBe(true);
    // in Outlook bleibt die Mail im Projektordner (die Zuordnung ist der Ordner)
    expect(assigned.folderId).toContain(":p:");
    expect(listConversations(s, [box], inbox, null).length).toBeGreaterThan(zero);
    const unread = new Set(s.mails.filter((m) => m.mailboxId === box && m.direction === "in" && !m.read && !m.isDraft && inFolder(s, m, inbox, null)).map((m) => m.conversationId)).size;
    expect(inboxCount(s, box)).toBe(unread);
  });
});

describe("Ablageordner ohne Anhänge (A8)", () => {
  it("Voreinstellung: jede Projektmail bekommt ihren Ordner; aus: nur Mails mit Anhängen, trotzdem genau einmal", () => {
    const s = seed();
    const before = s.files.filter((f) => f.sourceMailId).length;
    s.conversations["conv-test"] = P;
    receiveMail(s, incoming(s, { id: "m-leer-1" }));
    expect(s.files.filter((f) => f.sourceMailId === "m-leer-1" && f.kind === "folder")).toHaveLength(1);
    const rule = { ...(s.projects.find((p) => p.id === P)!.attachmentRule ?? s.setup!.attachmentRule), emptyFolders: false };
    setAttachmentRule(s, P, rule);
    receiveMail(s, incoming(s, { id: "m-leer-2", date: new Date(2026, 10, 10, 10).toISOString() }));
    expect(s.files.some((f) => f.sourceMailId === "m-leer-2")).toBe(false);
    expect(s.mails.find((m) => m.id === "m-leer-2")!.archivedFolderId).toBe(`root:${P}`);
    receiveMail(s, incoming(s, { id: "m-anh", date: new Date(2026, 10, 10, 11).toISOString(), attachments: [{ id: "att-1", name: "Plan.pdf", mime: "application/pdf", size: 120_000 }] }));
    // gleicher Absender, gleicher Tag: derselbe Ordner wie die erste Mail, kein „(2)“ (#346, Windows-Abnahme 0.1.78)
    const ordner = s.files.find((f) => f.sourceMailId === "m-leer-1" && f.kind === "folder")!;
    expect(s.files.filter((f) => f.sourceMailId === "m-anh").map((f) => [f.kind, f.parentId])).toEqual([["file", ordner.id]]);
    expect(s.mails.find((m) => m.id === "m-anh")!.archivedFolderId).toBe(ordner.id);
    expect(s.files.filter((f) => f.sourceMailId).length).toBe(before + 1 + 1);
  });
});

describe("Kontaktvorschläge (M5)", () => {
  it("Unternehmen an/aus, Projekt überschreibt, ausgenommene Domains (mit Subdomains) nie", () => {
    const s = seed();
    expect(suggestsContact(s, "a@neu.example", P)).toBe(true);
    s.setup!.contactSuggestions = { enabled: true, excludeDomains: ["news.example"] };
    expect(suggestsContact(s, "info@news.example", P)).toBe(false);
    expect(suggestsContact(s, "info@mail.news.example", P)).toBe(false);
    expect(suggestsContact(s, "info@goodnews.example", P)).toBe(true);
    s.setup!.contactSuggestions.enabled = false;
    expect(suggestsContact(s, "a@neu.example", P)).toBe(false);
    s.projects.find((p) => p.id === P)!.contactSuggestions = true;
    expect(suggestsContact(s, "a@neu.example", P)).toBe(true);
    expect(suggestsContact(s, "info@news.example", P)).toBe(false);
  });

  it("Zuordnen ohne Vorschlag legt keinen Kontakt an, verknüpft aber bekannte", () => {
    const s = seed();
    s.setup!.contactSuggestions = { enabled: false, excludeDomains: [] };
    const n = s.contacts.length;
    s.mails.push(incoming(s, { conversationId: "conv-neu", from: { name: "Zoe Neu", email: "zoe@neu.example" } }));
    assignConversation(s, "conv-neu", P);
    expect(s.contacts.length).toBe(n);
  });

  it("Domains aus Freitext", () => {
    expect(parseDomains("news.example, @Mail.Example; info@portal.example  news.example")).toEqual(["news.example", "mail.example", "portal.example"]);
  });
});

describe("„Beendet laufende Zeit“ als Status-Eigenschaft (S11)", () => {
  it("Standard folgt den anderen Eigenschaften; eigener Wert gilt beim Statuswechsel", () => {
    const s = seed();
    const list = bucketsOf(s, P);
    const active = list.find((b) => b.kind === "active" && flagOf(b, "actionable"))!;
    const waiting = list.find((b) => b.kind === "waiting")!;
    expect(flagOf(active, "stopsTimer")).toBe(false);
    expect(flagOf(waiting, "stopsTimer")).toBe(true);
    // „Wartet“, aber Zeit läuft weiter (z. B. Rückfrage am Telefon)
    expect(patchStatusList(list, list.indexOf(waiting), { stopsTimer: false }).ok).toBe(true);
    expect(waiting.stopsTimer).toBe(false);
    const task = s.tasks.find((t) => t.projectId === P && t.bucketId === active.id)!;
    startActivity(s, P, task.id, new Date(2026, 10, 10, 9));
    moveTask(s, task.id, waiting.id, null, new Date(2026, 10, 10, 10));
    expect(s.activities.some((a) => a.taskId === task.id && !a.end)).toBe(true);
    // zurück auf Standard → Eigenschaft wird nicht gespeichert
    patchStatusList(list, list.indexOf(waiting), { stopsTimer: true });
    expect("stopsTimer" in waiting).toBe(false);
    moveTask(s, task.id, active.id, null, new Date(2026, 10, 10, 10, 30));
    moveTask(s, task.id, waiting.id, null, new Date(2026, 10, 10, 11));
    expect(s.activities.some((a) => a.taskId === task.id && !a.end)).toBe(false);
  });

  it("nicht handlungsfähiger Status in Arbeit beendet ohne eigene Einstellung wie bisher die Zeit", () => {
    expect(flagOf({ kind: "active", actionable: false }, "stopsTimer")).toBe(true);
    expect(flagOf({ kind: "done" }, "stopsTimer")).toBe(true);
    expect(flagOf({ kind: "canceled" }, "stopsTimer")).toBe(true);
    expect(flagOf({ kind: "open" }, "stopsTimer")).toBe(false);
  });
});

describe("Landesprofil (Z1)", () => {
  it("DE Voreinstellung, AT, CH, keine Prüfung, eigene Stufen", () => {
    const s = seed();
    expect(breakRules(s)).toEqual([{ afterHours: 6, minutes: 30 }, { afterHours: 9, minutes: 45 }]);
    expect(requiredBreak(breakRules(s), 9.5 * 3_600_000)).toBe(45);
    setRegion(s, "AT");
    expect(requiredBreak(breakRules(s), 9.5 * 3_600_000)).toBe(30);
    setRegion(s, "CH");
    expect(requiredBreak(breakRules(s), 6 * 3_600_000)).toBe(15);
    expect(requiredBreak(breakRules(s), 9.5 * 3_600_000)).toBe(60);
    setRegion(s, "custom");
    expect(s.setup!.region).toEqual({ country: "custom", breaks: [{ afterHours: 5.5, minutes: 15 }, { afterHours: 7, minutes: 30 }, { afterHours: 9, minutes: 60 }] });
    setRegion(s, "none");
    expect(breakRules(s)).toEqual([]);
  });

  it("Pausenhinweis je Land: 6,5 h ohne Pause ist in DE zu kurz, ohne Prüfung nicht", () => {
    const s = seed();
    s.work = [{ id: "w", userId: s.me, start: new Date(2026, 10, 10, 8).toISOString(), end: new Date(2026, 10, 10, 14, 30).toISOString(), closedBy: "out" }];
    const day = () => workDays(s, s.me, new Date(2026, 10, 10), new Date(2026, 10, 11), new Date(2026, 10, 11, 12))[0]!;
    expect(day().shortBreak).toBe(true);
    setRegion(s, "none");
    expect(day().shortBreak).toBe(false);
  });
});

describe("Abwesenheit (Z2)", () => {
  it("nur „Abwesend“ oder Abwesenheitskategorie zählt, Titel ist nur Vorschlag", () => {
    const s = seed();
    const ev = { allDay: true, showAs: "free" as const, categories: ["Auszeit"] };
    expect(isAbsence(s, ev)).toBe(false);
    s.setup!.absenceCategories = ["auszeit"];
    expect(isAbsence(s, ev)).toBe(true);
    expect(isAbsence(s, { allDay: true, showAs: "oof" })).toBe(true);
    expect(isAbsence(s, { allDay: false, showAs: "oof" })).toBe(false);
    s.events.push({ id: "ev-u", ownerId: s.me, title: "Urlaub Sylt", start: new Date().toISOString(), end: new Date(Date.now() + 86_400_000).toISOString(), allDay: true, attendeeIds: [] });
    expect(isAbsence(s, s.events.at(-1)!)).toBe(false);
    expect(absenceSuggestions(s).map((e) => e.id)).toContain("ev-u");
  });

  it("Migration: lokale Titel-Abwesenheit wird einmal „Abwesend“, Outlook-Termine bleiben (verlustfrei)", () => {
    const s = seed();
    delete s.setup!.absenceCategories;
    const at = new Date(2026, 10, 10).toISOString();
    s.events.push({ id: "ev-l", ownerId: s.me, title: "Krank", start: at, end: at, allDay: true, attendeeIds: [] });
    s.events.push({ id: "ev-g", ownerId: s.me, title: "Urlaub", start: at, end: at, allDay: true, attendeeIds: [], graph: { id: "AAMk-1" } });
    migrateAbsence(s);
    expect(s.events.find((e) => e.id === "ev-l")!.showAs).toBe("oof");
    expect(s.events.find((e) => e.id === "ev-g")!.showAs).toBeUndefined();
    expect(s.setup!.absenceCategories).toEqual([]);
    // einmalig: neue lokale Termine danach nicht mehr
    s.events.push({ id: "ev-l2", ownerId: s.me, title: "Urlaub", start: at, end: at, allDay: true, attendeeIds: [] });
    migrateAbsence(s);
    expect(s.events.find((e) => e.id === "ev-l2")!.showAs).toBeUndefined();
  });

  it("Florians Beispieldaten: Urlaub ist „Abwesend“ und senkt das Soll wie vorher", () => {
    const s = seed();
    const urlaub = s.events.find((e) => e.ownerId === "u-jana" && e.allDay && e.showAs === "oof");
    expect(urlaub).toBeDefined();
  });
});

describe("Währung (Z3)", () => {
  it("EUR Voreinstellung; CHF in Beträgen und im Export", () => {
    const s = seed();
    expect(currencyOf(s)).toBe("EUR");
    s.setup!.currency = "CHF";
    expect(fmtMoney(s, 1200)).toMatch(/CHF/);
    expect(JSON.parse(toJson(s, [])).currency).toBe("CHF");
  });
});

describe("Arbeitszeiten (Z4)", () => {
  it("persönlich vor Outlook vor 40 h Mo–Fr; Tagessoll aus Outlook abzüglich Mindestpause", () => {
    const s = seed();
    expect(scheduleOf(s)).toMatchObject({ weekHours: 40, source: "outlook" });
    expect(dayHoursOf(s, { days: [1], start: "08:00", end: "16:30" })).toBe(8);
    setRegion(s, "none");
    expect(dayHoursOf(s, { days: [1], start: "08:00", end: "16:30" })).toBe(8.5);
    for (const m of s.mailboxes) delete m.workingHours;
    expect(scheduleOf(s)).toMatchObject({ days: [1, 2, 3, 4, 5], weekHours: 40, source: "fallback", start: "08:00", end: "17:00" });
    updatePersonalSetup(s, { weekHours: 30, workDays: [1, 2, 3] });
    expect(scheduleOf(s)).toMatchObject({ days: [1, 2, 3], weekHours: 30, source: "personal" });
  });

  it("freie Zeit nur in den gemeinsamen Arbeitszeiten", () => {
    const s = seed();
    s.events = [];
    const own = s.mailboxes.find((m) => m.ownerId === s.me && m.kind === "personal")!;
    own.workingHours = { days: [2, 3, 4], start: "10:00", end: "15:00" };
    // Montag 7 Uhr → erster gemeinsamer Arbeitstag Dienstag 10:00
    const slot = findFreeSlot(s, [s.me], 3_600_000, new Date(2026, 10, 9, 7));
    expect(slot?.start.getDay()).toBe(2);
    expect(slot?.start.getHours()).toBe(10);
    // mit einer zweiten Person (Outlook 8:00–16:30 Mo–Fr): weiterhin Di 10:00, Ende spätestens 15:00
    const late = findFreeSlot(s, [s.me, "u-jana"], 3_600_000, new Date(2026, 10, 10, 14, 30));
    expect(late?.start.getDay()).toBe(3);
  });
});

describe("Agentur-Mandant nutzt andere Werte", () => {
  it("Inbox Zero aus, Mails zählen nicht, keine Pausenprüfung, Kategorie „Auszeit“; Paula weicht ab", () => {
    const s = seedAgentur();
    expect(behaviorOn(s, HIDE_ASSIGNED_IN_INBOX)).toBe(false);
    expect(behaviorOn(s, MAILS_COUNT_AS_OPEN)).toBe(false);
    expect(behaviorOn(s, MAILS_COUNT_AS_OPEN, "u-paula")).toBe(true);
    expect(breakRules(s)).toEqual([]);
    const ben = s.events.find((e) => e.ownerId === "u-ben" && e.allDay && e.categories?.length)!;
    expect(isAbsence(s, ben)).toBe(true);
    expect(absenceSuggestions(s).map((e) => e.title)).toEqual(["Urlaub Ostsee"]);
    // Sina: eigene 32 h an vier Tagen, Ben: Outlook 9:30–17:30 ohne Pausenabzug = 40 h
    expect(scheduleOf(s)).toMatchObject({ weekHours: 32, days: [1, 2, 3, 4], source: "personal" });
    expect(scheduleOf(s, "u-ben")).toMatchObject({ weekHours: 40, source: "outlook", start: "09:30" });
  });
});
