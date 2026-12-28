// #402: Gilt nach einem Start ein älterer Stand (Sicherung wiederhergestellt, `state.json` beschädigt), hielt eine
// Automation ein schon erledigtes Ereignis für neu und schrieb Kunden ein zweites Mal – mit neuer Kennung, die kein
// Nachsehen in Microsoft 365 findet. Jetzt fragt sie für Ereignisse von davor gesammelt nach; was nur in der App wirkt und
// alles danach läuft wie immer. Plattform mit Journal im Speicher wie absturz.test.ts, Neustart = Module frisch.
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StateJournal } from "../../platform/types";

const mem = vi.hoisted(() => {
  // wie in der WebView: übersteht den Neustart, gehört nicht zum gesicherten Stand
  const speicher = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => speicher.get(k) ?? null,
    setItem: (k: string, v: string) => void speicher.set(k, String(v)),
    removeItem: (k: string) => void speicher.delete(k),
    clear: () => speicher.clear(),
    key: (i: number) => [...speicher.keys()][i] ?? null,
    get length() {
      return speicher.size;
    },
  };
  return { snap: null as string | null, lines: [] as string[], bootRaw: null as string | null, bootLines: null as string[] | null };
});

vi.mock("../../platform", async (original) => {
  const actual = await original<typeof import("../../platform")>();
  const journal: StateJournal = {
    loadSnapshot: async () => mem.snap,
    load: async () => [...mem.lines],
    append: async (ls) => void mem.lines.push(...ls),
    snapshot: async (parts, seq) => {
      mem.snap = parts.join("");
      mem.lines = mem.lines.filter((l) => (JSON.parse(l) as { seq: number }).seq > seq);
    },
    clear: async () => {
      mem.snap = null;
      mem.lines = [];
    },
  };
  const platform = { ...actual.platform, kind: "tauri" as const, caps: { localFiles: false, windowControls: false, reveal: false, mobile: false }, journal, loadState: async () => null, saveState: async () => undefined, files: undefined };
  const nimm = <K extends "bootRaw" | "bootLines">(k: K) => {
    const v = mem[k];
    mem[k] = null;
    return v;
  };
  return { ...actual, platform, takeBootState: () => nimm("bootRaw"), takeBootJournal: () => nimm("bootLines") };
});

const boot = async () => ({ store: await import("../../store/store"), engine: await import("./engine"), mail: await import("../../domain/mail"), backlog: await import("../../domain/automation-backlog") });
type App = Awaited<ReturnType<typeof boot>>;
let app: App = await boot();
type Platte = { snap: string | null; lines: string[] };
const sichern = async (): Promise<Platte> => (await app.store.flush(), { snap: mem.snap, lines: [...mem.lines] });

/** App beenden und mit diesem Stand auf der Platte wieder starten */
async function start(p: Platte) {
  await app.store.flush();
  await import("../../graph/boot");
  await vi.dynamicImportSettled();
  mem.snap = mem.bootRaw = p.snap;
  mem.lines = [...p.lines];
  mem.bootLines = [...p.lines];
  vi.resetModules();
  app = await boot();
  app.engine.__test.reset();
}

const NACH_AUSSEN = (trigger: string, ziel: string) => `export const manifest = { name: "Kunde benachrichtigen", trigger: ${trigger}, permissions: ["chat.write", "mail.read"] };
export default async function (event, bw) {
  await bw.chat_send({ channelId: "${ziel}", text: "Automatisch 402" });
}`;
const NUR_APP = `export const manifest = { name: "Aufgabe anlegen", trigger: { event: "mail.assigned" }, permissions: ["tasks.write", "mail.read"] };
export default async function (event, bw) {
  await bw.task_create({ projectId: event.project.id, title: "Nur in der App 402" });
}`;
const kanal = () => app.store.getState().channels.find((c) => c.kind === "channel")!.id;
const post = () => app.store.getState().chat.filter((m) => m.text === "Automatisch 402").length;
const aufgaben = () => app.store.getState().tasks.filter((t) => t.title === "Nur in der App 402" && !t.deleted).length;

