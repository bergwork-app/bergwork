// Vertragstest „Aufgabe aus Mail im Team“ (Rückmeldung 23.11.2026: auf einem Konto lassen sich keine Aufgaben aus Mails
// erstellen, auf dem anderen schon). Zwei Personen am selben Mock: Florian (Konto Tobias), Martin (Konto Alex). Ist Planner für
// Martin nicht lesbar, fehlen ihm die Buckets der Projekte – dann entsteht keine Aufgabe, aber er sieht Grund und
// nächsten Schritt. Ist er im Team, ordnet er eine Mail zu und weist die Aufgabe Florian zu: sie steht bei Florian
// unter „Meine“, die Mail bei beiden im Projekt – auch aus einer geteilten Projektmail ohne eigenes Original.

import { afterAll, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { assignConversation } from "../domain/mail";
import { contextMailboxes, listConversations } from "../domain/mail-actions";
import { taskFromMail } from "../domain/dnd";
import { aussenFreigeben } from "../domain/aussen";
import { taskBlocker } from "../domain/tasks-access";
import { scopeTasks } from "../features/tasks/model";
import { blockedToast } from "../features/tasks/gap";
import { getHinweise } from "../platform/hinweise";
import type { ID, State } from "../domain/types";
import { dumpRequests, harness } from "./testing";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const FLORIAN = mail("u-tobias");
const MARTIN = mail("u-alex");
const P = "p-uferbogen";

type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};
afterAll(() => dumpRequests());

const personByMail = (s: State, email: string): ID => s.people.find((p) => p.email.toLowerCase() === email.toLowerCase())!.id;
const inProject = (s: State, messageId: string) =>
  listConversations(s, contextMailboxes(s, { scope: "personal", projectId: P }), "project:all", P).some((c) => c.mails.some((m) => m.internetMessageId === messageId));

async function team() {
  // ohne Rückfrage-Antwort („Nicht senden“): die Zuweisung muss allein durch die Wahl im Aufgaben-Popup freigegeben sein
  const florian = await harness({ user: FLORIAN });
  const martin = await harness({ mock: florian.mock, user: MARTIN });
  // Projektteam per Entra-ID (Beispieldaten nennen „u-…“): beide sehen geteilte Projektmails
  for (const h of [florian, martin]) {
    await h.change((d) => void d.projects.find((p) => p.id === P)!.memberIds.push(d.me));
    await flushAll(h);
  }
  return { florian, martin };
}


/**
 * Wie das Aufgaben-Popup der Mail (features/mail/actions.tsx `createTask`): die Wahl der zuständigen Person ist die
 * ausdrückliche Nutzeraktion und gibt die Planner-Mail an sie frei (domain/aussen.ts)
 */
function createTaskFor(d: State, mailId: ID, projectId: ID, assignee: ID): ID | null {
  const id = taskFromMail(d, mailId, projectId, undefined, [assignee]);
  if (id && assignee !== d.me) aussenFreigeben(id);
  return id;
}

