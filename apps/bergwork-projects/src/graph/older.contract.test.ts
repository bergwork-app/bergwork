// #409: „Ältere Mails laden“ in „Alle Mails“ und in den Projektmails (graph/older.ts) – aus allen eigenen Postfächern, nach
// Datum gemischt, ohne Doppelte, ein gesperrtes Postfach hält die übrigen nicht auf. Und es bleibt beim Lesen: auch die
// nächsten Abgleiche verschieben, teilen und vermerken nichts dafür, keine Automation holt etwas nach.
import { describe, expect, it } from "vitest";
import type { AutomationEntry } from "../domain/automations";
import { assignConversation } from "../domain/mail";
import { inFolder, listConversations } from "../domain/mail-actions";
import { ownBoxes } from "../domain/mail-share";
import { pumpMail, type CatchUpDeps } from "../features/automations/catchup";
import { loadOlder, olderCursor, PAGE, type OlderCursor, type OlderView } from "./older";
import { harness, type Harness } from "./testing";

const P = "p-uferbogen";
const TAG = 86_400_000;
const before = () => new Date(Date.now() - 30 * TAG).toISOString();
/** vor `n` Tagen; außerhalb des Abgleichs (120 Tage im Test) */
const vor = (n: number) => new Date(Date.now() - n * TAG).toISOString();

const boxen = (h: Harness) => {
  const s = h.store.getState();
  return { mein: s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!, firma: s.mailboxes.find((b) => b.kind === "shared")! };
};
type Post = { subject: string; tage: number; ordner?: string; conversationId?: string; internetMessageId?: string; inReplyTo?: string };
/**
 * Mail in Microsoft 365, älter als der Abgleich; `ordner` = Graph-ID. Danach vor dem Laden nicht abgleichen: das Delta des
 * Mocks liefert Geändertes ohne Blick auf das Zeitfenster (Graph behält den Filter im Delta-Link)
 */