async function automation(code: string): Promise<string> {
  const saved = await app.engine.saveFromCode({ code, scope: "personal", enabled: true });
  if (!("def" in saved)) throw new Error(saved.problems.join("; "));
  return saved.def.id;
}
/** Mail einem Projekt zuordnen; das Ereignis steht danach in der Warteschlange, der Lauf im Leerlauf kommt nicht von selbst */
async function zuordnen() {
  const s = app.store.getState();
  const m = s.mails.find((x) => x.direction === "in" && !x.isDraft && !x.shared && !s.conversations[x.conversationId])!;
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
  try {
    const off = app.store.onStateChange(app.engine.__test.onChange);
    app.store.mutate("Zuordnen", (d) => app.mail.assignConversation(d, m.conversationId, "p-sonnenhain"));
    for (let i = 0; i < 300; i += 1) await null;
    off();
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
  expect(app.store.getState().automationQueue?.length).toBeGreaterThan(0);
}
const gehalten = () => app.backlog.heldGroups(app.store.getState());

beforeEach(async () => {
  mem.snap = null;
  mem.lines = [];
  localStorage.clear();
  await app.store.startDemo();
  app.engine.__test.reset();
  app.store.mutate("ohne andere Automationen", (d) => {
    if (d.setup) d.setup.automations = [];
    for (const p of Object.values(d.personalSetup ?? {})) delete p.automations;
    delete d.automationQueue;
    delete d.automationCursors;
    delete d.wiederhergestellt;
  });
});

describe("älterer Stand wiederhergestellt", () => {
  it("Ereignis von davor, Automation schreibt nach außen: läuft nicht von selbst, eine Frage für alle; „alle“ führt genau einmal aus", async () => {
    await automation(NACH_AUSSEN('{ event: "mail.assigned" }', kanal()));
    await zuordnen();
    await zuordnen();
    const alt = await sichern();
    await app.engine.drainQueue();
    expect(post(), "beim ersten Mal hinausgegangen").toBe(2);
    await sichern();

    await start(alt);
    await app.engine.drainQueue();
    expect(post(), "nichts noch einmal").toBe(0);
    expect(app.store.getState().wiederhergestellt).toBeTruthy();
    expect(gehalten().map((g) => g.count)).toEqual([2]);
    app.engine.decideFiles(gehalten()[0]!.group, "all");
    await app.engine.drainQueue();
    expect(post()).toBe(2);
    expect(app.store.getState().automationQueue ?? []).toEqual([]);
  });

  it("die Frage übersteht einen weiteren Neustart; „überspringen“ schickt nichts und fragt nie wieder", async () => {
    await automation(NACH_AUSSEN('{ event: "mail.assigned" }', kanal()));
    await zuordnen();
    const alt = await sichern();
    await app.engine.drainQueue();
    await sichern();
    await start(alt);
    await app.engine.drainQueue();
    const seit = app.store.getState().wiederhergestellt;
    await start(await sichern());
    // kein neuer Rückschritt: derselbe Zeitpunkt, dieselbe Frage
    expect(seit).toBeTruthy();
    expect(app.store.getState().wiederhergestellt).toBe(seit);
    expect(gehalten().map((g) => g.count)).toEqual([1]);
    app.engine.decideFiles(gehalten()[0]!.group, "skip");
    await app.engine.drainQueue();
    expect(post()).toBe(0);
    expect(gehalten()).toEqual([]);
  });

  it("was nur in der App wirkt, läuft für dasselbe Ereignis ohne Frage", async () => {
    await automation(NUR_APP);
    await zuordnen();
    const alt = await sichern();
    await app.engine.drainQueue();
    await sichern();
    await start(alt);
    await app.engine.drainQueue();
    expect(aufgaben()).toBe(1);
    expect(gehalten()).toEqual([]);
  });

  it("Gegenrichtung: neue Ereignisse nach dem Wiederherstellen laufen ohne Frage", async () => {
    await automation(NACH_AUSSEN('{ event: "mail.assigned" }', kanal()));
    const alt = await sichern();
    app.store.mutate("später", (d) => void (d.projects[0]!.name += " neu"));
    await sichern();
    await start(alt);
    expect(app.store.getState().wiederhergestellt).toBeTruthy();
    await new Promise((r) => setTimeout(r, 5));
    await zuordnen();
    await app.engine.drainQueue();
    expect(gehalten()).toEqual([]);
    expect(post()).toBe(1);
  });

  it("gewöhnlicher Neustart (auch nach einem Absturz vor dem Lauf): kein älterer Stand, keine Frage", async () => {
    await automation(NACH_AUSSEN('{ event: "mail.assigned" }', kanal()));
    await zuordnen();
    await start(await sichern());
    expect(app.store.getState().wiederhergestellt).toBeUndefined();
    await app.engine.drainQueue();
    expect(gehalten()).toEqual([]);
    expect(post()).toBe(1);
  });

  it("verpasster Zeitplan-Termin von davor: Hinweis „erneut ausführen“ statt Lauf; der nächste Termin läuft", async () => {
    const id = await automation(NACH_AUSSEN('{ schedule: "* * * * *" }', kanal()));
    const seit = new Date(Date.now() - 60_000);
    app.store.mutate("wiederhergestellt", (d) => {
      d.wiederhergestellt = seit.toISOString();
      for (const p of Object.values(d.personalSetup ?? {})) for (const a of p.automations ?? []) if (a.id === id) {
        a.updatedAt = new Date(seit.getTime() - 3_600_000).toISOString();
        // eigener Eintrag vom Speichern: ab diesem Zeitpunkt zählen Termine
        const frei = p.automationApprovals?.[id];
        if (frei) frei.at = a.updatedAt;
      }
    });
    await app.engine.__test.tick(seit);
    await vi.waitFor(() => expect(app.store.getState().automationRuns?.some((r) => r.automationId === id && r.interrupted)).toBe(true));
    expect(post()).toBe(0);
    app.engine.__test.reset();
    await app.engine.__test.tick(new Date(Date.now() + 120_000));
    await vi.waitFor(() => expect(post()).toBe(1));
  });

  it("Nachholen „Mail eingegangen“: Mails von davor warten auf die Entscheidung, spätere laufen", async () => {
    const id = await automation(NACH_AUSSEN('{ event: "mail.received" }', kanal()));
    const box = app.store.getState().mailboxes.find((b) => b.kind === "personal" && b.ownerId === app.store.getState().me)!.id;
    const jetzt = Date.now();
    const eingang = (n: string, at: number) =>
      app.store.mutate("Eingang", (d) => {
        const vorlage = d.mails.find((m) => m.mailboxId === box && m.direction === "in" && !m.shared && !m.isDraft)!;
        d.mails.push({ ...structuredClone(JSON.parse(JSON.stringify(vorlage)) as typeof vorlage), id: `m-402-${n}`, conversationId: `c-402-${n}`, date: new Date(at).toISOString(), folderId: `${box}:inbox`, attachments: [] });
      });
    app.store.mutate("Cursor", (d) => {
      app.backlog.ensureCursor(d, id, box, new Date(jetzt - 3_600_000).toISOString());
      for (const m of d.mails) if (Date.parse(m.date) > jetzt - 3_600_000) m.date = new Date(jetzt - 7_200_000).toISOString();
      d.wiederhergestellt = new Date(jetzt - 60_000).toISOString();
    });
    eingang("alt", jetzt - 600_000);
    await app.engine.pumpAll();
    expect(post()).toBe(0);
    expect(app.backlog.cursorOf(app.store.getState(), id, box)?.preview?.count).toBe(1);
    app.engine.decide(id, box, "all");
    await vi.waitFor(async () => {
      await app.engine.pumpAll();
      expect(post()).toBe(1);
    }, { timeout: 5_000 });
    eingang("neu", jetzt - 1_000);
    await app.engine.pumpAll();
    expect(post()).toBe(2);
    expect(app.backlog.cursorOf(app.store.getState(), id, box)?.preview).toBeUndefined();
  });
});