describe("Aufgabe aus Mail mit zwei Personen", () => {
  it("Martin ordnet seine Mail zu und weist die Aufgabe Florian zu: bei Florian unter Meine, Mail bei beiden im Projekt", async () => {
    const { florian, martin } = await team();
    const incoming = florian.mock.receive(MARTIN, { subject: "Grenzstein am Uferbogen fehlt", from: "erika.sommer@example.org", body: "Der Grenzstein im Süden fehlt." });
    await martin.pull();
    const m = martin.store.getState().mails.find((x) => x.graph?.id === incoming.id)!;
    await martin.change((d) => assignConversation(d, m.conversationId, P));
    expect(taskBlocker(martin.store.getState(), P)).toBeNull();
    let id: ID | null = null;
    await martin.change((d) => void (id = createTaskFor(d, m.id, P, personByMail(d, FLORIAN))));
    expect(id).toBeTruthy();
    await flushAll(martin);
    const created = martin.store.getState().tasks.find((t) => t.id === id)!;
    expect(created.graph?.id, "in Planner angelegt").toBeTruthy();
    // nicht unter Martin' „Meine“, aber unter „Alle“
    expect(scopeTasks(martin.store.getState(), "personal", null).map((t) => t.id)).not.toContain(id);
    expect(scopeTasks(martin.store.getState(), "company", null).map((t) => t.id)).toContain(id);

    await florian.pull();
    const sf = florian.store.getState();
    const atFlorian = sf.tasks.find((t) => t.graph?.id === created.graph!.id)!;
    expect(atFlorian.title).toBe("Grenzstein am Uferbogen fehlt");
    expect(atFlorian.assigneeIds).toEqual([sf.me]);
    expect(scopeTasks(sf, "personal", null).map((t) => t.id)).toContain(atFlorian.id);
    // Mail bei beiden im Projekt (Florian: geteilte Kopie)
    expect(inProject(martin.store.getState(), m.internetMessageId!)).toBe(true);
    expect(inProject(sf, m.internetMessageId!)).toBe(true);
    expect(florian.mock.violations ?? []).toEqual([]);
  });

  it("geteilte Projektmail ohne eigenes Original: Martin erstellt daraus eine Aufgabe für Florian", async () => {
    const { florian, martin } = await team();
    const incoming = florian.mock.receive(FLORIAN, { subject: "Rückfrage Abmarkung", from: "bauamt@example.org", body: "Bitte Termin nennen." });
    await florian.pull();
    const original = florian.store.getState().mails.find((x) => x.graph?.id === incoming.id)!;
    await florian.change((d) => assignConversation(d, original.conversationId, P));
    await flushAll(florian);
    await martin.pull();
    const copy = martin.store.getState().mails.find((x) => x.shared && x.internetMessageId === original.internetMessageId)!;
    expect(copy, "geteilte Kopie bei Martin").toBeTruthy();
    let id: ID | null = null;
    await martin.change((d) => void (id = createTaskFor(d, copy.id, P, personByMail(d, FLORIAN))));
    expect(id).toBeTruthy();
    await flushAll(martin);
    await florian.pull();
    const sf = florian.store.getState();
    const t = sf.tasks.find((x) => x.title === "Rückfrage Abmarkung")!;
    expect(t.assigneeIds).toEqual([sf.me]);
    expect(scopeTasks(sf, "personal", null).map((x) => x.id)).toContain(t.id);
  });

  it("Martin nicht im Firmenteam: keine Aufgabe, keine fremden Buckets – Hinweis mit Grund und Weg statt still nichts", async () => {
    const { florian, martin } = await team();
    const tenant = florian.mock.tenant;
    const uid = [...tenant.users.values()].find((u) => String(u.mail).toLowerCase() === MARTIN.toLowerCase())!.id;
    tenant.team!.members = tenant.team!.members.filter((x) => x.userId !== uid);
    // frischer Stand ohne gelesene Buckets (wie ein Kollege, der erst beigetreten ist)
    const fresh = await harness({ mock: florian.mock, user: MARTIN });
    void martin;
    const incoming = florian.mock.receive(MARTIN, { subject: "Bitte Lageplan prüfen", from: "architekt@example.org" });
    await fresh.pull();
    const m = fresh.store.getState().mails.find((x) => x.graph?.id === incoming.id)!;
    const s = fresh.store.getState();
    expect(s.buckets.some((b) => b.projectId === P)).toBe(false);
    const block = taskBlocker(s, P)!;
    // Team aus der Einrichtung bekannt → „nicht im Firmenteam“; erstes Gerät ohne Teamkenntnis → „kein Firmenteam“
    expect(block.kind).toBe("gap");
    const gapKind = block.kind === "gap" ? block.gap.kind : null;
    expect(["notMember", "noTeam"]).toContain(gapKind);
    const writes = () => fresh.mock.allRequests().concat(fresh.mock.requests).filter((r) => r.method === "POST" && /\/planner\/(buckets|tasks)/.test(r.path)).length;
    const before = writes();
    let id: ID | null = "x";
    await fresh.change((d) => void (id = taskFromMail(d, m.id, P)));
    expect(id).toBeNull();
    await flushAll(fresh);
    expect(writes(), "nichts in Florians Plan geschrieben").toBe(before);
    expect(fresh.store.getState().buckets.some((b) => b.projectId === P)).toBe(false);
    // gemeinsamer Hinweis (platform/hinweise.ts): Toast zeigt die App-Hülle, Ausweg „In Teams öffnen“ am Hinweis
    blockedToast(s, P, block);
    const hw = getHinweise().find((h) => h.key === "aufgabe:nicht-erstellt")!;
    expect(hw.was).toMatch(/^Keine Aufgabe in .+: /);
    expect(hw.was).toMatch(gapKind === "notMember" ? /nicht im Firmenteam .+, den Teambesitzer fragen/ : /Kein Firmenteam/);
    expect(hw).toMatchObject({ wer: "teambesitzer", aktionen: [{ id: "teams" }, { id: "firmenteam" }] });
  });
});
