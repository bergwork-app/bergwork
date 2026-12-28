// Aufgabe anlegen in einem Schritt (Rückmeldung 24.11.2026: beim Anlegen einer Aufgabe aus einer Mail auch Zuständige
// und Bucket wählen).
import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { instantiate } from "./templates";
import { bucketsOf } from "./selectors";
import { companyWorkflow } from "./status";
import { assignablePeople, bucketChoices, outsideTeam, resolveBucket, shownBucket, taskTarget, toggleAssignee } from "./task-pick";
import { taskFromConversation } from "./dnd";
import { createTaskFromChat } from "./chat-tools";
import { projectChannel, sendChat } from "./chat";
import { emptyState } from "../graph/map";
import { defaultSetup } from "./workspace";
import type { Person, State } from "./types";

const NONE = { outlook: "none", sharedMailbox: false, channel: false, notes: "none" } as const;
const EMPTY_TPL = { name: "Leer", description: "", icon: "file", version: 1, createdAt: "", createdBy: "", active: true, folders: [], tasks: [], variables: [], roles: [], mailDrafts: [] };

function emptyProject(s: State) {
  s.templates.push({ ...EMPTY_TPL, id: "tpl-0", buckets: [] });
  return instantiate(s, { templateId: "tpl-0", name: "Leer", number: "", ownerId: s.me, links: NONE });
}

const mailIn = (s: State) => s.mails.find((m) => m.direction === "in" && !m.isDraft)!;

describe("Bucket", () => {
  it("vorbelegt mit dem Startstatus des Projekts", () => {
    const s = seed();
    const c = bucketChoices(s, "p-sonnenhain");
    const start = bucketsOf(s, "p-sonnenhain").find((b) => b.isDefault)!;
    expect(c.preview).toBe(false);
    expect(shownBucket(c, null)?.bucketId).toBe(start.id);
  });

  it("Projekt ohne Buckets: die Spalten des künftigen Ablaufs, Startstatus vorgewählt, nichts angelegt", () => {
    const s = seed();
    const id = emptyProject(s);
    const before = s.buckets.length;
    const c = bucketChoices(s, id);
    expect(c.preview).toBe(true);
    expect(c.list.map((b) => b.name)).toEqual(companyWorkflow(s).map((b) => b.name));
    expect(c.list[c.start]!.name).toBe(companyWorkflow(s).find((b) => b.isDefault)!.name);
    expect(s.buckets.length).toBe(before);
  });

  it("wechselt mit dem Projekt: gleichnamiger Bucket bleibt gewählt, sonst Startstatus", () => {
    const s = seed();
    const a = bucketChoices(s, "p-sonnenhain");
    const other = a.list.find((b, i) => i !== a.start)!;
    const id = emptyProject(s);
    const b = bucketChoices(s, id);
    const same = b.list.find((x) => x.key === other.key);
    expect(shownBucket(b, other.key)?.key).toBe(same ? other.key : b.list[b.start]!.key);
    expect(shownBucket(b, "gibt-es-nicht")?.key).toBe(b.list[b.start]!.key);
  });

  it("Spalte des Ablaufs: legt die Buckets einmal mit festen IDs an, Aufgabe liegt darin – nie doppelt", () => {
    const s = seed();
    const id = emptyProject(s);
    const c = bucketChoices(s, id);
    const pick = c.list.find((_, i) => i !== c.start)!;
    const m = mailIn(s);
    const t1 = taskFromConversation(s, m.conversationId, taskTarget(s, id, pick.key, [s.me]))!;
    const buckets = bucketsOf(s, id);
    expect(buckets.map((b) => b.name)).toEqual(c.list.map((b) => b.name));
    expect(s.tasks.find((t) => t.id === t1)!.bucketId).toBe(buckets.find((b) => b.name === pick.name)!.id);
    // zweite Aufgabe mit derselben (noch alten) Wahl: liest neu und nimmt den vorhandenen Bucket
    taskFromConversation(s, m.conversationId, taskTarget(s, id, pick.key, [s.me]));
    expect(bucketsOf(s, id).length).toBe(buckets.length);
  });

  it("vor dem Anlegen lesen: kam der Ablauf inzwischen (Kollege), gilt der gleichnamige Bucket, nicht die Stelle", () => {
    const s = seed();
    const id = emptyProject(s);
    const c = bucketChoices(s, id);
    const pick = c.list[c.list.length - 1]!;
    // Kollege hat den Ablauf in anderer Reihenfolge angelegt
    c.list.slice().reverse().forEach((b, order) => s.buckets.push({ id: `b-k${order}`, projectId: id, order, name: b.name, kind: b.kind }));
    const r = resolveBucket(s, id, pick.key);
    expect(r).toEqual({ bucketId: s.buckets.find((b) => b.projectId === id && b.name === pick.name)!.id });
  });

  it("Startstatus: kein Bucket im Ziel (addTask nimmt den Startstatus des jetzigen Stands)", () => {
    const s = seed();
    const c = bucketChoices(s, "p-sonnenhain");
    expect(resolveBucket(s, "p-sonnenhain", null)).toEqual({});
    expect(resolveBucket(s, "p-sonnenhain", c.list[c.start]!.key)).toEqual({});
  });

  it("Planner-Plan noch nicht gelesen: keine Wahl (der Grund kommt beim Anlegen)", () => {
    const s = seed();
    const id = emptyProject(s);
    s.projects.find((p) => p.id === id)!.graph = { id: "x", extra: { planId: "plan-1" } } as never;
    expect(bucketChoices(s, id)).toMatchObject({ blocked: true, list: [] });
  });
});

