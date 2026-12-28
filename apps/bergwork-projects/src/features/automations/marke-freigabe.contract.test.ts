// #276 (Rückmeldung 30.11.2026: es wurden nur die alten Anhänge abgelegt): ein hier nicht ausgeführter Lauf (ohne
// Projekt, abgeschaltet, nicht freigegeben) schrieb bis 0.1.59 „done:skipped:…“ an die Mail. Ordnete man sie später einem
// Projekt zu, galt sie als erledigt – ihre Anhänge legte nie jemand ab.

import { describe, expect, it } from "vitest";
import type { AutomationEntry } from "../../domain/automations";
import { harness, type Harness } from "../../graph/testing";
import { runQueuedMail, type CatchUpDeps } from "./catchup";
import { __resetMarks, isFinished, markProp } from "./marks";

const T0 = "2030-01-01T08:00:00.000Z";
const entry: AutomationEntry = {
  scope: "personal",
  def: { id: "auto-ablage", code: "", manifest: { name: "Ablage-Test", trigger: { event: "mail.assigned" } }, enabled: true, createdBy: "u", createdAt: T0, updatedAt: T0 },
};

function deps(h: Harness, runs: string[], status: () => string): CatchUpDeps {
  return {
    state: () => h.store.getState(),
    update: (fn) => h.store.applyExternal((d) => void fn(d)),
    transport: () => h.sync.transport,
    deviceId: "dev-a",
    now: () => new Date("2030-02-01T09:00:00Z"),
    ensureMail: () => null,
    async run(_e, mailId) {
      runs.push(mailId);
      return { id: `run-${runs.length}`, status: status() };
    },
  };
}

const markOn = (h: Harness, address: string, graphId: string) =>
  (h.mock.mailbox(address).messages.get(graphId)!.singleValueExtendedProperties as { id: string; value: string }[] | undefined)?.find((p) => p.id.toLowerCase() === markProp(entry.def.id).toLowerCase())?.value;

describe("Marke an der Mail: nicht ausgeführt heißt nicht erledigt (#276)", () => {
  it("isFinished: ausgeführt/gescheitert ja; nicht ausgeführt (neu und bis 0.1.59) nein", () => {
    expect(isFinished("done:run-1:2030")).toBe(true);
    expect(isFinished("failed:run-1:2030")).toBe(true);
    expect(isFinished("done:skipped:2030")).toBe(false);
    expect(isFinished("skipped:skipped:2030")).toBe(false);
    expect(isFinished("claim:dev:2030")).toBe(false);
    expect(isFinished(undefined)).toBe(false);
  });

  it("Mail mit „done:skipped“ aus 0.1.59 wird zugeordnet → Lauf findet statt", async () => {
    __resetMarks();
    const h = await harness({ validate: undefined });
    const s = h.store.getState();
    const box = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
    const g = h.mock.receive(box.address, { subject: "Neue Pläne", from: "kunde@extern.example" });
    g.singleValueExtendedProperties = [{ id: markProp(entry.def.id), value: "done:skipped:2030-01-01T08%3A00%3A00.000Z" }];
    await h.pull();
    const local = h.store.getState().mails.find((m) => m.graph?.id === g.id)!.id;
    const runs: string[] = [];
    expect(await runQueuedMail(deps(h, runs, () => "ok"), entry, local)).toBe("ran");
    expect(runs).toEqual([local]);
    expect(markOn(h, box.address, g.id as string)).toMatch(/^done:run-1:/);
  });

  it("hier nicht ausgeführt → Marke gibt die Mail frei; der nächste Lauf (Zuordnung) läuft, danach genau einmal", async () => {
    __resetMarks();
    const h = await harness({ validate: undefined });
    const s = h.store.getState();
    const box = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
    const g = h.mock.receive(box.address, { subject: "Neue Pläne 2", from: "kunde@extern.example" });
    await h.pull();
    const local = h.store.getState().mails.find((m) => m.graph?.id === g.id)!.id;
    const runs: string[] = [];
    let status = "skipped";
    const d = deps(h, runs, () => status);
    expect(await runQueuedMail(d, entry, local)).toBe("ran");
    expect(markOn(h, box.address, g.id as string)).toMatch(/^skipped:/);
    status = "ok";
    expect(await runQueuedMail(d, entry, local)).toBe("ran");
    expect(await runQueuedMail(d, entry, local)).toBe("finished");
    expect(runs).toEqual([local, local]);
  });

  it("Marke mit Projekt: im selben Projekt erledigt, in ein anderes gezogen läuft sie dort; Marke ohne Projekt (bis 0.1.59) hält eine Zuordnung nicht auf", async () => {
    __resetMarks();
    const h = await harness({ validate: undefined });
    const s = h.store.getState();
    const box = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
    const [p1, p2] = s.projects.map((p) => p.id);
    const g = h.mock.receive(box.address, { subject: "Neue Pläne 3", from: "kunde@extern.example" });
    g.singleValueExtendedProperties = [{ id: markProp(entry.def.id), value: "done:run-alt:2030-01-01T08%3A00%3A00.000Z" }];
    await h.pull();
    const local = h.store.getState().mails.find((m) => m.graph?.id === g.id)!;
    const key = local.internetMessageId ?? "<neu-3@example.org>";
    // zugeordnet nach dem alten Lauf (Stempel in den Projektdaten): die alte Marke ohne Projekt galt nicht p1
    h.store.applyExternal((d) => {
      d.conversations[local.conversationId] = p1!;
      d.mails.find((m) => m.id === local.id)!.internetMessageId = key;
      d.mailLinks = { ...(d.mailLinks ?? {}), [p1!]: { entries: { [key]: { by: d.me, at: "2030-01-01T09:00:00.000Z" } }, known: true } };
    });
    const runs: string[] = [];
    const d = deps(h, runs, () => "ok");
    expect(await runQueuedMail(d, entry, local.id)).toBe("ran");
    expect(markOn(h, box.address, g.id as string)).toMatch(new RegExp(`^done:run-1:[^:]+:${encodeURIComponent(p1!)}$`));
    expect(await runQueuedMail(d, entry, local.id)).toBe("finished");
    h.store.applyExternal((x) => void (x.conversations[local.conversationId] = p2!));
    expect(await runQueuedMail(d, entry, local.id)).toBe("ran");
    expect(runs).toEqual([local.id, local.id]);
  });

  it("Marke ohne Projekt, jünger als die Zuordnung (Lauf galt schon diesem Projekt): kein zweiter Lauf", async () => {
    __resetMarks();
    const h = await harness({ validate: undefined });
    const s = h.store.getState();
    const box = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
    const p1 = s.projects[0]!.id;
    const g = h.mock.receive(box.address, { subject: "Neue Pläne 4", from: "kunde@extern.example" });
    g.singleValueExtendedProperties = [{ id: markProp(entry.def.id), value: "done:run-alt:2030-01-01T10%3A00%3A00.000Z" }];
    await h.pull();
    const local = h.store.getState().mails.find((m) => m.graph?.id === g.id)!;
    h.store.applyExternal((d) => {
      d.conversations[local.conversationId] = p1;
      d.mails.find((m) => m.id === local.id)!.internetMessageId = "<neu-4@example.org>";
      d.mailLinks = { ...(d.mailLinks ?? {}), [p1]: { entries: { "<neu-4@example.org>": { by: d.me, at: "2030-01-01T09:00:00.000Z" } }, known: true } };
    });
    const runs: string[] = [];
    expect(await runQueuedMail(deps(h, runs, () => "ok"), entry, local.id)).toBe("finished");
    expect(runs).toEqual([]);
  });
});
