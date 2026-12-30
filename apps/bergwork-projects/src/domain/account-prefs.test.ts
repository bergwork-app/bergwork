import { describe, expect, it } from "vitest";
import { MIGRATED_AT, createPrefStore, deviceClassOf, groupOf } from "./account-prefs";
import { mergeIntoPrefs, mergePrefDocs, prefDoc } from "../graph/prefs-sync";

function memory(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
    map: m,
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("Einstellungen, die dem Konto folgen", () => {
  it("Gruppen: Sprache/Design/Bild-Freigaben für alle, Ansichten und Reiter je Geräteklasse, Chat eigene Datei", () => {
    expect(groupOf("lang")).toBe("lang");
    expect(groupOf("theme")).toBe("theme");
    expect(groupOf("mail.images.a@b.de")).toBe("mailImages");
    expect(groupOf("tabs.project")).toBe("tabs");
    expect(groupOf("chat.read.c1")).toBe("chat");
    expect(groupOf("tasks:mode:project")).toBe("views");
    const pc = createPrefStore(memory(), "desktop", () => Date.parse("2026-11-21T08:00:00Z"));
    pc.set("lang", "en");
    pc.set("tasks:mode:project", "table");
    pc.set("chat.read.c1", "2026-11-21T07:00:00.000Z");
    expect(prefDoc(pc, "ansichten")).toEqual({ format: 1, all: { lang: { v: "en", at: expect.any(String) } }, desktop: { "tasks:mode:project": { v: "table", at: expect.any(String) } } });
    expect(Object.keys(prefDoc(pc, "chat").all!)).toEqual(["chat.read.c1"]);
    expect(pc.dirty().sort()).toEqual(["ansichten", "chat"]);
  });

  it("Handy und PC ändern verschiedene Felder: zusammengeführt bleibt beides; dasselbe Feld – die neuere Änderung gewinnt", () => {
    let now = Date.parse("2026-11-21T08:00:00Z");
    const pc = createPrefStore(memory(), "desktop", () => now);
    const phone = createPrefStore(memory(), "phone", () => now);
    pc.set("theme", "light");
    pc.set("tasks:mode:project", "table");
    now += 1000;
    phone.set("lang", "en");
    phone.set("tasks:mode:project", "board");
    now += 1000;
    phone.set("theme", "dark");
    const file = mergePrefDocs(prefDoc(pc, "ansichten"), prefDoc(phone, "ansichten"));
    mergeIntoPrefs(pc, "ansichten", file);
    mergeIntoPrefs(phone, "ansichten", file);
    // für alle Geräte: neuere Änderung (Handy, dunkel) gewinnt, Sprache kommt dazu
    expect(pc.get("theme")).toBe("dark");
    expect(pc.get("lang")).toBe("en");
    // Ansichten je Geräteklasse: PC behält Tabelle, Handy Board
    expect(pc.get("tasks:mode:project")).toBe("table");
    expect(phone.get("tasks:mode:project")).toBe("board");
    expect(file.desktop!["tasks:mode:project"]!.v).toBe("table");
    expect(file.phone!["tasks:mode:project"]!.v).toBe("board");
  });

  it("Löschen bleibt als Grabstein und kommt nicht vom anderen Gerät zurück", () => {
    let now = Date.parse("2026-11-21T08:00:00Z");
    const a = createPrefStore(memory(), "desktop", () => now);
    const b = createPrefStore(memory(), "desktop", () => now);
    a.set("chat.draft.k", { text: "Hallo" });
    mergeIntoPrefs(b, "chat", prefDoc(a, "chat"));
    now += 1000;
    b.remove("chat.draft.k");
    mergeIntoPrefs(a, "chat", prefDoc(b, "chat"));
    expect(a.get("chat.draft.k")).toBeUndefined();
    expect(a.group("chat.draft.")).toEqual({});
  });

  it("„Nur auf diesem Gerät“: weder hochgeladen noch vom Konto überschrieben", () => {
    let now = Date.parse("2026-11-21T08:00:00Z");
    const pc = createPrefStore(memory(), "desktop", () => now);
    pc.setLocalOnly("lang", true);
    pc.set("lang", "de");
    expect(prefDoc(pc, "ansichten").all?.lang).toBeUndefined();
    now += 1000;
    mergeIntoPrefs(pc, "ansichten", { format: 1, all: { lang: { v: "en", at: new Date(now).toISOString() } } });
    expect(pc.get("lang")).toBe("de");
    pc.setLocalOnly("lang", false);
    expect(pc.dirty()).toContain("ansichten");
    expect(prefDoc(pc, "ansichten").all?.lang?.v).toBe("de");
  });

  it("übernimmt die bisherigen lokalen Werte einmal (älter als jede echte Änderung)", async () => {
    const storage = memory({
      "bergwork-projects:lang": "en",
      "bergwork-projects:theme": "light",
      "bergwork-projects:mobile-tabs": JSON.stringify({ project: ["mail", "tasks"] }),
      "bergwork-projects:mail-remote-images": JSON.stringify(["news@example.com"]),
      "bergwork-projects:chat-read": JSON.stringify({ c1: "2026-11-20T10:00:00.000Z" }),
      "bergwork-projects:chat-muted": JSON.stringify({ c2: true }),
      "bergwork-projects:chat-drafts": JSON.stringify({ "c1:": { text: "Entwurf" } }),
      "tasks:mode:project": JSON.stringify("table"),
      "cal:view:personal": JSON.stringify({ v: "month" }),
      "bergwork:projects-view": "board",
      "bergwork:insights-range-project": "all",
      "bergwork:list-filter": "company",
      "bergwork:props-peek": "1",
      "files:prefs": JSON.stringify({ view: "grid" }),
      "files:tree:personal": JSON.stringify(["quick"]),
    });
    const s = createPrefStore(storage, "desktop");
    // Sprache und Design sofort (vor dem ersten Bild), der Rest nachgeladen
    expect(s.get("lang")).toBe("en");
    expect(s.get("theme")).toBe("light");
    await s.ready;
    expect(s.get("theme")).toBe("light");
    expect(s.get("tabs.project")).toEqual(["mail", "tasks"]);
    expect(s.get("mail.images.news@example.com")).toBe(true);
    expect(s.group("chat.read.")).toEqual({ c1: "2026-11-20T10:00:00.000Z" });
    expect(s.group("chat.muted.")).toEqual({ c2: true });
    expect(s.group("chat.draft.")).toEqual({ "c1:": { text: "Entwurf" } });
    expect(s.get("tasks:mode:project")).toBe("table");
    expect(s.get("cal:view:personal")).toEqual({ v: "month" });
    expect(s.get("bergwork:projects-view")).toBe("board");
    expect(s.get("bergwork:insights-range-project")).toBe("all");
    expect(s.get("bergwork:list-filter")).toBe("company");
    expect(s.get("bergwork:props-peek")).toBe(true);
    expect(s.get("files:prefs")).toEqual({ view: "grid" });
    // aufgeklappter Baum bleibt am Gerät
    expect(s.get("files:tree:personal")).toBeUndefined();
    expect(s.dirty().sort()).toEqual(["ansichten", "chat"]);
    expect(prefDoc(s, "ansichten").all!.lang!.at).toBe(MIGRATED_AT);
    // eine echte Änderung auf einem anderen Gerät gewinnt
    mergeIntoPrefs(s, "ansichten", { format: 1, all: { lang: { v: "de", at: "2026-11-21T08:00:00.000Z" } } });
    expect(s.get("lang")).toBe("de");
    // nur einmal: der neue Speicher wird nicht erneut aus den alten Schlüsseln befüllt
    await tick();
    storage.map.set("bergwork-projects:lang", "en");
    const again = createPrefStore(storage, "desktop");
    await again.ready;
    expect(again.get("lang")).toBe("de");
  });

  it("markiert eine Datei nur sauber, wenn seit dem Schreibbeginn nichts mehr geändert wurde", () => {
    const s = createPrefStore(memory(), "desktop");
    s.set("theme", "light");
    const stamp = s.stamp("ansichten");
    s.set("lang", "en");
    s.clean("ansichten", stamp);
    expect(s.dirty()).toEqual(["ansichten"]);
    s.clean("ansichten", s.stamp("ansichten"));
    expect(s.dirty()).toEqual([]);
  });

  it("Änderungszeiten steigen je Gerät streng (gleiche Millisekunde)", () => {
    const s = createPrefStore(memory(), "desktop", () => 1_000);
    s.set("theme", "light");
    s.set("theme", "dark");
    const all = prefDoc(s, "ansichten").all!;
    expect(all.theme!.v).toBe("dark");
    mergeIntoPrefs(s, "ansichten", { format: 1, all: { theme: { v: "light", at: new Date(1_000).toISOString() } } });
    expect(s.get("theme")).toBe("dark");
  });
});

describe("Geräteklasse der Ansichten (0.1.17)", () => {
  it("Handy nur schmal und mit Finger als Hauptzeiger – ein schmales Desktop-Fenster bleibt PC", () => {
    expect(deviceClassOf(true, true)).toBe("phone");
    expect(deviceClassOf(true, false)).toBe("desktop");
    expect(deviceClassOf(false, true)).toBe("desktop");
    expect(deviceClassOf(false, false)).toBe("desktop");
  });

  it("andere Fenster derselben App: gespeicherter Stand wird übernommen, neu schmutzige Dateien gemeldet", () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    const a = createPrefStore(storage, "desktop");
    const b = createPrefStore(storage, "desktop");
    const dirty: string[] = [];
    let seen = 0;
    b.onDirty((f) => dirty.push(f));
    b.subscribe(() => (seen += 1));
    a.set("theme", "light");
    b.external(JSON.stringify({ e: a.fields(), dirty: a.dirty() }));
    expect(b.get("theme")).toBe("light");
    expect(seen).toBe(1);
    expect(dirty).toEqual(["ansichten"]);
  });

  it("Gruppen bleiben dasselbe Objekt, wenn sich nur ein anderes Feld ändert (Projektwechsel schreibt „Zuletzt“)", () => {
    const s = createPrefStore(memory(), "desktop");
    s.set("chat.read.c1", "2026-11-20T10:00:00.000Z");
    const reads = s.group("chat.read.");
    const muted = s.group("chat.muted.");
    s.set("recent.projects", ["p1"]);
    expect(s.group("chat.read.")).toBe(reads);
    expect(s.group("chat.muted.")).toBe(muted);
    s.set("chat.read.c2", "2026-11-21T10:00:00.000Z");
    expect(s.group("chat.read.")).not.toBe(reads);
    expect(s.group("chat.read.")).toEqual({ c1: "2026-11-20T10:00:00.000Z", c2: "2026-11-21T10:00:00.000Z" });
    expect(s.group("chat.muted.")).toBe(muted);
    s.remove("chat.read.c1");
    expect(s.group("chat.read.")).toEqual({ c2: "2026-11-21T10:00:00.000Z" });
    s.adopt([["all", "chat.muted.c3", { v: true, at: "2026-11-22T10:00:00.000Z" }]]);
    expect(s.group("chat.muted.")).toEqual({ c3: true });
  });
});

