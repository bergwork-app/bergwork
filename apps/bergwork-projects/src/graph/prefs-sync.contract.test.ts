// Etappe „Synchron“ (Rückmeldung 21.11.2026): Einstellungen, Ansichten und Chat-Stand folgen dem Microsoft-Konto.
// Zwei „Geräte“ desselben Kontos am selben Mock-Mandanten ändern gleichzeitig verschiedene Felder – keines geht
// verloren (ansichten.json, chat.json, einstellungen.json je Feld zusammengeführt, bedingt geschrieben mit Wiederholung).

import { afterAll, describe, expect, it } from "vitest";
import { createPrefStore, type DeviceClass } from "../domain/account-prefs";
import { personalSetupOf, updatePersonalSetup } from "../domain/onboarding";
import { pinnedIds, setPinned } from "../domain/pins";
import { unb64 } from "./mock/store";
import type { MockGraph } from "./mock/server";
import { dumpRequests, harness } from "./testing";

afterAll(() => dumpRequests());

function memory() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), key: () => null, length: 0 };
}

let clock = Date.parse("2026-11-21T09:00:00Z");
const tick = () => (clock += 1000);
const device = (cls: DeviceClass) => createPrefStore(memory(), cls, () => clock);

function appFile(mock: MockGraph, name: string): Record<string, unknown> | null {
  for (const d of mock.tenant.drives.values()) for (const x of d.items.values()) if (x.name === name && x.content) return JSON.parse(unb64(x.content)) as Record<string, unknown>;
  return null;
}

