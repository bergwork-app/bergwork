// Außenwirkung Stufe 2 (domain/aussen.ts): Planner-Zuweisung und Antwort als Gast. `mock.post()` zählt, was Planner
// bzw. Exchange an andere schicken würde (Nachbildung nach der Microsoft-Doku, nicht gegen echtes Microsoft 365).

import { afterEach, describe, expect, it } from "vitest";
import { harness } from "./testing";
import { aussenFreigeben, vergissAussenFreigaben } from "../domain/aussen";
import { toggleAssignee } from "../domain/tasks";

afterEach(() => vergissAussenFreigaben());
type Asked = { an: { email: string; art: string }[] }[];

async function plannerTask(h: Awaited<ReturnType<typeof harness>>) {
  const s = h.store.getState();
  const task = s.tasks.find((t) => t.graph?.id && !t.graph.extra?.todoListId && !t.deleted && !t.completedAt)!;
  const colleague = s.people.find((p) => p.id !== s.me && p.graph?.id && p.email && !task.assigneeIds.includes(p.id))!;
  expect(task && colleague).toBeTruthy();
  h.mock.clearRequests();
  h.mock.clearPost();
  return { task, colleague };
}

describe("Planner-Zuweisung: Planner mailt neu Zuständigen", () => {
  it("ohne ausdrückliches Zuweisen (z. B. Automation): Rückfrage; „Nicht senden“ = Aufgabe ohne diese Person, keine Mail", async () => {
    const asked: Asked = [];
    const h = await harness({ asked });
    const { task, colleague } = await plannerTask(h);
    await h.change((d) => void toggleAssignee(d, task.id, colleague.id));
    expect(asked).toHaveLength(1);
    expect(asked[0]!.an).toEqual([expect.objectContaining({ email: colleague.email, art: "assign" })]);
    await h.sync.flush();
    expect(h.store.getState().tasks.find((t) => t.id === task.id)!.assigneeIds).not.toContain(colleague.id);
    expect(h.mock.post().filter((p) => p.art === "assign")).toEqual([]);
  });

  it("Frage geschlossen (#440): Zuweisung zurückgenommen, die übrige Änderung geht, keine Mail", async () => {
    const h = await harness({ decideAussen: async () => "later" });
    const { task, colleague } = await plannerTask(h);
    await h.change((d) => {
      toggleAssignee(d, task.id, colleague.id);
      d.tasks.find((t) => t.id === task.id)!.title = "Neuer Titel";
    });
    await h.sync.flush();
    const lokal = h.store.getState().tasks.find((t) => t.id === task.id)!;
    expect([lokal.assigneeIds.includes(colleague.id), lokal.title, h.sync.queue.size]).toEqual([false, "Neuer Titel", 0]);
    expect(h.mock.requests.some((r) => r.method === "PATCH" && r.path.includes(task.graph!.id) && JSON.stringify(r.body).includes("Neuer Titel"))).toBe(true);
    expect(h.mock.post().filter((p) => p.art === "assign")).toEqual([]);
  });

  it("Personenwähler (ausdrücklich, Mail angekündigt): ohne Rückfrage, genau eine Planner-Mail", async () => {
    const asked: Asked = [];
    const h = await harness({ asked });
    const { task, colleague } = await plannerTask(h);
    await h.change((d) => {
      aussenFreigeben(task.id);
      toggleAssignee(d, task.id, colleague.id);
    });
    expect(asked).toEqual([]);
    expect(h.mock.post().filter((p) => p.art === "assign")).toEqual([expect.objectContaining({ an: colleague.email.toLowerCase() })]);
  });
});

/** Einladung eines anderen (wie Outlook bei Eingang: vorläufig im Kalender, noch nicht beantwortet) */
async function invite(h: Awaited<ReturnType<typeof harness>>, id: string) {
  const mb = h.mock.mailbox(h.sync.status().account!.email);
  const start = new Date(Date.now() + 2 * 86_400_000);
  start.setUTCHours(9, 0, 0, 0);
  const g = (d: Date) => ({ dateTime: d.toISOString().replace("Z", ""), timeZone: "UTC" });
  mb.events.set(id, { id, subject: "Abstimmung", start: g(start), end: g(new Date(start.getTime() + 3_600_000)), isAllDay: false, attendees: [], location: { displayName: "" }, type: "singleInstance", changeKey: "Dw1", webLink: "https://outlook.office365.com/calendar/item/x", responseStatus: { response: "notResponded" }, isOrganizer: false, isCancelled: false, responseRequested: true, organizer: { emailAddress: { address: "kunde@extern.example", name: "Kunde" } }, _cancelled: [] });
  await h.pull();
  const local = h.store.getState().events.find((e) => e.graph?.id === id)!;
  expect(local.organizer?.email).toBe("kunde@extern.example");
  h.mock.clearRequests();
  h.mock.clearPost();
  return local;
}

describe("Antwort als Gast: Organisator bekommt nur nach „Senden“ eine Mail", () => {
  it("Zusagen → Rückfrage; „Nicht senden“ = zugesagt mit sendResponse false, keine Antwort-Mail", async () => {
    const asked: Asked = [];
    const h = await harness({ asked });
    const ev = await invite(h, "AAMkAD-evt-inv1");
    await h.change((d) => void (d.events.find((e) => e.id === ev.id)!.response = "accepted"));
    await h.sync.flush();
    expect(asked).toHaveLength(1);
    expect(asked[0]!.an).toEqual([expect.objectContaining({ art: "response", email: "kunde@extern.example" })]);
    const accept = h.mock.requests.filter((r) => /\/accept$/.test(r.path));
    expect(accept).toHaveLength(1);
    expect(accept[0]!.body).toEqual({ sendResponse: false });
    expect(h.mock.post().filter((p) => p.art === "response")).toEqual([]);
  });

  it("„Senden“: genau eine Antwort-Mail an den Organisator", async () => {
    const h = await harness({ aussen: "send" });
    const ev = await invite(h, "AAMkAD-evt-inv2");
    await h.change((d) => void (d.events.find((e) => e.id === ev.id)!.response = "declined"));
    await h.sync.flush();
    expect(h.mock.post().filter((p) => p.art === "response")).toEqual([expect.objectContaining({ an: "kunde@extern.example" })]);
  });
});
