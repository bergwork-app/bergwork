// #293 (Prüfung 30.11.2026, Klasse „erledigt ohne Beleg“): Eine Marke bzw. ein Zustand „erledigt/abgelegt“ gilt nur,
// wenn die Wirkung nachweislich eingetreten ist. Dazu: der Graph-Mock vergibt ohne `Prefer: IdType="ImmutableId"`
// veränderliche IDs wie Microsoft (auch je `$batch`-Teilanfrage) – sonst konnte die Ursache von #288 nie rot werden.

import { afterAll, describe, expect, it } from "vitest";
import type { AutomationEntry } from "../domain/automations";
import type { State } from "../domain/types";
import { filedIn, filedState, archiveIncoming } from "../domain/mail";
import { GONE_TRIES, dueNow, retryLater } from "../domain/automation-backlog";
import { replyInput, saveDraft, setRead } from "../domain/mail-actions";
import { runQueuedMail, type CatchUpDeps } from "../features/automations/catchup";
import { __resetMarks, markProp } from "../features/automations/marks";
import { dumpRequests, harness, type Harness } from "./testing";

afterAll(() => dumpRequests());

type H = Awaited<ReturnType<typeof harness>>;

const flushAll = async (h: H) => {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};
const ownBox = (s: State) => s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;

describe("Abgelegt nur mit Beleg: Ordner der früheren Ablage unbekannt (#293, domain/mail.ts filedIn)", () => {
  it("Kennung zeigt auf einen unbekannten Ordner → nicht „abgelegt“, und es wird auch nichts doppelt abgelegt", async () => {
    const h = await harness();
    const s0 = h.store.getState();
    const project = s0.projects.find((p) => !p.archived)!;
    const mail = s0.mails.find((m) => m.direction === "in" && !m.isDraft && !m.shared)!;
    const before = s0.files.length;
    const notes: string[] = [];
    h.store.applyExternal((d) => {
      d.conversations[mail.conversationId] = project.id;
      const m = d.mails.find((x) => x.id === mail.id)!;
      m.archivedFolderId = "f-gibt-es-nicht";
      expect(filedIn(d, m, project.id), "ohne Beleg nicht abgelegt").toBe(false);
      expect(filedState(d, m, project.id)).toBe("unknown");
      archiveIncoming(d, m, { enabled: true, path: "{Eingang}/{Datum} - {Absender}", emptyFolders: true, skipInlineImages: false }, notes);
    });
    const after = h.store.getState();
    expect(after.files.length, "nichts doppelt abgelegt").toBe(before);
    expect(after.mails.find((x) => x.id === mail.id)!.archivedFolderId).toBe("f-gibt-es-nicht");
    expect(notes.length).toBe(1);
  });
});

describe("Übernahme einer Mail: 404 heißt nicht erledigt (#293, marks.ts claimMail)", () => {
  const T0 = "2030-01-01T08:00:00.000Z";
  const entry: AutomationEntry = { scope: "personal", def: { id: "auto-404", code: "", manifest: { name: "404-Test", trigger: { event: "mail.assigned" } }, enabled: true, createdBy: "u", createdAt: T0, updatedAt: T0 } };
  const deps = (h: Harness, runs: string[]): CatchUpDeps => ({
    state: () => h.store.getState(),
    update: (fn) => h.store.applyExternal((d) => void fn(d)),
    transport: () => h.sync.transport,
    deviceId: "dev-a",
    now: () => new Date("2030-02-01T09:00:00Z"),
    ensureMail: () => null,
    async run(_e, mailId) {
      runs.push(mailId);
      return { id: `run-${runs.length}`, status: "ok" };
    },
  });

  it("Marke setzen gibt 404 → „gone“, kein Lauf, keine Marke; danach läuft die Mail genau einmal", async () => {
    __resetMarks();
    const h = await harness({ validate: undefined });
    const box = ownBox(h.store.getState());
    const g = h.mock.receive(box.address, { subject: "Verschoben beim Übernehmen", from: "kunde@extern.example" });
    await h.pull();
    const local = h.store.getState().mails.find((m) => m.graph?.id === g.id)!.id;
    const runs: string[] = [];
    h.mock.inject({ method: "PATCH", path: new RegExp(`/messages/${g.id}$`), status: 404, times: 1 });
    expect(await runQueuedMail(deps(h, runs), entry, local)).toBe("gone");
    expect(runs).toEqual([]);
    const mark = (h.mock.mailbox(box.address).messages.get(g.id as string)!.singleValueExtendedProperties as { id: string; value: string }[] | undefined)?.find((p) => p.id.toLowerCase() === markProp(entry.def.id).toLowerCase());
    expect(mark).toBeUndefined();
    expect(await runQueuedMail(deps(h, runs), entry, local)).toBe("ran");
    expect(await runQueuedMail(deps(h, runs), entry, local)).toBe("finished");
    expect(runs).toEqual([local]);
  });

  it("Warteschlange: „gone“ kommt nach einer Wartezeit wieder, nach GONE_TRIES weg – nie als erledigt vermerkt", () => {
    const now = new Date("2030-02-01T09:00:00Z");
    const s = { automationQueue: [{ key: "k1", automationId: "a", trigger: "mail.assigned", target: { kind: "mail", id: "m1" }, at: now.toISOString(), depth: 0 }], automationDone: [] } as unknown as State;
    expect(retryLater(s, "k1", now)).toBe(true);
    const q = s.automationQueue![0]!;
    expect(dueNow(q, now)).toBe(false);
    expect(dueNow(q, new Date(now.getTime() + 61_000))).toBe(true);
    for (let i = 1; i < GONE_TRIES; i += 1) expect(retryLater(s, "k1", now)).toBe(true);
    expect(retryLater(s, "k1", now)).toBe(false);
    expect(s.automationQueue).toEqual([]);
    expect(s.automationDone ?? []).not.toContain("k1");
  });
});