describe("Einstellungen folgen dem Konto", () => {
  it("PC und Handy ändern gleichzeitig verschiedene Felder: nach dem Abgleich haben beide alles", async () => {
    const pcPrefs = device("desktop");
    const phonePrefs = device("phone");
    const pc = await harness({ prefs: pcPrefs });
    const phone = await harness({ mock: pc.mock, prefs: phonePrefs });
    // beide offline geändert, keiner kennt den Stand des anderen
    tick();
    pcPrefs.set("theme", "light");
    pcPrefs.set("tasks:mode:project", "table");
    pcPrefs.set("mail.images.news@example.com", true);
    phonePrefs.set("lang", "en");
    phonePrefs.set("tasks:mode:project", "board");
    phonePrefs.set("tabs.project", ["mail", "chat", "tasks", "files"]);
    pcPrefs.set("chat.muted.c-1", true);
    phonePrefs.set("chat.draft.c-2:", { text: "Bin gleich da" });
    await pc.sync.flush();
    await phone.sync.flush();
    expect(pc.sync.queue.size + phone.sync.queue.size).toBe(0);
    await pc.pull();
    await phone.pull();
    for (const p of [pcPrefs, phonePrefs]) {
      expect(p.get("theme")).toBe("light");
      expect(p.get("lang")).toBe("en");
      expect(p.get("mail.images.news@example.com")).toBe(true);
      expect(p.get("chat.muted.c-1")).toBe(true);
      expect(p.get("chat.draft.c-2:")).toEqual({ text: "Bin gleich da" });
      expect(p.dirty()).toEqual([]);
    }
    // Ansichten getrennt nach PC und Handy
    expect(pcPrefs.get("tasks:mode:project")).toBe("table");
    expect(phonePrefs.get("tasks:mode:project")).toBe("board");
    expect(pcPrefs.get("tabs.project")).toBeUndefined();
    const file = appFile(pc.mock, "ansichten.json") as { desktop: Record<string, { v: unknown }>; phone: Record<string, { v: unknown }> };
    expect(file.desktop["tasks:mode:project"]!.v).toBe("table");
    expect(file.phone["tasks:mode:project"]!.v).toBe("board");
  });

  it("schreibt ein anderes Gerät zwischen Lesen und Schreiben (412), wird neu gelesen und zusammengeführt", async () => {
    const aPrefs = device("desktop");
    const a = await harness({ prefs: aPrefs });
    tick();
    aPrefs.set("lang", "en");
    await a.sync.flush();
    a.mock.clearRequests();
    tick();
    aPrefs.set("theme", "light");
    a.mock.inject({ method: "PUT", path: /ansichten\.json/, status: 412 });
    await a.sync.flush();
    expect(a.sync.queue.size).toBe(0);
    const puts = a.mock.requests.filter((r) => r.method === "PUT" && r.path.includes("ansichten.json"));
    expect(puts.length).toBe(2);
    expect(puts.every((r) => !!r.headers["if-match"])).toBe(true);
    const all = (appFile(a.mock, "ansichten.json") as { all: Record<string, { v: unknown }> }).all;
    expect(all.theme!.v).toBe("light");
    expect(all.lang!.v).toBe("en");
  });

  it("unveränderte Dateien werden beim Abgleich nicht neu gelesen (ETag)", async () => {
    const prefs = device("desktop");
    const h = await harness({ prefs });
    tick();
    prefs.set("theme", "light");
    await h.sync.flush();
    await h.pull();
    const item = [...h.mock.tenant.drives.values()].flatMap((d) => [...d.items.values()]).find((x) => x.name === "ansichten.json")!;
    h.mock.clearRequests();
    await h.pull();
    expect(h.mock.requests.some((r) => r.path.includes("ansichten.json"))).toBe(true);
    expect(h.mock.requests.filter((r) => r.path.includes(`/items/${item.id}/content`))).toEqual([]);
  });

  it("„Nur auf diesem Gerät“: Sprache bleibt am Gerät, andere Felder gehen weiter ins Konto", async () => {
    const pcPrefs = device("desktop");
    const pc = await harness({ prefs: pcPrefs });
    const otherPrefs = device("desktop");
    const other = await harness({ mock: pc.mock, prefs: otherPrefs });
    tick();
    pcPrefs.setLocalOnly("lang", true);
    pcPrefs.set("lang", "de");
    pcPrefs.set("theme", "light");
    await pc.sync.flush();
    tick();
    otherPrefs.set("lang", "en");
    await other.sync.flush();
    await pc.pull();
    await other.pull();
    expect(pcPrefs.get("lang")).toBe("de");
    expect(otherPrefs.get("lang")).toBe("en");
    expect(otherPrefs.get("theme")).toBe("light");
  });

  it("einstellungen.json: Handy ändert eine Kalenderfarbe, PC gleichzeitig eine Signatur – beides bleibt, kein Konflikt", async () => {
    const pc = await harness();
    const phone = await harness({ mock: pc.mock });
    const me = pc.store.getState().me;
    await pc.change((d) => updatePersonalSetup(d, { signatures: { box: "Grüße vom PC" } }));
    // Handy kennt den Stand vom PC noch nicht (ETag veraltet → 412 → je Feld zusammenführen)
    await phone.change((d) => updatePersonalSetup(d, { personColors: { [me]: "green" } }));
    expect(phone.sync.queue.size).toBe(0);
    expect(phone.store.getState().sync.filter((e) => /Konflikt|gleichzeitig/i.test(e.text))).toEqual([]);
    const file = appFile(pc.mock, "einstellungen.json") as Record<string, unknown>;
    expect(file.format).toBe(2);
    expect(file["setup.signatures"]).toEqual({ box: "Grüße vom PC" });
    expect(file["setup.personColors"]).toEqual({ [me]: "green" });
    // Spiegel für ältere App-Stände
    expect((file.personalSetup as { signatures?: unknown }).signatures).toEqual({ box: "Grüße vom PC" });
    expect(Array.isArray(file.devices)).toBe(true);
    await pc.pull();
    await phone.pull();
    for (const h of [pc, phone]) {
      const setup = personalSetupOf(h.store.getState());
      expect(setup.signatures).toEqual({ box: "Grüße vom PC" });
      expect(setup.personColors).toEqual({ [me]: "green" });
    }
  });

  it("angeheftete Projekte: am PC angeheftet, am Handy oben; Lösen kommt auch an", async () => {
    const pc = await harness();
    const phone = await harness({ mock: pc.mock });
    const [a, b] = pc.store.getState().projects.filter((p) => !p.archived).map((p) => p.id);
    await pc.change((d) => setPinned(d, b!, true));
    await pc.change((d) => setPinned(d, a!, true));
    await phone.pull();
    expect(pinnedIds(phone.store.getState())).toEqual([b, a]);
    await pc.change((d) => setPinned(d, b!, false));
    await pc.change((d) => setPinned(d, a!, false));
    await phone.pull();
    expect(pinnedIds(phone.store.getState())).toEqual([]);
  });

  it("Chats: gelesen hier = gelesen in Teams; Teams-Stand kommt auf dem anderen Gerät an", async () => {
    const aPrefs = device("desktop");
    const a = await harness({ prefs: aPrefs });
    const bPrefs = device("phone");
    const b = await harness({ mock: a.mock, prefs: bPrefs });
    const s = a.store.getState();
    const chat = s.channels.find((c) => c.kind === "chat" && c.graph && s.chat.some((m) => m.channelId === c.id && m.authorId !== s.me))!;
    const latest = s.chat.filter((m) => m.channelId === chat.id && !m.parentId).reduce((x, m) => (m.at > x ? m.at : x), "");
    tick();
    aPrefs.set(`chat.read.${chat.id}`, latest);
    await a.sync.flush();
    const marks = a.mock.allRequests().filter((r) => r.method === "POST" && r.path.endsWith("/markChatReadForUser"));
    expect(marks).toHaveLength(1);
    expect(marks[0]!.path).toContain(chat.graph!.id);
    await b.pull();
    expect(String(bPrefs.get(`chat.read.${chat.id}`) ?? "") >= latest).toBe(true);
  });
});

