// Büro-Einsatz 23.11.2026 (Härtung der Microsoft-Anbindung): Antwort verloren nach dem Ausführen (504/502 vom Gateway)
// → nichts doppelt; abgelaufene Upload-Sitzung → neuer Versuch statt „nicht gesendet“; gesperrte Datei (423) → später.

import { describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { sendMail } from "../domain/mail-actions";
import { createMockGraph } from "./mock/server";
import { harness } from "./testing";

const ownBox = (s: State) => s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
const input = (s: State, extra: Partial<Parameters<typeof sendMail>[1]> = {}) => ({ mailboxId: ownBox(s).id, to: [{ name: "Jana", email: "jana.hoffmann@kerbler-vermessung.example" }], cc: [], bcc: [], subject: "Messprotokoll", body: "Hallo Jana", attachments: [], ...extra });
const received = (h: Awaited<ReturnType<typeof harness>>, subject: string) => [...h.mock.mailbox("jana.hoffmann@kerbler-vermessung.example").messages.values()].filter((m) => m.subject === subject);

async function retryAll(h: Awaited<ReturnType<typeof harness>>) {
  for (const o of h.sync.queue.ops) o.nextAt = 0;
  await h.sync.flush();
}

describe("Antwort verloren: nichts doppelt", () => {
  it("Senden ausgeführt, Gateway meldet 504 → kein zweites Senden, Mail gilt als gesendet", async () => {
    const h = await harness();
    const s = h.store.getState();
    h.mock.inject({ method: "POST", path: /\/send$/, status: 504, after: true });
    let id = "";
    await h.change((d) => void (id = sendMail(d, input(s, { subject: "Einmal bitte" }))));
    expect(received(h, "Einmal bitte")).toHaveLength(1);
    // nicht im HTTP-Client wiederholt, sondern Warteschlange mit „Ausgang unklar“
    expect(h.sync.queue.ops[0]).toMatchObject({ kind: "mail.send", unknown: true });
    await retryAll(h);
    expect(h.sync.queue.size).toBe(0);
    expect(received(h, "Einmal bitte")).toHaveLength(1);
    expect(h.mock.requests.filter((r) => r.method === "POST" && /\/send$/.test(r.path))).toHaveLength(1);
    expect(h.store.getState().mails.find((m) => m.id === id)!.sendError).toBeUndefined();
  });

  it("Termin angelegt, Gateway meldet 502 → beim Wiederholen kein zweiter Termin", async () => {
    const h = await harness();
    h.mock.inject({ method: "POST", path: /\/me\/events$/, status: 502, after: true });
    const start = new Date(Date.now() + 86_400_000).toISOString();
    await h.change((d) => void d.events.push({ id: "ev-504", ownerId: d.me, title: "Absteckung", start, end: new Date(Date.parse(start) + 3_600_000).toISOString(), attendeeIds: [] } as State["events"][number]));
    expect(h.sync.queue.ops[0]).toMatchObject({ kind: "event.create", unknown: true });
    await retryAll(h);
    expect(h.sync.queue.size).toBe(0);
    const events = [...h.mock.mailbox("alex.weber@kerbler-vermessung.example").events.values()].filter((e) => e.subject === "Absteckung");
    expect(events).toHaveLength(1);
  });

  it("429 bei einer Änderung: sofort nach Retry-After wiederholt (sicher nicht ausgeführt)", async () => {
    const h = await harness();
    const m = h.store.getState().mails.find((x) => x.graph)!;
    h.mock.inject({ method: "PATCH", path: /\/messages\//, status: 429, retryAfter: 0 });
    await h.change((d) => void (d.mails.find((x) => x.id === m.id)!.flagged = true));
    expect(h.sync.queue.size).toBe(0);
  });
});

describe("Upload-Sitzung", () => {
  it("Sitzung mitten drin abgelaufen (404) → neuer Versuch mit neuer Sitzung, Mail kommt mit ganzem Anhang an", async () => {
    const mock = createMockGraph({});
    const orig = mock.fetch;
    let chunks = 0;
    mock.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/mock-upload/") && (chunks += 1) === 2) return new Response(JSON.stringify({ error: { code: "itemNotFound" } }), { status: 404, headers: { "content-type": "application/json" } });
      return orig(input, init);
    }) as typeof fetch;
    const h = await harness({ mock });
    const s = h.store.getState();
    const text = "0123456789abcdef".repeat((5 * 1024 * 1024) / 16);
    let id = "";
    await h.change((d) => void (id = sendMail(d, input(s, { subject: "Großer Plan", attachments: [{ id: "att-5mb", name: "Plan.txt", mime: "text/plain", size: text.length, content: { type: "text", text } }] }))));
    expect(h.sync.queue.ops[0]).toMatchObject({ kind: "mail.send" });
    expect(h.store.getState().mails.find((m) => m.id === id)!.sendError).toBeUndefined();
    await retryAll(h);
    expect(h.sync.queue.size).toBe(0);
    const got = received(h, "Großer Plan");
    expect(got).toHaveLength(1);
    expect(got[0]!._attachments).toHaveLength(1);
    expect(atob(got[0]!._attachments[0]._content).length).toBe(text.length);
  });
});

describe("Gesperrte Datei (423)", () => {
  it("Hochladen trifft eine in Word geöffnete Datei → bleibt in der Warteschlange, kommt danach an", async () => {
    const h = await harness();
    const root = h.store.getState().fileRoots.find((r) => r.projectId === "p-sonnenhain")!;
    const { diffToOps } = await import("./ops");
    const prev = h.store.getState();
    h.store.applyExternal((d) => void d.files.push({ id: "f-gesperrt", rootId: root.id, parentId: null, name: "bericht.txt", kind: "file", mime: "text/plain", size: 4, createdAt: "", modifiedAt: "", modifiedBy: d.me, content: { type: "text", text: "Text" } } as State["files"][number]));
    h.mock.inject({ method: "PUT", path: /\/content/, status: 423, times: 1 });
    h.sync.queue.enqueue(diffToOps(prev, h.store.getState(), { onlineRoots: new Set([root.id]) }));
    await h.sync.flush();
    expect(h.sync.queue.ops).toHaveLength(1);
    expect(h.sync.queue.ops[0]!.error).toContain("geöffnet");
    expect(h.sync.queue.ops[0]!.nextAt - Date.now()).toBeGreaterThan(30_000);
    await retryAll(h);
    expect(h.sync.queue.size).toBe(0);
    expect([...h.mock.tenant.drives.values()].some((d) => [...d.items.values()].some((x) => x.name === "bericht.txt"))).toBe(true);
  });
});

describe("Teilweise gelesen: nichts wegräumen", () => {
  it("Planner: Aufgabenliste eines Plans nicht lesbar → seine Aufgaben bleiben, nicht als gelöscht markiert", async () => {
    const h = await harness();
    const before = h.store.getState().tasks.filter((x) => x.graph?.extra?.planId && !x.deleted);
    expect(before.length).toBeGreaterThan(0);
    h.mock.inject({ method: "GET", path: /^\/planner\/plans\/[^/]+\/tasks/, status: 403, times: 1000 });
    await h.pull();
    const after = h.store.getState().tasks;
    for (const t of before) expect(after.find((x) => x.id === t.id)?.deleted).toBeFalsy();
  });

  it("Mailanhänge diesmal nicht lesbar → bekannte Anhänge bleiben stehen", async () => {
    const h = await harness();
    const m = h.store.getState().mails.find((x) => x.graph && x.attachments.length)!;
    expect(m).toBeTruthy();
    const box = [...h.mock.tenant.users.values()].find((u) => h.mock.mailbox(u.mail).messages.has(m.graph!.id))!;
    const msg = h.mock.mailbox(box.mail).messages.get(m.graph!.id)!;
    msg.subject = `${msg.subject} (geändert)`;
    h.mock.mailbox(box.mail).log.push({ seq: 9_999_999, folder: msg.parentFolderId, id: msg.id, type: "upsert" });
    h.mock.inject({ method: "GET", path: /\/attachments\?/, status: 403, times: 1000 });
    await h.pull();
    const now = h.store.getState().mails.find((x) => x.id === m.id)!;
    expect(now.subject).toContain("(geändert)");
    expect(now.attachments.length).toBe(m.attachments.length);
  });
});

describe("Projektordner anlegen", () => {
  it("Elternordner kurz nicht erreichbar (503) → kein Ersetzen, Warteschlange wiederholt", async () => {
    const { executeOp } = await import("./exec");
    const h = await harness();
    const p = h.store.getState().projects.find((x) => x.id === "p-sonnenhain")!;
    // Projekt in einem Unterordner „2026“ der Hauptablage, Ordner noch nicht angelegt
    const state = structuredClone(h.store.getState());
    delete state.projects.find((x) => x.id === p.id)!.graph!.extra!.folderId;
    const root = state.fileRoots.find((r) => r.projectId === p.id)!;
    root.storage = { ...root.storage!, path: "2026/Neubau Sonnenhain" };
    h.mock.inject({ method: "GET", path: /root:\/2026/, status: 503, times: 1000 });
    h.mock.clearRequests();
    const res = await executeOp({ key: `project.folder:${p.id}`, kind: "project.folder", ref: p.id }, { t: h.sync.transport, state, caps: h.sync.status().capabilities! });
    expect(res.status).toBe("retry");
    expect(h.mock.requests.some((r) => r.method === "POST" && /children/.test(r.path))).toBe(false);
  });
});

describe("Anmeldung abgelaufen oder gesperrt", () => {
  async function withToken(extra: Partial<Parameters<typeof import("./sync").startGraphSync>[1]> = {}) {
    const { memoryKv, mockAuth } = await import("./auth");
    const { startGraphSync } = await import("./sync");
    const { testStore } = await import("./testing");
    const mock = createMockGraph({});
    const store = testStore();
    store.setMode("real");
    const auth = mockAuth("https://graph.microsoft.com");
    const real = globalThis.fetch;
    const via = async <T,>(fn: () => Promise<T>) => {
      globalThis.fetch = mock.fetch;
      try {
        return await fn();
      } finally {
        globalThis.fetch = real;
      }
    };
    const ctl = { fail: "" };
    const sync = startGraphSync(store, {
      auth: { ...auth, login: () => via(() => auth.login()), account: () => auth.account(), token: (f) => (ctl.fail ? Promise.reject(new Error(ctl.fail)) : via(() => auth.token(f))) },
      kv: memoryKv(),
      fetch: mock.fetch,
      manual: true,
      firstMailWindowDays: 0,
      ...extra,
    });
    await sync.login();
    await sync.syncNow();
    return { store, sync, ctl, mock };
  }

  it("anderes Konto meldet sich an (Admin für die Freigabe): bis zur Entscheidung wird nichts gesendet", async () => {
    let seen: { flushed: unknown; pending: number } | null = null;
    let sync: Awaited<ReturnType<typeof withToken>>["sync"] | null = null;
    const r = await withToken({
      decideSwitch: async ({ pending }) => {
        seen = { flushed: await sync!.flush(), pending };
        return "switch";
      },
    });
    sync = r.sync;
    r.store.mutate("Test", (d) => void (d.projects[0]!.name = "geändert von A"));
    await new Promise((res) => setTimeout(res, 300));
    expect(r.sync.queue.size).toBeGreaterThan(0);
    r.mock.clearRequests();
    const a = r.store.getState().graph!.account!;
    await r.sync.adopt({ name: "Admin", email: "admin@x.example", tenantId: a.tenantId, userId: "id-admin", scopes: [] });
    expect(seen).toMatchObject({ flushed: null });
    expect(seen!.pending).toBeGreaterThan(0);
    expect(r.mock.requests.some((x) => x.method !== "GET" && x.path !== "/$batch")).toBe(false);
  });

  it("Firmenrichtlinie (AADSTS53003) ohne Wartendes: Hinweis mit Code und „Neu anmelden“, Daten bleiben, Bereiche bleiben an", async () => {
    const { store, sync, ctl } = await withToken();
    const mails = store.getState().mails.length;
    expect(sync.queue.size).toBe(0);
    ctl.fail = "interaction_required: invalid_grant: AADSTS53003: Access has been blocked by Conditional Access policies.";
    await sync.syncNow();
    const g = store.getState().graph!;
    expect(g.paused).toBe("auth");
    expect(g.error).toContain("AADSTS53003");
    expect(g.error).toContain("IT");
    expect(store.getState().mails.length).toBe(mails);
    ctl.fail = "";
    await sync.syncNow();
    expect(store.getState().graph!.paused).toBeUndefined();
    expect(store.getState().graph!.error).toBeUndefined();
  });

  it("Anmeldung abgelaufen beim Start: Probe schaltet Teams und Mail nicht ab", async () => {
    const { probeCapabilities, ALL_WORK } = await import("./capabilities");
    const { tokenFailure } = await import("./http");
    const t = { request: async () => tokenFailure(new Error("interaction_required: AADSTS700082: The refresh token has expired")) };
    const caps = await probeCapabilities(t as never, ALL_WORK);
    expect(caps).toMatchObject({ teams: true, mail: true, tasks: "planner" });
  });

  it("Token-Fehler einordnen: Ablehnung durch Entra = anmelden, Störung des Anmeldedienstes = keine Verbindung", async () => {
    const { tokenFailure } = await import("./http");
    expect(tokenFailure(new Error("AADSTS700016: Application not found in the directory")).status).toBe(401);
    expect(tokenFailure(new Error("invalid_client: AADSTS7000218")).status).toBe(401);
    expect(tokenFailure(new Error("temporarily_unavailable: AADSTS50196")).status).toBe(0);
    expect(tokenFailure(new Error("error sending request: dns error")).status).toBe(0);
  });
});

describe("Neue Datei hochladen", () => {
  async function setup() {
    const h = await harness();
    const root = h.store.getState().fileRoots.find((r) => r.projectId === "p-sonnenhain")!;
    const { diffToOps } = await import("./ops");
    const add = (id: string, name: string, text: string) => {
      const prev = h.store.getState();
      h.store.applyExternal((d) => void d.files.push({ id, rootId: root.id, parentId: null, name, kind: "file", mime: "text/plain", size: text.length, createdAt: "", modifiedAt: "", modifiedBy: d.me, content: { type: "text", text } } as State["files"][number]));
      h.sync.queue.enqueue(diffToOps(prev, h.store.getState(), { onlineRoots: new Set([root.id]) }));
    };
    const drive = () => [...h.mock.tenant.drives.values()].find((d) => d.items.has(root.graph!.id))!;
    const named = (name: string) => [...drive().items.values()].filter((x) => x.name === name && x.parentId === root.graph!.id);
    return { h, add, named };
  }

  it("Name gibt es dort schon (Kollege): nichts überschrieben, eigene Datei als „Name (2)“", async () => {
    const { h, add, named } = await setup();
    add("f-a", "bericht.txt", "vom Kollegen");
    await h.sync.flush();
    const theirs = named("bericht.txt")[0]!;
    add("f-b", "bericht.txt", "meine Fassung, länger");
    await h.sync.flush();
    expect(h.sync.queue.size).toBe(0);
    expect(named("bericht.txt")).toHaveLength(1);
    expect(named("bericht.txt")[0]!.id).toBe(theirs.id);
    expect(named("bericht (2).txt")).toHaveLength(1);
    expect(h.store.getState().files.find((f) => f.id === "f-b")!.name).toBe("bericht (2).txt");
  });

  it("Antwort verloren nach dem Hochladen: beim Wiederholen die eigene Datei übernommen, keine Kopie", async () => {
    const { h, add, named } = await setup();
    h.mock.inject({ method: "PUT", path: /notiz\.txt:\/content/, status: 504, after: true });
    add("f-c", "notiz.txt", "Text");
    await h.sync.flush();
    expect(h.sync.queue.ops[0]).toMatchObject({ kind: "file.upload", unknown: true });
    await retryAll(h);
    expect(h.sync.queue.size).toBe(0);
    expect(named("notiz.txt")).toHaveLength(1);
    expect(named("notiz (2).txt")).toHaveLength(0);
    expect(h.store.getState().files.find((f) => f.id === "f-c")!.graph?.id).toBe(named("notiz.txt")[0]!.id);
  });

  it("nach Absturz wiederholter Automationslauf: gleiche Datei schon dort → übernommen, anderer Inhalt → „Name (2)“", async () => {
    const { h, add, named } = await setup();
    const { markResumed } = await import("../domain/resume");
    add("f-x", "beleg.txt", "gleicher Inhalt");
    add("f-y", "liste.txt", "vom Kollegen!!");
    await h.sync.flush();
    const theirs = named("beleg.txt")[0]!;
    markResumed(["f-x2", "f-y2"]);
    add("f-x2", "beleg.txt", "gleicher Inhalt");
    add("f-y2", "liste.txt", "meine Fassung!");
    await h.sync.flush();
    expect(h.sync.queue.size).toBe(0);
    expect(named("beleg.txt")).toHaveLength(1);
    expect(named("beleg (2).txt")).toHaveLength(0);
    expect(h.store.getState().files.find((f) => f.id === "f-x2")!.graph?.id).toBe(theirs.id);
    expect(named("liste (2).txt")).toHaveLength(1);
  });
});

describe("Neubeginn verwirft alle Delta-Stände", () => {
  it("auch Firmenpostfach und Zeitkalender (sonst läse info@ nur Änderungen in einen leeren Stand)", async () => {
    const { resetDeltas } = await import("./util");
    const h = await harness();
    const keys = (await h.kv.get<string[]>("deltaKeys")) ?? [];
    const shared = keys.find((k) => /^delta:info@/.test(k));
    expect(shared).toBeTruthy();
    expect(await h.kv.get(shared!)).toBeTruthy();
    await resetDeltas(h.kv);
    for (const k of keys) expect(await h.kv.get(k)).toBeNull();
    expect(await h.kv.get("deltaKeys")).toEqual([]);
  });
});

describe("Kein Zugriff auf einen Bereich (403)", () => {
  it("Firmenpostfach verweigert: eigener Bereich läuft, einmal Hinweis „IT fragen“, nicht bei jedem Abgleich neu", async () => {
    const mock = createMockGraph({});
    mock.inject({ path: /^\/users\/info%40|^\/users\/info@/i, status: 403, times: 10_000 });
    const h = await harness({ mock });
    const s = h.store.getState();
    expect(s.mails.some((m) => m.mailboxId === ownBox(s).id)).toBe(true);
    const notices = () => (h.store.getState().graph?.notices ?? []).filter((n) => n.kind === "limited");
    expect(notices()).toHaveLength(1);
    expect(notices()[0]!.items).toContain("Firmenpostfach");
    const id = notices()[0]!.id;
    h.store.applyExternal((d) => void (d.graph!.notices = []));
    await h.pull();
    expect(notices()).toHaveLength(0);
    void id;
  });
});

describe("Planner: Aufgabe anlegen", () => {
  async function create(h: Awaited<ReturnType<typeof harness>>, title: string) {
    const { addTask } = await import("../domain/tasks");
    let id = "";
    await h.change((d) => {
      id = addTask(d, { projectId: "p-sonnenhain", title });
      const t = d.tasks.find((x) => x.id === id)!;
      t.notes = "Notiz";
    });
    return id;
  }
  const inPlanner = (h: Awaited<ReturnType<typeof harness>>, title: string) => [...h.mock.tenant.tasks.values()].filter((t) => t.title === title);

  it("Details kurz nach dem Anlegen geändert (412): neu gelesen, einmal angelegt, Notiz drin", async () => {
    const h = await harness();
    h.mock.inject({ method: "PATCH", path: /^\/planner\/tasks\/[^/]+\/details/, status: 412 });
    const id = await create(h, "Grenzpunkte suchen");
    expect(h.sync.queue.size).toBe(0);
    expect(inPlanner(h, "Grenzpunkte suchen")).toHaveLength(1);
    const t = h.store.getState().tasks.find((x) => x.id === id)!;
    expect(t.graph?.id).toBe(inPlanner(h, "Grenzpunkte suchen")[0]!.id);
    expect(t.graph?.conflict).toBeUndefined();
  });

  it("Details scheitern dauerhaft: Aufgabe trotzdem verknüpft (keine zweite beim nächsten Lauf), Hinweis am Eintrag", async () => {
    const h = await harness();
    h.mock.inject({ path: /^\/planner\/tasks\/[^/]+\/details/, status: 503, times: 1000, retryAfter: 0 });
    const id = await create(h, "Absteckung prüfen");
    await retryAll(h);
    expect(inPlanner(h, "Absteckung prüfen")).toHaveLength(1);
    const t = h.store.getState().tasks.find((x) => x.id === id)!;
    expect(t.graph?.id).toBeTruthy();
    expect(t.graph?.conflict?.text).toContain("Planner");
  });

  it("Anlegen ausgeführt, Antwort verloren (504): beim Wiederholen keine zweite Aufgabe", async () => {
    const h = await harness();
    h.mock.inject({ method: "POST", path: /^\/planner\/tasks$/, status: 504, after: true });
    await create(h, "Vermarkung");
    expect(h.sync.queue.ops.find((o) => o.kind === "task.create")).toMatchObject({ unknown: true });
    await retryAll(h);
    expect(inPlanner(h, "Vermarkung")).toHaveLength(1);
  });
});

describe("Teams: Nachricht nach verlorener Antwort", () => {
  it("vor zwei Stunden offline geschrieben, jetzt gesendet, Antwort verloren: keine zweite Nachricht", async () => {
    const h = await harness();
    const channel = h.store.getState().channels.find((c) => c.projectId === "p-sonnenhain")!;
    h.mock.inject({ method: "POST", path: /^\/teams\/.+\/channels\/.+\/messages$/, status: 504, after: true });
    h.mock.clearRequests();
    await h.change((d) => void d.chat.push({ id: "msg-offline", channelId: channel.id, authorId: d.me, text: "Bin um 8 an der Baustelle & messe Achse 3.", at: new Date(Date.now() - 2 * 3_600_000).toISOString(), reactions: [] }));
    expect(h.sync.queue.ops.find((o) => o.kind === "message.post")).toMatchObject({ unknown: true });
    await retryAll(h);
    expect(h.sync.queue.size).toBe(0);
    expect(h.mock.requests.filter((r) => r.method === "POST" && /^\/teams\/.+\/channels\/.+\/messages$/.test(r.path))).toHaveLength(1);
    expect(h.store.getState().chat.find((m) => m.id === "msg-offline")!.graph?.id).toBeTruthy();
  });
});