function alt(h: Harness, address: string, m: Post) {
  const x = h.mock.receive(address, { from: "amt@extern.example", ...m });
  x.receivedDateTime = x.sentDateTime = vor(m.tage);
  if (m.ordner) x.parentFolderId = m.ordner;
  return x;
}
const ordner = (h: Harness, box: string, kind: string) => h.store.getState().mailFolders.find((f) => f.mailboxId === box && f.kind === kind)!.graph!.id;
const lade = (h: Harness, view: OlderView, cursor: OlderCursor) => loadOlder({ transport: h.sync.transport, getState: h.store.getState, apply: (fn) => h.store.applyExternal(fn), before: before() }, view, cursor);
const betreffe = (h: Harness, ids: string[]) => {
  const byId = new Map(h.store.getState().mails.map((m) => [m.id, m]));
  return ids.map((id) => byId.get(id)!).sort((a, b) => b.date.localeCompare(a.date)).map((m) => m.subject);
};
const einmal = (h: Harness) => {
  const ids = h.store.getState().mails.flatMap((m) => (m.graph && !m.shared ? [m.graph.id] : []));
  expect(new Set(ids).size).toBe(ids.length);
};
const ruhe = async (h: Harness) => {
  for (let i = 0; i < 3; i += 1) {
    await h.pull();
    for (let j = 0; j < 6 && h.sync.queue.size; j += 1) await h.sync.flush();
  }
};
/** Schreibzugriffe, die andere sehen bzw. Outlook ändern: Mails verschieben/ändern, Projektdaten, geteilte Kopien */
const schreibt = (h: Harness, ab: number) =>
  h.mock.allRequests().slice(ab).filter((r) => r.method !== "GET" && (/\/messages\//.test(r.path) || /\.bergwork\/mails/.test(decodeURIComponent(r.path)))).map((r) => `${r.method} ${decodeURIComponent(r.path)}`);

describe("„Alle Mails“ eines Postfachs", () => {
  it("nächste 50 aus allen Ordnern, neueste zuerst; ohne Papierkorb, Junk und Entwürfe; bis zum Ende, nichts doppelt", async () => {
    const h = await harness({ validate: undefined });
    const { mein } = boxen(h);
    const orte = ["inbox", "archive", "sent"].map((k) => ordner(h, mein.id, k));
    for (let i = 0; i < 70; i += 1) alt(h, mein.address, { subject: `Alt ${String(i).padStart(2, "0")}`, tage: 200 + i, ordner: orte[i % 3] });
    alt(h, mein.address, { subject: "gelöscht", tage: 199, ordner: ordner(h, mein.id, "trash") });
    alt(h, mein.address, { subject: "unbekannter Ordner", tage: 198, ordner: "gibt-es-hier-nicht" });
    alt(h, mein.address, { subject: "Entwurf", tage: 197 }).isDraft = true;
    const cursor = olderCursor();
    const view = { projectId: null, mailboxId: mein.id };
    const vorher = h.store.getState().mails.length;

    const eins = await lade(h, view, cursor);
    expect(eins.added).toHaveLength(PAGE);
    expect(betreffe(h, eins.added).slice(0, 3)).toEqual(["Alt 00", "Alt 01", "Alt 02"]);
    expect(eins.end).toBe(false);
    const zwei = await lade(h, view, cursor);
    expect(betreffe(h, zwei.added)).toEqual(Array.from({ length: 20 }, (_, i) => `Alt ${50 + i}`));
    expect(zwei).toMatchObject({ end: true, denied: [], failed: [] });
    expect((await lade(h, view, cursor)).added).toEqual([]);
    // Neustart der App: von vorn gelesen, Bekanntes fällt heraus
    expect(await lade(h, view, olderCursor())).toMatchObject({ added: [], end: true });

    const s = h.store.getState();
    expect(s.mails).toHaveLength(vorher + 70);
    einmal(h);
    const liste = listConversations(s, [mein.id], `${mein.id}:all`, null).map((c) => c.latest.date);
    expect(liste).toEqual([...liste].sort().reverse());
    expect(s.mails.find((m) => m.subject === "Alt 01")!.folderId).toBe(`${mein.id}:archive`);
    // der Abgleich lässt sie stehen
    await h.pull();
    const danach = h.store.getState().mails;
    expect(danach.filter((m) => /^Alt \d\d$/.test(m.subject))).toHaveLength(70);
    // sonst kam nur der Entwurf dazu (Delta des Mocks ohne Zeitfenster)
    expect(danach.filter((m) => !s.mails.some((x) => x.id === m.id)).map((m) => m.subject)).toEqual(["Entwurf"]);
    einmal(h);
  });
});

describe("Projektmails", () => {
  /** Projekt mit zugeordnetem Gespräch je Postfach; ältere Nachrichten verteilt */
  async function projekt() {
    const h = await harness({ validate: undefined });
    const { mein, firma } = boxen(h);
    const a = h.mock.receive(mein.address, { subject: "Neu mein", from: "kunde@extern.example", conversationId: "conv-409-a", internetMessageId: "<409-a@x.example>" });
    const b = h.mock.receive(firma.address, { subject: "Neu Firma", from: "kunde@extern.example", conversationId: "conv-409-b", internetMessageId: "<409-b@x.example>" });
    await h.pull();
    await h.change((d) => (assignConversation(d, a.conversationId, P), assignConversation(d, b.conversationId, P)));
    await ruhe(h);
    const s = h.store.getState();
    expect(ownBoxes(s)).toEqual(expect.arrayContaining([mein.id, firma.id]));
    const projektOrdner = s.mailFolders.find((f) => f.mailboxId === mein.id && f.projectId === P && f.graph)!.graph!.id;
    return { h, mein, firma, projektOrdner, view: { projectId: P, mailboxId: "" } as OlderView };
  }

  it("Gespräch, Projektordner und Projektdaten, aus beiden Postfächern nach Datum gemischt; Fremdes bleibt draußen", async () => {
    const { h, mein, firma, projektOrdner, view } = await projekt();
    alt(h, mein.address, { subject: "Gespräch mein", tage: 201, conversationId: "conv-409-a", ordner: ordner(h, mein.id, "archive") });
    alt(h, firma.address, { subject: "Gespräch Firma", tage: 202, conversationId: "conv-409-b" });
    alt(h, mein.address, { subject: "im Projektordner", tage: 203, ordner: projektOrdner });
    alt(h, mein.address, { subject: "Antwort auf Projektmail", tage: 204, conversationId: "anderes-gespraech", inReplyTo: "<409-a@x.example>" });
    alt(h, mein.address, { subject: "fremd", tage: 200 });
    alt(h, firma.address, { subject: "fremd Firma", tage: 205 });
    const r = await lade(h, view, olderCursor());
    expect(betreffe(h, r.added)).toEqual(["Gespräch mein", "Gespräch Firma", "im Projektordner", "Antwort auf Projektmail"]);
    expect(r).toMatchObject({ end: true, denied: [], failed: [] });
    const s = h.store.getState();
    for (const id of r.added) expect(inFolder(s, s.mails.find((m) => m.id === id)!, "project:all", P)).toBe(true);
    expect(s.mails.some((m) => m.subject.startsWith("fremd"))).toBe(false);
    einmal(h);
  });

  it("portionsweise über beide Postfächer: erst die neuesten 50, ohne Lücke dazwischen", async () => {
    const { h, mein, firma, view } = await projekt();
    for (let i = 0; i < 60; i += 1) alt(h, i % 2 ? firma.address : mein.address, { subject: `P ${String(i).padStart(2, "0")}`, tage: 200 + i, conversationId: i % 2 ? "conv-409-b" : "conv-409-a" });
    const cursor = olderCursor();
    const eins = await lade(h, view, cursor);
    expect(betreffe(h, eins.added)).toEqual(Array.from({ length: PAGE }, (_, i) => `P ${String(i).padStart(2, "0")}`));
    expect(eins.end).toBe(false);
    expect(betreffe(h, (await lade(h, view, cursor)).added)).toEqual(Array.from({ length: 10 }, (_, i) => `P ${50 + i}`));
  });

  it("kein Zugriff auf ein Postfach: die übrigen kommen, das gesperrte wird genannt und später nachgeholt", async () => {
    let gesperrt = false;
    const h = await harness({
      validate: undefined,
      wrapFetch: (fetch) => async (input, init) => {
        const url = decodeURIComponent(String(input instanceof Request ? input.url : input));
        if (gesperrt && /\/users\/[^/]+\/messages\?/.test(url)) return new Response(JSON.stringify({ error: { code: "ErrorAccessDenied", message: "Access is denied." } }), { status: 403, headers: { "content-type": "application/json" } });
        return fetch(input, init);
      },
    });
    const { mein, firma } = boxen(h);
    const a = h.mock.receive(mein.address, { subject: "Neu", from: "kunde@extern.example", conversationId: "conv-409-a" });
    const b = h.mock.receive(firma.address, { subject: "Neu Firma", from: "kunde@extern.example", conversationId: "conv-409-b" });
    await h.pull();
    await h.change((d) => (assignConversation(d, a.conversationId, P), assignConversation(d, b.conversationId, P)));
    alt(h, mein.address, { subject: "mein", tage: 200, conversationId: "conv-409-a" });
    alt(h, firma.address, { subject: "Firma", tage: 201, conversationId: "conv-409-b" });
    const cursor = olderCursor();
    gesperrt = true;
    const eins = await lade(h, { projectId: P, mailboxId: "" }, cursor);
    expect(betreffe(h, eins.added)).toEqual(["mein"]);
    expect(eins).toMatchObject({ denied: [firma.id], failed: [] });
    gesperrt = false;
    const zwei = await lade(h, { projectId: P, mailboxId: "" }, cursor);
    expect(betreffe(h, zwei.added)).toEqual(["Firma"]);
    expect(zwei).toMatchObject({ denied: [], end: true });
  });

  for (const probe of [false, true])
    it(probe ? "Gegenprobe: ohne den Merker schriebe der nächste Abgleich" : "nur gelesen: auch die nächsten Abgleiche verschieben, teilen und vermerken nichts", async () => {
      const { h, mein, firma, projektOrdner, view } = await projekt();
      alt(h, mein.address, { subject: "alt im Eingang", tage: 200, conversationId: "conv-409-a", internetMessageId: "<409-alt-1@x.example>" });
      alt(h, firma.address, { subject: "alt Firma", tage: 201, conversationId: "conv-409-b", internetMessageId: "<409-alt-2@x.example>" });
      alt(h, mein.address, { subject: "alt im Projektordner", tage: 202, ordner: projektOrdner, internetMessageId: "<409-alt-3@x.example>" });
      const zuvor = h.store.getState();
      const r = await lade(h, view, olderCursor());
      expect(r.added).toHaveLength(3);
      const orte = () => h.store.getState().mails.filter((m) => r.added.includes(m.id)).map((m) => `${m.subject}|${m.folderId}`).sort();
      const vorher = orte();
      if (probe) h.store.applyExternal((d) => void d.mails.forEach((m) => delete m.aufAbruf));
      const ab = h.mock.allRequests().length;
      await ruhe(h);
      if (probe) return void expect(schreibt(h, ab).length).toBeGreaterThan(0);
      expect(schreibt(h, ab)).toEqual([]);
      expect(orte()).toEqual(vorher);
      const s = h.store.getState();
      expect(s.mails.filter((m) => m.shared && m.subject.startsWith("alt "))).toEqual([]);
      for (const c of Object.keys(zuvor.conversations)) expect(s.conversations[c]).toBe(zuvor.conversations[c]);
      expect(s.automationQueue ?? []).toEqual([]);
      // selbst zugeordnet: ab dann eine Projektmail wie jede andere
      const conv = s.mails.find((m) => m.subject === "alt im Projektordner")!.conversationId;
      await h.change((d) => assignConversation(d, conv, P, "bergwork", true));
      expect(h.store.getState().mails.find((m) => m.conversationId === conv)!.aufAbruf).toBeUndefined();
    });

  it("Automationen („Mail eingegangen“, „Mail zugeordnet“) holen für geladene ältere Mails nichts nach", async () => {
    const { h, mein, firma, view } = await projekt();
    const start = new Date().toISOString();
    alt(h, mein.address, { subject: "alt", tage: 200, conversationId: "conv-409-a" });
    alt(h, firma.address, { subject: "alt Firma", tage: 201, conversationId: "conv-409-b" });
    const laeufe: string[] = [];
    const deps: CatchUpDeps = {
      state: h.store.getState,
      update: (fn) => h.store.applyExternal((d) => void fn(d)),
      transport: () => h.sync.transport,
      deviceId: "g",
      now: () => new Date(),
      ensureMail: () => null,
      run: async (_e, id) => (laeufe.push(id), { id: "lauf", status: "ok" }),
    };
    expect((await lade(h, view, olderCursor())).added).toHaveLength(2);
    for (const event of ["mail.received", "mail.assigned"] as const) {
      const entry: AutomationEntry = { scope: "personal", def: { id: `auto-${event}`, code: "", manifest: { name: event, trigger: { event } }, enabled: true, createdBy: "u", createdAt: start, updatedAt: start } };
      for (const box of [mein.id, firma.id]) await pumpMail(deps, entry, box);
    }
    const alte = new Set(h.store.getState().mails.filter((m) => m.aufAbruf).flatMap((m) => [m.id, m.graph!.id]));
    expect(laeufe.filter((id) => alte.has(id))).toEqual([]);
  });
});
