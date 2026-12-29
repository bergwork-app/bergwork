import { afterEach, expect, it, vi } from "vitest";
import { seed } from "../domain/seed";
import {createMockGraph} from "./mock/server";
import {localStorageKv,mockAuth} from "./auth";
import {testStore} from "./testing";
import {startGraphSync} from "./sync";
import {ALL_WORK} from "./capabilities";
import type {State} from "../domain/types";
import {emptyState} from "./map";
import {parkedIndex} from "./account";
const people = seed().people;
const alex=people.find(p=>p.id==="u-alex")!.email, jana=people.find(p=>p.id==="u-jana")!.email;
afterEach(()=>{vi.unstubAllGlobals()});
function storeWithBackups() {
  const store = testStore(emptyState());
  const kept = new Map<string, { state: State; at: string }>();
  const forgot: string[] = [];
  const api = Object.assign(store, {
    keepBeforeReset: vi.fn(async (_reason: string, account?: string) => void (account && kept.set(account, { state: structuredClone(store.getState()), at: new Date().toISOString() }))),
    keptFor: async (account: string) => (kept.has(account) ? { at: kept.get(account)!.at } : null),
    restoreKept: async (account: string) => {
      const k = kept.get(account);
      if (!k) return false as const;
      store.startReal!(k.state);
      return "restored" as const;
    },
    forgetAccount: vi.fn(async (account: string) => void (forgot.push(account), kept.delete(account))),
  });
  return { store: api, kept, forgot };
}

it.each(["Entwurf", "Auftrag"])("Behalten → Rückfrage schließen → zweiter Entwurf und Behalten → wiederherstellen – %s", async (art) => {
  const mock = createMockGraph({});
  vi.stubGlobal("fetch", mock.fetch);
  const auth = mockAuth("https://graph.microsoft.com", alex);
  const { store } = storeWithBackups();
  const kv = localStorageKv("mit-neuem-" + art);
  let antwort: "later" | "restore" = "later";
  const dialog = vi.fn(async () => antwort);
  const sync = startGraphSync(store, { auth, kv, fetch: mock.fetch, manual: true, capabilities: ALL_WORK, decideRestore: dialog });
  async function anmelden() {
    await sync.login(); await sync.syncNow(); await sync.flush();
  }
  async function behalten() {
    await sync.logout();
    store.startReal!(emptyState());
    store.setMode("demo");
  }
  await anmelden();
  vi.stubGlobal("navigator", { onLine: false });
  store.mutate("Termin", (d) => {
    d.events.push({ id: "park", title: "Weidenweg", start: "2026-12-29T08:00:00Z", end: "2026-12-29T09:00:00Z",
      ownerId: d.me, attendeeIds: [], ...(art === "Entwurf" ? { draft: true, external: [{ name: "Gast", email: "gast@extern.example" }] } : {}) });
  });
  await sync.flush();
  await behalten();
  vi.stubGlobal("navigator", { onLine: true });
  await anmelden();
  expect(store.getState().events.some((e) => e.title === "Weidenweg")).toBe(false);
  vi.stubGlobal("navigator", { onLine: false });
  store.mutate("Zweiter Entwurf", (d) => {
    d.events.push({ id: "zweiter", title: "Lindenhain", start: "2026-12-29T12:00:00Z", end: "2026-12-29T13:00:00Z",
      ownerId: d.me, attendeeIds: [], draft: true, external: [{ name: "Gast", email: "gast@extern.example" }] });
  });
  await sync.flush();
  vi.stubGlobal("navigator", { onLine: true });
  await behalten();
  antwort = "restore";
  await anmelden();
  expect(store.getState().events.filter((e) => e.title === "Lindenhain")).toHaveLength(1);
  expect(store.getState().events.filter((e) => e.title === "Weidenweg")).toHaveLength(1);
  expect(await parkedIndex(kv)).toEqual([]);
  expect(mock.post()).toEqual([]);
  sync.stop();
});

