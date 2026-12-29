// Windows-Abnahme 0.1.78 Bau 2 (#339, Release-Blocker): Projektordner lokal (selbst gewählt), auf der Platte umbenannt
// („Ablage-Ordner fehlt“), Unternehmensablage online gelesen (kein Sync-Eintrag). Eine Unterhaltung mit zwei Mails dem
// Projekt zugeordnet: „Mailanhänge ablegen“ legte die Ordner je Mail online an („1 von 1“), der volle Abgleich danach zog
// sie über ihre Graph-ID in die Unternehmensablage, die Anhänge kamen erst dann aus Outlook („2 Anhänge nachgeladen“) und
// gingen nirgends hin – kein „2 von 2“, kein PUT, lokal nichts. Hier echt verdrahtet: Store, Automation, Dateiabgleich
// (Platte simuliert) und Abgleich mit dem Graph-Mock (Anhänge ohne Inhalt in der Liste, `$value` lädt nach, 409 beim
// Ordner der Mail). Seit #346 teilen die beiden Mails (gleicher Absender, gleicher Tag) einen Ordner statt „… (2)“.
// Namen erfunden.
import "fake-indexeddb/auto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DiskOp, FilesApi, OpResult, Platform, ScanEntry, SyncRoot } from "./types";

const disk = new Map<string, { kind: "file" | "folder"; mtimeMs: number }>();
const applied: string[] = [];
let clock = 1_700_000_000_000;
const parent = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
const under = (p: string, dir: string) => p === dir || p.startsWith(`${dir}/`);
function mkdirp(p: string) {
  for (let cur = p; cur !== "/" && !disk.has(cur); cur = parent(cur)) disk.set(cur, { kind: "folder", mtimeMs: (clock += 1000) });
}
/** selbst gewählter lokaler Projektordner (kein OneDrive-Sync-Eintrag, wie im Abnahme-Mock) */
const LOKAL = "/platte/lokal/Neubau Sonnenhain";

const files: FilesApi = {
  async setRoots() {},
  async scan(root, rel, maxDepth) {
    if (disk.get(root)?.kind !== "folder") return null;
    const start = rel ? `${root}/${rel}` : root;
    const out: ScanEntry[] = [];
    for (const [k, v] of disk) {
      if (k === start || !under(k, start)) continue;
      if (maxDepth !== undefined && k.slice(start.length + 1).split("/").length > maxDepth) continue;
      out.push({ rel: k.slice(root.length + 1), kind: v.kind, size: 0, mtimeMs: v.mtimeMs, birthtimeMs: v.mtimeMs });
    }
    return out;
  },
  async apply(ops: DiskOp[]) {
    return ops.map((op): OpResult => {
      if (op.op === "mkdir") {
        applied.push(`mkdir ${op.path}`);
        mkdirp(op.path);
      } else if (op.op === "copy" || op.op === "move" || op.op === "restore") applied.push(`${op.op} ${op.to}`);
      else if (op.op === "trash") return { ok: false, error: "im Test nicht erwartet" };
      return { ok: true };
    });
  },
  async write(path) {
    applied.push(`write ${path}`);
    mkdirp(parent(path));
    disk.set(path, { kind: "file", mtimeMs: (clock += 1000) });
    return { size: 0, mtimeMs: clock };
  },
  async read() {
    return new Uint8Array();
  },
  async trashIndex() {
    return {};
  },
  async syncRoots(): Promise<SyncRoot[]> {
    return [];
  },
  async syncDirStates(paths) {
    return paths.map((p) => ([...disk.keys()].some((k) => k.startsWith(`${p}/`)) ? 2 : disk.has(p) ? 1 : 0));
  },
  async mkdirp(path) {
    applied.push(`mkdirp ${path}`);
    mkdirp(path);
  },
  async open() {},
  async reveal() {},
  async pickFolder() {
    return null;
  },
  async onChange() {
    return () => undefined;
  },
};

