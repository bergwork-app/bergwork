// Reine Funktionen der Graph-Anbindung: diffToOps, Zusammenfassen, Umwandlungen, HTTP-Client, Fähigkeiten.

import { describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import type { State } from "../domain/types";
import { capabilitiesOf, MSA_TENANT_ID } from "./capabilities";
import { recurrenceFromGraph, recurrenceToGraph } from "./convert";
import { createGraphHttp, graphArea, logGraphFailure, retryAfter } from "./http";
import { diffToOps, isCancel, mergeOp, type GraphOp } from "./ops";
import { blocksToOneNoteHtml, oneNoteHtmlToBlocks, guidFrom } from "./util";

/** Beispielzustand, als wäre alles schon in Microsoft 365 */
function synced(): State {
  const s = seed();
  let n = 0;
  const g = () => ({ id: `g${(n += 1)}`, etag: `e${n}` });
  for (const key of ["projects", "buckets", "tasks", "mailFolders", "mails", "events", "contacts", "channels", "chat", "notebooks", "sections", "pages", "files"] as const)
    for (const x of s[key] as { graph?: unknown }[]) x.graph = g();
  for (const p of s.projects) p.graph = { id: `doc-${p.id}`, extra: { folderId: `f-${p.id}`, driveId: "d", planId: `plan-${p.id}` } };
  return s;
}

const ops = (prev: State, next: State) => diffToOps(prev, next).filter((o): o is GraphOp => !isCancel(o));
const kinds = (prev: State, next: State) => ops(prev, next).map((o) => o.kind);

describe("diffToOps", () => {
  it("ohne Änderung: keine Operationen", () => {
    const s = synced();
    expect(diffToOps(s, structuredClone(s))).toEqual([]);
  });

  it("Mail: gelesen/Fahne → mail.patch mit Feldern und Basis; Ordner → mail.move", () => {
    const a = synced();
    const b = structuredClone(a);
    const m = b.mails.find((x) => !x.read)!;
    m.read = true;
    m.folderId = `${m.mailboxId}:archive`;
    const out = ops(a, b);
    expect(out.find((o) => o.kind === "mail.patch")).toMatchObject({ ref: m.id, fields: { read: true }, base: { read: false } });
    expect(out.find((o) => o.kind === "mail.move")).toMatchObject({ ref: m.id, fields: { folderId: `${m.mailboxId}:archive` } });
  });

  it("neue Einträge ohne Graph-ID → Neuanlage; aus Graph gekommene → nichts", () => {
    const a = synced();
    const b = structuredClone(a);
    b.tasks.push({ ...structuredClone(b.tasks[0]!), id: "t-neu", graph: undefined });
    b.tasks.push({ ...structuredClone(b.tasks[0]!), id: "t-remote", graph: { id: "remote" } });
    expect(kinds(a, b)).toEqual(["task.create"]);
  });

  it("Aufgabe gelöscht (Tombstone) → task.delete mit ETag; nie übertragene → Neuanlage aufheben", () => {
    const a = synced();
    a.tasks.push({ ...structuredClone(a.tasks[0]!), id: "t-lokal", graph: undefined });
    const b = structuredClone(a);
    b.tasks[0]!.deleted = true;
    b.tasks.find((t) => t.id === "t-lokal")!.deleted = true;
    const out = diffToOps(a, b);
    expect(out).toContainEqual(expect.objectContaining({ kind: "task.delete", data: { graphId: a.tasks[0]!.graph!.id, etag: a.tasks[0]!.graph!.etag, detailsEtag: null } }));
    expect(out).toContainEqual({ cancel: "task.create:t-lokal" });
  });

  it("Serie: Vorkommen gelöscht → cancelOccurrence je Tag; gelöstes Vorkommen → detach statt create", () => {
    const a = synced();
    const master = a.events.find((e) => e.recurrence)!;
    const b = structuredClone(a);
    const m = b.events.find((e) => e.id === master.id)!;
    m.recurrence!.exceptions = [...(m.recurrence!.exceptions ?? []), "2030-01-07", "2030-01-14"];
    b.events.push({ ...structuredClone(m), id: "ev-einzeln", recurrence: undefined, seriesId: m.id, start: "2030-01-14T10:00:00.000Z", end: "2030-01-14T11:00:00.000Z", graph: undefined });
    const out = ops(a, b);
    expect(out.filter((o) => o.kind === "event.cancelOccurrence").map((o) => o.data!.day)).toEqual(["2030-01-07"]);
    expect(out.find((o) => o.kind === "event.detach")).toMatchObject({ ref: "ev-einzeln", data: { masterId: m.id, day: "2030-01-14" } });
  });

  it("Projekt: Projektdatei nur mit geänderten Schlüsseln; Umbenennen → project.rename", () => {
    const a = synced();
    const b = structuredClone(a);
    const p = b.projects[0]!;
    p.name = "Neu";
    p.variables[0]!.value = "X";
    const out = ops(a, b);
    expect(out.find((o) => o.kind === "project.rename")).toMatchObject({ fields: { name: "Neu" } });
    expect(Object.keys(out.find((o) => o.kind === "project.doc")!.fields!).sort()).toEqual(["name", "variables"]);
  });

  it("Kontaktvorschläge erst nach Bestätigung übertragen", () => {
    const a = synced();
    a.contacts.push({ id: "c-vorschlag", name: "X", emails: ["x@y.example"], phones: [], status: "suggested", projectIds: [], source: "mail", createdAt: "2026-01-01" });
    const b = structuredClone(a);
    expect(kinds(a, b)).toEqual([]);
    b.contacts.find((c) => c.id === "c-vorschlag")!.status = "confirmed";
    expect(kinds(a, b)).toEqual(["contact.create"]);
  });

  it("Dateien nur für online geführte Wurzeln", () => {
    const a = synced();
    const b = structuredClone(a);
    const f = b.files.find((x) => x.kind === "file")!;
    f.name = "umbenannt.pdf";
    expect(diffToOps(a, b).some((o) => !isCancel(o) && o.kind === "file.patch")).toBe(false);
    expect(diffToOps(a, b, { onlineRoots: new Set([f.rootId]) })).toContainEqual(expect.objectContaining({ kind: "file.patch", ref: f.id }));
  });

  it("Neustart: diffToOps(leer, Zustand) liefert nur Neuanlagen ohne Graph-ID", () => {
    const s = synced();
    s.mails.push({ ...structuredClone(s.mails[0]!), id: "m-entwurf", isDraft: true, graph: undefined });
    const out = ops({ ...seed(), projects: [], buckets: [], tasks: [], mailFolders: [], mails: [], events: [], contacts: [], channels: [], chat: [], notebooks: [], sections: [], pages: [], files: [] }, s);
    expect(out.filter((o) => o.kind.endsWith("create") || o.kind === "mail.draft").map((o) => o.ref)).toEqual(["m-entwurf"]);
  });
});

describe("Warteschlange: Zusammenfassen", () => {
  const make = (op: GraphOp) => ({ ...op, id: op.key });
  it("gleicher Schlüssel → neueste Felder, älteste Basis; zurück auf Basis → entfällt", () => {
    let q = mergeOp([], { key: "mail.patch:m", kind: "mail.patch", ref: "m", fields: { read: true }, base: { read: false } }, make);
    q = mergeOp(q, { key: "mail.patch:m", kind: "mail.patch", ref: "m", fields: { flagged: true }, base: { flagged: false } }, make);
    expect(q[0]).toMatchObject({ fields: { read: true, flagged: true }, base: { read: false, flagged: false } });
    q = mergeOp(q, { key: "mail.patch:m", kind: "mail.patch", ref: "m", fields: { read: false, flagged: false }, base: { read: true, flagged: true } }, make);
    expect(q).toEqual([]);
  });
  it("Änderung an noch nicht angelegtem Eintrag geht in der Neuanlage auf", () => {
    let q = mergeOp([], { key: "task.create:t", kind: "task.create", ref: "t" }, make);
    q = mergeOp(q, { key: "task.patch:t", kind: "task.patch", ref: "t", fields: { title: "x" }, base: { title: "y" } }, make);
    expect(q.map((o) => o.kind)).toEqual(["task.create"]);
  });
  it("erste projekt.json (ganzer Stand) bleibt ganz, auch wenn danach Play „Letzte Aktivität“ ändert – und umgekehrt", () => {
    const whole = { key: "project.doc:p", kind: "project.doc" as const, ref: "p" };
    const play = { ...whole, fields: { lastActivity: "2026-11-23T16:30:01.000Z" }, base: { lastActivity: "2026-11-23T16:30:00.000Z" } };
    for (const [first, second] of [
      [whole, play],
      [play, whole],
      [whole, whole],
    ]) {
      const q = mergeOp(mergeOp([], first, make), second, make);
      expect(q).toHaveLength(1);
      expect(q[0]!.fields, "ganzer Stand").toBeUndefined();
      expect(q[0]!.base).toBeUndefined();
    }
    // Teil-Ops vereinigen weiter je Feld; zurück auf die Basis entfällt weiter
    let q = mergeOp([], play, make);
    q = mergeOp(q, { ...whole, fields: { name: "Neu" }, base: { name: "Alt" } }, make);
    expect(q[0]).toMatchObject({ fields: { lastActivity: play.fields.lastActivity, name: "Neu" }, base: { lastActivity: play.base.lastActivity, name: "Alt" } });
    q = mergeOp(q, { ...whole, fields: { lastActivity: play.base.lastActivity, name: "Alt" }, base: { lastActivity: play.fields.lastActivity, name: "Neu" } }, make);
    expect(q).toEqual([]);
  });
  it("Umbenennen: „nur Titel“ (ohne Felder) und Ordner-Umbenennen vereinigen sich, der neue Name geht nie verloren", () => {
    const titles = { key: "project.rename:p", kind: "project.rename" as const, ref: "p" };
    const folder = { ...titles, fields: { name: "Neu" }, base: { name: "Alt" } };
    for (const [first, second] of [
      [titles, folder],
      [folder, titles],
    ]) expect(mergeOp(mergeOp([], first, make), second, make)[0]).toMatchObject({ fields: { name: "Neu" } });
  });
});

describe("Umwandlungen", () => {
  it("Serien Graph ↔ Bergwork", () => {
    const start = "2026-11-02T08:00:00.000Z";
    for (const r of [
      { freq: "daily", interval: 2 },
      { freq: "weekdays", interval: 1, until: "2026-12-31" },
      { freq: "weekly", interval: 1 },
      { freq: "monthly", interval: 3 },
      { freq: "yearly", interval: 1 },
    ] as const)
      expect(recurrenceFromGraph(recurrenceToGraph(r, start), start)).toEqual(r);
    expect(recurrenceFromGraph({ pattern: { type: "daily", interval: 1 }, range: { type: "numbered", startDate: "2026-11-02", numberOfOccurrences: 3 } }, start)?.until).toBe("2026-11-04");
  });

  it("OneNote-HTML → Blöcke → HTML", () => {
    const html = `<html><head><title>Ortstermin</title></head><body><h1>Ortstermin</h1><p>Treffpunkt &amp; Zeit</p><ul><li>Pflock A</li></ul><ol><li>Erst</li></ol><p data-tag="to-do:completed">Fotos</p><p data-tag="to-do">Messen</p><img alt="Skizze" src="x"/></body></html>`;
    const blocks = oneNoteHtmlToBlocks(html, "b");
    expect(blocks.map((b) => [b.type, b.text, b.checked])).toEqual([
      ["h1", "Ortstermin", undefined],
      ["p", "Treffpunkt & Zeit", undefined],
      ["bullet", "Pflock A", undefined],
      ["number", "Erst", undefined],
      ["todo", "Fotos", true],
      ["todo", "Messen", false],
      ["image", "Skizze", undefined],
    ]);
    expect(oneNoteHtmlToBlocks(blocksToOneNoteHtml("T", blocks), "c").map((b) => b.type)).toEqual(blocks.map((b) => b.type));
  });

  it("stabile GUIDs für Planner-Checklisten", () => {
    expect(guidFrom("c-1")).toBe(guidFrom("c-1"));
    expect(guidFrom("c-1")).not.toBe(guidFrom("c-2"));
    expect(guidFrom("c-1")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe("HTTP-Client", () => {
  it("Retry-After in Sekunden oder als Datum, ungekappt (#332: Microsoft verlängert die Drosselung, wer früher fragt)", () => {
    expect(retryAfter("3")).toBe(3000);
    expect(retryAfter("9999")).toBe(9_999_000);
    expect(retryAfter(null)).toBeUndefined();
  });

  it("schickt das Token nie an fremde Adressen (nextLink)", async () => {
    const http = createGraphHttp({ baseUrl: "https://graph.microsoft.com/v1.0", getToken: async () => "t", fetch: (async () => new Response("{}")) as typeof fetch });
    await expect(http.request({ method: "GET", path: "https://evil.example/v1.0/me" })).rejects.toThrow(/Fremde Adresse/);
  });

  it("401 → einmal mit frischem Token; IdType=ImmutableId immer gesetzt", async () => {
    const seen: string[] = [];
    let calls = 0;
    const http = createGraphHttp({
      baseUrl: "https://graph.microsoft.com/v1.0",
      getToken: async (force) => (force ? "neu" : "alt"),
      fetch: (async (_url: string, init: RequestInit) => {
        const h = init.headers as Record<string, string>;
        seen.push(`${h.authorization}|${h.prefer}`);
        calls += 1;
        return new Response(calls === 1 ? "" : "{}", { status: calls === 1 ? 401 : 200, headers: { "content-type": "application/json" } });
      }) as unknown as typeof fetch,
    });
    const res = await http.request({ method: "GET", path: "/me" });
    expect(res.status).toBe(200);
    expect(seen).toEqual([`Bearer alt|IdType="ImmutableId", outlook.body-content-type="text"`, `Bearer neu|IdType="ImmutableId", outlook.body-content-type="text"`]);
  });
});

describe("HTTP-Client: Textformat", () => {
  it("Standard Text, eigene Angabe (HTML für die Vorschau) ersetzt ihn", async () => {
    const seen: string[] = [];
    const http = createGraphHttp({ baseUrl: "https://graph.microsoft.com/v1.0", getToken: async () => "t", fetch: (async (_u: string, init: RequestInit) => (seen.push((init.headers as Record<string, string>).prefer), new Response("{}"))) as unknown as typeof fetch });
    await http.request({ method: "GET", path: "/me/messages/x" });
    await http.request({ method: "GET", path: "/me/messages/x", headers: { Prefer: 'outlook.body-content-type="html"' } });
    expect(seen[0]).toContain('outlook.body-content-type="text"');
    expect(seen[1]).toContain('outlook.body-content-type="html"');
    expect(seen[1]).not.toContain('"text"');
  });
});

describe("HTTP-Client: Zeitlimit", () => {
  const hang = (() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;
  const opts = { baseUrl: "https://graph.microsoft.com/v1.0", getToken: async () => "t", sleep: async () => undefined, timeoutMs: 20, stallMs: 20 };

  it("hängende Verbindung beim Lesen: wiederholt, dann „keine Antwort“ statt ewig zu warten", async () => {
    let calls = 0;
    const http = createGraphHttp({ ...opts, maxRetries: 2, fetch: ((...a: Parameters<typeof fetch>) => ((calls += 1), hang(...a))) as typeof fetch });
    const res = await http.request({ method: "GET", path: "/me" });
    expect(res.status).toBe(0);
    expect(res.body.error.code).toBe("timeout");
    expect(calls).toBe(3);
  });

  it("hängende Änderung: genau ein Versuch (Ausgang unklar, die Warteschlange entscheidet)", async () => {
    let calls = 0;
    const http = createGraphHttp({ ...opts, fetch: ((...a: Parameters<typeof fetch>) => ((calls += 1), hang(...a))) as typeof fetch });
    const res = await http.request({ method: "POST", path: "/me/sendMail", body: {} });
    expect(res.status).toBe(0);
    expect(calls).toBe(1);
  });

  it("Stillstand mitten im Download: Abbruch über das AbortSignal", async () => {
    const http = createGraphHttp({
      ...opts,
      maxRetries: 0,
      fetch: (async (_u: string, init: RequestInit) => {
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new Uint8Array([1, 2, 3]));
            init.signal?.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
          },
        });
        return new Response(body, { status: 200 });
      }) as unknown as typeof fetch,
    });
    const res = await http.request({ method: "GET", path: "/me/drive/items/x/content", responseType: "base64" });
    expect(res.status).toBe(0);
    expect(res.body.error.code).toBe("timeout");
  });

  it("langsamer, aber stetiger Download läuft durch (jedes Stück verlängert)", async () => {
    const http = createGraphHttp({
      ...opts,
      timeoutMs: 1000,
      stallMs: 30,
      fetch: (async () => {
        let n = 0;
        const body = new ReadableStream<Uint8Array>({
          async pull(c) {
            await new Promise((r) => setTimeout(r, 15));
            if ((n += 1) > 5) c.close();
            else c.enqueue(new Uint8Array([n]));
          },
        });
        return new Response(body, { status: 200 });
      }) as unknown as typeof fetch,
    });
    const res = await http.request({ method: "GET", path: "/me/drive/items/x/content", responseType: "base64" });
    expect(res.status).toBe(200);
    expect(res.body).toBe(btoa(String.fromCharCode(1, 2, 3, 4, 5)));
  });
});

describe("Protokoll der Graph-Fehler", () => {
  it("Bereich ohne IDs, Adressen und Ordnernamen", () => {
    expect(graphArea("https://graph.microsoft.com/v1.0/users/info@firma.example/mailFolders/AAMkAGI2TG93AAA=/messages/delta?$select=subject")).toBe("users/…/mailFolders/…/messages/delta");
    expect(graphArea("/drives/b!abc123/root:/Projekte/Kunde Müller:/children")).toBe("drives/…/root:…:/children");
    expect(graphArea("/sites/root:/sites/Vermessung:")).toBe("sites/root:…:");
    expect(graphArea("/me/events")).toBe("me/events");
  });

  it("Status, Fehlercode und request-id, gleiche Fehler höchstens einmal je Minute", () => {
    const req = { method: "GET" as const, path: "/me/planner/tasks" };
    const res = { status: 403, headers: { "request-id": "0f1e2d3c-aaaa-bbbb-cccc-1234567890ab" }, body: { error: { code: "Forbidden", message: "Max Mustermann darf nicht" } } };
    const line = logGraphFailure(req, res, 1_000_000);
    expect(line).toBe("GET me/planner/tasks 403 Forbidden – … darf nicht – request-id 0f1e2d3c-aaaa-bbbb-cccc-1234567890ab");
    expect(line).not.toContain("Mustermann");
    expect(logGraphFailure(req, res, 1_010_000)).toBeNull();
    expect(logGraphFailure(req, res, 1_070_000)).toContain("(+1 gleiche)");
    expect(logGraphFailure(req, { status: 200, headers: {}, body: {} })).toBeNull();
  });
});

describe("Fähigkeiten", () => {
  it("persönliches Konto: To Do statt Planner, kein Teams/SharePoint", () => {
    const caps = capabilitiesOf({ name: "A", email: "a@outlook.com", tenantId: MSA_TENANT_ID, userId: "1", scopes: ["Mail.ReadWrite", "Tasks.ReadWrite", "Files.ReadWrite.All", "Notes.ReadWrite"] });
    expect(caps).toMatchObject({ account: "personal", tasks: "todo", teams: false, sharepoint: false, onenote: true, mail: true, calendar: false });
  });
  it("Arbeitskonto ohne Admin-Zustimmung: keine Kanalnachrichten/Mitglieder", () => {
    const caps = capabilitiesOf({ name: "A", email: "a@firma.example", tenantId: "t", userId: "1", scopes: ["Team.ReadBasic.All", "Tasks.ReadWrite", "Chat.ReadWrite"] });
    expect(caps).toMatchObject({ account: "work", teams: true, channelMessages: false, teamMembers: false, tasks: "planner", chats: true });
  });
});

// Rückmeldung 27.11.2026: `POST …/send` wiederholt der Transport nie selbst – ein 502/503/504 kann von der Schicht davor
// kommen, nachdem Exchange schon gesendet hat. Ausnahme nur 429 mit Retry-After (nachweislich nicht ausgeführt) und das
// Erneuern des Tokens nach 401. Andere Änderungen behalten ihre Wiederholung bei 429/503.
describe("HTTP-Client: Senden einer Mail wird nie selbst wiederholt", () => {
  const folge = (statuses: { status: number; retryAfter?: string }[]) => {
    let calls = 0;
    const http = createGraphHttp({
      baseUrl: "https://graph.microsoft.com/v1.0",
      getToken: async () => "t",
      sleep: async () => undefined,
      fetch: (async () => {
        const s = statuses[Math.min(calls, statuses.length - 1)]!;
        calls += 1;
        return new Response(s.status === 202 ? null : "{}", { status: s.status, headers: { "content-type": "application/json", ...(s.retryAfter !== undefined ? { "retry-after": s.retryAfter } : {}) } });
      }) as unknown as typeof fetch,
    });
    return { http, calls: () => calls };
  };
  const senden = { method: "POST" as const, path: "/me/messages/m1/send", once: true };

  for (const status of [500, 502, 503, 504]) {
    it(`${status} auf POST …/send: genau ein Aufruf, die Antwort geht an den Abgleich`, async () => {
      const f = folge([{ status }, { status: 202 }]);
      expect((await f.http.request(senden)).status).toBe(status);
      expect(f.calls()).toBe(1);
    });
  }

  it("429 ohne Retry-After auf POST …/send: genau ein Aufruf (nicht sicher von Graph)", async () => {
    const f = folge([{ status: 429 }, { status: 202 }]);
    expect((await f.http.request(senden)).status).toBe(429);
    expect(f.calls()).toBe(1);
  });

  it("429 mit Retry-After auf POST …/send: wiederholt (Graph hat nachweislich nicht ausgeführt)", async () => {
    const f = folge([{ status: 429, retryAfter: "0" }, { status: 202 }]);
    expect((await f.http.request(senden)).status).toBe(202);
    expect(f.calls()).toBe(2);
  });

  // #261: `POST /me/events` verschickt Einladungen (Wirkung bei Dritten) und wird bei 503 nicht mehr selbst wiederholt –
  // das Gegenstück ist eine eigene, idempotente Änderung
  it("andere Änderungen wie bisher: 503 wird selbst wiederholt – Gegenstück", async () => {
    const f = folge([{ status: 503 }, { status: 200 }]);
    expect((await f.http.request({ method: "PATCH", path: "/me/events/e1", body: {} })).status).toBe(200);
    expect(f.calls()).toBe(2);
  });
});
