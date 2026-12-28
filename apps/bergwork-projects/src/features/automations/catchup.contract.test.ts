// Nachholen „Mail eingegangen“ gegen den Graph-Mock (Rückmeldung 21.11.2026: viele Mails nach langer Abwesenheit müssen
// sicher verarbeitet werden): 5 000 Mails, Lawinenschutz, Abbruch in der Mitte, Neustart, jede Mail genau einmal und
// in Reihenfolge; zwei Geräte gleichzeitig ohne Doppelte; Vorschau und „überspringen“ nie still.

import { describe, expect, it } from "vitest";
import type { State } from "../../domain/types";
import type { AutomationEntry } from "../../domain/automations";
import { AVALANCHE, cursorOf, decideCatchUp } from "../../domain/automation-backlog";
import { addOlderMails } from "../../graph/map";
import { harness, type Harness } from "../../graph/testing";
import { pumpMail, type CatchUpDeps } from "./catchup";
import { markProp, __resetMarks } from "./marks";

const T0 = "2030-01-01T08:00:00.000Z"; // nach allen Beispiel-Mails des Mocks

function entry(id = "auto-mail"): AutomationEntry {
  return {
    scope: "personal",
    def: { id, code: "", manifest: { name: "Mail-Test", trigger: { event: "mail.received" } }, enabled: true, createdBy: "u", createdAt: T0, updatedAt: T0 },
  };
}

/** n eingegangene Mails ab T0 + 1 min, je 1 min Abstand (zwei je Minute, damit gleiche Zeiten vorkommen) */
function seedMails(h: Harness, address: string, n: number) {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const m = h.mock.receive(address, { subject: `Mail ${i}`, from: `kunde${i % 7}@extern.example` });
    m.receivedDateTime = m.sentDateTime = new Date(Date.parse(T0) + 60_000 * (1 + Math.floor(i / 2))).toISOString();
    ids.push(m.id);
  }
  return ids;
}

function deps(h: Harness, device: string, runs: string[], options: { abortAt?: number; ctl?: AbortController } = {}): CatchUpDeps {
  let state: State = h.store.getState();
  return {
    state: () => h.store.getState(),
    update: (fn) => h.store.applyExternal((d) => void fn(d)),
    transport: () => h.sync.transport,
    deviceId: device,
    now: () => new Date("2030-02-01T09:00:00Z"),
    ensureMail(mailboxId, g) {
      h.store.applyExternal((d) => {
        const folder = d.mailFolders.find((f) => f.mailboxId === mailboxId && f.graph?.id === g.parentFolderId) ?? d.mailFolders.find((f) => f.id === `${mailboxId}:inbox`)!;
        addOlderMails(d, mailboxId, folder.id, [g]);
      });
      state = h.store.getState();
      return state.mails.find((m) => m.graph?.id === g.id)?.id ?? null;
    },
    async run(_entry, mailId) {
      const graphId = h.store.getState().mails.find((m) => m.id === mailId)?.graph?.id ?? mailId;
      runs.push(graphId);
      if (options.abortAt && runs.length === options.abortAt) options.ctl?.abort();
      // Gegen den Mock läuft alles in Mikroaufgaben: ohne eine echte Runde der Ereignisschleife beantwortet der Worker
      // die Rückfragen von vitest nicht – unter Last brach der Lauf nach 60 s mit „Timeout calling onTaskUpdate“ ab
      if (runs.length % 100 === 0) await new Promise((r) => setTimeout(r, 0));
      return { id: `run-${runs.length}`, status: "ok" };
    },
  };
}

const ownBox = (h: Harness) => {
  const s = h.store.getState();
  return s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
};