const fake: Platform = {
  kind: "tauri",
  caps: { localFiles: true, windowControls: false, reveal: true, mobile: false },
  info: { deviceId: "pc-339", hostName: "PC-BUERO", userName: "m", platform: "linux", version: "0", sep: "/", mobile: false },
  async init() {},
  async loadState() {
    return null;
  },
  async saveState() {},
  async openUrl() {},
  files,
};

vi.mock("./index", () => ({ platform: fake, isNative: true, initPlatform: async () => {}, takeBootState: () => null, takeBootJournal: () => null }));

const store = await import("../store/store");
const sync = await import("./filesync");
const geraet = await import("./ablage-geraet");
const { projectRootId } = await import("../domain/files");
const { onAppLog, kurz } = await import("./applog");
const { memoryKv, mockAuth } = await import("../graph/auth");
const { emptyState } = await import("../graph/map");
const { createMockGraph } = await import("../graph/mock/server");
const { startGraphSync } = await import("../graph/sync");
const { execute, opByName } = await import("../features/api/ops");
const engine = await import("../features/automations/engine");
const { assignConversation } = await import("../domain/mail");
const log: string[] = [];
onAppLog((level, text) => void log.push(`${level} ${text}`));
// Zeitgeber des Dateiabgleichs von Hand (#349): Nachholen (1 s), Neuzuordnen (2 s), Nachprüfen (1,5 s) und Sammelzeile
// fallen erst, wenn der Test die Zeit vorspult. Mit echten Zeitgebern entschied die Last, ob sie vor oder hinter
// Warteschlange und vollem Abgleich lagen (Rote auf Oracle, 8 Worker)
const uhr = sync.zeitgeberVonHand();
/**
 * Vorspulen an den Haltepunkten zwischen Zuordnen, Warteschlange und vollem Abgleich (ms). Die Erkundung (#349) spielte
 * alle Reihenfolgen durch (Kopien mit `-zg-<h1>-<h2>-<h3>-<schritt>` im Dateinamen); jede legte gleich ab.
 */
const ZG = (/-zg-(\d+)-(\d+)-(\d+)-(\d+)\.test\.ts$/.exec(import.meta.url)?.slice(1) ?? ["0", "1000", "2000", "500"]).map(Number) as [number, number, number, number];
function halt(ms: number) {
  if (ms) uhr.vorspulen(ms);
}

