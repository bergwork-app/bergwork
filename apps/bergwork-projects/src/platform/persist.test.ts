// Inkrementelles Speichern: Schnappschuss in Scheiben = JSON.stringify, Journal nachspielen ergibt denselben Zustand.

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Envelope, Platform, StateJournal } from "./types";
import type { State } from "../domain/types";

// ---------------------------------------------------------------- Plattform mit Journal im Speicher

let snap: { text: string; seq: number } | null = null;
let lines: string[] = [];
let full: string | null = null;
let bootRaw: string | null = null;
let bootLines: string[] | null = null;

const journal: StateJournal = {
  loadSnapshot: async () => snap?.text ?? null,
  load: async () => [...lines],
  append: async (ls) => void lines.push(...ls),
  snapshot: async (parts, seq) => {
    snap = { text: parts.join(""), seq };
    lines = lines.filter((l) => (JSON.parse(l) as { seq: number }).seq > seq);
  },
  clear: async () => {
    snap = null;
    lines = [];
  },
};

const fake: Platform = {
  kind: "tauri",
  caps: { localFiles: false, windowControls: false, reveal: false, mobile: false },
  info: { deviceId: "t", hostName: "", userName: "", platform: "linux", version: "", sep: "/", mobile: false },
  async init() {},
  async loadState() {
    return full;
  },
  async saveState(json) {
    full = json;
  },
  async openUrl() {},
  journal,
};

vi.mock("./index", () => ({
  platform: fake,
  isNative: true,
  initPlatform: async () => {},
  takeBootState: () => bootRaw,
  takeBootJournal: () => bootLines,
}));

const { seed } = await import("../domain/seed");
const { produce } = await import("../store/patches");
let persist: typeof import("./persist");

const KNOWN: string[] = [];
const env = (state: State, extra: Partial<Envelope> = {}): Envelope => ({ format: 1, mode: "demo", state, known: KNOWN, ...extra });

/** Gleicher Inhalt (Reihenfolge der Felder egal: ausgelagerte Bereiche stehen beim Laden am Ende) */
const sameState = (a: unknown, b: unknown) => expect(JSON.parse(JSON.stringify(a))).toEqual(JSON.parse(JSON.stringify(b)));

/** Neu laden wie beim Start: Schnappschuss + Journal (Modul frisch) */
async function reload(): Promise<Envelope | null> {
  bootRaw = snap?.text ?? null;
  bootLines = [...lines];
  vi.resetModules();
  const fresh = await import("./persist");
  return fresh.loadEnvelope();
}