describe("Zuständige", () => {
  it("Vorgabe ich ist weich: die erste Wahl ersetzt sie, danach mehrere wie in Planner", () => {
    expect(toggleAssignee(["me"], false, "mo")).toEqual(["mo"]);
    expect(toggleAssignee(["mo"], true, "me")).toEqual(["mo", "me"]);
    expect(toggleAssignee(["mo", "me"], true, "mo")).toEqual(["me"]);
    expect(toggleAssignee(["me"], false, "me")).toEqual([]);
  });

  it("Ziel trägt Zuständige; leer = niemand", () => {
    const s = seed();
    const m = mailIn(s);
    const other = s.people.find((p) => p.id !== s.me)!;
    const a = taskFromConversation(s, m.conversationId, taskTarget(s, "p-sonnenhain", null, [other.id, s.me, other.id]))!;
    expect(s.tasks.find((t) => t.id === a)!.assigneeIds).toEqual([other.id, s.me]);
    const b = taskFromConversation(s, m.conversationId, taskTarget(s, "p-sonnenhain", null, []))!;
    expect(s.tasks.find((t) => t.id === b)!.assigneeIds).toEqual([]);
  });

  it("Auswahl: ich zuerst, dann nach Name", () => {
    const s = seed();
    const list = assignablePeople(s);
    expect(list[0]!.id).toBe(s.me);
    const rest = list.slice(1).map((p) => p.name);
    expect(rest).toEqual([...rest].sort((a, b) => a.localeCompare(b, "de")));
  });

  const person = (id: string, aad: string, name: string, roles: Person["msRoles"] = []): Person => ({ id, name, initials: name.slice(0, 2), email: `${name.toLowerCase()}@firma.de`, title: "", graph: { id: aad }, msRoles: roles });
  function office(over: (s: State) => void = () => undefined): State {
    const s = emptyState();
    s.signedIn = true;
    s.me = "p-flo";
    s.people = [person("p-flo", "aad-flo", "Florian", ["team-owner"]), person("p-mo", "aad-mo", "Martin")];
    s.setup = { ...defaultSetup(s), teamId: "team-1" };
    s.graph = { pending: 0, account: { name: "Florian", email: "florian@firma.de", tenantId: "t", userId: "aad-flo" }, joinedTeams: [{ id: "team-1", name: "VBP" }], teamRolesAt: new Date().toISOString() };
    over(s);
    return s;
  }

  it("nicht im Firmenteam nur, wenn die Teammitglieder bekannt sind (nie geraten)", () => {
    expect(outsideTeam(office(), "p-mo")).toBe(true);
    expect(outsideTeam(office(), "p-flo")).toBe(false);
    expect(outsideTeam(office((s) => (s.people[1]!.msRoles = ["team-member"])), "p-mo")).toBe(false);
    expect(outsideTeam(office((s) => delete s.graph!.teamRolesAt), "p-mo")).toBe(false);
    // Demo/ohne Microsoft-Konto: nie
    expect(outsideTeam(seed(), seed().people.find((p) => p.id !== seed().me)!.id)).toBe(false);
  });
});

describe("Chat-Nachricht als Aufgabe", () => {
  it("mit Ziel: Zuständige und Bucket wie gewählt, auch in einem Projekt ohne Buckets", () => {
    const s = seed();
    const ch = projectChannel(s, "p-sonnenhain")!;
    const msg = sendChat(s, ch.id, "Grenzstein prüfen")!;
    const id = emptyProject(s);
    const c = bucketChoices(s, id);
    const pick = c.list.find((_, i) => i !== c.start)!;
    const t = createTaskFromChat(s, msg, taskTarget(s, id, pick.key, []))!;
    const task = s.tasks.find((x) => x.id === t)!;
    expect(task.assigneeIds).toEqual([]);
    expect(bucketsOf(s, id).find((b) => b.id === task.bucketId)!.name).toBe(pick.name);
  });

  it("nur Projekt (Schnittstelle): wie bisher", () => {
    const s = seed();
    const ch = projectChannel(s, "p-sonnenhain")!;
    const msg = sendChat(s, ch.id, "Alt")!;
    const t = createTaskFromChat(s, msg, "p-sonnenhain")!;
    expect(s.tasks.find((x) => x.id === t)!.assigneeIds).toEqual([]);
    expect(createTaskFromChat(s, msg, emptyProject(s))).toBeNull();
  });
});