describe("Entwurf: scheitert das Merken der Graph-ID, wird nicht still weitergemacht (#293, exec-mail.ts)", () => {
  it("Merken scheitert einmal, dann der Anhangs-Abruf: trotzdem genau ein Entwurf in Outlook", async () => {
    const h = await harness();
    // Graph-ID an die Mail schreiben scheitert genau einmal – direkt nach dem Anlegen (createReply), also beim Merken
    let failOnce = false;
    let failed = false;
    const apply = h.store.applyExternal.bind(h.store);
    h.store.applyExternal = (fn) => {
      if (failOnce && !failed && h.mock.allRequests().some((r) => /\/createReply$/.test(r.path))) {
        failed = true;
        throw new Error("Zustand nicht geschrieben");
      }
      return apply(fn);
    };
    const s = h.store.getState();
    const box = ownBox(s);
    const incoming = s.mails.find((m) => m.mailboxId === box.id && m.direction === "in" && m.graph && !m.isDraft)!;
    const drafts = () => [...h.mock.mailbox(box.address).messages.values()].filter((m) => m.isDraft === true).length;
    const before = drafts();
    const att = { id: "att-293", name: "Probe.txt", mime: "text/plain", size: 5, content: { type: "text" as const, text: "Probe" } };
    const input = { ...replyInput(s, incoming, "reply"), body: "Antwort 1", attachments: [att] };
    failOnce = true;
    h.mock.inject({ method: "GET", path: /\/messages\/[^/]+\/attachments(\?|$)/, status: 400, times: 1 });
    let id = "";
    await h.change((d) => void (id = saveDraft(d, input)));
    await flushAll(h);
    expect(failed, "Merken ist gescheitert").toBe(true);
    await h.change((d) => void saveDraft(d, { ...input, id, body: "Antwort 2" } as Parameters<typeof saveDraft>[1]));
    await flushAll(h);
    expect(h.mock.allRequests().filter((r) => r.method === "POST" && /\/createReply$/.test(r.path)), "createReply").toHaveLength(1);
    expect(drafts() - before, "Entwürfe in Outlook").toBe(1);
  });
});

