// Neustart der Desktop-App (Rückmeldung 26.11.2026, Spur L): Die Büro-Tag-Strecke läuft in der Web-Vorschau, die den
// Modus nicht speichert – ihr „Neustart“ ist dort ein Neubeginn (tests/buero-tag-lib.ts `restart`). Hier der echte Weg
// der installierten App: Zustand über platform/persist.ts mit `platform.kind = "tauri"` (Schnappschuss + Journal)
// speichern, Store und Abgleich neu starten wie beim App-Start, dasselbe Konto aus dem Schlüsselbund. Erwartet:
// Warteschlange wird abgearbeitet statt geleert, Tabs bleiben, nichts doppelt angelegt, Delta-Stände gehen weiter.

import { afterAll, describe, expect, it, vi } from "vitest";
import type { Envelope, Platform, StateJournal } from "../platform/types";
import type { State } from "../domain/types";

// ---------------------------------------------------------------- Desktop-Speicher (Journal wie src-tauri), im Speicher

let snap: string | null = null;
let lines: string[] = [];
let bootRaw: string | null = null;
let bootLines: string[] | null = null;
const journal: StateJournal = {
  loadSnapshot: async () => snap,
  load: async () => [...lines],
  append: async (ls) => void lines.push(...ls),
  snapshot: async (parts, seq) => {
    snap = parts.join("");
    lines = lines.filter((l) => (JSON.parse(l) as { seq: number }).seq > seq);
  },
  clear: async () => {
    snap = null;
    lines = [];
  },
};
const desktop: Platform = {
  kind: "tauri",
  caps: { localFiles: false, windowControls: false, reveal: false, mobile: false },
  info: { deviceId: "pc", hostName: "", userName: "", platform: "win32", version: "", sep: "\\", mobile: false },
  async init() {},
  async loadState() {
    return null;
  },
  async saveState() {},
  async openUrl() {},
  journal,
};
vi.mock("../platform/index", async (original) => ({
  ...(await original<typeof import("../platform/index")>()),
  platform: desktop,
  isNative: true,
  takeBootState: () => bootRaw,
  takeBootJournal: () => bootLines,
}));

// Tabs liegen im Gerätespeicher der Webview (localStorage), nicht im Zustand
const storage = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) });
vi.stubGlobal("location", { hash: "#/personal/mail", pathname: "/", search: "" });
vi.stubGlobal("history", { state: null, pushState: () => undefined, replaceState: () => undefined, back: () => undefined });

const { seed } = await import("../domain/seed");
const { addTask } = await import("../domain/tasks");
const { memoryKv } = await import("./auth");
const { dumpRequests, harness } = await import("./testing");

afterAll(() => dumpRequests());

const people = seed().people;
const FLORIAN = people.find((p) => p.id === "u-tobias")!.email;
const P = "p-uferbogen";

/** Speichern wie die App (Schnappschuss, dann Journal), danach neu laden wie beim Start: frisches Modul, Boot-Stand */
async function saveAndReload(saves: State[]): Promise<Envelope> {
  vi.resetModules();
  const persist = await import("../platform/persist");
  for (const s of saves) await persist.saveEnvelope({ format: 1, mode: "real", state: s, known: [] });
  await persist.settledSaves();
  bootRaw = snap;
  bootLines = [...lines];
  vi.resetModules();
  const fresh = await import("../platform/persist");
  return fresh.loadEnvelope()!;
}

const titles = (s: State, title: string) => s.tasks.filter((t) => t.projectId === P && !t.deleted && t.title === title);

