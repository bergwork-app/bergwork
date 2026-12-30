// Prüfung An-/Abmeldung & Rollen (20.11.2026, ~/Workspace/projects-pruefung-anmeldung.md) – je Befund ein Block, im
// echten Modus gegen den Mock-Graph. Die Rust-Seite (Token je Konto, Rückfall auf .default, Abbrechen, Sperre, wids) hat
// ihre Tests in src-tauri/src/auth/tests.rs.

import { afterEach, describe, expect, it, vi } from "vitest";
import { getActivities, resetActivities } from "../platform/activity";
import { seed } from "../domain/seed";
import type { State } from "../domain/types";
import { canManageCompany, stewardGone } from "../domain/onboarding";
import { canTakeOver, takeoverOffer } from "../domain/einrichtung";
import { memoryKv, mockAuth } from "./auth";
import { ALL_WORK } from "./capabilities";
import { createGraphHttp } from "./http";
import { emptyState } from "./map";
import { createMockGraph, type MockGraph } from "./mock/server";
import { OpQueue, AUTH_PAUSE_MS } from "./queue";
import { accountKey, parkedIndex } from "./account";
import { bindingProblem, startGraphSync, type StoreApi } from "./sync";
import { testStore } from "./testing";
import { pickTeam } from "./pull";
import type { GraphAccountInfo, GraphAuthProvider, GraphResponse, GraphTransport, KeyValueStore } from "./types";
import { noticeText } from "../shell/AccountBanner";
import { anmeldungDe, anmeldungEn } from "../i18n/anmeldung";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const ALEX = mail("u-alex");
const JANA = mail("u-jana");
const GLOBAL_ADMIN = "62e90394-69f5-4237-9190-012177145e10";
const meOf = (s: State) => s.people.find((p) => p.id === s.me)!;

afterEach(() => vi.unstubAllGlobals());

interface StartOptions {
  user?: string;
  mock?: MockGraph;
  store?: ReturnType<typeof testStore> & Partial<StoreApi>;
  kv?: KeyValueStore;
  capabilities?: typeof ALL_WORK;
  decideRestore?: Parameters<typeof startGraphSync>[1]["decideRestore"];
  /** Konto anpassen (z. B. Verzeichnisrollen aus wids) */
  account?: (a: GraphAccountInfo) => GraphAccountInfo;
}

/** Abgleich im echten Modus gegen den Mock; `ctl.tokenError` lässt das Token scheitern, `ctl.clock` ist die Uhr */
async function start(opts: StartOptions = {}) {
  const mock = opts.mock ?? createMockGraph({});
  const store = opts.store ?? testStore(emptyState());
  const kv = opts.kv ?? memoryKv();
  const ctl = { tokenError: undefined as string | undefined, clock: Date.now(), account: opts.account ?? ((a: GraphAccountInfo) => a) };
  const base = mockAuth("https://graph.microsoft.com", opts.user);
  const real = globalThis.fetch;
  const withFetch = async <T,>(fn: () => Promise<T>) => {
    globalThis.fetch = mock.fetch;
    try {
      return await fn();
    } finally {
      globalThis.fetch = real;
    }
  };
  const auth = {
    ...base,
    login: async () => ctl.account(await withFetch(() => base.login())),
    token: (f) => (ctl.tokenError ? Promise.reject(new Error(ctl.tokenError)) : withFetch(() => base.token(f))),
    account: async () => {
      const a = await base.account();
      return a ? ctl.account(a) : null;
    },
    refreshScopes: async () => ctl.account((await withFetch(() => base.refreshScopes!()))!),
  } as GraphAuthProvider & Required<Pick<GraphAuthProvider, "refreshScopes" | "decideSwitch">>;
  const sync = startGraphSync(store, { auth, kv, fetch: mock.fetch, manual: true, firstMailWindowDays: 0, sendDelayMs: 0, capabilities: opts.capabilities, decideRestore: opts.decideRestore, now: () => ctl.clock });
  await sync.login();
  await sync.syncNow();
  return { mock, store, kv, sync, ctl, auth, withFetch };
}

/** neuer Termin im Zustand (wird zu event.create) */
function addEvent(store: ReturnType<typeof testStore>, id: string, title: string) {
  store.mutate("Test", (d) => void d.events.push({ id, ownerId: d.me, title, start: new Date().toISOString(), end: new Date(Date.now() + 3_600_000).toISOString(), attendeeIds: [] }));
}
const settle = () => new Promise((r) => setTimeout(r, 300));
const eventsNamed = (mock: MockGraph, address: string, title: string) => [...mock.mailbox(address).events.values()].filter((e) => e.subject === title);

