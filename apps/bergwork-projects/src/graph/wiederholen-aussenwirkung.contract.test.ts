// #261 (Rückmeldung 27.11.2026): Der Transport wiederholte Änderungen bei 503 (und 429) selbst. Ein 503 kann von der
// Schicht davor kommen, nachdem Exchange bzw. Graph schon ausgeführt hat – dann gab es einen zweiten Termin samt zweiter
// Einladung, eine zweite Planner-Aufgabe (zweite Zuweisungs-Mail) bzw. eine zweite Teams-Nachricht. Jetzt: Erzeugen mit
// Wirkung bei Dritten nur bei 429 mit Retry-After selbst wiederholen; sonst unklar, die Warteschlange sucht zuerst das
// schon Erzeugte. Idempotente Änderungen am eigenen Objekt bleiben, wie sie waren.

import { afterEach, describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { aussenFreigeben, vergissAussenFreigaben } from "../domain/aussen";
import { onAppLog } from "../platform/applog";
import { retryCreateChat } from "../domain/chat";
import { CHAT_SEARCH_MAX } from "./exec-teams";
import { createGraphHttp, createsForOthers } from "./http";
import { harness, type Harness } from "./testing";

afterEach(() => vergissAussenFreigaben());

async function retryAll(h: Harness) {
  for (let i = 0; i < 4 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
}
const posts = (h: Harness, path: RegExp) => h.mock.requests.filter((r) => r.method === "POST" && path.test(r.path.split("?")[0]!));
const tomorrow = (hour: number) => {
  const d = new Date(Date.now() + 86_400_000);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};

describe("Transport: wer wird bei 503 selbst wiederholt?", () => {
  const folge = (statuses: { status: number; retryAfter?: string }[]) => {
    let calls = 0;
    const http = createGraphHttp({
      baseUrl: "https://graph.microsoft.com/v1.0",
      getToken: async () => "t",
      sleep: async () => undefined,
      fetch: (async () => {
        const s = statuses[Math.min(calls, statuses.length - 1)]!;
        calls += 1;
        return new Response(s.status === 202 || s.status === 204 ? null : "{}", { status: s.status, headers: { "content-type": "application/json", ...(s.retryAfter !== undefined ? { "retry-after": s.retryAfter } : {}) } });
      }) as unknown as typeof fetch,
    });
    return { http, calls: () => calls };
  };

  const fuerDritte = [
    ["Termin anlegen (Einladungen)", "/me/events"],
    ["Termin im Kalender eines Kollegen", "/users/jana@x.example/calendars/c1/events"],
    ["Antwort an den Organisator", "/me/events/e1/accept"],
    ["Planner-Aufgabe (Zuweisungs-Mail)", "/planner/tasks"],
    ["Chat anlegen", "/chats"],
    ["Teams-Nachricht im Chat", "/chats/19:abc@thread.v2/messages"],
    ["Teams-Beitrag im Kanal", "/teams/t1/channels/19:c@thread.tacv2/messages"],
    ["Teams-Antwort im Kanal", "/teams/t1/channels/19:c@thread.tacv2/messages/m1/replies"],
    ["Mail direkt weiterleiten", "/me/messages/m1/forward"],
  ] as const;
  for (const [was, path] of fuerDritte) {
    it(`${was}: 503 → genau ein Aufruf, 429 mit Retry-After → wiederholt`, async () => {
      expect(createsForOthers({ method: "POST", path })).toBe(true);
      const a = folge([{ status: 503 }, { status: 201 }]);
      expect((await a.http.request({ method: "POST", path, body: {} })).status).toBe(503);
      expect(a.calls()).toBe(1);
      const b = folge([{ status: 429, retryAfter: "0" }, { status: 201 }]);
      expect((await b.http.request({ method: "POST", path, body: {} })).status).toBe(201);
      expect(b.calls()).toBe(2);
      const c = folge([{ status: 429 }, { status: 201 }]);
      expect((await c.http.request({ method: "POST", path, body: {} })).status).toBe(429);
      expect(c.calls()).toBe(1);
    });
  }

  const eigene = [
    ["Entwurf im eigenen Postfach", "POST", "/me/messages"],
    ["Antwortentwurf", "POST", "/me/messages/m1/createReply"],
    ["Aufgabe in der eigenen To-Do-Liste", "POST", "/me/todo/lists/l1/tasks"],
    ["Datei hochladen", "POST", "/drives/d1/items/i1/createUploadSession"],
    ["Leserecht ohne Mail", "POST", "/drives/d1/items/i1/invite"],
    ["eigene Mail ändern", "PATCH", "/me/messages/m1"],
    ["Termin ändern", "PATCH", "/me/events/e1"],
    ["Planner-Aufgabe ändern (if-match)", "PATCH", "/planner/tasks/t1"],
    ["löschen (if-match)", "DELETE", "/planner/tasks/t1"],
  ] as const;
  for (const [was, method, path] of eigene) {
    it(`${was}: 503 wird wie bisher selbst wiederholt`, async () => {
      expect(createsForOthers({ method, path })).toBe(false);
      const f = folge([{ status: 503 }, { status: method === "DELETE" ? 204 : 200 }]);
      expect((await f.http.request({ method, path, body: {} })).status).toBe(method === "DELETE" ? 204 : 200);
      expect(f.calls()).toBe(2);
    });
  }
});

describe("503 nach der Ausführung: nichts doppelt bei Dritten", () => {
  it("Termin mit Teilnehmern: ein Termin, eine Einladung je Teilnehmer", async () => {
    const h = await harness();
    h.mock.clearPost();
    h.mock.inject({ method: "POST", path: /\/me\/events$/, status: 503, after: true });
    await h.change((d) => {
      d.events.push({ id: "ev-503", ownerId: d.me, title: "Baubesprechung 503", start: tomorrow(9), end: tomorrow(10), attendeeIds: [], external: [{ name: "Max Kunde", email: "max@kunde.example" }] } as State["events"][number]);
      aussenFreigeben("ev-503");
    });
    expect(h.sync.queue.ops.find((o) => o.kind === "event.create")).toMatchObject({ unknown: true });
    await retryAll(h);
    expect(h.sync.queue.size).toBe(0);
    expect(posts(h, /\/me\/events$/)).toHaveLength(1);
    const me = h.store.getState().people.find((p) => p.id === h.store.getState().me)!;
    expect([...h.mock.mailbox(me.email).events.values()].filter((e) => e.subject === "Baubesprechung 503")).toHaveLength(1);
    expect(h.mock.post().filter((p) => p.an === "max@kunde.example" && p.art === "invite")).toHaveLength(1);
    expect(h.store.getState().events.find((e) => e.id === "ev-503")!.graph?.id).toBeTruthy();
  });

  it("Planner-Aufgabe: eine Aufgabe (eine Zuweisungs-Mail)", async () => {
    const h = await harness();
    const s = h.store.getState();
    const p = s.projects.find((x) => x.graph?.extra?.planId && s.buckets.some((b) => b.projectId === x.id && b.graph))!;
    const bucket = s.buckets.find((b) => b.projectId === p.id && b.graph)!;
    h.mock.inject({ method: "POST", path: /^\/planner\/tasks$/, status: 503, after: true });
    await h.change((d) => void d.tasks.push({ id: "t-503", projectId: p.id, bucketId: bucket.id, title: "Vermarkung 503", notes: "", assigneeIds: [], color: "grey", order: 0, checklist: [], createdAt: new Date().toISOString() } as State["tasks"][number]));
    expect(h.sync.queue.ops.find((o) => o.kind === "task.create")).toMatchObject({ unknown: true });
    await retryAll(h);
    expect(posts(h, /^\/planner\/tasks$/)).toHaveLength(1);
    expect(h.store.getState().tasks.find((t) => t.id === "t-503")!.graph?.id).toBeTruthy();
  });

  it("Teams-Beitrag im Kanal: eine Nachricht", async () => {
    const h = await harness();
    const channel = h.store.getState().channels.find((c) => c.projectId === "p-sonnenhain")!;
    h.mock.inject({ method: "POST", path: /^\/teams\/.+\/channels\/.+\/messages$/, status: 503, after: true });
    h.mock.clearRequests();
    await h.change((d) => void d.chat.push({ id: "msg-503", channelId: channel.id, authorId: d.me, text: "Messe heute Achse 5.", at: new Date().toISOString(), reactions: [] }));
    expect(h.sync.queue.ops.find((o) => o.kind === "message.post")).toMatchObject({ unknown: true });
    await retryAll(h);
    expect(h.sync.queue.size).toBe(0);
    expect(posts(h, /^\/teams\/.+\/channels\/.+\/messages$/)).toHaveLength(1);
  });

  it("Gegenstück: eigene Änderung (Mail markieren) – 503 wiederholt der Transport selbst, nichts bleibt liegen", async () => {
    const h = await harness();
    const m = h.store.getState().mails.find((x) => x.graph)!;
    h.mock.inject({ method: "PATCH", path: /\/messages\//, status: 503 });
    h.mock.clearRequests();
    await h.change((d) => void (d.mails.find((x) => x.id === m.id)!.flagged = true));
    expect(h.sync.queue.size).toBe(0);
    expect(h.mock.requests.filter((r) => r.method === "PATCH" && /\/messages\//.test(r.path)).length).toBeGreaterThanOrEqual(2);
  });

  it("Gruppenchat anlegen: ein Chat (Suche nach Thema und Mitgliedern)", async () => {
    const h = await harness();
    const s = h.store.getState();
    const others = s.people.filter((p) => p.id !== s.me && p.graph?.id).slice(0, 2);
    expect(others).toHaveLength(2);
    h.mock.inject({ method: "POST", path: /^\/chats$/, status: 503, after: true });
    h.mock.clearRequests();
    await h.change((d) => void d.channels.push({ id: "ch-503", kind: "chat", name: "Absteckung Nord 503", memberIds: [d.me, ...others.map((p) => p.id)] }));
    expect(h.sync.queue.ops.find((o) => o.kind === "chat.create")).toMatchObject({ unknown: true });
    await retryAll(h);
    expect(h.sync.queue.size).toBe(0);
    expect(posts(h, /^\/chats$/)).toHaveLength(1);
    expect([...h.mock.tenant.chats.values()].filter((c) => c.topic === "Absteckung Nord 503")).toHaveLength(1);
    expect(h.store.getState().channels.find((c) => c.id === "ch-503")!.graph?.id).toBeTruthy();
  });

  // Wache 27.11.: `/me/chats` liefert höchstens 50 je Seite und lässt sich nicht nach createdDateTime ordnen – wer mehr
  // Chats hat, bekam ohne Folgeseiten doch einen zweiten Gruppenchat
  const gruppenchat = async (h: Harness, name: string) => {
    const s = h.store.getState();
    const others = s.people.filter((p) => p.id !== s.me && p.graph?.id).slice(0, 2);
    await h.change((d) => void d.channels.push({ id: `ch-${name}`, kind: "chat", name, memberIds: [d.me, ...others.map((p) => p.id)] }));
    return others;
  };
  const chatsNamed = (h: Harness, name: string) => [...h.mock.tenant.chats.values()].filter((c) => c.topic === name);

  // e2e 27.11. (gruppenchat-unklar.spec.ts): der Abgleich holte den Chat aus dem ersten Versuch als zweiten Eintrag, die
  // Suche verknüpfte danach auch den lokalen – zwei Einträge in der App für einen Chat in Teams
  it("Gruppenchat: Abgleich vor der Suche übernimmt den wartenden Eintrag – ein Chat in Teams und in der App", async () => {
    const h = await harness();
    h.mock.inject({ method: "POST", path: /^\/chats$/, status: 503, after: true });
    h.mock.clearRequests();
    await gruppenchat(h, "Absteckung Mitte 503");
    expect(h.sync.queue.ops.find((o) => o.kind === "chat.create")).toMatchObject({ unknown: true });
    await h.pull();
    await retryAll(h);
    await h.pull();
    expect(h.sync.queue.size).toBe(0);
    expect(posts(h, /^\/chats$/)).toHaveLength(1);
    expect(chatsNamed(h, "Absteckung Mitte 503")).toHaveLength(1);
    const inApp = h.store.getState().channels.filter((c) => c.name === "Absteckung Mitte 503");
    expect(inApp.map((c) => c.id)).toEqual(["ch-Absteckung Mitte 503"]);
    expect(inApp[0]!.graph?.id).toBe(chatsNamed(h, "Absteckung Mitte 503")[0]!.id);
  });

  // e2e 27.11. (gruppenchat-unklar.spec.ts (b), vorgestellte Seitenuhr): die Suche verlangte createdDateTime ≥ Auftrag
  // nach Geräteuhr – der Chat aus dem ersten Versuch galt als zu alt, „Erneut versuchen“ legte einen zweiten an
  it("Gruppenchat: Geräteuhr geht vor (Server meldet den Chat 1 h früher) → trotzdem gefunden, ein Chat", async () => {
    const h = await harness();
    h.mock.inject({ method: "POST", path: /^\/chats$/, status: 503, after: true });
    h.mock.clearRequests();
    await gruppenchat(h, "Absteckung Uhr 503");
    const first = chatsNamed(h, "Absteckung Uhr 503")[0]!;
    first.createdDateTime = new Date(Date.now() - 3_600_000).toISOString();
    await retryAll(h);
    expect(h.sync.queue.size).toBe(0);
    expect(posts(h, /^\/chats$/)).toHaveLength(1);
    expect(chatsNamed(h, "Absteckung Uhr 503")).toHaveLength(1);
    expect(h.store.getState().channels.find((c) => c.id === "ch-Absteckung Uhr 503")!.graph?.id).toBe(first.id);
  });

  it("Gruppenchat anlegen bei mehr als 50 Chats: Suche liest die Folgeseiten, ein Chat", async () => {
    const h = await harness();
    const s = h.store.getState();
    const meAad = s.people.find((p) => p.id === s.me)!.graph!.id;
    const old = new Date(Date.now() - 86_400_000).toISOString();
    for (let i = 0; i < 60; i += 1) h.mock.tenant.chats.set(`19:alt${i}@thread.v2`, { id: `19:alt${i}@thread.v2`, topic: `Alt ${i}`, chatType: "group", createdDateTime: old, webUrl: `https://teams.microsoft.com/l/chat/alt${i}/0`, members: [{ id: `cm-alt${i}`, userId: meAad }], messages: new Map(), pinned: new Map() });
    h.mock.inject({ method: "POST", path: /^\/chats$/, status: 503, after: true });
    h.mock.clearRequests();
    await gruppenchat(h, "Absteckung Süd 503");
    await retryAll(h);
    expect(h.sync.queue.size).toBe(0);
    expect(posts(h, /^\/chats$/)).toHaveLength(1);
    expect(chatsNamed(h, "Absteckung Süd 503")).toHaveLength(1);
    expect(h.mock.requests.filter((r) => r.method === "GET" && /^\/me\/chats/.test(r.path)).length).toBeGreaterThanOrEqual(2);
  });

  it("Gruppenchat mit mehr als 25 Mitgliedern: Mitglieder vollständig nachgelesen (Graph kappt $expand bei 25), ein Chat", async () => {
    const h = await harness();
    const s = h.store.getState();
    const others = s.people.filter((p) => p.id !== s.me && p.graph?.id);
    const extra = Array.from({ length: 30 - others.length }, (_, i) => ({ id: `pe-gross-${i}`, name: `Kollege ${i}`, email: `k${i}@firma.example`, graph: { id: `aad-gross-${i}` } }));
    h.mock.inject({ method: "POST", path: /^\/chats$/, status: 503, after: true });
    h.mock.clearRequests();
    await h.change((d) => {
      d.people.push(...(extra as unknown as State["people"]));
      d.channels.push({ id: "ch-gross", kind: "chat", name: "Gesamtteam 503", memberIds: [d.me, ...others.map((p) => p.id), ...extra.map((p) => p.id)] });
    });
    expect(h.sync.queue.ops.find((o) => o.kind === "chat.create")).toMatchObject({ unknown: true });
    expect((chatsNamed(h, "Gesamtteam 503")[0]!.members as unknown[]).length).toBeGreaterThan(25);
    await retryAll(h);
    expect(h.sync.queue.size).toBe(0);
    expect(posts(h, /^\/chats$/)).toHaveLength(1);
    expect(chatsNamed(h, "Gesamtteam 503")).toHaveLength(1);
    expect(h.mock.requests.some((r) => r.method === "GET" && /^\/chats\/[^/]+\/members/.test(r.path))).toBe(true);
  });

  for (const status of [400, 403]) {
    it(`Gruppenchat: Suche scheitert (${status}) → nicht neu angelegt, bleibt unklar, Protokollzeile, später ein Chat`, async () => {
      const h = await harness();
      const lines: string[] = [];
      const off = onAppLog((_l, t) => lines.push(t));
      try {
        h.mock.inject({ method: "POST", path: /^\/chats$/, status: 503, after: true });
        h.mock.clearRequests();
        await gruppenchat(h, `Absteckung West ${status}`);
        expect(h.sync.queue.ops.find((o) => o.kind === "chat.create")).toMatchObject({ unknown: true });
        h.mock.inject({ method: "GET", path: /^\/me\/chats\?/, status });
        for (const o of h.sync.queue.ops) o.nextAt = 0;
        await h.sync.flush();
        expect(posts(h, /^\/chats$/)).toHaveLength(1);
        expect(h.sync.queue.ops.find((o) => o.kind === "chat.create")).toMatchObject({ unknown: true });
        expect(lines.some((t) => t.includes(`Suche nach unklarem Ausgang gescheitert (${status}), nicht neu angelegt`))).toBe(true);
        await retryAll(h);
        expect(h.sync.queue.size).toBe(0);
        expect(posts(h, /^\/chats$/)).toHaveLength(1);
        expect(chatsNamed(h, `Absteckung West ${status}`)).toHaveLength(1);
      } finally {
        off();
      }
    });
  }

  // Frage der Wache 27.11.: scheitert die Suche dauerhaft (403 auf /me/chats), stand chat.create ohne Ende in der
  // Warteschlange, und der Nutzer sah nichts
  it("Gruppenchat: Suche scheitert dauerhaft (403) → Ende nach fester Zahl, „Nicht angelegt“ + „Erneut versuchen“, Protokollzeile", async () => {
    const h = await harness();
    const lines: string[] = [];
    const off = onAppLog((_l, t) => lines.push(t));
    try {
      h.mock.inject({ method: "POST", path: /^\/chats$/, status: 503, after: true });
      h.mock.clearRequests();
      await gruppenchat(h, "Absteckung Ost 403");
      h.mock.inject({ method: "GET", path: /^\/me\/chats\?/, status: 403, times: CHAT_SEARCH_MAX });
      for (let i = 0; i < CHAT_SEARCH_MAX + 2 && h.sync.queue.size; i += 1) {
        for (const o of h.sync.queue.ops) o.nextAt = 0;
        await h.sync.flush();
      }
      // Ende: kein Auftrag mehr, nichts doppelt angelegt, am Chat sichtbar
      expect(h.sync.queue.size).toBe(0);
      expect(posts(h, /^\/chats$/)).toHaveLength(1);
      expect(h.mock.requests.filter((r) => r.method === "GET" && /^\/me\/chats\?/.test(r.path))).toHaveLength(CHAT_SEARCH_MAX);
      const ch = h.store.getState().channels.find((c) => c.id === "ch-Absteckung Ost 403")!;
      expect(ch.graph).toBeUndefined();
      expect(ch.createError?.text).toBeTruthy();
      const giveUp = lines.filter((t) => t.includes(`Suche ${CHAT_SEARCH_MAX}-mal gescheitert (zuletzt 403, client-request-id `) && t.includes("aufgegeben"));
      expect(giveUp).toHaveLength(1);
      expect(giveUp[0]).not.toContain("Absteckung");
      // „Erneut versuchen“: sucht zuerst (Suche geht jetzt) und findet den Chat vom ersten Versuch – kein zweiter
      await h.change((d) => void expect(retryCreateChat(d, ch.id)).toBe(true));
      await retryAll(h);
      expect(h.sync.queue.size).toBe(0);
      expect(posts(h, /^\/chats$/)).toHaveLength(1);
      expect(chatsNamed(h, "Absteckung Ost 403")).toHaveLength(1);
      const after = h.store.getState().channels.find((c) => c.id === ch.id)!;
      expect(after.graph?.id).toBe(chatsNamed(h, "Absteckung Ost 403")[0]!.id);
      expect(after.createError).toBeUndefined();
    } finally {
      off();
    }
  });

  // Wache 27.11.: nach einem unklaren Versuch nie anlegen ohne vorherige erfolgreiche Suche – auch nicht über „Erneut versuchen“
  const giveUp = async (h: Harness, name: string) => {
    h.mock.inject({ method: "POST", path: /^\/chats$/, status: 503, after: true });
    await gruppenchat(h, name);
    h.mock.inject({ method: "GET", path: /^\/me\/chats\?/, status: 403, times: CHAT_SEARCH_MAX });
    for (let i = 0; i < CHAT_SEARCH_MAX + 2 && h.sync.queue.size; i += 1) {
      for (const o of h.sync.queue.ops) o.nextAt = 0;
      await h.sync.flush();
    }
    const ch = h.store.getState().channels.find((c) => c.id === `ch-${name}`)!;
    expect(ch.createError).toBeTruthy();
    return ch;
  };

  it("„Erneut versuchen“, Suche scheitert wieder → kein Anlegen, bleibt unklar", async () => {
    const h = await harness();
    const ch = await giveUp(h, "Absteckung Wieder 403");
    h.mock.clearRequests();
    h.mock.inject({ method: "GET", path: /^\/me\/chats\?/, status: 403, times: 100 });
    await h.change((d) => void retryCreateChat(d, ch.id));
    for (let i = 0; i < 3 && h.sync.queue.size; i += 1) {
      for (const o of h.sync.queue.ops) o.nextAt = 0;
      await h.sync.flush();
    }
    expect(posts(h, /^\/chats$/)).toHaveLength(0);
    expect(h.sync.queue.ops.find((o) => o.kind === "chat.create")).toMatchObject({ unknown: true });
    expect(chatsNamed(h, "Absteckung Wieder 403")).toHaveLength(1);
  });

  it("„Erneut versuchen“, der erste Versuch kam nie an → erst erfolgreiche Suche, dann genau ein Anlegen", async () => {
    const h = await harness();
    const ch = await giveUp(h, "Absteckung Nie 403");
    // der erste Chat ist in Teams nicht da (z. B. von einem Kollegen gelöscht): dann darf – nach der Suche – angelegt werden
    for (const [id, c] of h.mock.tenant.chats) if (c.topic === "Absteckung Nie 403") h.mock.tenant.chats.delete(id);
    h.mock.clearRequests();
    await h.change((d) => void retryCreateChat(d, ch.id));
    await retryAll(h);
    const seq = h.mock.requests.filter((r) => /^\/me\/chats\?|^\/chats$/.test(r.path)).map((r) => `${r.method} ${r.path.split("?")[0]} ${r.status}`);
    expect(seq).toEqual(["GET /me/chats 200", "POST /chats 201"]);
    expect(h.mock.requests.find((r) => r.method === "GET" && r.path.startsWith("/me/chats"))!.headers?.["client-request-id"]).toBeTruthy();
    expect(chatsNamed(h, "Absteckung Nie 403")).toHaveLength(1);
  });

  it("Antwort an den Organisator: eine Antwort-Mail (Suche über responseStatus)", async () => {
    const h = await harness({ aussen: "send" });
    const mb = h.mock.mailbox(h.sync.status().account!.email);
    const start = new Date(Date.now() + 2 * 86_400_000);
    start.setUTCHours(9, 0, 0, 0);
    const g = (d: Date) => ({ dateTime: d.toISOString().replace("Z", ""), timeZone: "UTC" });
    mb.events.set("AAMkAD-evt-503", { id: "AAMkAD-evt-503", subject: "Abstimmung 503", start: g(start), end: g(new Date(start.getTime() + 3_600_000)), isAllDay: false, attendees: [], location: { displayName: "" }, type: "singleInstance", changeKey: "Dw1", webLink: "https://outlook.office365.com/calendar/item/x", responseStatus: { response: "notResponded" }, isOrganizer: false, isCancelled: false, responseRequested: true, organizer: { emailAddress: { address: "kunde@extern.example", name: "Kunde" } }, _cancelled: [] });
    await h.pull();
    const ev = h.store.getState().events.find((e) => e.graph?.id === "AAMkAD-evt-503")!;
    h.mock.clearPost();
    h.mock.clearRequests();
    h.mock.inject({ method: "POST", path: /\/events\/[^/]+\/accept$/, status: 503, after: true });
    await h.change((d) => void (d.events.find((e) => e.id === ev.id)!.response = "accepted"));
    await h.sync.flush();
    expect(h.sync.queue.ops.find((o) => o.kind === "event.respond")).toMatchObject({ unknown: true });
    await retryAll(h);
    expect(h.sync.queue.size).toBe(0);
    expect(posts(h, /\/events\/[^/]+\/accept$/)).toHaveLength(1);
    expect(h.mock.post().filter((p) => p.art === "response")).toHaveLength(1);
  });
});