describe("inkrementelles Speichern", () => {
  beforeEach(async () => {
    snap = null;
    lines = [];
    bootRaw = null;
    bootLines = null;
    vi.resetModules();
    persist = await import("./persist");
  });

  it("serialisiert in Scheiben genau wie JSON.stringify", async () => {
    const s = seed();
    // große Liste (über die Scheibengröße), undefined-Felder, leere Listen
    for (let i = 0; i < 450; i += 1) s.chat.push({ id: `x${i}`, channelId: "ch-general", authorId: s.me, text: `„${i}“ \n ü`, at: new Date(0).toISOString(), reactions: [], edited: undefined });
    s.timeNotices = [];
    const e = env(s, { known: ["a"], savedAt: undefined, seq: 7 });
    const parts = await persist.serialize(e, 0);
    expect(parts.length).toBeGreaterThan(5);
    // Listen ab 500 Einträgen (hier die Tätigkeiten der Beispieldaten) in eigenen Zeilen (platform/sections.ts), die erste
    // Zeile ist genau JSON.stringify ohne sie
    const rows = parts.join("").split("\n");
    expect(rows.length).toBeGreaterThan(1);
    const { decodeLines, splitsSection } = await import("./sections");
    const split = Object.fromEntries(Object.entries(s).filter(([k, v]) => splitsSection(k, v)).map(([k]) => [k, undefined]));
    expect(Object.keys(split)).toContain("activities");
    expect(rows[0]).toBe(JSON.stringify({ ...e, state: { ...s, ...split } }));
    expect(decodeLines<Envelope>(rows)).toEqual(e);
    // ohne große Listen: eine Zeile, genau wie bisher
    const small = env({ ...seed(), mails: [], activities: [], work: [], events: [], chat: [], pages: [], contacts: [] }, { seq: 1 });
    expect((await persist.serialize(small, 0)).join("")).toBe(JSON.stringify(small));
  });

  it("schreibt Journaleinträge und lädt sie nach dem Schnappschuss wieder", async () => {
    const s0 = seed();
    await persist.saveEnvelope(env(s0));
    expect(snap).not.toBeNull();
    expect(lines).toHaveLength(0);
    // Änderungen: Aufgabe umbenennen, Mail löschen, Termin anlegen, Modus und Buchhaltung
    const { next: s1 } = produce(s0, (d) => {
      d.tasks[0]!.title = "Neu";
      d.mails.splice(1, 1);
      d.events.push({ id: "ev-neu", ownerId: d.me, title: "Neu", start: new Date(0).toISOString(), end: new Date(3600_000).toISOString(), attendeeIds: [] });
    });
    const known = ["f1"];
    await persist.saveEnvelope(env(s1, { known }));
    const { next: s2 } = produce(s1, (d) => {
      d.projects[0]!.name = "Umbenannt";
    });
    await persist.saveEnvelope(env(s2, { mode: "real", known }));
    expect(lines).toHaveLength(2);
    const loaded = await reload();
    expect(loaded?.mode).toBe("real");
    expect(loaded?.known).toEqual(["f1"]);
    sameState(loaded?.state, s2);
  });

  it("schreibt nichts ohne Änderung und kürzt das Journal mit dem nächsten Schnappschuss", async () => {
    const s0 = seed();
    await persist.saveEnvelope(env(s0));
    await persist.saveEnvelope(env(s0));
    expect(lines).toHaveLength(0);
    const { next: s1 } = produce(s0, (d) => void (d.tasks[0]!.title = "A"));
    await persist.saveEnvelope(env(s1));
    expect(lines).toHaveLength(1);
    await persist.saveEnvelope(env(s1), { snapshot: true });
    expect(lines).toHaveLength(0);
    expect(snap!.seq).toBe(JSON.parse(snap!.text.split("\n")[0]!).seq);
    const loaded = await reload();
    expect(loaded?.state.tasks[0]!.title).toBe("A");
  });
});

// ---------------------------------------------------------------- Zeilenformat, Bereiche bei Bedarf (Phase D3)

/** Großer Stand: mehr als 500 Mails, Termine und Chatnachrichten (eigene Zeilen) */
function bigState(): State {
  const s = seed();
  const mail = s.mails[0]!;
  for (let i = 0; i < 1200; i += 1) s.mails.push({ ...mail, id: `big-m${i}`, subject: `Betreff ${i}`, body: `Inhalt ${i}\n\nGrüße „${i}“`, read: i % 3 === 0 });
  for (let i = 0; i < 700; i += 1) s.events.push({ id: `big-e${i}`, ownerId: s.me, title: `T${i}`, start: new Date(i * 3600_000).toISOString(), end: new Date(i * 3600_000 + 1800_000).toISOString(), attendeeIds: [] });
  for (let i = 0; i < 600; i += 1) s.chat.push({ id: `big-c${i}`, channelId: "ch-general", authorId: s.me, text: `Nachricht ${i}`, at: new Date(i * 60_000).toISOString(), reactions: [] });
  return s;
}