describe("Nachholen Mail eingegangen", () => {
  it("5 000 Mails: Lawinenschutz, Abbruch in der Mitte, Neustart – jede genau einmal, in Reihenfolge", async () => {
    __resetMarks();
    const h = await harness({ validate: undefined });
    const box = ownBox(h);
    const ids = seedMails(h, box.address, 5000);
    const e = entry();
    const runs: string[] = [];

    // 1. Lawinenschutz: wartet mit Vorschau, nichts läuft
    expect(await pumpMail(deps(h, "dev-a", runs), e, box.id)).toBe("waiting");
    const preview = cursorOf(h.store.getState(), e.def.id, box.id)!.preview!;
    expect(preview).toMatchObject({ count: 5000, more: false, oldest: "2030-01-01T08:01:00.000Z", newest: "2030-01-03T01:40:00.000Z" });
    expect(preview.subjects).toEqual(["Mail 0", "Mail 1", "Mail 2", "Mail 3", "Mail 4"]);
    expect(runs).toEqual([]);
    h.store.applyExternal((d) => decideCatchUp(d, e.def.id, box.id, "all", undefined));

    // 2. Abbruch nach 2 000 (wie Herunterfahren mitten im Nachholen)
    const ctl = new AbortController();
    expect(await pumpMail(deps(h, "dev-a", runs, { abortAt: 2000, ctl }), e, box.id, ctl.signal)).toBe("aborted");
    expect(runs).toHaveLength(2000);
    const mid = cursorOf(h.store.getState(), e.def.id, box.id)!;
    expect(mid.preview).toBeUndefined();

    // 3. Neustart: gespeicherter Zustand (wie von der Platte), neue Abbruch-Steuerung – fragt nicht erneut
    const saved = JSON.parse(JSON.stringify(h.store.getState())) as State;
    h.store.applyExternal((d) => void Object.assign(d, saved));
    expect(await pumpMail(deps(h, "dev-a", runs), e, box.id)).toBe("idle");
    expect(runs).toHaveLength(5000);
    expect(new Set(runs).size).toBe(5000);
    expect(runs).toEqual(ids);

    // 4. jede Mail trägt die Marke „done“; ein weiterer Durchgang tut nichts
    const prop = markProp(e.def.id).toLowerCase();
    const msgs = [...h.mock.tenant.mailboxes.get(box.address.toLowerCase())!.messages.values()].filter((m) => ids.includes(m.id));
    expect(msgs.every((m) => (m.singleValueExtendedProperties as { id: string; value: string }[]).some((p) => p.id.toLowerCase() === prop && p.value.startsWith("done:")))).toBe(true);
    expect(await pumpMail(deps(h, "dev-a", runs), e, box.id)).toBe("idle");
    expect(runs).toHaveLength(5000);
  }, 180_000);

  it("zwei Geräte gleichzeitig: keine Mail doppelt", async () => {
    __resetMarks();
    const a = await harness({ validate: undefined });
    const b = await harness({ validate: undefined, mock: a.mock });
    const box = ownBox(a);
    const ids = seedMails(a, box.address, 40);
    await b.pull();
    const e = entry("auto-zwei");
    const runsA: string[] = [];
    const runsB: string[] = [];
    // beide fangen gleichzeitig an; wer „busy“ sieht, versucht es später wieder
    for (let round = 0; round < 10; round++) await Promise.all([pumpMail(deps(a, "dev-a", runsA), e, box.id), pumpMail(deps(b, "dev-b", runsB), e, ownBox(b).id)]);
    const all = [...runsA, ...runsB];
    expect(new Set(all).size).toBe(all.length);
    expect(new Set(all)).toEqual(new Set(ids));
  }, 60_000);

  it("„nur ab Datum“ und „überspringen“ sind Entscheidungen, nicht still", async () => {
    __resetMarks();
    const h = await harness({ validate: undefined });
    const box = ownBox(h);
    const ids = seedMails(h, box.address, AVALANCHE + 20);
    const e = entry("auto-ab");
    const runs: string[] = [];
    expect(await pumpMail(deps(h, "dev-a", runs), e, box.id)).toBe("waiting");
    // ab der Mitte
    const midAt = new Date(Date.parse(T0) + 60_000 * (1 + Math.floor(40 / 2))).toISOString();
    h.store.applyExternal((d) => decideCatchUp(d, e.def.id, box.id, "from", midAt));
    expect(await pumpMail(deps(h, "dev-a", runs), e, box.id)).toBe("idle");
    expect(runs).toEqual(ids.slice(40));
    const c = cursorOf(h.store.getState(), e.def.id, box.id)!;
    expect(c.decisions).toEqual([expect.objectContaining({ how: "from", from: midAt, count: AVALANCHE + 20 })]);

    // überspringen: Cursor hinter die neueste, Entscheidung festgehalten
    const more = seedMails(h, box.address, AVALANCHE + 1);
    for (const id of more) h.mock.tenant.mailboxes.get(box.address.toLowerCase())!.messages.get(id)!.receivedDateTime = "2030-01-10T10:00:00.000Z";
    expect(await pumpMail(deps(h, "dev-a", runs), e, box.id)).toBe("waiting");
    h.store.applyExternal((d) => decideCatchUp(d, e.def.id, box.id, "skip", undefined));
    expect(await pumpMail(deps(h, "dev-a", runs), e, box.id)).toBe("idle");
    expect(runs).toHaveLength(ids.length - 40);
    expect(cursorOf(h.store.getState(), e.def.id, box.id)!.decisions!.at(-1)).toMatchObject({ how: "skip", count: AVALANCHE + 1 });
    // neue Mail danach läuft wieder ohne Rückfrage
    const next = seedMails(h, box.address, 1)[0]!;
    h.mock.tenant.mailboxes.get(box.address.toLowerCase())!.messages.get(next)!.receivedDateTime = "2030-01-11T10:00:00.000Z";
    expect(await pumpMail(deps(h, "dev-a", runs), e, box.id)).toBe("idle");
    expect(runs.at(-1)).toBe(next);
  }, 60_000);

  it("Anfragen entsprechen der Graph-Beschreibung (Liste mit Marke, If-Match)", async () => {
    __resetMarks();
    const h = await harness({});
    const box = ownBox(h);
    seedMails(h, box.address, 3);
    const runs: string[] = [];
    expect(await pumpMail(deps(h, "dev-a", runs), entry("auto-v"), box.id)).toBe("idle");
    expect(runs).toHaveLength(3);
    expect(h.mock.violations).toEqual([]);
  }, 60_000);
});

describe("Zeitpläne: Sperrdatei", () => {
  it("dasselbe Fenster nimmt nur ein Gerät, das nächste wieder eines", async () => {
    const { takeLock } = await import("./engine");
    const a = await harness({});
    const b = await harness({ mock: a.mock });
    const folder = "/me/drive/special/approot:/automationen/sperren";
    const slot = new Date("2030-01-06T07:00:00Z");
    const [ra, rb] = await Promise.all([takeLock(a.sync.transport, folder, "auto-x", slot, { device: "a" }), takeLock(b.sync.transport, folder, "auto-x", slot, { device: "b" })]);
    expect([ra, rb].filter(Boolean)).toHaveLength(1);
    expect(await takeLock(a.sync.transport, folder, "auto-x", new Date("2030-01-13T07:00:00Z"), { device: "a" })).toBe(true);
    expect(a.mock.violations).toEqual([]);
  });
});