// ---------------------------------------------------------------- Befund 1: pausieren statt verwerfen

describe("Befund 1 – Token- und Netzfehler pausieren, nichts wird verworfen", () => {
  it("Token fehlt (abgemeldet/abgelaufen): Änderung wartet als „Anmeldung nötig“, danach geht sie raus", async () => {
    const h = await start();
    h.ctl.tokenError = "interaction_required: Kein Refresh-Token";
    addEvent(h.store, "ev-auth", "Wartet auf Anmeldung");
    await settle();
    const sum = await h.sync.flush();
    expect(sum?.auth).toMatch(/interaction_required/);
    expect(sum?.failed).toBe(0);
    expect(h.sync.queue.size).toBe(1);
    expect(h.sync.queue.ops[0]).toMatchObject({ attempts: 0, paused: "auth" });
    expect(h.store.getState().graph?.paused).toBe("auth");
    // nicht im 0,5-s-Takt gegen Entra: vor Ablauf der Pause kein neuer Versuch
    await h.sync.flush();
    expect(h.sync.queue.ops[0]!.attempts).toBe(0);
    // stundenlang ohne Anmeldung: bleibt
    for (let i = 0; i < 12; i += 1) {
      h.ctl.clock += AUTH_PAUSE_MS * 10;
      await h.sync.flush();
    }
    expect(h.sync.queue.size).toBe(1);
    expect(h.store.getState().events.find((e) => e.id === "ev-auth")?.graph?.conflict).toBeUndefined();
    // wieder angemeldet → raus, genau einmal
    h.ctl.tokenError = undefined;
    h.ctl.clock += AUTH_PAUSE_MS + 1;
    await h.sync.flush();
    expect(h.sync.queue.size).toBe(0);
    expect(eventsNamed(h.mock, ALEX, "Wartet auf Anmeldung")).toHaveLength(1);
    expect(h.store.getState().graph?.paused).toBeUndefined();
  });

  it("Anmeldedienst/Netz weg (Token-Fehler ohne Anmeldebezug) = keine Verbindung, ebenfalls nur Pause", async () => {
    const h = await start();
    h.ctl.tokenError = "Anmeldedienst nicht erreichbar: dns error";
    addEvent(h.store, "ev-dns", "Ohne Netz");
    await settle();
    const sum = await h.sync.flush();
    expect(sum?.offline).toBeTruthy();
    expect(h.sync.queue.ops[0]).toMatchObject({ attempts: 0, paused: "offline" });
    expect(h.store.getState().graph?.paused).toBe("offline");
  });

  it("erster erfolgreicher Abruf hebt die Netzpause auch während der Wiederholfrist auf", async () => {
    resetActivities();
    const h = await start({ capabilities: ALL_WORK });
    const waiting = () => getActivities().find((a) => a.key === "queue")?.waiting;
    h.ctl.tokenError = "network";
    addEvent(h.store, "ev-net", "Netztest");
    await h.sync.flush();
    expect(h.store.getState().graph?.paused).toBe("offline");
    expect(waiting()).toBeTruthy();
    await h.sync.flush();
    expect(h.store.getState().graph?.paused).toBe("offline");
    h.ctl.tokenError = undefined;
    expect((await h.sync.transport.request({ method: "GET", path: "/me" })).status).toBe(200);
    expect(h.sync.queue.size).toBe(1);
    expect(h.store.getState().graph?.paused).toBeUndefined();
    expect(waiting()).toBeUndefined();
    await h.sync.flush();
    expect(h.store.getState().graph?.paused).toBeUndefined();
    expect(waiting()).toBeUndefined();
    h.ctl.tokenError = "network";
    h.ctl.clock += 60_000;
    await h.sync.flush();
    expect(h.store.getState().graph?.paused).toBe("offline");
    expect(waiting()).toBeTruthy();
    h.sync.stop();
  });

  it("Netz weg (status 0) über Stunden: nie verworfen, zählt keine Versuche; danach ohne Doppel angelegt", async () => {
    const h = await start({ capabilities: ALL_WORK });
    addEvent(h.store, "ev-off", "Offline angelegt");
    await settle();
    h.ctl.tokenError = "x"; // Abgleich selbst nicht senden lassen
    await h.sync.flush();
    h.ctl.tokenError = undefined;
    // Warteschlange direkt mit einem Transport ohne Netz (wie fetch → TypeError), ohne echte Wartezeiten
    const q = h.sync.queue;
    const offline: GraphTransport = { request: async () => ({ status: 0, headers: {}, body: { error: { code: "network", message: "Failed to fetch" } } }) as GraphResponse };
    let clock = h.ctl.clock;
    const hooks = (t: GraphTransport) => ({ context: () => ({ t, state: h.store.getState(), caps: ALL_WORK }), apply: (fn: (d: State) => void) => h.store.applyExternal(fn), now: () => clock });
    for (let i = 0; i < 30; i += 1) {
      clock += 10 * 60_000;
      const sum = await q.run(hooks(offline));
      expect(sum.failed).toBe(0);
    }
    expect(q.size).toBe(1);
    expect(q.ops[0]).toMatchObject({ attempts: 0, paused: "offline" });
    expect(q.ops[0]!.pauses).toBeGreaterThan(20);
    expect(h.store.getState().sync.some((x) => /nicht übertragen|not transferred/i.test(x.text))).toBe(false);
    // Netz wieder da
    clock += 10 * 60_000;
    const sum = await q.run(hooks(h.sync.transport));
    expect(sum.done).toBe(1);
    expect(eventsNamed(h.mock, ALEX, "Offline angelegt")).toHaveLength(1);
  });

  it("Microsoft gestört (503) länger als 8 Versuche: sichtbar „versucht es weiter“, nicht verworfen, danach Marke weg", async () => {
    const h = await start({ capabilities: ALL_WORK });
    // vorhandenen Termin ändern (Eintrag mit Graph-ID trägt die Marke)
    const ev = h.store.getState().events.find((e) => e.graph?.id && e.ownerId === h.store.getState().me && !e.attendeeIds.length && !e.external?.length)!;
    h.ctl.tokenError = "x";
    h.store.mutate("Test", (d) => void (d.events.find((e) => e.id === ev.id)!.title = "Geändert bei Störung"));
    await settle();
    await h.sync.flush();
    h.ctl.tokenError = undefined;
    const q = h.sync.queue;
    const broken: GraphTransport = { request: async () => ({ status: 503, headers: {}, body: { error: { code: "serviceUnavailable", message: "x" } } }) as GraphResponse };
    let clock = h.ctl.clock;
    const hooks = (t: GraphTransport) => ({ context: () => ({ t, state: h.store.getState(), caps: ALL_WORK }), apply: (fn: (d: State) => void) => h.store.applyExternal(fn), now: () => clock });
    for (let i = 0; i < 12; i += 1) {
      clock += 20 * 60_000;
      await q.run(hooks(broken));
    }
    expect(q.size).toBe(1);
    expect(h.store.getState().events.find((e) => e.id === ev.id)!.graph?.conflict?.text).toMatch(/versucht es weiter|keeps trying/);
    clock += 20 * 60_000;
    await q.run(hooks(h.sync.transport));
    expect(q.size).toBe(0);
    expect(h.store.getState().events.find((e) => e.id === ev.id)!.graph?.conflict).toBeUndefined();
  });

  it("offline gemeldet (navigator.onLine = false): nichts wird gesendet, Hinweis „wartet“", async () => {
    const h = await start({ capabilities: ALL_WORK });
    addEvent(h.store, "ev-nav", "Erst online");
    await settle();
    vi.stubGlobal("navigator", { onLine: false });
    const before = h.mock.allRequests().length;
    expect(await h.sync.flush()).toBeNull();
    expect(h.mock.allRequests().length).toBe(before);
    expect(h.store.getState().graph?.paused).toBe("offline");
    // meldet die Webview fälschlich „offline“: nach 5 min trotzdem ein Versuch (hier klappt er)
    h.ctl.clock += 5 * 60_000 + 1;
    await h.sync.flush();
    expect(eventsNamed(h.mock, ALEX, "Erst online")).toHaveLength(1);
    vi.unstubAllGlobals();
  });

  it("Transport: Token-Fehler kommt als Antwort statt Ausnahme (vorher → „failed“ und verworfen)", async () => {
    const t = createGraphHttp({ baseUrl: "https://graph.microsoft.com/v1.0", getToken: async () => Promise.reject(new Error("admin_consent_required: AADSTS65001")), fetch: (async () => new Response("{}")) as typeof fetch });
    expect((await t.request({ method: "GET", path: "/me" })).status).toBe(401);
    const n = createGraphHttp({ baseUrl: "https://graph.microsoft.com/v1.0", getToken: async () => Promise.reject(new Error("Anmeldedienst nicht erreichbar")), fetch: (async () => new Response("{}")) as typeof fetch });
    expect((await n.request({ method: "POST", path: "/me/events", body: {} })).status).toBe(0);
    // Verbindung reißt mitten in der Antwort ab (Abnahme 0.1.15): Antwort status 0 statt Ausnahme („failed“)
    const torn = new Response(new ReadableStream({ pull: (c) => c.error(new TypeError("network error")) }), { status: 200, headers: { "content-type": "application/json" } });
    const m = createGraphHttp({ baseUrl: "https://graph.microsoft.com/v1.0", getToken: async () => "t", fetch: (async () => torn) as typeof fetch });
    expect((await m.request({ method: "POST", path: "/me/events", body: {} })).status).toBe(0);
  });
});

