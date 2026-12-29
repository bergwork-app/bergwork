// #407: Ein Strg Z nach dem Zuordnen nimmt Zuordnen und Ablegen der Anhänge zusammen zurück – auch für das Team
// (Projektdaten) und in Microsoft 365, auch wenn der Abgleich dazwischen schon lief. Nie gelöscht wird, was jemand
// inzwischen bearbeitet hat (hier oder online) oder was schon vorher da war; liegt eine andere Änderung dazwischen, bleibt
// sie und das Ablegen ist ein eigener Schritt. Echt verdrahtet: Store, Automation „Mailanhänge ablegen“, Dateiabgleich
// (Platte ohne Projektordner: die Projektablage wird online geführt) und Abgleich mit dem Graph-Mock. Namen erfunden.
import "fake-indexeddb/auto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FilesApi, Platform, SyncRoot } from "./types";

const files: FilesApi = {
  async setRoots() {},
  async scan() {
    return null;
  },
  async apply(ops) {
    return ops.map(() => ({ ok: false, error: "im Test nicht erwartet" }));
  },
  async write() {
    throw new Error("im Test nicht erwartet");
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
    return paths.map(() => 0);
  },
  async mkdirp() {},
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
  info: { deviceId: "pc-407", hostName: "PC-BUERO", userName: "m", platform: "linux", version: "0", sep: "/", mobile: false },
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
const { projectRootId } = await import("../domain/files");
const { onAppLog } = await import("./applog");
const { memoryKv, mockAuth } = await import("../graph/auth");
const { emptyState } = await import("../graph/map");
const { createMockGraph } = await import("../graph/mock/server");
const { startGraphSync } = await import("../graph/sync");
const engine = await import("../features/automations/engine");
const { assignConversation } = await import("../domain/mail");
const { detachProjects } = await import("../domain/release-project");
const { markResumed } = await import("../domain/resume");
const log: string[] = [];
onAppLog((level, text) => void log.push(`${level} ${text}`));
const uhr = sync.zeitgeberVonHand();

const P = "p-sonnenhain";
const ROOT = projectRootId(P);
const mock = createMockGraph({});
const blobs = new Map<string, string>();
/** Anfragen an Microsoft 365 (Methode Pfad) */
const requests: string[] = [];
type Haken = { passt: (method: string, path: string) => boolean; tun: (path: string) => void };
/** einmal vor einer Anfrage ausführen (z. B. Strg Z, während das Hochladen läuft); weitere warten dahinter */
let vorAnfrage: Haken | null = null;
let danach: Haken[] = [];
const fetchMock: typeof fetch = async (input, init) => {
  const req = new Request(input as RequestInfo, init);
  const path = decodeURIComponent(new URL(req.url).pathname.replace(/^\/v1\.0/, ""));
  requests.push(`${req.method} ${path}`);
  if (vorAnfrage?.passt(req.method, path)) {
    const v = vorAnfrage;
    vorAnfrage = danach.shift() ?? null;
    v.tun(path);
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
/** Abgleich, Nachladen und Dateiabgleich laufen lassen, bis nichts mehr wartet */
async function ruhig() {
  for (let i = 0; i < 8; i += 1) {
    await drain();
    await graph.fillAttachmentsNow?.();
    await drain();
    uhr.vorspulen(500);
    await drain();
    await graph.flush();
    for (let k = 0; k < 10 && graph.queue.size; k += 1) await graph.flush();
  }
}
const drive = () => {
  const folderId = store.getState().projects.find((p) => p.id === P)!.graph!.extra!.folderId!;
  return [...mock.tenant.drives.values()].find((d) => d.items.has(folderId))!;
};
/** Dateien bzw. Ordner dieses Namens online im Projektordner */
const online = (name: string) => [...drive().items.values()].filter((x) => x.name === name);
const onlineItem = (graphId: string) => drive().items.get(graphId);

/** Zuordnen (ein Schritt) und die Automation laufen lassen; `dazwischen` kommt vor ihrem Lauf */
async function zuordnen(conversationId: string, dazwischen?: () => void) {
  const off = store.onStateChange(engine.__test.onChange);
  try {
    store.mutate("Zuordnen", (d) => assignConversation(d, conversationId, P));
    dazwischen?.();
    for (let i = 0; i < 30; i += 1) await new Promise((r) => setTimeout(r, 10));
    await engine.drainQueue();
  } finally {
    off();
  }
}

let n = 0;
/** Neue Mail mit zwei Anhängen in einer eigenen, nicht zugeordneten Unterhaltung */
async function neueMail() {
  n += 1;
  const me = store.getState().people.find((p) => p.id === store.getState().me)!.email;
  const m = mock.receive(me, { subject: `Bemusterung Bad ${n}`, from: "fliesen@extern.example", internetMessageId: `<bad-${n}@extern.example>` });
  m.hasAttachments = true;
  m._attachments = [
    { id: `AAMkAD-att-${n}-a`, name: `Angebot-${n}.pdf`, contentType: "application/pdf", size: 9, isInline: false, _content: btoa(`Angebot-${n}`) },
    { id: `AAMkAD-att-${n}-b`, name: `Muster-${n}.txt`, contentType: "text/plain", size: 7, isInline: false, _content: btoa(`Muster${n}`) },
  ];
  await graph.syncNow();
  const mail = store.getState().mails.find((x) => x.graph?.id === m.id)!;
  expect(store.getState().conversations[mail.conversationId]).toBeFalsy();
  return mail;
}
const abgelegt = (mailId: string) => store.getState().files.filter((f) => f.sourceMailId === mailId && !f.trashedAt);
const zugeordnet = (conversationId: string) => store.getState().conversations[conversationId];
/** Kollege bearbeitet die Datei online (neue Fassung, später, von ihm) */
function kollegeBearbeitet(graphId: string) {
  const item = onlineItem(graphId)!;
  const ich = store.getState().people.find((p) => p.id === store.getState().me)!.email.toLowerCase();
  const kollege = [...mock.tenant.users.values()].find((u) => u.mail && u.mail.toLowerCase() !== ich)!;
  item.content = btoa("vom Kollegen ergänzt");
  item.version += 1;
  item.lastModifiedDateTime = new Date(Date.parse(item.createdDateTime) + 10 * 60_000).toISOString();
  item.lastModifiedBy = kollege.id;
}

afterAll(() => graph.stop?.());

describe("Zuordnen und Ablegen in einem Strg Z (#407)", () => {
  beforeAll(async () => {
    await graph.login();
    await graph.syncNow();
    engine.__test.reset();
    expect(await engine.adoptLegacyRules()).toBe(true);
    await sync.startFileSync();
    await drain();
    await sync.ablagenAngemeldet();
    await ruhig();
    expect(sync.onlineHere(store.getState()).has(ROOT)).toBe(true);
  }, 120_000);

  it("Rotprobe: Abgleich lief zwischen Zuordnen und Strg Z – ein Strg Z nimmt beides zurück, auch online und fürs Team", async () => {
    const mail = await neueMail();
    const vorher = store.getState().files.filter((f) => !f.trashedAt).map((f) => f.id);
    await zuordnen(mail.conversationId);
    await ruhig();
    const files = abgelegt(mail.id);
    expect(files.filter((f) => f.kind === "file").map((f) => f.name).sort()).toEqual([`Angebot-${n}.pdf`, `Muster-${n}.txt`]);
    for (const f of files) expect(f.graph?.id, `${f.name}\n${log.join("\n")}`).toBeTruthy();
    const ordner = store.getState().files.find((f) => f.id === store.getState().mails.find((m) => m.id === mail.id)!.archivedFolderId)!;
    expect(online(ordner.name)).toHaveLength(1);
    // der Abgleich hat die Dateien eingelesen (Serverzeiten, ETag) – sie gelten trotzdem als unbearbeitet
    await graph.syncNow();
    await ruhig();
    const namen = new Map([...mock.tenant.drives.values()].flatMap((d) => [...d.items.values()].map((x) => [x.id, `${x.name} in ${x.parentId ? d.items.get(x.parentId)?.name : "-"}`] as const)));
    store.undo();
    expect(zugeordnet(mail.conversationId)).toBeFalsy();
    expect(abgelegt(mail.id)).toEqual([]);
    expect(store.getState().files.some((f) => f.id === ordner.id)).toBe(false);
    // was vorher da war (Eingangsordner & Co.), bleibt
    expect(vorher.filter((id) => !store.getState().files.some((f) => f.id === id))).toEqual([]);
    requests.length = 0;
    await ruhig();
    // online gelöscht: Dateien, dann der leere Ordner
    for (const f of files) expect(onlineItem(f.graph!.id), f.name).toBeUndefined();
    for (const f of files) expect(requests.filter((r) => r.startsWith("DELETE /drives") && r.endsWith(`/items/${f.graph!.id}`)), f.name).toHaveLength(1);
    // sonst nur die geteilte Kopie der Mail fürs Team (Projektdaten): die Zuordnung ist fürs Team zurückgenommen
    const andere = requests.filter((r) => r.startsWith("DELETE ") && !files.some((f) => r.endsWith(`/items/${f.graph!.id}`)));
    expect(andere.map((r) => namen.get(r.split("/").at(-1)!) ?? r)).toEqual([expect.stringMatching(/\.eml in mails$/)]);
    // fürs Team zurückgenommen: der nächste Abgleich ordnet nicht wieder zu und legt nichts wieder hin
    await graph.syncNow();
    await ruhig();
    expect(zugeordnet(mail.conversationId)).toBeFalsy();
    expect(abgelegt(mail.id)).toEqual([]);
  }, 120_000);

  it("eine inzwischen bearbeitete Datei bleibt (eingelesen bzw. noch nicht eingelesen), der Rest geht", async () => {
    for (const eingelesen of [true, false]) {
      const mail = await neueMail();
      await zuordnen(mail.conversationId);
      await ruhig();
      const angebot = abgelegt(mail.id).find((f) => f.name === `Angebot-${n}.pdf`)!;
      const muster = abgelegt(mail.id).find((f) => f.name === `Muster-${n}.txt`)!;
      kollegeBearbeitet(angebot.graph!.id);
      if (eingelesen) await graph.syncNow();
      store.undo();
      expect(zugeordnet(mail.conversationId), `eingelesen ${eingelesen}`).toBeFalsy();
      // eingelesen: lokal geschützt; sonst schützt Microsoft 365 (Löschen nur in der bekannten Fassung)
      if (eingelesen) expect(abgelegt(mail.id).map((f) => f.name).sort()).toEqual([angebot.name, store.getState().files.find((f) => f.id === angebot.parentId)!.name].sort());
      log.length = 0;
      await ruhig();
      await graph.syncNow();
      await ruhig();
      expect(onlineItem(angebot.graph!.id), `eingelesen ${eingelesen}\n${log.join("\n")}`).toBeTruthy();
      expect(onlineItem(muster.graph!.id), `eingelesen ${eingelesen}`).toBeUndefined();
      // und steht danach (wieder) in der Ablage
      expect(store.getState().files.some((f) => f.graph?.id === angebot.graph!.id && !f.trashedAt), `eingelesen ${eingelesen}`).toBe(true);
      if (!eingelesen) expect(log.join("\n")).toMatch(/abgelegte Datei #\S+: online neue Fassung bearbeitet, bleibt/);
    }
  }, 120_000);

  it("Strg Z, während das Hochladen läuft: online bleibt nichts zurück", async () => {
    const mail = await neueMail();
    vorAnfrage = { passt: (method, path) => method === "PUT" && path.endsWith(`/Angebot-${n}.pdf:/content`), tun: () => void store.undo() };
    await zuordnen(mail.conversationId);
    log.length = 0;
    await ruhig();
    expect(vorAnfrage, "Strg Z lief während des Hochladens").toBeNull();
    expect(zugeordnet(mail.conversationId)).toBeFalsy();
    expect(abgelegt(mail.id)).toEqual([]);
    expect(online(`Angebot-${n}.pdf`), log.join("\n")).toEqual([]);
    expect(online(`Muster-${n}.txt`)).toEqual([]);
  }, 120_000);

  it("andere Änderung zwischen Zuordnen und Ablegen: bleibt; das Ablegen ist ein eigener Schritt", async () => {
    const mail = await neueMail();
    const project = () => store.getState().projects.find((p) => p.id === P)!;
    const vorher = project().name;
    await zuordnen(mail.conversationId, () => store.mutate("Umbenennen", (d) => void (d.projects.find((p) => p.id === P)!.name = `${vorher} (neu)`)));
    await ruhig();
    expect(abgelegt(mail.id).filter((f) => f.kind === "file")).toHaveLength(2);
    store.undo();
    // nur das Ablegen zurück; Umbenennen und Zuordnen bleiben
    expect(abgelegt(mail.id)).toEqual([]);
    expect(project().name).toBe(`${vorher} (neu)`);
    expect(zugeordnet(mail.conversationId)).toBe(P);
    store.undo();
    expect(project().name).toBe(vorher);
    expect(zugeordnet(mail.conversationId)).toBe(P);
    store.undo();
    expect(zugeordnet(mail.conversationId)).toBeFalsy();
    await ruhig();
  }, 120_000);
  /** Zuordnen, und genau während des Hochladens von „Angebot-n.pdf“ verschwindet der Eintrag auf anderem Weg als Strg Z */
  async function verschwindetBeimHochladen(weg: () => void) {
    const mail = await neueMail();
    const d = drive();
    const name = `Angebot-${n}.pdf`;
    vorAnfrage = { passt: (method, path) => method === "PUT" && path.endsWith(`/${name}:/content`), tun: weg };
    requests.length = 0;
    log.length = 0;
    await zuordnen(mail.conversationId);
    await ruhig();
    expect(vorAnfrage, "lief während des Hochladens").toBeNull();
    // online nachsehen ohne den Zustand (Projekt evtl. nicht mehr darin)
    const oben = () => [...d.items.values()].filter((x) => x.name === name);
    return { mail, name, oben };
  }

  it("Datei verschwindet beim Einlesen der Platte während des Hochladens: bleibt online", async () => {
    const { oben } = await verschwindetBeimHochladen(() => store.applyExternal((d) => void (d.files = d.files.filter((f) => f.name !== `Angebot-${n}.pdf`))));
    expect(oben(), log.join("\n")).toHaveLength(1);
    expect(requests.filter((r) => r.startsWith("DELETE /drives"))).toEqual([]);
  }, 120_000);

  it("schon oben liegende gleiche Datei übernommen (Wiederholung), Strg Z währenddessen – sie bleibt online", async () => {
    const mail = await neueMail();
    const name = `Angebot-${n}.pdf`;
    const inhalt = btoa(`Angebot-${n}`);
    let vorhanden = "";
    // beim ersten Hochladen: dieselbe Datei liegt schon dort (früherer Lauf bzw. Kollege), diese Ablage ist eine
    // Wiederholung – sie wird übernommen statt „(2)“ daneben; genau dann Strg Z
    vorAnfrage = {
      passt: (method, path) => method === "PUT" && path.endsWith(`/${name}:/content`),
      tun: (path) => {
        const parentId = /\/items\/([^/:]+):\//.exec(path)![1]!;
        const d = drive();
        const at = new Date().toISOString();
        vorhanden = `itm-vorhanden-${n}`;
        d.items.set(vorhanden, { id: vorhanden, name, parentId, version: 1, createdDateTime: at, lastModifiedDateTime: at, content: inhalt, mimeType: "application/pdf" });
        markResumed(store.getState().files.filter((f) => f.name === name).map((f) => f.id));
      },
    };
    danach = [{ passt: (method, path) => method === "GET" && path.endsWith(`/${name}`), tun: () => void store.undo() }];
    requests.length = 0;
    log.length = 0;
    await zuordnen(mail.conversationId);
    await ruhig();
    expect(vorAnfrage, `übernommen\n${requests.join("\n")}`).toBeNull();
    expect(zugeordnet(mail.conversationId)).toBeFalsy();
    expect(onlineItem(vorhanden), log.join("\n")).toBeTruthy();
    expect(requests.filter((r) => r.startsWith("DELETE ") && r.endsWith(`/${vorhanden}`))).toEqual([]);
  }, 120_000);

  it("abgelegter Anhang ohne bekannten ETag, online bearbeitet: bleibt", async () => {
    const mail = await neueMail();
    await zuordnen(mail.conversationId);
    await ruhig();
    const angebot = abgelegt(mail.id).find((f) => f.name === `Angebot-${n}.pdf`)!;
    const graphId = angebot.graph!.id;
    store.applyExternal((d) => void delete d.files.find((f) => f.id === angebot.id)!.graph!.etag);
    kollegeBearbeitet(graphId);
    store.undo();
    log.length = 0;
    await ruhig();
    expect(onlineItem(graphId), log.join("\n")).toBeTruthy();
  }, 120_000);

  it("„Lauf rückgängig“: bearbeitete Datei bleibt; danach nimmt das Rückgängig des Zuordnens nur noch die Zuordnung zurück", async () => {
    const mail = await neueMail();
    await zuordnen(mail.conversationId);
    await ruhig();
    const zuordnenZurueck = store.undoThis();
    const run = store.getState().automationRuns!.find((r) => r.target?.id === mail.id && r.status === "ok")!;
    const angebot = abgelegt(mail.id).find((f) => f.name === `Angebot-${n}.pdf`)!;
    const muster = abgelegt(mail.id).find((f) => f.name === `Muster-${n}.txt`)!;
    kollegeBearbeitet(angebot.graph!.id);
    await graph.syncNow();
    expect(engine.undoRun(run.id)).toBe(true);
    expect(abgelegt(mail.id).map((f) => f.id)).toContain(angebot.id);
    expect(run.angelegt?.length).toBeGreaterThan(0);
    expect(abgelegt(mail.id).some((f) => f.id === muster.id)).toBe(false);
    expect(zugeordnet(mail.conversationId)).toBe(P);
    await ruhig();
    expect(onlineItem(angebot.graph!.id)).toBeTruthy();
    expect(onlineItem(muster.graph!.id)).toBeUndefined();
    // Rückgängig des Zuordnens danach: nur noch die Zuordnung, ohne Fehler, ohne doppelt Angewendetes
    const vorher = store.getState().files;
    zuordnenZurueck();
    expect(zugeordnet(mail.conversationId)).toBeFalsy();
    expect(store.getState().files.map((f) => f.id)).toEqual(vorher.map((f) => f.id));
    await ruhig();
    expect(onlineItem(angebot.graph!.id)).toBeTruthy();
  }, 120_000);

  it("Ort aus berg:work genommen (Projekt gelöst), während das Hochladen läuft: online bleibt die Datei", async () => {
    let gelöst: ReturnType<typeof detachProjects> | null = null;
    const { oben } = await verschwindetBeimHochladen(() => store.applyExternal((d) => void (gelöst = detachProjects(d, [P]))));
    expect(gelöst).not.toBeNull();
    expect(oben(), log.join("\n")).toHaveLength(1);
    expect(requests.filter((r) => r.startsWith("DELETE /drives"))).toEqual([]);
    // wieder einhängen für den nächsten Fall
    const g = gelöst!;
    store.applyExternal((d) => {
      d.projects.push(...g.projects);
      d.fileRoots.push(...g.fileRoots);
      d.files.push(...g.files);
      d.buckets.push(...g.buckets);
      d.tasks.push(...g.tasks);
    });
    await graph.syncNow();
    await ruhig();
  }, 120_000);

  it("Zustandswechsel während des Hochladens: bleibt online, keine DELETE-Anfrage", async () => {
    const { oben } = await verschwindetBeimHochladen(() => store.startReal(emptyState()));
    expect(oben(), log.join("\n")).toHaveLength(1);
    expect(requests.filter((r) => r.startsWith("DELETE "))).toEqual([]);
  }, 120_000);
});