async function fall(decideAussen?: () => Promise<"later">) {
  const mock = createMockGraph({});
  vi.stubGlobal("fetch", mock.fetch);
  const auth = mockAuth("https://graph.microsoft.com", alex);
  const { store, kept } = storeWithBackups();
  const kv = localStorageKv("sicherungen-" + Math.random());
  let antwort: "later" | "restore" | "fresh" = "later";
  const dialog = vi.fn(async () => antwort);
  let stop: (() => Promise<void>) | undefined;
  const sync = startGraphSync(store, {
    auth, kv, manual: true, capabilities: ALL_WORK, decideRestore: dialog, decideAussen,
    fetch: async (...args) => {
      const pause = stop;
      stop = undefined;
      await pause?.();
      return mock.fetch(...args);
    },
  });
  async function anmelden(wahl: typeof antwort = "later") {
    antwort = wahl;
    vi.stubGlobal("navigator", { onLine: true });
    await sync.login(); await sync.syncNow(); await sync.flush();
  }
  async function termin(id: string, title = id, draft = true) {
    vi.stubGlobal("navigator", { onLine: false });
    store.mutate("Termin", (d) => {
      d.events.push({ id, title, start: "2026-12-29T08:00:00Z", end: "2026-12-29T09:00:00Z",
        ownerId: d.me, attendeeIds: [], draft });
    });
    await sync.flush();
  }
  async function abmelden() {
    await sync.logout();
    store.startReal!(emptyState());
    store.setMode("demo");
  }
  await anmelden();
  return { mock, auth, kv, store, kept, sync, dialog, anmelden, termin, abmelden,
    anhalten: (fn: () => Promise<void>) => { stop = fn; } };
}

it("Sieben Sitzungen, derselbe Entwurf und verschiedene Fassungen", async () => {
  const h = await fall();
  for (let i = 0; i < 7; i++) {
    await h.termin("einzeln-" + i);
    await h.termin("gleich");
    await h.termin("anders", i === 6 ? "Neu" : "Alt");
    await h.abmelden();
    await h.anmelden(i === 6 ? "restore" : "later");
  }
  const s = h.store.getState();
  expect(s.events.filter(e => e.id.startsWith("einzeln-"))).toHaveLength(7);
  expect(s.events.filter(e => e.id === "gleich")).toHaveLength(1);
  expect(s.events.find(e => e.id === "anders")?.title).toBe("Neu");
  expect(s.events.some(e => e.title === "Alt" && e.draft)).toBe(true);
  expect(h.mock.post()).toEqual([]);
  h.sync.stop();
});

it("Nur die ausdrückliche Auswahl Neu beginnen verwirft alle zurückgestellten Sitzungen", async () => {
  const h = await fall();
  for (const id of ["eins", "zwei"]) {
    await h.termin(id);
    await h.abmelden();
    await h.anmelden();
  }
  expect(await parkedIndex(h.kv)).toHaveLength(2);
  await h.abmelden();
  await h.anmelden("fresh");
  expect(await parkedIndex(h.kv)).toEqual([]);
  await h.abmelden();
  await h.anmelden("restore");
  expect(h.dialog).toHaveBeenCalledTimes(3);
  expect(h.store.getState().events.some(e => ["eins", "zwei"].includes(e.id))).toBe(false);
  h.sync.stop();
});

it("Abmelden während einer laufenden Anfrage wartet vor dem Sichern", async () => {
  const h = await fall();
  let weiter!: () => void, beginnt!: () => void;
  const wartet = new Promise<void>(r => weiter = r);
  const laeuft = new Promise<void>(r => beginnt = r);
  h.anhalten(async () => { beginnt(); await wartet; });
  const lesen = h.sync.syncNow();
  await laeuft;
  await h.termin("warten");
  const aus = h.abmelden();
  await Promise.resolve();
  expect(await h.auth.account()).not.toBeNull();
  weiter();
  await Promise.all([lesen, aus]);
  await h.anmelden("restore");
  expect(h.store.getState().events.filter(e => e.id === "warten")).toHaveLength(1);
  h.sync.stop();
});

it("Volle Platte lässt Konto, Auftrag und ersten Stand unangetastet, erneutes Sichern klappt", async () => {
  const h = await fall();
  await h.termin("vorher");
  await h.abmelden();
  await h.anmelden();
  await h.termin("nachher", "Neu", false);
  h.store.keepBeforeReset.mockRejectedValueOnce(new Error("ENOSPC"));
  await expect(h.sync.logout()).rejects.toThrow();
  expect((await h.auth.account())?.email).toBe(alex);
  expect(h.sync.queue.ops.some(o => o.ref === "nachher")).toBe(true);
  expect(await parkedIndex(h.kv)).toHaveLength(1);
  await h.termin("danach", "Weiter", false);
  expect(h.sync.queue.ops.some(o => o.ref === "danach")).toBe(true);
  await h.abmelden();
  await h.anmelden("restore");
  expect(h.store.getState().events.filter(e => ["vorher","nachher","danach"].includes(e.id))).toHaveLength(3);
  h.sync.stop();
});