// ---------------------------------------------------------------- Befund 2: Rechte zurückgenommen

describe("Befund 2 – IT nimmt Rechte zurück", () => {
  it("weniger Berechtigungen nach dem Erneuern: Fähigkeiten neu, Hinweis mit Bereichen, Abgleich läuft weiter", async () => {
    const h = await start({ user: ALEX });
    expect(h.sync.status().capabilities!.teamMembers).toBe(true);
    // IT entzieht die Admin-Freigabe; Rust erneuert dann mit .default und das Konto hat weniger Berechtigungen
    await h.mock.fetch(new Request("https://graph.microsoft.com/mock/consent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ granted: false }) }));
    await h.withFetch(() => h.auth.token(true));
    await h.sync.syncNow();
    const notice = h.store.getState().graph?.notices?.find((n) => n.kind === "revoked");
    expect(notice?.items).toContain("TeamMember.Read.All");
    expect(noticeText(notice!)).toMatch(/Teams/);
    expect(h.sync.status().capabilities!.teamMembers).toBe(false);
    expect(h.sync.status().account!.scopes).not.toContain("TeamMember.Read.All");
    expect(h.store.getState().graph?.lastSync).toBeTruthy();
  });

  it("„Neu prüfen“ (refreshAccess) meldet Zurückgenommenes ebenso", async () => {
    const h = await start({ user: ALEX });
    await h.mock.fetch(new Request("https://graph.microsoft.com/mock/consent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ granted: false }) }));
    await h.sync.refreshAccess();
    expect(h.store.getState().graph?.notices?.some((n) => n.kind === "revoked")).toBe(true);
  });
});

// ---------------------------------------------------------------- Befund 3: Abmelden in Meine Einstellungen

describe("Befund 3 – Abmelden in Meine Einstellungen ist echtes Abmelden", () => {
  it("Meine Einstellungen › Konto nutzt denselben Weg wie das Kontomenü", async () => {
    const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as { readFileSync(p: string, e: string): string };
    const dir = new URL("../", import.meta.url).pathname;
    const settings = fs.readFileSync(`${dir}features/onboarding/PersonalSetupDialog.tsx`, "utf8");
    const titlebar = fs.readFileSync(`${dir}shell/TitleBar.tsx`, "utf8");
    expect(settings).toMatch(/import \{ signOut \} from "..\/..\/shell\/sign-out"/);
    expect(settings).not.toMatch(/\(d\) => void \(d\.signedIn = false\)/);
    expect(titlebar).toMatch(/import\("\.\/sign-out"\)\.then\(\(m\) => m\.signOut\(\)\)/);
  });
});

// ---------------------------------------------------------------- Befund 4/6: Konto über Objekt-ID + Mandant

describe("Befund 6 – Bindung an Objekt-ID + Mandant statt Adresse", () => {
  const s = (bound: { email: string; tenantId: string; userId?: string }) => {
    const x = emptyState();
    x.graph = { pending: 0, account: { name: "A", ...bound } };
    return x;
  };
  const acct = (email: string, userId: string, tenantId = "t-1"): GraphAccountInfo => ({ name: "A", email, tenantId, userId, scopes: [] });
  it("geänderte Adresse (UPN/Domain) = dasselbe Konto, kein Neubeginn", () => {
    expect(bindingProblem(s({ email: "alex@alt.example", tenantId: "t-1", userId: "oid-a" }), "real", acct("alex@neu.example", "oid-a"))).toBeNull();
  });
  it("andere Objekt-ID = anderes Konto, anderer Mandant = anderer Mandant", () => {
    expect(bindingProblem(s({ email: "alex@x.example", tenantId: "t-1", userId: "oid-a" }), "real", acct("alex@x.example", "oid-b"))).toBe("anderes-konto");
    expect(bindingProblem(s({ email: "alex@x.example", tenantId: "t-1", userId: "oid-a" }), "real", acct("alex@x.example", "oid-a", "t-2"))).toBe("anderer-mandant");
  });
  it("Stand ohne Objekt-ID (bis 0.1.11) weiter über die Adresse", () => {
    expect(bindingProblem(s({ email: "alex@x.example", tenantId: "t-1" }), "real", acct("ALEX@x.example", "oid-a"))).toBeNull();
    expect(bindingProblem(s({ email: "alex@x.example", tenantId: "t-1" }), "real", acct("it@x.example", "oid-a"))).toBe("anderes-konto");
  });
  it("Abgleich schreibt die Objekt-ID in den Stand", async () => {
    const h = await start();
    const bound = h.store.getState().graph!.account!;
    expect(bound.userId).toBe(h.sync.status().account!.userId);
  });
});

// ---------------------------------------------------------------- Befund 5: Abmelden lässt nichts liegen / bietet wieder an

/** Teststore mit Sicherungen je Konto (wie src-tauri statefile keep/kept_for/restore) */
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

describe("Befund 5 – Abmelden: behalten oder löschen, Geparktes wird demselben Konto wieder angeboten", () => {
  it("Abmelden (behalten) → wieder anmelden → „Wiederherstellen“ überträgt die Änderung", async () => {
    const b = storeWithBackups();
    const decideRestore = vi.fn(async () => "restore" as const);
    const kv = memoryKv();
    const h = await start({ store: b.store, kv, decideRestore, capabilities: ALL_WORK });
    const owner = h.sync.status().account!;
    h.ctl.tokenError = "interaction_required: abgelaufen";
    addEvent(h.store, "ev-park", "Vor dem Abmelden");
    await settle();
    await h.sync.flush();
    expect(h.sync.queue.size).toBe(1);
    await h.sync.logout();
    expect(b.store.keepBeforeReset).toHaveBeenCalledWith("abmelden", accountKey(owner));
    expect((await parkedIndex(kv)).map((p) => p.account)).toEqual([accountKey(owner)]);
    // abgemeldet: Beispieldaten, dann dasselbe Konto wieder
    b.store.setMode("demo");
    b.store.startReal!(emptyState());
    b.store.setMode("demo");
    h.ctl.tokenError = undefined;
    await h.sync.login();
    expect(decideRestore).toHaveBeenCalledWith(expect.objectContaining({ email: owner.email, pending: 1 }));
    expect(h.store.getState().events.some((e) => e.id === "ev-park")).toBe(true);
    await h.sync.flush();
    expect(eventsNamed(h.mock, ALEX, "Vor dem Abmelden")).toHaveLength(1);
    expect(await parkedIndex(kv)).toEqual([]);
  });

  it("„Neu beginnen“: nichts eingespielt, Geparktes nicht noch einmal angeboten", async () => {
    const b = storeWithBackups();
    const decideRestore = vi.fn(async () => "fresh" as const);
    const kv = memoryKv();
    const h = await start({ store: b.store, kv, decideRestore, capabilities: ALL_WORK });
    h.ctl.tokenError = "interaction_required";
    addEvent(h.store, "ev-fresh", "Nicht wiederhergestellt");
    await settle();
    await h.sync.flush();
    await h.sync.logout();
    b.store.setMode("demo");
    h.ctl.tokenError = undefined;
    await h.sync.login();
    expect(decideRestore).toHaveBeenCalledTimes(1);
    expect(h.store.getState().events.some((e) => e.id === "ev-fresh")).toBe(false);
    expect(await parkedIndex(kv)).toEqual([]);
  });

  it("Abmelden und Daten löschen: Geparktes, Zwischenstände und Sicherungen dieses Kontos weg", async () => {
    const b = storeWithBackups();
    const decideRestore = vi.fn(async () => "restore" as const);
    const kv = memoryKv();
    const h = await start({ store: b.store, kv, decideRestore, capabilities: ALL_WORK });
    const owner = h.sync.status().account!;
    h.ctl.tokenError = "interaction_required";
    addEvent(h.store, "ev-wipe", "Weg damit");
    await settle();
    await h.sync.flush();
    await h.sync.logout({ wipe: true });
    expect(b.store.forgetAccount).toHaveBeenCalledWith(accountKey(owner));
    expect(await parkedIndex(kv)).toEqual([]);
    expect(await kv.get(`delta:${owner.email.toLowerCase()}`)).toBeNull();
    b.store.setMode("demo");
    h.ctl.tokenError = undefined;
    await h.sync.login();
    expect(decideRestore).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------- Befund 7/15: Teamrollen

describe("Befund 7 – Teamrollen folgen Microsoft 365", () => {
  it("aus dem Team entfernt: Rolle der anderen fällt weg (Mitglieder gelesen), eigene Rolle mit Hinweis", async () => {
    const mock = createMockGraph({});
    const jana = await start({ mock, user: JANA, capabilities: ALL_WORK });
    const alexId = [...mock.tenant.users.values()].find((u) => u.mail.toLowerCase() === ALEX.toLowerCase())!.id;
    expect(jana.store.getState().people.find((p) => p.graph?.id === alexId)!.msRoles).toContain("team-owner");
    mock.tenant.team!.members = mock.tenant.team!.members.filter((m) => m.userId !== alexId);
    await jana.sync.syncNow();
    let s = jana.store.getState();
    expect(s.people.find((p) => p.graph?.id === alexId)!.msRoles ?? []).not.toContain("team-owner");
    expect(s.graph?.teamRolesAt).toBeTruthy();
    // Jana selbst raus: Team fehlt unter /me/joinedTeams → eigene Teamrolle zurück + Hinweis
    const janaId = jana.sync.status().account!.userId;
    expect(meOf(s).msRoles).toContain("team-member");
    mock.tenant.team!.members = mock.tenant.team!.members.filter((m) => m.userId !== janaId);
    await jana.sync.syncNow();
    s = jana.store.getState();
    expect(meOf(s).msRoles ?? []).not.toContain("team-member");
    const n = s.graph?.notices?.find((x) => x.kind === "team");
    expect(n).toBeTruthy();
    expect(noticeText(n!)).toMatch(/nicht mehr Mitglied|no longer a member/);
  });

  it("Befund 15: gelöschtes Team + neues gleichnamiges wird nicht still übernommen (kein Namensabgleich)", () => {
    const ctx = { teamName: "Vermessungsbüro Muster" } as Parameters<typeof pickTeam>[0];
    const teams = [{ id: "team-neu", displayName: "Vermessungsbüro Muster" }];
    expect(pickTeam(ctx, teams, "team-alt", undefined)).toBeUndefined();
    // auch nicht über das Team, in dem die Einrichtung lag, wenn ein anderes gewählt war
    expect(pickTeam(ctx, teams, "team-alt", "team-neu")).toBeUndefined();
    expect(pickTeam(ctx, teams, "team-neu", undefined)?.id).toBe("team-neu");
    // ältere Stände ohne gewähltes Team: das Team der Ablage
    expect(pickTeam(ctx, teams, undefined, "team-neu")?.id).toBe("team-neu");
  });
});

// ---------------------------------------------------------------- Befund 8: Globaler Admin, Verwalter weg

describe("Befund 8 – Globaler Admin über wids, Übernahme wenn der Verwalter weg ist", () => {
  it("wids mit Globalem Admin → Rolle; Rolle entzogen → weg und Hinweis; ohne Claim bleibt alles", async () => {
    let roles: string[] | undefined = [GLOBAL_ADMIN];
    const h = await start({ user: JANA, capabilities: ALL_WORK, account: (a) => ({ ...a, ...(roles ? { directoryRoles: roles } : {}) }) });
    expect(meOf(h.store.getState()).msRoles).toContain("global-admin");
    roles = ["b79fbf4d-3ef9-4689-8143-76b194e85509"];
    await h.sync.syncNow();
    expect(meOf(h.store.getState()).msRoles ?? []).not.toContain("global-admin");
    const n = h.store.getState().graph?.notices?.find((x) => x.kind === "role");
    expect(n?.items).toContain("global-admin");
    // Claim fehlt (Manifest nicht geändert): unbekannt – nichts ändern
    roles = [GLOBAL_ADMIN];
    await h.sync.syncNow();
    roles = undefined;
    await h.sync.syncNow();
    expect(meOf(h.store.getState()).msRoles).toContain("global-admin");
  });

  const state = (opts: { stewardInTeam: boolean; chefs: boolean; read: boolean }) => {
    const s = emptyState();
    const person = (id: string, roles: State["people"][number]["msRoles"]) => ({ id, name: id, initials: id[0]!, email: `${id}@x.example`, title: "", msRoles: roles });
    s.people = [person("florian", opts.stewardInTeam ? ["team-member"] : []), person("jana", ["team-member"]), ...(opts.chefs ? [person("martin", ["team-owner"] as never)] : [])] as State["people"];
    s.me = "jana";
    s.setup = { steward: { id: "florian", name: "Florian", email: "florian@x.example", since: "2026-11-01", via: "setup" } } as never;
    s.graph = { pending: 0, account: { name: "J", email: "jana@x.example", tenantId: "t" }, ...(opts.read ? { teamRolesAt: "2026-11-20" } : {}) };
    return s;
  };
  it("Verwalter nicht mehr im Team, keine Chef-Rolle mehr bekannt → jeder darf übernehmen", () => {
    const s = state({ stewardInTeam: false, chefs: false, read: true });
    expect(stewardGone(s)).toBe(true);
    expect(canTakeOver(s)).toBe(true);
    expect(takeoverOffer(s)?.gone).toBe(true);
    expect(canManageCompany(meOf(s), s)).toBe(true);
  });
  it("Verwalter weg, Chef-Rolle vorhanden → nur sie übernimmt", () => {
    const s = state({ stewardInTeam: false, chefs: true, read: true });
    expect(canTakeOver(s)).toBe(false);
    expect(canTakeOver(s, s.people.find((p) => p.id === "martin"))).toBe(true);
  });
  it("Mitglieder nicht lesbar oder Verwalter noch da → keine Übernahme durch Mitarbeiter", () => {
    expect(stewardGone(state({ stewardInTeam: false, chefs: false, read: false }))).toBe(false);
    expect(canTakeOver(state({ stewardInTeam: true, chefs: false, read: true }))).toBe(false);
  });
});

// ---------------------------------------------------------------- Befund 12: später erteilte Rechte

describe("Befund 12 – fehlen Admin-Rechte, alle 15 min still nachsehen", () => {
  it("prüft nach 15 min erneut, nicht bei jedem Abgleich", async () => {
    const mock = createMockGraph({ adminConsent: false });
    const h = await start({ mock, capabilities: ALL_WORK });
    const spy = vi.spyOn(h.auth, "refreshScopes");
    h.ctl.clock += 60_000;
    await h.sync.syncNow();
    expect(spy).not.toHaveBeenCalled();
    h.ctl.clock += 16 * 60_000;
    await h.sync.syncNow();
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------- Eine Liste, eine Zustimmung (20.12.2026)

describe("Altbüro nach dem Update: läuft weiter, ein Hinweis mit dem einen Link – genau einmal", () => {
  const consentNotices = (store: StoreApi) => (store.getState().graph?.notices ?? []).filter((n) => n.kind === "consent");

  it("Zustimmung von heute (ohne TeamMember.ReadWrite.All, Channel.Delete.All, Sites.Manage.All): Hinweis einmal, auch nach Neustart nicht noch einmal", async () => {
    // Standard-Mock = Büro mit der Freigabe der früheren Registrierung (die früheren Stufen nicht erteilt)
    const mock = createMockGraph({});
    const h = await start({ mock });
    expect(h.sync.status().account?.scopes).toContain("Mail.ReadWrite");
    expect(h.sync.status().account?.scopes).toContain("TeamMember.Read.All");
    const notes = consentNotices(h.store);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.items).toEqual(expect.arrayContaining(["TeamMember.ReadWrite.All", "Channel.Delete.All", "Sites.Manage.All"]));
    // klingt nicht nach Verlust (#373)
    expect(noticeText(notes[0]!)).toMatch(/alles Bisherige geht weiter/);
    // weiter abgleichen und neu anmelden (Neustart mit demselben Speicher): kein zweiter Hinweis
    await h.sync.syncNow();
    h.store.applyExternal((d) => void (d.graph = { ...d.graph!, notices: [] }));
    const again = await start({ mock, kv: h.kv, store: h.store });
    expect(consentNotices(again.store)).toHaveLength(0);
  });

  it("alles der einen Liste erteilt: kein Hinweis", async () => {
    const mock = createMockGraph({ optionalConsent: true, datenConsent: true });
    const h = await start({ mock });
    expect(consentNotices(h.store)).toHaveLength(0);
  });

  it("die IT öffnet den Link: beim nächsten Prüfen ist alles da, die Merke wird frei", async () => {
    const mock = createMockGraph({});
    const h = await start({ mock });
    expect(consentNotices(h.store)).toHaveLength(1);
    await mock.handle(new Request("https://graph.microsoft.com/t/v2.0/adminconsent?client_id=x&scope=https%3A%2F%2Fgraph.microsoft.com%2F.default&redirect_uri=http%3A%2F%2Flocalhost"));
    const account = await h.sync.refreshAccess();
    for (const sc of ["TeamMember.ReadWrite.All", "Channel.Delete.All", "Sites.Manage.All"]) expect(account?.scopes).toContain(sc);
    expect(h.sync.status().capabilities).toMatchObject({ teamMembersWrite: true, channelDelete: true, dataLibraryCreate: true });
  });
});

// ---------------------------------------------------------------- Laufendes Büro, plötzlich nur das Konto (#382)

describe("laufendes Büro: Microsoft meldet plötzlich nur noch das Konto (Freigabe entzogen, Aussetzer)", () => {
  it("kein Neubeginn, Daten und Warteschlange bleiben; kommt die Freigabe zurück, geht das Wartende genau einmal raus", async () => {
    const real = createMockGraph({ optionalConsent: true, datenConsent: true });
    let denied = false;
    // entzogene Rechte: Schreiben wird mit 403 abgelehnt
    const mock = { ...real, fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      const url = input instanceof Request ? input.url : String(input);
      if (denied && url.includes("/v1.0/") && method !== "GET") return new Response(JSON.stringify({ error: { code: "ErrorAccessDenied", message: "Access is denied." } }), { status: 403, headers: { "content-type": "application/json" } });
      return real.fetch(input as string, init);
    }) as typeof fetch } as MockGraph;
    const store = testStore(emptyState());
    const keep = vi.fn(async () => undefined);
    const h = await start({ mock, store: Object.assign(store, { keepBeforeReset: keep }) });
    const before = h.store.getState();
    expect(before.mails.length).toBeGreaterThan(0);
    keep.mockClear();
    denied = true;
    h.ctl.account = (a) => ({ ...a, scopes: ["User.Read"] });
    addEvent(h.store, "ev-entzogen", "Wartet auf Freigabe");
    await settle();
    await h.sync.refreshAccess();
    await h.sync.syncNow();
    const now = h.store.getState();
    expect(keep, "kein Neubeginn").not.toHaveBeenCalled();
    expect(now.me).toBe(before.me);
    expect(now.graph?.account?.userId).toBe(before.graph?.account?.userId);
    expect(now.mails.length).toBe(before.mails.length);
    expect(now.events.some((e) => e.id === "ev-entzogen")).toBe(true);
    expect(h.sync.queue.size).toBe(1);
    // bestehendes Verhalten bei entzogener Freigabe
    expect(now.graph?.notices?.some((n) => n.kind === "revoked")).toBe(true);
    denied = false;
    h.ctl.account = (a) => a;
    await h.sync.refreshAccess();
    await h.sync.flush();
    expect(h.sync.queue.size).toBe(0);
    expect(eventsNamed(real, ALEX, "Wartet auf Freigabe")).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- Texte

describe("Texte „anm.“", () => {
  it("Englisch hat dieselben Schlüssel, kein Gendern", () => {
    expect(Object.keys(anmeldungEn).sort()).toEqual(Object.keys(anmeldungDe).sort());
    expect(JSON.stringify(anmeldungDe)).not.toMatch(/:innen|\*innen|Innen\b/);
  });
});

describe("Hinweis zur Freigabe: Altbüro gegen noch nie freigegeben (#377)", () => {
  const consent = (items: string[]) => ({ id: "c", kind: "consent" as const, items, at: "2026-12-21T00:00:00.000Z" });
  it("fehlen nur die drei neuen Rechte: neue Funktionen, nichts verloren", () => {
    expect(noticeText(consent(["TeamMember.ReadWrite.All", "Sites.Manage.All"]))).toMatch(/alles Bisherige geht weiter/);
  });
  it("fehlt mehr (Firma hat nie freigegeben): der Schritt der IT, nicht „alles Bisherige geht weiter“", () => {
    const text = noticeText(consent(["ChannelMessage.Read.All", "TeamMember.ReadWrite.All"]));
    expect(text).toMatch(/Ein Schritt fehlt noch/);
    expect(text).not.toMatch(/alles Bisherige/);
  });
});

it("Neu anmelden überträgt die Änderung sofort und entfernt den Anmeldehinweis", async () => {
  const h = await start({ capabilities: ALL_WORK });
  h.ctl.tokenError = "interaction_required";
  addEvent(h.store, "ev-neu", "Nach Anmeldung");
  await h.sync.flush();
  expect(h.sync.status().paused).toBe("auth");
  h.ctl.tokenError = undefined;
  await h.sync.login();
  await h.sync.syncNow();
  expect(h.sync.status().paused).toBeUndefined();
  expect(h.store.getState().graph?.paused).toBeUndefined();
  expect(h.sync.queue.size).toBe(0);
  expect(eventsNamed(h.mock, ALEX, "Nach Anmeldung")).toHaveLength(1);
});