describe("Zeilenformat mit Bereichen bei Bedarf", () => {
  beforeEach(async () => {
    snap = null;
    lines = [];
    bootRaw = null;
    bootLines = null;
    vi.resetModules();
    persist = await import("./persist");
  });

  it("lädt nur den Kern, parst Bereiche beim Zugriff und wendet zurückgestellte Journal-Patches an", async () => {
    const s0 = bigState();
    await persist.saveEnvelope(env(s0));
    expect(snap!.text.split("\n").length).toBeGreaterThan(3);
    const { next: s1 } = produce(s0, (d) => {
      d.tasks[0]!.title = "Kern geändert";
      // offene Mails eines Projekts: alle erledigen (Zahlen im Auszug ändern sich mit dem Journal)
      const pid = Object.values(d.conversations).find(Boolean);
      for (const m of d.mails) if (d.conversations[m.conversationId] === pid && m.id.startsWith("m")) m.done = true;
      const m = d.mails.find((x) => x.id === "big-m5")!;
      m.read = true;
      m.flagged = true;
      d.mails.splice(d.mails.findIndex((x) => x.id === "big-m7"), 1);
      d.events.push({ id: "ev-neu", ownerId: d.me, title: "Neu", start: new Date(0).toISOString(), end: new Date(3600_000).toISOString(), attendeeIds: [] });
    });
    await persist.saveEnvelope(env(s1));
    const { next: s2 } = produce(s1, (d) => {
      d.mails.find((x) => x.id === "big-m5")!.subject = "Zweiter Schritt";
    });
    await persist.saveEnvelope(env(s2));
    expect(lines).toHaveLength(2);
    const loaded = (await reload())!;
    const sections = await import("./sections");
    // Kern sofort, große Bereiche ausstehend
    expect(loaded.state.tasks[0]!.title).toBe("Kern geändert");
    const big = Object.keys(s0).filter((k) => sections.splitsSection(k, (s0 as unknown as Record<string, unknown>)[k])).sort();
    expect(big).toEqual(expect.arrayContaining(["chat", "events", "mails"]));
    expect(sections.pendingSections(loaded.state).sort()).toEqual(big);
    // Zahlen der Projektleiste aus dem gespeicherten Auszug, ohne die Mails zu parsen (domain/digest.ts)
    const { openCountOf, personalGroup } = await import("../domain/selectors");
    const { mailTabCount } = await import("../domain/mail-actions");
    const { personalIntakeCount } = await import("../domain/intake");
    const { openActivity, trackedTime } = await import("../domain/time");
    const now = new Date();
    const digestOf = (st: State) => st.projects.map((p) => [personalGroup(st, p.id), openCountOf(st, p.id, "personal"), openCountOf(st, p.id, "company"), mailTabCount(st, { scope: "personal", projectId: p.id })]);
    const timesOf = (st: State) => ({ open: openActivity(st) ?? null, tasks: st.tasks.map((t) => trackedTime(st, { taskId: t.id }, now)) });
    const fromDigest = { rows: digestOf(loaded.state), intake: personalIntakeCount(loaded.state), times: timesOf(loaded.state) };
    expect(sections.pendingSections(loaded.state)).toContain("mails");
    expect(sections.pendingSections(loaded.state)).toContain("activities");
    expect(fromDigest).toEqual({ rows: digestOf(s2), intake: personalIntakeCount(s2), times: timesOf(s2) });
    expect(fromDigest.times.tasks.some((ms) => ms > 0)).toBe(true);
    expect(fromDigest.rows.some((r) => (r[1] as { mails: number }).mails > 0)).toBe(true);
    // Zugriff parst (mit den Journal-Patches in Reihenfolge) und schreibt das ins Protokoll (#274), der Leerlauf nicht
    const { onAppLog } = await import("./applog");
    const logged: string[] = [];
    const untap = onAppLog((_level, text) => logged.push(text));
    const m5 = loaded.state.mails.find((x) => x.id === "big-m5")!;
    expect([m5.read, m5.flagged, m5.subject]).toEqual([true, true, "Zweiter Schritt"]);
    expect(loaded.state.mails.some((x) => x.id === "big-m7")).toBe(false);
    expect(sections.pendingSections(loaded.state)).not.toContain("mails");
    expect(sections.pendingSections(loaded.state)).toContain("events");
    // Leerlauf: Block für Block, bis nichts mehr aussteht
    let steps = 0;
    while (sections.hydrating()) {
      sections.hydrateStep();
      steps += 1;
    }
    expect(steps).toBeGreaterThan(0);
    untap();
    const parsed = logged.filter((l) => l.includes("beim Zugriff geparst"));
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatch(/^\[speicher\] Bereich mails beim Zugriff geparst: \d+ Einträge in \d+ ms \(nach \d+ ms\)$/);
    expect(sections.pendingSections(loaded.state)).toEqual([]);
    expect(loaded.state.events.at(-1)!.id).toBe("ev-neu");
    sameState(loaded.state, s2);
  });

  it("„light“ schreibt nur die Änderung ins Journal (ohne Auszug), das nächste Speichern holt den Auszug nach", async () => {
    // Ereignisse der Automationen: sofort dauerhaft und billig (store `persistNow`), Auszug kurz danach regulär
    const s0 = bigState();
    await persist.saveEnvelope(env(s0));
    const { next: s1 } = produce(s0, (d) => {
      const pid = Object.values(d.conversations).find(Boolean);
      for (const m of d.mails) if (d.conversations[m.conversationId] === pid && m.id.startsWith("m")) m.done = true;
    });
    await persist.saveEnvelope(env(s1), { light: true });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).not.toHaveProperty("digest");
    // Absturz jetzt: Stand vollständig da (Auszug älter, die Zahlen rechnet die App nach dem Parsen selbst)
    sameState((await reload())!.state, s1);
    // reguläres Speichern ohne weitere Änderung: nur der Auszug
    await persist.saveEnvelope(env(s1));
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[1]!)).toMatchObject({ digest: expect.any(Object) });
    expect(JSON.parse(lines[1]!)).not.toHaveProperty("patches");
    const loaded = (await reload())!;
    const { openCountOf } = await import("../domain/selectors");
    expect(loaded.state.projects.map((p) => openCountOf(loaded.state, p.id, "personal"))).toEqual(s1.projects.map((p) => openCountOf(s1, p.id, "personal")));
  });

  it("Änderung vor dem Parsen (Immer kopiert den Zustand) verliert nichts", async () => {
    const s0 = bigState();
    await persist.saveEnvelope(env(s0));
    const loaded = (await reload())!;
    const sections = await import("./sections");
    expect(sections.pendingSections(loaded.state).length).toBeGreaterThanOrEqual(3);
    const { next } = produce(loaded.state, (d) => void (d.projects[0]!.name = "Vor dem Parsen"));
    expect(next.mails).toHaveLength(s0.mails.length);
    persist.saveEnvelope(env(next));
    await persist.settledSaves();
    // nur die eine Änderung im Journal, nicht die ausgelagerten Bereiche
    expect(lines).toHaveLength(1);
    expect(lines[0]!.length).toBeLessThan(500);
    const again = (await reload())!;
    sameState(again.state, { ...s0, projects: next.projects });
  });

  it("#294: Mail-Text mit „[cid:…]“ von vor 0.1.63 wird bereinigt, ohne den Bereich beim Laden zu parsen", async () => {
    const cid = "[cid:image002.png@01DC0000.12345678]";
    const s0 = bigState();
    s0.mails.find((m) => m.id === "big-m3")!.body = `Hallo,\n${cid}\nGrüße ${cid}`;
    await persist.saveEnvelope(env(s0));
    const loaded = (await reload())!;
    const sections = await import("./sections");
    // Laden fasst den Bereich nicht an (Zahlen kommen weiter aus dem Auszug)
    expect(sections.pendingSections(loaded.state)).toContain("mails");
    // beim Zugriff bereinigt; unberührte Mails bleiben gleich
    expect(loaded.state.mails.find((m) => m.id === "big-m3")!.body).toBe("Hallo,\nGrüße");
    expect(loaded.state.mails.find((m) => m.id === "big-m4")!.body).toBe(s0.mails.find((m) => m.id === "big-m4")!.body);
    expect(JSON.stringify(loaded.state.mails)).not.toContain("[cid:");
    // kleiner Stand ohne getrennte Bereiche: beim Laden bereinigt
    const small = seed();
    small.mails[0]!.body = `Text ${cid}`;
    await persist.saveEnvelope(env(small));
    const again = (await reload())!;
    expect(sections.pendingSections(again.state)).not.toContain("mails");
    expect(again.state.mails[0]!.body).toBe("Text");
  });

  it("migriert einen alten Stand (eine Zeile) verlustfrei ins Zeilenformat", async () => {
    const s0 = bigState();
    // alter Stand: Hülle als eine JSON-Zeile, dazu ein Journaleintrag
    snap = { text: JSON.stringify({ ...env(s0), seq: 0 }), seq: 0 };
    const { diff } = await import("../store/patches");
    const { next: s1 } = produce(s0, (d) => void (d.mails.find((x) => x.id === "big-m9")!.done = true));
    lines = [JSON.stringify({ seq: 1, patches: diff(s0, s1) })];
    vi.useFakeTimers();
    try {
      const loaded = (await reload())!;
      const sections = await import("./sections");
      expect(sections.pendingSections(loaded.state)).toEqual([]);
      sameState(loaded.state, s1);
      // großer alter Stand: neuer Schnappschuss im Leerlauf (Zeilenformat), Journal danach leer
      await vi.runAllTimersAsync();
      await (await import("./persist")).settledSaves();
    } finally {
      vi.useRealTimers();
    }
    expect(snap!.text.split("\n").length).toBeGreaterThan(3);
    expect(lines).toHaveLength(0);
    const again = (await reload())!;
    sameState(again.state, s1);
  });
});