it("bestehende Einstellungen und lokale Anhänge gehören beim ersten Wechsel dem gebundenen Konto", async () => {
  const files = { team: [{ id: "x", name: "Tor", mime: "text/plain", size: 1 }] };
  const storage = memory({
    "bergwork-projects:prefs": JSON.stringify({ e: { all: { theme: { v: "light", at: MIGRATED_AT } } }, tags: { chat: "A" }, dirty: ["chat"] }),
    "bergwork-projects:chat-draft-files": JSON.stringify(files),
  });
  const a = createPrefStore(storage, "desktop");
  a.set("chat.draft.team", { text: "Nur A" });
  a.switchAccount("b", "a");
  expect(a.get("theme")).toBeUndefined();
  expect(a.etag("chat")).toBeUndefined();
  expect(a.dirty()).toEqual([]);
  expect(a.draftFiles()).toEqual({});
  a.set("theme", "dark");
  a.switchAccount(null, "b");
  await tick();
  const next = createPrefStore(storage, "desktop");
  next.switchAccount("a");
  expect(next.draftFiles()).toEqual(files);
  expect(next.get("chat.draft.team")).toEqual({ text: "Nur A" });
  expect(next.etag("chat")).toBe("A");
  expect(next.dirty()).toContain("chat");
  expect(JSON.stringify(prefDoc(next, "chat"))).not.toContain("Tor");
  next.switchAccount(null, "a", true);
  expect([...storage.map.values()].join("")).not.toMatch(/Nur A|Tor/);
  next.switchAccount("b");
  expect(next.get("theme")).toBe("dark");
});