it("Ein anderes Konto bekommt weder Frage noch Inhalt, auch nach einem Neustart", async () => {
  const h = await fall();
  await h.termin("privat");
  await h.abmelden();
  h.sync.stop();
  const dialog = vi.fn(async () => "restore" as const);
  for (const mail of [jana, alex]) {
    const auth = mockAuth("https://graph.microsoft.com", mail);
    const sync = startGraphSync(h.store, { auth, kv: h.kv, manual: true, capabilities: ALL_WORK,
      fetch: h.mock.fetch, decideRestore: dialog });
    await sync.login(); await sync.syncNow();
    expect(h.store.getState().events.some(e => e.id === "privat")).toBe(mail === alex);
    expect(dialog).toHaveBeenCalledTimes(mail === alex ? 1 : 0);
    sync.stop();
  }
});

it("Bei abgebrochener dauerhafter Speicherung bleibt die Sicherung erhalten", async () => {
  const h = await fall();
  await h.termin("eins");
  await h.abmelden();
  h.store.persistDurably = async () => false;
  await expect(h.anmelden("restore")).rejects.toThrow();
  expect(await parkedIndex(h.kv)).toHaveLength(1);
  expect(h.mock.post()).toEqual([]);
  h.sync.stop();
});

it("Senden aus der ersten Sitzung wird nach Wiederherstellung zum Entwurf", async () => {
  const { sendMail } = await import("../domain/mail-actions");
  const h = await fall();
  vi.stubGlobal("navigator", { onLine: false });
  h.store.mutate("Mail", d => {
    sendMail(d, { mailboxId: d.mailboxes.find(b => b.ownerId === d.me)!.id,
      subject: "Abend", body: "Bis später", attachments: [],
      to: [{ name: "Gast", email: "gast@extern.example" }], cc: [], bcc: [] });
  });
  await h.sync.flush();
  expect(h.sync.queue.ops.some(o => o.kind === "mail.send")).toBe(true);
  await h.abmelden();
  await h.anmelden();
  await h.termin("neu");
  await h.abmelden();
  await h.anmelden("restore");
  expect(h.store.getState().mails.filter(m => m.subject === "Abend" && m.isDraft)).toHaveLength(1);
  expect(h.mock.post()).toEqual([]);
  h.sync.stop();
});

it("0.1.105/106 mit Journal und Bereichszeilen, danach eine neue Sitzung", async () => {
  const { readSession } = await import("./device-backups");
  const h = await fall();
  await h.termin("vorher", "Entwurf");
  const first = structuredClone(h.store.getState());
  await h.abmelden();
  const [entry] = await parkedIndex(h.kv);
  const { snapshot, ...legacy } = entry!;
  await h.kv.set("queue:parked", [legacy]);
  await h.kv.set(entry!.key + ":state", null);
  const name = "vorher-" + Math.floor(Date.parse(legacy.at) / 1000) + "-abmelden";
  h.store.sessions = async () => [name];
  h.store.readSession = async (account, folder) => {
    expect(account).toBe(legacy.account);
    expect(folder).toBe(name);
    const { events, ...rest } = first;
    const raw = JSON.stringify({ format: 1, mode: "real", state: rest, seq: 5 }) + "\n" + JSON.stringify({ k: "events", v: events });
    return readSession(raw, JSON.stringify({ seq: 6, patches: [{ op: "set", path: ["events"], value: events.map(e => e.id === "vorher" ? { ...e, title: "Altstand" } : e) }] }));
  };
  await h.anmelden();
  await h.termin("neu");
  await h.abmelden();
  await h.anmelden("restore");
  expect(h.store.getState().events.filter(e => e.title === "Altstand" || e.id === "neu")).toHaveLength(2);
  h.sync.stop();
});

it("Nach abgebrochener Übernahme wird genau einmal zu Ende wiederhergestellt", async () => {
  const h = await fall();
  await h.termin("wieder", "Termin", false);
  await h.abmelden();
  h.store.persistDurably = async () => false;
  await expect(h.anmelden("restore")).rejects.toThrow();
  h.store.persistDurably = async () => true;
  await h.anmelden();
  expect(await parkedIndex(h.kv)).toEqual([]);
  expect(h.store.getState().graph?.wiederaufnahme).toBeUndefined();
  expect(h.store.getState().events.filter(e => e.id === "wieder")).toHaveLength(1);
  expect(h.dialog).toHaveBeenCalledTimes(1);
  h.sync.stop();
});