// Merker „Sendeaufruf abgesetzt“ vor `POST …/send` (graph/exec.ts, Rückmeldung 27.11.2026): Zusage „steht auf der
// Platte“ erst, wenn das Journal den Eintrag bestätigt hat (Desktop: Rust `append` mit `sync_data`), nie vorher
const meldungen: string[] = [];
vi.mock("./hinweis-melden", () => ({ meldeSpeichern: () => void meldungen.push("gescheitert"), speichernBehoben: () => void meldungen.push("behoben") }));

describe("dauerhaft speichern mit Zusage (saveEnvelopeDurably)", () => {
  const j = journal as StateJournal & { durable?: boolean };
  const append = journal.append;
  beforeEach(async () => {
    snap = null;
    lines = [];
    meldungen.length = 0;
    j.durable = true;
    j.append = append;
    vi.resetModules();
    persist = await import("./persist");
  });

  it("löst erst nach dem bestätigten Schreiben mit true auf, der Eintrag steht dann im Journal", async () => {
    const s0 = seed();
    await persist.saveEnvelope(env(s0));
    let fertig!: () => void;
    j.append = (ls) => new Promise<void>((resolve) => (fertig = () => (lines.push(...ls), resolve())));
    const { next: s1 } = produce(s0, (d) => void (d.mails[0]!.sendAbgesetzt = "2026-11-27T18:00:00.000Z"));
    let zusage: boolean | undefined;
    const p = persist.saveEnvelopeDurably(env(s1)).then((v) => (zusage = v));
    for (let i = 0; i < 20 && !fertig; i += 1) await new Promise((r) => setTimeout(r, 5));
    expect(fertig).toBeTypeOf("function");
    await new Promise((r) => setTimeout(r, 20));
    expect(zusage).toBeUndefined();
    expect(lines).toHaveLength(0);
    fertig();
    await p;
    expect(zusage).toBe(true);
    expect(lines.join("\n")).toContain("sendAbgesetzt");
  });

  it("Schreiben scheitert: false (und die Meldung „Speichern gescheitert“); ein späteres gelingt wieder mit true", async () => {
    const s0 = seed();
    await persist.saveEnvelope(env(s0));
    j.append = async () => {
      throw new Error("Platte voll");
    };
    const { next: s1 } = produce(s0, (d) => void (d.mails[0]!.sendAbgesetzt = "2026-11-27T18:00:00.000Z"));
    expect(await persist.saveEnvelopeDurably(env(s1))).toBe(false);
    j.append = append;
    // nach dem Fehler schreibt das nächste Speichern den ganzen Stand (Schnappschuss) – dann wieder zugesagt
    expect(await persist.saveEnvelopeDurably(env(s1))).toBe(true);
    expect(snap?.text).toContain("sendAbgesetzt");
  });

  it("ohne Zusage des Journals (Web) bzw. nach angefordertem Wiederherstellen: false", async () => {
    const s0 = seed();
    await persist.saveEnvelope(env(s0));
    const { next: s1 } = produce(s0, (d) => void (d.mails[0]!.sendAbgesetzt = "2026-11-27T18:00:00.000Z"));
    j.durable = undefined;
    expect(await persist.saveEnvelopeDurably(env(s1))).toBe(false);
    j.durable = true;
    persist.stopDurableSaves();
    expect(await persist.saveEnvelopeDurably(env(s1))).toBe(false);
    persist.stopDurableSaves(false);
    expect(await persist.saveEnvelopeDurably(env(s1))).toBe(true);
  });
});