it("verspätete Speicherereignisse von A erreichen B nicht", () => {
  const storage = memory();
  const a = createPrefStore(storage, "desktop");
  a.set("chat.draft.team", { text: "Nur A" });
  a.switchAccount("a");
  const b = createPrefStore(storage, "desktop");
  b.switchAccount("b", "a");
  const key = "bergwork-projects:prefs:a";
  b.external(storage.getItem(key), key);
  expect(b.get("chat.draft.team")).toBeUndefined();
  b.switchAccount("a");
  expect(b.get("chat.draft.team")).toEqual({ text: "Nur A" });
});

describe("Einstellungen vor dem nächsten Timer und zwischen Fenstern (#455)", () => {
  const key = "bergwork-projects:prefs";
  const shared = () => memory({ [key]: JSON.stringify({ e: {} }) });

  it("auch die Rückkehr zur Systemsprache bleibt samt Abgleichauftrag beim Schließen erhalten", async () => {
    const storage = shared();
    const a = createPrefStore(storage, "desktop");
    a.set("lang", "de");
    await tick();
    a.clean("ansichten", a.stamp("ansichten"));
    await tick();
    a.remove("lang");
    await Promise.resolve();
    const neu = createPrefStore(storage, "desktop");
    expect(neu.get("lang")).toBeUndefined();
    expect(neu.dirty()).toContain("ansichten");
  });

  it("zwei Fenster vor der Zustellung der Speicherereignisse behalten beide Änderungen", async () => {
    const storage = shared();
    const a = createPrefStore(storage, "desktop");
    const b = createPrefStore(storage, "desktop");
    a.set("lang", "de");
    b.set("theme", "light");
    await tick();
    const neu = createPrefStore(storage, "desktop");
    expect(neu.get("lang")).toBe("de");
    expect(neu.get("theme")).toBe("light");
  });

  it("ein verspätetes Ereignis macht eine neuere Wahl im selben Konto nicht rückgängig", async () => {
    const storage = shared();
    const a = createPrefStore(storage, "desktop");
    a.switchAccount("a");
    const b = createPrefStore(storage, "desktop");
    a.set("lang", "en");
    await tick();
    const alt = storage.getItem(key + ":a");
    b.set("lang", "de");
    await tick();
    b.external(alt, key + ":a");
    expect(b.get("lang")).toBe("de");
  });

  it("ein laufender Abgleich darf die nächste Änderung aus dem zweiten Fenster nicht quittieren", async () => {
    const storage = shared();
    const a = createPrefStore(storage, "desktop");
    a.set("theme", "light");
    await tick();
    const stamp = a.stamp("ansichten");
    const erneut: string[] = [];
    a.onDirty((f) => erneut.push(f));
    const b = createPrefStore(storage, "desktop");
    b.set("lang", "de");
    await tick();
    a.external(storage.getItem(key), key);
    a.clean("ansichten", stamp);
    await tick();
    expect(erneut).toEqual(["ansichten"]);
    expect(createPrefStore(storage, "desktop").dirty()).toContain("ansichten");
  });
});