describe("Graph-Mock: IDs wie Microsoft (#293)", () => {
  const prefer = 'IdType="ImmutableId"';
  async function call(h: H, method: string, path: string, opts: { prefer?: string; body?: unknown } = {}) {
    const box = ownBox(h.store.getState());
    const token = h.mock.issueToken(box.address);
    const res = await h.mock.fetch(`https://graph.microsoft.com/v1.0${path}`, {
      method,
      headers: { authorization: `Bearer ${typeof token === "string" ? token : (token as { access_token: string }).access_token}`, "content-type": "application/json", ...(opts.prefer ? { prefer: opts.prefer } : {}) },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    });
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  }

  it("ohne IdType=ImmutableId: veränderliche ID, nach move neu, die alte gibt 404; mit dem Header bleibt sie", async () => {
    const h = await harness();
    const box = ownBox(h.store.getState());
    const g = h.mock.receive(box.address, { subject: "ID-Probe", from: "kunde@extern.example" });
    const rest0 = (await call(h, "GET", `/me/messages/${g.id}?$select=id`)).body.id as string;
    expect(rest0).not.toBe(g.id);
    expect((await call(h, "GET", `/me/messages/${g.id}?$select=id`, { prefer })).body.id).toBe(g.id);
    const archive = h.mock.folder(box.address, "archive") ?? h.mock.folder(box.address, "deleteditems");
    const moved = await call(h, "POST", `/me/messages/${rest0}/move`, { body: { destinationId: archive.id } });
    expect(moved.status).toBe(201);
    expect(moved.body.id).not.toBe(rest0);
    expect((await call(h, "GET", `/me/messages/${rest0}?$select=id`)).status, "alte REST-ID").toBe(404);
    expect((await call(h, "GET", `/me/messages/${g.id}?$select=id`, { prefer })).body.id, "unveränderliche ID").toBe(g.id);
  });

  it("$batch: Prefer der äußeren Anfrage gilt nicht für Teilanfragen, nur der eigene", async () => {
    const h = await harness();
    const box = ownBox(h.store.getState());
    const g = h.mock.receive(box.address, { subject: "Batch-Probe", from: "kunde@extern.example" });
    const res = await call(h, "POST", "/$batch", {
      prefer,
      body: { requests: [{ id: "1", method: "GET", url: `/me/messages/${g.id}?$select=id` }, { id: "2", method: "GET", url: `/me/messages/${g.id}?$select=id`, headers: { prefer } }] },
    });
    const byId = new Map((res.body.responses as { id: string; body: { id: string } }[]).map((r) => [r.id, r.body.id]));
    expect(byId.get("1")).not.toBe(g.id);
    expect(byId.get("2")).toBe(g.id);
  });

  /** Transport ohne `IdType="ImmutableId"` (Fix herausgenommen): oben und in jeder $batch-Teilanfrage */
  const ohneImmutable = (f: typeof fetch): typeof fetch =>
    (async (input: RequestInfo | URL, init?: RequestInit) => {
      const strip = (v: string) => v.split(",").map((x) => x.trim()).filter((x) => x && !/^IdType\s*=/i.test(x)).join(", ");
      const headers = new Headers(init?.headers);
      const p = headers.get("prefer");
      if (p !== null) strip(p) ? headers.set("prefer", strip(p)) : headers.delete("prefer");
      let body = init?.body;
      if (typeof body === "string" && /\$batch/.test(String(input))) {
        const b = JSON.parse(body) as { requests?: { headers?: Record<string, string> }[] };
        for (const r of b.requests ?? []) for (const k of Object.keys(r.headers ?? {})) if (k.toLowerCase() === "prefer") strip(r.headers![k]!) ? (r.headers![k] = strip(r.headers![k]!)) : delete r.headers![k];
        body = JSON.stringify(b);
      }
      return f(input, { ...init, headers, body });
    }) as typeof fetch;

  for (const fix of [true, false]) {
    it(`Ablauf: Mail in Outlook verschoben, dann in der App gelesen markiert – ${fix ? "mit unveränderlichen IDs direkt" : "ohne (Header raus) erst 404, dann über die Neusuche"}`, async () => {
      const h = await harness(fix ? {} : { wrapFetch: ohneImmutable });
      const box = ownBox(h.store.getState());
      const g = h.mock.receive(box.address, { subject: `Ablauf-Probe ${fix}`, from: "kunde@extern.example" });
      await h.pull();
      const local = h.store.getState().mails.find((m) => m.subject === `Ablauf-Probe ${fix}`)!;
      // Outlook (anderer Client) verschiebt die Mail
      const archive = h.mock.folder(box.address, "archive") ?? h.mock.folder(box.address, "deleteditems");
      expect((await call(h, "POST", `/me/messages/${g.id}/move`, { prefer, body: { destinationId: archive.id } })).status).toBe(201);
      await h.change((d) => setRead(d, [local.id], true));
      await flushAll(h);
      const patched = h.mock.allRequests().filter((r) => r.method === "PATCH" && r.path.includes("/messages/"));
      // ohne unveränderliche IDs läuft die gespeicherte ID ins Leere (404) – der Mock wechselt IDs wie Microsoft; seit #291
      // findet die App die Mail danach neu, das Ergebnis stimmt in beiden Fällen
      expect(patched.some((r) => r.status === 404)).toBe(!fix);
      expect(patched.some((r) => r.status >= 200 && r.status < 300)).toBe(true);
      // und zwar an der gemeinten Mail: in Outlook ist genau sie danach gelesen
      const inOutlook = [...h.mock.mailbox(box.address).messages.values()].filter((x) => x.subject === `Ablauf-Probe ${fix}`);
      expect(inOutlook.length).toBe(1);
      expect(inOutlook[0]!.isRead).toBe(true);
    });
  }
});