it("Eine frühere Freigabe für Gäste gilt nach der Rückkehr nicht mehr", async () => {
  const { aussenFreigeben } = await import("../domain/aussen");
  const h = await fall();
  vi.stubGlobal("navigator", { onLine: false });
  aussenFreigeben("gast");
  h.store.mutate("Termin", d => {
    d.events.push({ id: "gast", title: "Treffen", ownerId: d.me, attendeeIds: [],
      start: "2026-12-29T08:00:00Z", end: "2026-12-29T09:00:00Z",
      external: [{ name: "Gast", email: "gast@extern.example" }] });
  });
  await h.sync.flush();
  expect(h.sync.queue.ops.some(o => o.kind === "event.create" && o.ref === "gast")).toBe(true);
  await h.abmelden();
  await h.anmelden();
  await h.termin("zweite");
  await h.abmelden();
  await h.anmelden("restore");
  expect(h.store.getState().events.filter(e => e.id === "gast")).toHaveLength(1);
  expect(h.mock.post()).toEqual([]);
  h.sync.stop();
});

it("Voller Speicher beim Verzeichniseintrag lässt keine verwaiste Warteschlange zurück", async () => {
  const h = await fall();
  await h.termin("wartend", "Wartend", false);
  const set = h.kv.set;
  let key = "";
  h.kv.set = async (k, value) => {
    if (k === "queue:parked") throw new Error("QuotaExceededError");
    if (k.startsWith("queue:parked:") && !k.endsWith(":state")) key = k;
    return set(k, value);
  };
  await expect(h.sync.logout()).rejects.toThrow();
  expect(key).not.toBe("");
  expect(await h.kv.get(key)).toBeNull();
  expect(await h.kv.get(key + ":state")).toBeNull();
  expect(h.sync.queue.ops.some(o => o.ref === "wartend")).toBe(true);
  h.sync.stop();
});

it("Ein schon in der alten Version entfernter Ordner sperrt keine jüngere Sicherung", async () => {
  const h = await fall();
  await h.termin("alt");
  await h.abmelden();
  const [entry] = await parkedIndex(h.kv);
  const { snapshot, ...legacy } = entry!;
  await h.kv.set("queue:parked", [legacy]);
  await h.kv.set(entry!.key + ":state", null);
  h.store.sessions = async () => [];
  await h.anmelden();
  await h.termin("jung");
  await h.abmelden();
  await h.anmelden("restore");
  expect(h.store.getState().events.some(e => e.id === "jung")).toBe(true);
  expect(await parkedIndex(h.kv)).toEqual([legacy]);
  h.sync.stop();
});

it("Bei einer noch offenen Einladung bleibt der unbestätigte Termin als Entwurf", async () => {
  const h = await fall();
  h.store.applyExternal(d => {
    d.events.push({ id: "frage", title: "Treffen", ownerId: d.me, attendeeIds: [],
      start: "2026-12-29T08:00:00Z", end: "2026-12-29T09:00:00Z",
      external: [{ name: "Gast", email: "gast@extern.example" }] });
  });
  expect(h.sync.queue.ops.some(o => o.ref === "frage")).toBe(false);
  await h.abmelden();
  await h.anmelden();
  await h.termin("neu");
  await h.abmelden();
  await h.anmelden("restore");
  expect(h.store.getState().events.find(e => e.id === "frage")?.draft).toBe(true);
  expect(h.mock.post()).toEqual([]);
  h.sync.stop();
});

it("Abmelden, während die Frage zur Einladung offen ist", async () => {
  let fragt!: () => void, schliessen!: () => void;
  const offen = new Promise<void>(r => fragt = r);
  const h = await fall(() => new Promise<"later">(resolve => {
    schliessen = () => resolve("later");
    fragt();
  }));
  h.store.mutate("Einladung", d => {
    d.events.push({ id: "frage", title: "Treffen", ownerId: d.me, attendeeIds: [],
      start: "2026-12-29T08:00:00Z", end: "2026-12-29T09:00:00Z",
      external: [{ name: "Gast", email: "gast@extern.example" }] });
  });
  const flush = h.sync.flush();
  await offen;
  await h.abmelden();
  schliessen();
  await flush;
  await h.anmelden("restore");
  expect(h.store.getState().events.find(e => e.id === "frage")?.draft).toBe(true);
  expect(h.mock.post()).toEqual([]);
  h.sync.stop();
});