const P = "p-sonnenhain";
const ROOT = projectRootId(P);
const mock = createMockGraph({});
const blobs = new Map<string, string>();
/** Anfragen an Microsoft 365 (Methode Pfad) */
const requests: string[] = [];
/** Ordnername, dessen Anlegen mit 409 scheitert, weil ihn eben ein anderes Gerät angelegt hat */
let raceName: string | null = null;
const fetchMock: typeof fetch = async (input, init) => {
  const req = new Request(input as RequestInfo, init);
  const url = new URL(req.url);
  const path = decodeURIComponent(url.pathname.replace(/^\/v1\.0/, ""));
  requests.push(`${req.method} ${path}`);
  if (raceName && req.method === "POST" && /\/children$/.test(path)) {
    const body = (await req.clone().json().catch(() => null)) as { name?: string } | null;
    if (body?.name === raceName) {
      raceName = null;
      // derselbe Ordner entsteht eben woanders (gleichzeitiges Anlegen): Graph antwortet 409 nameAlreadyExists
      const res = await mock.fetch(new Request(req.url, { method: "POST", headers: req.headers, body: JSON.stringify({ name: body.name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" }) }));
      expect(res.status).toBe(201);
    }
  }
  return mock.fetch(req);
};
const real = globalThis.fetch;
const auth = mockAuth("https://graph.microsoft.com");
const withFetch = async <T,>(fn: () => Promise<T>) => {
  globalThis.fetch = mock.fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
};
store.startReal(emptyState());
const graph = startGraphSync(
  { getState: store.getState, onStateChange: store.onStateChange, applyExternal: store.applyExternal, startReal: store.startReal, getMode: store.getMode, mutate: store.mutate },
  {
    auth: { ...auth, login: () => withFetch(() => auth.login()), token: (f) => withFetch(() => auth.token(f)), account: () => auth.account() },
    kv: memoryKv(),
    fetch: fetchMock,
    manual: true,
    firstMailWindowDays: 0,
    sendDelayMs: 0,
    teamsFullMs: 0,
    storeBlob: async (b64) => {
      const key = `blob-${blobs.size + 1}`;
      blobs.set(key, b64);
      return key;
    },
    blob: async (key) => blobs.get(key) ?? null,
    onlineRoots: (s) => sync.onlineHere(s),
    localSync: (s) => sync.syncedHere(s),
    decideAussen: async () => "skip",
  },
);

async function drain() {
  for (let i = 0; i < 8; i += 1) await sync.settled();
}
/**
 * Abgleich, Nachladen und Dateiabgleich laufen lassen, bis nichts mehr wartet. `graph.flush()` auch bei leerer
 * Warteschlange: es verrechnet die eigenen Änderungen, die der Abgleich sonst erst 250 ms nach der letzten sammelt –
 * unter Last schoben die Änderungen des Nachladens das über das Ende hinaus (Upload erst danach geplant, Test rot)
 */
async function ruhig(schritt = ZG[3]) {
  for (let i = 0; i < 12; i += 1) {
    await drain();
    await graph.fillAttachmentsNow?.();
    await drain();
    halt(schritt);
    await drain();
    await graph.flush();
    for (let k = 0; k < 10 && graph.queue.size; k += 1) await graph.flush();
  }
}
/** Pfad eines Elements im Projektordner der Bibliothek */
function onlinePfad(itemId: string): string {
  const folderId = store.getState().projects.find((p) => p.id === P)!.graph!.extra!.folderId!;
  const drive = [...mock.tenant.drives.values()].find((d) => d.items.has(folderId))!;
  const parts: string[] = [];
  for (let cur = drive.items.get(itemId); cur && cur.id !== folderId; cur = cur.parentId ? drive.items.get(cur.parentId) : undefined) parts.unshift(cur.name);
  return parts.join("/");
}
/** Ordner dieses Namens online (Pfade im Projektordner) */
function onlineOrdner(name: string) {
  const folderId = store.getState().projects.find((p) => p.id === P)!.graph!.extra!.folderId!;
  const drive = [...mock.tenant.drives.values()].find((d) => d.items.has(folderId))!;
  return [...drive.items.values()].filter((x) => x.name === name && !(x as { deleted?: boolean }).deleted && x.folder).map((x) => onlinePfad(x.id));
}
function onlineDateien(name: string) {
  const folderId = store.getState().projects.find((p) => p.id === P)!.graph!.extra!.folderId!;
  const drive = [...mock.tenant.drives.values()].find((d) => d.items.has(folderId))!;
  return [...drive.items.values()].filter((x) => x.name === name && !(x as { deleted?: boolean }).deleted && !x.folder).map((x) => onlinePfad(x.id));
}
/** Operation der Automation „Mailanhänge ablegen“ direkt (features/api/ops/mail.ts) */
const ablegen = (mailId: string) =>
  execute(
    { client: { id: "automation:test", name: "Mailanhänge ablegen", scopes: ["read", "write"], confirm: "none" }, state: store.getState, mutate: (label, fn) => store.mutate(label, fn), confirm: async () => true, files: fake.files, now: () => new Date(), granted: () => null },
    opByName("mail_attachments_file")!,
    { mailId },
  );
/** Unterhaltung dem Projekt zuordnen: die Automation legt die Anhänge beider Mails ab (je Mail ein Lauf) */
async function zuordnen(conversationId: string) {
  const off = store.onStateChange(engine.__test.onChange);
  try {
    store.mutate("Zuordnen", (d) => assignConversation(d, conversationId, P));
    for (let i = 0; i < 30; i += 1) await new Promise((r) => setTimeout(r, 10));
    await engine.drainQueue();
  } finally {
    off();
  }
}

let dir = "";
let mails: { a: string; b: string } = { a: "", b: "" };
const meine = () => store.getState().files.filter((f) => f.kind === "file" && (f.sourceMailId === mails.a || f.sourceMailId === mails.b) && !f.trashedAt);
const puts = (name: string) => requests.filter((r) => r.startsWith("PUT ") && r.endsWith(`/${name}:/content`));

afterAll(() => graph.stop?.());

describe("Ablage-Ordner fehlt, Anhänge kommen erst aus Outlook (#339)", () => {
  beforeAll(async () => {
    await graph.login();
    await graph.syncNow();
    engine.__test.reset();
    expect(await engine.adoptLegacyRules()).toBe(true);
    geraet.resetAblageGeraet();
    for (const n of ["", "/01_Eingang", "/02_Ausgang"]) mkdirp(LOKAL + n);
    store.mutate("Lokaler Ordner", (d) => void (d.fileRoots.find((r) => r.id === ROOT)!.localPaths = { "pc-339": LOKAL }));
    await sync.startFileSync();
    await drain();
    await sync.ablagenAngemeldet();
    await ruhig();
    dir = sync.localRootMap().get(ROOT)!;
    expect(dir).toBe(LOKAL);
    // Unternehmensablage online (Bibliothek hier nicht synchronisiert), der Projektordner lokal
    expect(sync.localRootMap().has("root:company")).toBe(false);
    // lokaler Projektordner umbenannt: „Ablage-Ordner fehlt“
    for (const k of [...disk.keys()]) if (under(k, dir)) disk.delete(k);
    await sync.rescanFolder(ROOT, null);
    await ruhig();
    expect(sync.ordnerFehlt(ROOT)).toBe(true);
    // zwei Mails derselben Unterhaltung mit Anhängen (Liste ohne Inhalt, `$value` lädt nach)
    const me = store.getState().people.find((p) => p.id === store.getState().me)!.email;
    const m1 = mock.receive(me, { subject: "Abnahme Ostflügel", from: "kunde@extern.example", internetMessageId: "<ost-1@extern.example>" });
    m1.hasAttachments = true;
    m1._attachments = [
      { id: "AAMkAD-att-ost-pdf", name: "Plan.pdf", contentType: "application/pdf", size: 9, isInline: false, _content: btoa("PDF-Plan!") },
      { id: "AAMkAD-att-ost-txt", name: "Notiz Abnahme.txt", contentType: "text/plain", size: 5, isInline: false, _content: btoa("Notiz") },
    ];
    const m2 = mock.receive(me, { subject: "AW: Abnahme Ostflügel", from: "kunde@extern.example", conversationId: m1.conversationId, internetMessageId: "<ost-2@extern.example>", inReplyTo: "<ost-1@extern.example>" });
    m2.hasAttachments = true;
    m2._attachments = [{ id: "AAMkAD-att-ost-nach", name: "Nachtrag.pdf", contentType: "application/pdf", size: 8, isInline: false, _content: btoa("Nachtrag") }];
    await graph.syncNow();
    const st = store.getState();
    mails = { a: st.mails.find((m) => m.graph?.id === m1.id)!.id, b: st.mails.find((m) => m.graph?.id === m2.id)!.id };
    expect(st.mails.find((m) => m.id === mails.a)!.attachments.every((a) => !a.content)).toBe(true);
  }, 120_000);

  it("zwei Mails, Anhänge nachgeladen, 409 beim Ordner der Mail (anderes Gerät), voller Abgleich dazwischen: ein Ordner, alles online darin, je Datei ein PUT, lokal nichts", async () => {
    const conv = store.getState().mails.find((m) => m.id === mails.a)!.conversationId;
    applied.length = 0;
    requests.length = 0;
    log.length = 0;
    // der Ordner der Mail entsteht gleichzeitig auf einem anderen Gerät (Kollege legt dieselbe Mail ab): 409
    // nameAlreadyExists beim eigenen Anlegen, der vorhandene wird übernommen
    let gesetzt = false;
    const off = store.onStateChange((_p, next) => {
      const a = next.files.find((f) => f.kind === "folder" && f.sourceMailId === mails.a);
      if (a && !gesetzt) {
        gesetzt = true;
        raceName = a.name;
      }
    });
    await zuordnen(conv);
    off();
    halt(ZG[0]);
    // wie im Feld: Ordner online angelegt, dann ein voller Abgleich (Unternehmensablage online gelesen), in dessen Folge
    // die Anhänge aus Outlook kommen
    await drain();
    await graph.flush();
    for (let k = 0; k < 10 && graph.queue.size; k += 1) await graph.flush();
    expect(meine().every((f) => !f.content)).toBe(true);
    halt(ZG[1]);
    await drain();
    await graph.syncNow();
    halt(ZG[2]);
    await ruhig();
    const after = store.getState();
    const lines = log.join("\n");
    expect(lines).toMatch(/POST drives\/…\/items\/…\/children 409 nameAlreadyExists/);
    expect(raceName, "der Wettlauf ist eingetreten").toBeNull();
    const filed = meine();
    expect(filed.map((f) => f.name).sort(), lines).toEqual(["Nachtrag.pdf", "Notiz Abnahme.txt", "Plan.pdf"]);
    for (const f of filed) expect(f.graph?.id, `${f.name}\n${lines}`).toBeTruthy();
    // ein Ordner für beide Mails (gleicher Absender, gleicher Tag, #346), in der Projektablage (nicht in die
    // Unternehmensablage gezogen)
    const folderA = after.files.find((f) => f.kind === "folder" && f.sourceMailId === mails.a)!;
    expect(folderA.rootId).toBe(ROOT);
    expect(after.mails.find((m) => m.id === mails.b)!.archivedFolderId).toBe(folderA.id);
    expect(after.files.some((f) => f.kind === "folder" && f.sourceMailId === mails.b)).toBe(false);
    const pfad = (id: string) => {
      const parts: string[] = [];
      for (let cur = after.files.find((f) => f.id === id); cur; cur = cur.parentId ? after.files.find((f) => f.id === cur!.parentId) : undefined) parts.unshift(cur.name);
      return parts.join("/");
    };
    expect(onlineDateien("Plan.pdf")).toEqual([`${pfad(folderA.id)}/Plan.pdf`]);
    expect(onlineDateien("Notiz Abnahme.txt")).toEqual([`${pfad(folderA.id)}/Notiz Abnahme.txt`]);
    expect(onlineDateien("Nachtrag.pdf")).toEqual([`${pfad(folderA.id)}/Nachtrag.pdf`]);
    // der 409 wurde übernommen: genau ein Ordner online, kein „(2)“
    expect(onlineOrdner(folderA.name)).toEqual([pfad(folderA.id)]);
    expect(onlineOrdner(`${folderA.name} (2)`)).toEqual([]);
    // je Datei genau ein PUT
    for (const name of ["Plan.pdf", "Notiz Abnahme.txt", "Nachtrag.pdf"]) expect(puts(name), name).toHaveLength(1);
    // lokal nichts, weder am alten Ort noch sonst
    expect(applied.filter((a) => a.includes(dir)), lines).toEqual([]);
    expect([...disk.keys()].filter((k) => under(k, dir))).toEqual([]);
    expect(lines).toMatch(new RegExp(`lokal nicht sicher \\(Ordner fehlt\\), online abgelegt – ${kurz(ROOT)}: (\\d+) von \\1 Einträgen`));
    expect(lines).not.toMatch(/Ostflügel|Plan\.pdf|Notiz|Nachtrag/);
  }, 120_000);

  it("dieselbe Mail ein zweites Mal zuordnen: keine Duplikate, „schon abgelegt“ nur mit Beleg online", async () => {
    requests.length = 0;
    log.length = 0;
    const r = (await ablegen(mails.a)) as { already?: boolean };
    await ruhig();
    expect(r.already).toBe(true);
    expect(requests.filter((x) => x.startsWith("PUT ") || x.startsWith("POST /drives"))).toEqual([]);
    const plan = () => store.getState().files.find((f) => f.name === "Plan.pdf" && f.sourceMailId === mails.a)!;
    const graphId = plan().graph!.id;
    // Beleg verloren (Graph-ID weg), die Datei liegt aber online: nicht „schon abgelegt“, übernehmen statt „Plan (2).pdf“
    store.applyExternal((d) => void delete d.files.find((x) => x.id === plan().id)!.graph);
    log.length = 0;
    const again = (await ablegen(mails.a)) as { already?: boolean };
    await ruhig();
    expect(again.already, log.join("\n")).toBeFalsy();
    expect(plan().graph?.id, log.join("\n")).toBe(graphId);
    expect(onlineDateien("Plan.pdf")).toHaveLength(1);
    expect(onlineDateien("Plan (2).pdf")).toEqual([]);
    expect(log.join("\n")).toMatch(new RegExp(`Anhänge Mail ${kurz(mails.a)}: schon abgelegt, 1 von 2 nicht am Ziel – erneut abgelegt`));
    // online gelöscht und ohne Beleg: genau einmal neu hoch
    const drive = [...mock.tenant.drives.values()].find((d) => d.items.has(graphId))!;
    drive.items.delete(graphId);
    store.applyExternal((d) => void delete d.files.find((x) => x.id === plan().id)!.graph);
    requests.length = 0;
    await ablegen(mails.a);
    await ruhig();
    expect(onlineDateien("Plan.pdf")).toHaveLength(1);
    expect(puts("Plan.pdf")).toHaveLength(1);
    expect(onlineDateien("Notiz Abnahme.txt")).toHaveLength(1);
    expect(meine().filter((f) => f.sourceMailId === mails.a)).toHaveLength(2);
    expect([...disk.keys()].filter((k) => under(k, dir))).toEqual([]);
  }, 120_000);

  it("Rückfall: Inhalt kommt an der Planung vorbei (Änderung von außen) – der Anhang wird trotzdem online abgelegt, nie still verloren", async () => {
    const me = store.getState().people.find((p) => p.id === store.getState().me)!.email;
    const conv = store.getState().mails.find((m) => m.id === mails.a)!.conversationId;
    const m3 = mock.receive(me, { subject: "AW: Abnahme Ostflügel", from: "kunde@extern.example", conversationId: conv, internetMessageId: "<ost-3@extern.example>", inReplyTo: "<ost-2@extern.example>" });
    m3.hasAttachments = true;
    m3._attachments = [{ id: "AAMkAD-att-ost-drei", name: "Skizze.pdf", contentType: "application/pdf", size: 6, isInline: false, _content: btoa("Skizze") }];
    await graph.syncNow();
    await ruhig();
    const mail = store.getState().mails.find((m) => m.graph?.id === m3.id)!;
    const skizze = () => store.getState().files.find((f) => f.sourceMailId === mail.id && f.name === "Skizze.pdf");
    if (!skizze()) await ablegen(mail.id);
    await drain();
    // noch ohne Inhalt; der Inhalt kommt still von außen (kein geplanter Schreibvorgang)
    store.applyExternal((d) => {
      const f = d.files.find((x) => x.sourceMailId === mail.id && x.name === "Skizze.pdf")!;
      delete f.cloudFirst;
      delete f.onlineAbgelegt;
      delete f.graph;
      blobs.set("blob-skizze", btoa("Skizze"));
      f.content = { type: "blob", key: "blob-skizze" };
    });
    requests.length = 0;
    log.length = 0;
    // Nachholen nach 1 s
    await ruhig(250);
    expect(skizze()?.graph?.id, log.join("\n")).toBeTruthy();
    expect(puts("Skizze.pdf")).toHaveLength(1);
    expect(onlineDateien("Skizze.pdf")).toHaveLength(1);
    expect(log.join("\n")).toMatch(new RegExp(`lokal nicht sicher \\(Ordner fehlt\\), online abgelegt – ${kurz(ROOT)}: 1 von 1 Einträgen \\(Nachholen\\)`));
    expect([...disk.keys()].filter((k) => under(k, dir))).toEqual([]);
  }, 120_000);
});