describe("Neustart der Desktop-App: nichts geht verloren, nichts doppelt", () => {
  it("Warteschlange (offline, verlorene Antwort, Umbenennen), Tabs und Delta-Stände überstehen den Neustart", async () => {
    const kv = memoryKv();
    const before = await harness({ user: FLORIAN, kv });
    const mock = before.mock;
    const deltaKey = `delta:${FLORIAN.toLowerCase()}`;
    const deltas = await kv.get<Record<string, string>>(deltaKey);
    expect(Object.keys(deltas ?? {}).length).toBeGreaterThan(0);

    // offen beim Beenden: (1) neue Aufgabe ohne Netz, (2) neue Aufgabe, deren Antwort verloren ging (in Planner schon
    // angelegt), (3) Umbenennen einer schon abgeglichenen Aufgabe ohne Netz – (3) kann nur die Warteschlange retten,
    // Neuanlagen ohne Graph-ID reiht der Start ohnehin wieder ein (sync.ts `pendingCreates`)
    mock.inject({ method: "POST", path: /^\/planner\/tasks$/, status: 0 });
    await before.change((d) => void addTask(d, { projectId: P, title: "Offline notiert" }));
    mock.inject({ method: "POST", path: /^\/planner\/tasks$/, status: 504, after: true });
    await before.change((d) => void addTask(d, { projectId: P, title: "Antwort verloren" }));
    expect([...mock.tenant.tasks.values()].filter((t) => t.title === "Antwort verloren")).toHaveLength(1);
    const synced = before.store.getState().tasks.find((t) => t.projectId === P && !t.deleted && t.graph?.id)!;
    mock.inject({ method: "PATCH", path: /^\/planner\/tasks\//, status: 0, times: 5 });
    await before.change((d) => void (d.tasks.find((t) => t.id === synced.id)!.title = "Umbenannt offline"));
    const kinds = before.sync.queue.ops.map((o) => o.kind);
    expect(kinds).toContain("task.create");
    expect(kinds, JSON.stringify(kinds)).toContain("task.patch");

    // offene Tabs (Hauptfenster): ein Projekt, ein Ordner-Ort
    vi.resetModules();
    const tabs1 = await import("../store/tabs");
    tabs1.openTab({ scope: "personal", projectId: P });
    tabs1.openTab({ scope: "company", projectId: null });
    tabs1.flushTabs();
    const tabIds = tabs1.getTabs().tabs.map((t) => t.id);

    // App beendet: Zustand wie gespeichert; Neustart lädt ihn mit Modus
    const env = await saveAndReload([before.store.getState()]);
    expect(env.mode).toBe("real");
    expect(env.state.graph?.account?.email.toLowerCase()).toBe(FLORIAN.toLowerCase());
    expect(env.state.graph?.lastSync).toBeTruthy();

    // Netz wieder da; neuer Abgleich mit demselben Konto, derselben Warteschlange und denselben Delta-Ständen
    const requestsBefore = mock.allRequests().length;
    const after = await harness({ user: FLORIAN, kv, mock, initial: env.state });
    // kein Neubeginn: der Stand ist derselbe (nicht geleert und neu gelesen)
    expect(after.store.getState().projects.map((p) => p.id).sort()).toEqual(env.state.projects.map((p) => p.id).sort());
    for (let i = 0; i < 12 && after.sync.queue.size; i += 1) {
      for (const o of after.sync.queue.ops) o.nextAt = 0;
      await after.sync.flush();
    }
    expect(after.sync.queue.size).toBe(0);
    await after.pull();
    // jede neue Aufgabe genau einmal in Planner und lokal, mit derselben ID
    for (const title of ["Offline notiert", "Antwort verloren"]) {
      const inPlanner = [...mock.tenant.tasks.values()].filter((t) => t.title === title);
      expect(inPlanner, title).toHaveLength(1);
      expect(titles(after.store.getState(), title), title).toHaveLength(1);
      expect(titles(after.store.getState(), title)[0]!.graph?.id, title).toBe(inPlanner[0]!.id);
    }
    // das Umbenennen kam aus der gespeicherten Warteschlange an (ein Neubeginn hätte es verworfen)
    expect(mock.tenant.tasks.get(synced.graph!.id)?.title).toBe("Umbenannt offline");
    expect(after.store.getState().tasks.find((t) => t.id === synced.id)?.title).toBe("Umbenannt offline");
    // Delta-Stände weitergeführt: die Postfach-Abfragen nach dem Neustart setzen am gespeicherten Link an
    const mailReads = mock.allRequests().slice(requestsBefore).filter((r) => r.method === "GET" && /\/messages\/delta/.test(r.path));
    expect(mailReads.length).toBeGreaterThan(0);
    expect(mailReads.every((r) => /deltatoken|skiptoken/i.test(r.path))).toBe(true);

    // Tabs: nach dem Neustart dieselben, keiner als „Projekt nicht mehr da“ geschlossen
    vi.resetModules();
    const tabs2 = await import("../store/tabs");
    expect(tabs2.getTabs().tabs.map((t) => t.id)).toEqual(tabIds);
    expect(tabs2.pruneTabs(new Set(after.store.getState().projects.map((p) => p.id)))).toEqual([]);
    expect(mock.violations ?? []).toEqual([]);
  });

  it("ohne Neustart: Antwort beim Anlegen verloren, ein Abgleich kommt vor dem nächsten Versuch – nicht doppelt", async () => {
    const h = await harness({ user: FLORIAN });
    h.mock.inject({ method: "POST", path: /^\/planner\/tasks$/, status: 504, after: true });
    await h.change((d) => void addTask(d, { projectId: P, title: "Antwort weg, Abgleich zuerst" }));
    expect(h.sync.queue.ops.find((o) => o.kind === "task.create")?.unknown).toBe(true);
    // der Abgleich im Hintergrund liest Planner, bevor die Warteschlange es wieder versucht
    await h.pull();
    expect(titles(h.store.getState(), "Antwort weg, Abgleich zuerst")).toHaveLength(1);
    for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
      for (const o of h.sync.queue.ops) o.nextAt = 0;
      await h.sync.flush();
    }
    await h.pull();
    const inPlanner = [...h.mock.tenant.tasks.values()].filter((t) => t.title === "Antwort weg, Abgleich zuerst");
    expect(inPlanner).toHaveLength(1);
    expect(titles(h.store.getState(), "Antwort weg, Abgleich zuerst").map((t) => t.graph?.id)).toEqual([inPlanner[0]!.id]);
  });

  it("zwei Konten: Kollege legt gleichnamig an, während meine Antwort verloren ging – zwei Aufgaben, je richtig zugeordnet", async () => {
    const MARTIN = people.find((p) => p.id === "u-alex")!.email;
    const florian = await harness({ user: FLORIAN });
    const martin = await harness({ mock: florian.mock, user: MARTIN });
    const mock = florian.mock;
    const title = "Absteckung prüfen";
    const flushAll = async (h: typeof florian) => {
      for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
        for (const o of h.sync.queue.ops) o.nextAt = 0;
        await h.sync.flush();
      }
    };
    // ich lege an, zuerst ohne Netz (eingereiht) …
    mock.inject({ method: "POST", path: /^\/planner\/tasks$/, status: 0 });
    await florian.change((d) => void addTask(d, { projectId: P, title }));
    // … dazwischen legt Martin im selben Plan eine gleichnamige an (sie steht in Planner vor meiner)
    await martin.change((d) => void addTask(d, { projectId: P, title }));
    // mein nächster Versuch legt an, die Antwort geht verloren
    mock.inject({ method: "POST", path: /^\/planner\/tasks$/, status: 504, after: true });
    for (const o of florian.sync.queue.ops) o.nextAt = 0;
    await florian.sync.flush();
    expect(florian.sync.queue.ops.find((o) => o.kind === "task.create")?.unknown).toBe(true);
    // Abgleich vor dem nächsten Versuch, dann der Versuch, dann noch einmal lesen (beide Geräte)
    await florian.pull();
    await flushAll(florian);
    await florian.pull();
    await martin.pull();

    const meId = florian.store.getState().people.find((p) => p.id === florian.store.getState().me)!.graph!.id;
    const inPlanner = [...mock.tenant.tasks.values()].filter((t) => t.title === title);
    // keine Doppelanlage meiner: genau zwei in Planner, je eine von mir und von Martin
    expect(inPlanner).toHaveLength(2);
    const mine = inPlanner.find((t) => (t.createdBy as { user: { id: string } }).user.id.toLowerCase() === meId.toLowerCase())!;
    const his = inPlanner.find((t) => t !== mine)!;
    expect(mine).toBeTruthy();
    expect(his).toBeTruthy();
    for (const h of [florian, martin]) {
      const local = titles(h.store.getState(), title);
      expect(local.map((t) => t.graph?.id).sort()).toEqual([mine.id, his.id].sort());
    }
    // meine lokale Aufgabe hängt an meiner, nicht an seiner
    const ownLocal = florian.store.getState().tasks.find((t) => t.title === title && t.createdBy === florian.store.getState().me && !t.deleted);
    expect(ownLocal?.graph?.id).toBe(mine.id);
  });
});