describe("Übernahme alter Werte", () => {
  it("alte lokale Gelesen-Stände gehen ins Konto, aber nie als gelesen/ungelesen an Teams", async () => {
    const probe = await harness();
    const chat = probe.store.getState().channels.find((c) => c.kind === "chat" && c.graph)!;
    const m = new Map<string, string>([["bergwork-projects:chat-read", JSON.stringify({ [chat.id]: "2020-01-01T00:00:00.000Z" })], ["bergwork-projects:theme", "light"]]);
    const storage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size; } };
    const prefs = createPrefStore(storage, "desktop", () => clock);
    // Übernahme läuft nachgeladen – der Abgleich startet absichtlich vorher
    const h = await harness({ mock: probe.mock, prefs });
    await prefs.ready;
    await h.sync.flush();
    expect(prefs.get(`chat.read.${chat.id}`)).toBe("2020-01-01T00:00:00.000Z");
    expect(h.mock.allRequests().filter((r) => /markChat(Un)?readForUser/.test(r.path))).toEqual([]);
    expect((appFile(h.mock, "chat.json") as { all: Record<string, unknown> }).all[`chat.read.${chat.id}`]).toBeTruthy();
    expect((appFile(h.mock, "ansichten.json") as { all: Record<string, { v: unknown }> }).all.theme!.v).toBe("light");
  });
});

describe("Anheften im Projektkanal folgt dem Projekt (projekt.json)", () => {
  it("auf einem Gerät angeheftet bzw. gelöst – das andere sieht es nach dem Abgleich", async () => {
    const a = await harness();
    const b = await harness({ mock: a.mock });
    const s = a.store.getState();
    const ch = s.channels.find((c) => c.kind === "channel" && c.projectId && c.graph && s.chat.some((m) => m.channelId === c.id && m.graph))!;
    const msg = s.chat.find((m) => m.channelId === ch.id && m.graph && !m.parentId)!;
    await a.change((d) => void (d.chat.find((m) => m.id === msg.id)!.pinned = { by: d.me, at: "2026-11-21T09:00:00.000Z" }));
    expect(a.sync.queue.size).toBe(0);
    await b.pull();
    expect(b.store.getState().chat.find((m) => m.id === msg.id)?.pinned).toEqual({ by: s.me, at: "2026-11-21T09:00:00.000Z" });
    await b.change((d) => void delete d.chat.find((m) => m.id === msg.id)!.pinned);
    await a.pull();
    expect(a.store.getState().chat.find((m) => m.id === msg.id)?.pinned).toBeUndefined();
  });
});

describe("Ablage am Handy/Web je Ort einmal lesen", () => {
  it("Projektordner in der Unternehmensablage (= Hauptablage): jeder Ordner wird nur einmal über Graph aufgelistet", async () => {
    const h = await harness({ onlineRoots: (s) => new Set(s.fileRoots.filter((r) => r.storage).map((r) => r.id)) });
    // Unternehmensablage = Hauptablage (Rückmeldung 20.11.2026), dann neu lesen
    h.store.applyExternal((d) => {
      const company = d.fileRoots.find((r) => r.kind === "company")!;
      company.storage = { ...d.setup!.projectsStorage };
      company.storageFrom = "main";
    });
    const s = h.store.getState();
    const projectRoots = s.fileRoots.filter((r) => r.projectId && r.storage);
    expect(projectRoots.length).toBeGreaterThan(1);
    h.mock.clearRequests();
    await h.pull();
    const listed = h.mock.requests.map((r) => /\/items\/([^/?]+)\/children/.exec(r.path)?.[1]).filter(Boolean) as string[];
    const twice = listed.filter((id, i) => listed.indexOf(id) !== i);
    // vorher (0.1.15): 536 Auflistungen für 270 Ordner, jeder Projektordner doppelt. Übrig bleibt nur die oberste
    // Ebene der Hauptablage, die die Projekterkennung (pullProjectsDrive) zusätzlich liest
    expect(listed.length).toBeGreaterThan(100);
    expect(twice.length).toBeLessThanOrEqual(1);
    // die Projekte haben trotzdem ihre Dateien (aus dem Lesen der Unternehmensablage herausgeschnitten)
    const after = h.store.getState();
    const inProject = (id: string) => after.files.filter((f) => f.rootId === id && !f.trashedAt).length;
    expect(inProject(projectRoots.find((r) => r.projectId === "p-sonnenhain")!.id)).toBeGreaterThan(0);
    expect(projectRoots.filter((r) => inProject(r.id) > 0).length).toBeGreaterThan(1);
  });
});