it("eine ältere Antwort vor dem Speicherereignis bewahrt lokale Wahl und Abgleichauftrag (#455)", async () => {
  const storage = memory();
  const a = createPrefStore(storage, "desktop", () => 1000);
  await a.ready;
  a.switchAccount("a");
  a.set("theme", "light");
  await tick();
  const stamp = a.stamp("ansichten");
  const b = createPrefStore(storage, "desktop", () => 3000);
  b.set("lang", "de");
  b.setLocalOnly("theme", true);
  await tick();
  mergeIntoPrefs(a, "ansichten", { format: 1, all: { lang: { v: "en", at: new Date(2000).toISOString() } } });
  a.setEtag("ansichten", "v2");
  a.clean("ansichten", stamp);
  await tick();
  const neu = createPrefStore(storage, "desktop");
  expect(neu.get("lang")).toBe("de");
  expect(neu.localOnly("theme")).toBe(true);
  expect(neu.dirty()).toContain("ansichten");
  expect(neu.etag("ansichten")).toBe("v2");
});

it("Nur auf diesem Gerät gilt schon vor dem Speicherereignis für beide Richtungen des Abgleichs (#455)", async () => {
  const storage = memory();
  const a = createPrefStore(storage, "desktop", () => 1000);
  await a.ready;
  a.set("lang", "de");
  await tick();
  const b = createPrefStore(storage, "desktop");
  b.setLocalOnly("lang", true);
  await tick();
  expect(prefDoc(a, "ansichten").all?.lang).toBeUndefined();
  mergeIntoPrefs(a, "ansichten", { format: 1, all: { lang: { v: "en", at: new Date(2000).toISOString() } } });
  expect(a.get("lang")).toBe("de");
});

it("gekreuzte Speicherereignisse erhalten Löschungen und getrennte lokale Anhänge (#455)", async () => {
  const storage = memory();
  const a = createPrefStore(storage, "desktop", () => 1000);
  await a.ready;
  a.set("lang", "de");
  await tick();
  const b = createPrefStore(storage, "desktop", () => 1000);
  const anhang = { id: "x", name: "test.txt", mime: "text/plain", size: 1 };
  a.remove("lang");
  a.setDraftFiles({ a: [anhang] });
  b.setDraftFiles({ b: [anhang] });
  b.set("theme", "light");
  await tick();
  const neu = createPrefStore(storage, "desktop");
  expect(neu.get("lang")).toBeUndefined();
  expect(neu.get("theme")).toBe("light");
  expect(neu.draftFiles()).toEqual({ a: [anhang], b: [anhang] });
  expect(prefDoc(neu, "chat")).toEqual({ format: 1 });
});
