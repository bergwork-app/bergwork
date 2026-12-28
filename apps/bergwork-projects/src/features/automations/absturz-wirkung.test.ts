// Florian (Rückmeldung 24.11.2026): Abstürze immer absichern. Ein Lauf hat seine Wirkung schon auf der Platte
// hinterlassen (Datei abgelegt, Ordner angelegt), aber das „erledigt“ ist noch nicht gespeichert – dann stürzt die App
// ab. Nach dem Neustart: genau ein Ergebnis, kein „Name (2)“. Was sich nicht prüfen lässt (Aufgabe anlegen), läuft nicht
// blind ein zweites Mal, sondern steht als Hinweis mit „Erneut ausführen“ da.
//
// Plattform wie die Desktop-App mit Journal im Speicher (absturz.test.ts) und einer Platte im Speicher
// (platform/filesync.test.ts), die den Absturz übersteht. Absturz = Journal endet mit dem Eintrag, der die Lauf-ID
// vor dem Start speichert; die Platte behält, was der Lauf danach geschrieben hat. Neustart = Module frisch.

import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiskOp, FilesApi, OpResult, ScanEntry, StateJournal } from "../../platform/types";

interface Entry {
  kind: "file" | "folder";
  data?: Uint8Array;
  mtimeMs: number;
}

const mem = vi.hoisted(() => ({
  snap: null as string | null,
  lines: [] as string[],
  bootRaw: null as string | null,
  bootLines: null as string[] | null,
  /** Absturz beim Speichern der Lauf-ID dieser Automation (Stand bis einschließlich dieses Eintrags) */
  crashOn: null as string | null,
  crash: null as { snap: string | null; lines: string[] } | null,
  disk: new Map<string, { kind: "file" | "folder"; data?: Uint8Array; mtimeMs: number }>(),
  clock: 1_700_000_000_000,
}));

vi.mock("../../platform", async (original) => {
  const actual = await original<typeof import("../../platform")>();
  const journal: StateJournal = {
    loadSnapshot: async () => mem.snap,
    load: async () => [...mem.lines],
    append: async (ls) => {
      mem.lines.push(...ls);
      // genau der Eintrag, der die Lauf-ID dieser Automation hinzufügt (nicht das Entfernen einer anderen)
      const begins = (l: string) => ((JSON.parse(l) as { patches?: { op: string; path: unknown[]; value?: unknown }[] }).patches ?? []).some((p) => p.path[0] === "automationInflight" && p.op !== "remove" && JSON.stringify([p.path, p.value]).includes(`"${mem.crashOn}|`));
      if (mem.crashOn && !mem.crash && ls.some(begins)) mem.crash = { snap: mem.snap, lines: [...mem.lines] };
    },
    snapshot: async (parts, seq) => {
      mem.snap = parts.join("");
      mem.lines = mem.lines.filter((l) => (JSON.parse(l) as { seq: number }).seq > seq);
    },
    clear: async () => {
      mem.snap = null;
      mem.lines = [];
    },
  };
  const disk = mem.disk;
  const parent = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
  const under = (p: string, dir: string) => p === dir || p.startsWith(`${dir}/`);
  const mkdirp = (p: string) => {
    for (let cur = p; cur !== "/" && !disk.has(cur); cur = parent(cur)) disk.set(cur, { kind: "folder", mtimeMs: (mem.clock += 1000) });
  };
  const files: FilesApi = {
    async setRoots() {},
    async scan(root, rel, maxDepth) {
      if (disk.get(root)?.kind !== "folder") return null;
      const start = rel ? `${root}/${rel}` : root;
      const out: ScanEntry[] = [];
      for (const [k, v] of disk) {
        if (k === start || !under(k, start)) continue;
        if (maxDepth !== undefined && k.slice(start.length + 1).split("/").length > maxDepth) continue;
        out.push({ rel: k.slice(root.length + 1), kind: v.kind, size: v.data?.length ?? 0, mtimeMs: v.mtimeMs, birthtimeMs: v.mtimeMs });
      }
      return out;
    },
    async apply(ops: DiskOp[]) {
      return ops.map((op): OpResult => {
        if (op.op === "mkdir") mkdirp(op.path);
        else if (op.op === "copy" || op.op === "move") {
          if (disk.has(op.to)) return { ok: false, error: "existiert" };
          const moved = new Map([...disk].filter(([k]) => under(k, op.from)));
          if (op.op === "move") for (const k of moved.keys()) disk.delete(k);
          mkdirp(parent(op.to));
          for (const [k, v] of moved) disk.set(op.to + k.slice(op.from.length), { ...v });
        } else if (op.op === "trash") for (const k of [...disk.keys()]) if (under(k, op.path)) disk.delete(k);
        return { ok: true };
      });
    },
    async write(path, data, opts) {
      if (opts?.createNew && disk.has(path)) throw new Error("exists");
      mkdirp(parent(path));
      disk.set(path, { kind: "file", data, mtimeMs: (mem.clock += 1000) });
      return { size: data.length, mtimeMs: mem.clock };
    },
    async read(path) {
      const e = disk.get(path);
      if (!e?.data) throw new Error(`not found: ${path}`);
      return e.data;
    },
    async trashIndex() {
      return {};
    },
    async syncRoots() {
      return [];
    },
    async mkdirp(path) {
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
  } as FilesApi;
  const platform = {
    ...actual.platform,
    kind: "tauri" as const,
    caps: { localFiles: true, windowControls: false, reveal: true, mobile: false },
    info: { ...actual.platform.info, deviceId: "dev-test", sep: "/" },
    journal,
    loadState: async () => null,
    saveState: async () => undefined,
    files,
  };
  return {
    ...actual,
    platform,
    takeBootState: () => {
      const raw = mem.bootRaw;
      mem.bootRaw = null;
      return raw;
    },
    takeBootJournal: () => {
      const lines = mem.bootLines;
      mem.bootLines = null;
      return lines;
    },
  };
});

const boot = async () => ({
  store: await import("../../store/store"),
  engine: await import("./engine"),
  mail: await import("../../domain/mail"),
  ws: await import("../../domain/workspace"),
  filesync: await import("../../platform/filesync"),
  files: await import("../../domain/files"),
  hinweise: await import("../../platform/hinweise"),
  applog: await import("../../platform/applog"),
});
type App = Awaited<ReturnType<typeof boot>>;

// Erster Start beim Sammeln (Modulgraph kalt laden zählt nicht zur Testzeit, siehe absturz.test.ts)
let app: App = await boot();

/** Wartepunkt, an dem der Test gerade steht bzw. zuletzt stand, und ob er noch offen ist (#349, #387) */
let schritt = "";
let offen = false;
async function warte<T>(name: string, auf: () => Promise<T>): Promise<T> {
  schritt = name;
  offen = true;
  try {
    return await auf();
  } finally {
    offen = false;
  }
}

/** Module, deren Laden noch läuft (Modul-Runner von Vitest) – der Hänger aus #387 war genau dort */
function ladendeModule(): string[] {
  const cache = (globalThis as { __vitest_worker__?: { moduleCache?: Map<string, { promise?: unknown; evaluated?: boolean }> } }).__vitest_worker__?.moduleCache;
  return [...(cache ?? [])].filter(([, m]) => m.promise && !m.evaluated).map(([id]) => id.replace(/^.*\/src\//, ""));
}

/** Ein Fall blieb hängen: die übrigen bauen auf seinem Neustart auf und werden sofort rot statt je 30 s zu warten */
let haenger = "";
beforeEach(() => {
  if (haenger) throw new Error(`Folgefehler, nicht gelaufen: ${haenger}`);
});
afterEach((ctx) => {
  if (ctx.task.result?.state !== "fail" || haenger) return;
  if (offen) haenger = `„${ctx.task.name}“ hängt am Wartepunkt „${schritt}“`;
  // Protokoll der laufenden Fassung; ein neuer Import hier bekäme nach `vi.resetModules` ein leeres (#387)
  console.log(`absturz-wirkung: ${offen ? "hängt am" : "zuletzt am"} Wartepunkt „${schritt}“\nModule im Laden: ${ladendeModule().join(", ") || "keine"}\n${app.applog.recentLog().slice(-30).join("\n")}`);
});

const P = "/disk/Sonnenhain";
const PROJECT = "p-sonnenhain";
const ROOT = `root:${PROJECT}`;

async function settle(a: App) {
  for (let i = 0; i < 8; i += 1) {
    await a.filesync.settled();
    await null;
  }
}

/** Automation an/aus, wo immer sie steht (Unternehmen, persönlich) */
function enable(a: App, id: string, on: boolean) {
  a.store.mutate("an/aus", (d) => {
    for (const list of [d.setup?.automations, ...Object.values(d.personalSetup ?? {}).map((p) => p.automations)]) for (const def of list ?? []) if (def.id === id) def.enabled = on;
  });
}

/**
 * Mail mit Anhängen, noch keinem Projekt zugeordnet. Anhänge mit echtem Inhalt (die Demo erzeugt PDF/Fotos erst beim
 * Zeichnen, das geht im Test nicht) und zwei gleichnamige („a.pdf“, beim Ablegen „a (2).pdf“).
 */
function freeMail(a: App) {
  const s = a.store.getState();
  const m = s.mails.find((x) => x.direction === "in" && x.attachments.length > 0 && !x.isDraft && !x.shared && !x.archivedFolderId && !s.conversations[x.conversationId])
    ?? s.mails.find((x) => x.direction === "in" && x.attachments.length > 0 && !x.isDraft && !x.shared && !x.archivedFolderId)!;
  a.store.mutate("frei", (d) => {
    d.conversations[m.conversationId] = undefined as unknown as string;
    const mail = d.mails.find((x) => x.id === m.id)!;
    const text = (i: number, name: string) => `Anhang ${i} von ${mail.subject}: ${name}`;
    // Größe bleibt (kleine Bilder zählen sonst als eingebettet und werden nicht abgelegt)
    mail.attachments = mail.attachments.filter((x) => !a.ws.isInlineImage(x)).map((x, i) => ({ ...x, content: { type: "text" as const, text: text(i, x.name) } }));
    const first = mail.attachments[0]!;
    mail.attachments.push({ ...first, id: `${first.id}-2`, content: { type: "text", text: "zweiter, gleichnamig" } });
  });
  return a.store.getState().mails.find((x) => x.id === m.id)!;
}

/**
 * Mail zuordnen → Ereignis → Lauf; das Journal „stürzt ab“, sobald die Lauf-ID von `automationId` gespeichert ist.
 * Danach läuft alles weiter (Lauf, Platte), nur das Journal endet dort: genau der Stand nach einem Absturz zwischen
 * Wirkung und „erledigt“. Dann Neustart aus diesem Stand, mit derselben Platte.
 */
async function crashAfterEffect(automationId: string, mailId: string): Promise<{ runId: string }> {
  await warte("vor dem Lauf speichern", () => app.store.flush());
  mem.crashOn = automationId;
  mem.crash = null;
  const m = app.store.getState().mails.find((x) => x.id === mailId)!;
  const off = app.store.onStateChange(app.engine.__test.onChange);
  app.store.mutate("Zuordnen", (d) => app.mail.assignConversation(d, m.conversationId, PROJECT));
  for (let i = 0; i < 50; i += 1) await null;
  await warte("Lauf vor dem Absturz: Warteschlange", () => app.engine.drainQueue());
  await warte("Lauf vor dem Absturz: Dateiabgleich", () => settle(app));
  off();
  expect(mem.crash, "Lauf-ID vor dem Start gespeichert").not.toBeNull();
  // Abgestürzt (#349): die alte Fassung tut nichts mehr – kein Speichern, keine Zeitgeber –, wie ein beendeter Prozess.
  // Sonst lebte sie neben dem Neustart weiter und schrieb ins selbe Journal (Einträge mit doppelter Nummer, je nach Last
  // vor oder nach der Kopie des nächsten Absturzes, Lastprobe auf Oracle)
  const alt = app;
  alt.store.setReplica({ forward() {}, undo() {}, redo() {}, history: () => ({ canUndo: false, canRedo: false }) });
  alt.filesync.stopFileSync();
  // Neustart: Zustand bis zum Absturz, Platte wie sie ist
  mem.bootRaw = mem.crash!.snap;
  mem.bootLines = [...mem.crash!.lines];
  mem.snap = mem.crash!.snap;
  mem.lines = [...mem.crash!.lines];
  mem.crashOn = null;
  // Nachlade-Importe der alten Fassung erst fertig werden lassen (#387): Steckt platform/drives beim Zurücksetzen noch in
  // domain/search-scope, holt es danach domain/files, während der Neustart domain/selectors hält. Beide importieren sich
  // im Kreis, im Modul-Runner von Vitest warten die zwei Ketten dann für immer aufeinander. Nur Testumgebung: Die App
  // setzt keine Module zurück, ein beendeter Prozess lädt nichts mehr. Der Absturzstand (`mem.crash`) steht längst fest.
  await warte("Neustart: Nachlade-Importe der alten Fassung", () => vi.dynamicImportSettled());
  vi.resetModules();
  app = await warte("Neustart: Module laden", boot);
  await warte("Neustart: startFileSync", () => app.filesync.startFileSync());
  await warte("Neustart: Dateiabgleich", () => settle(app));
  app.engine.__test.reset();
  // die alte Fassung schreibt nichts mehr ins Journal
  const zeilen = mem.lines.length;
  await warte("Neustart: alte Fassung persistNow", () => alt.store.persistNow());
  await warte("Neustart: alte Fassung flush", () => alt.store.flush());
  expect(mem.lines.length, "abgestürzte Fassung schreibt nicht mehr").toBe(zeilen);
  const runId = Object.values(app.store.getState().automationInflight ?? {}).find((r) => r.automationId === automationId)?.runId;
  expect(runId, "Lauf-ID nach dem Neustart noch da").toBeTruthy();
  return { runId: runId! };
}

const onDisk = () => [...mem.disk.keys()].filter((k) => k.startsWith(`${P}/`)).sort();
const numbered = () => onDisk().filter((k) => /\(\d+\)(\.[^/]*)?$/.test(k));

describe("Absturz zwischen Wirkung und „erledigt“", () => {
  it("Vorbereitung: Demo, Projektordner auf der Platte, Anhang-Automation", async () => {
    await warte("Demo starten", () => app.store.startDemo());
    app.engine.__test.reset();
    expect(await warte("Regeln übernehmen", () => app.engine.adoptLegacyRules())).toBe(true);
    app.store.mutate("Projektordner leer", (d) => {
      d.files = d.files.filter((f) => f.rootId !== ROOT);
      app.files.createFolder(d, ROOT, null, "01_Eingang");
    });
    await warte("startFileSync", () => app.filesync.startFileSync());
    app.store.mutate("Lokaler Ordner", (d) => app.ws.chooseLocalPath(d, ROOT, "dev-test", P));
    await warte("Dateiabgleich", () => settle(app));
    expect(mem.disk.get(`${P}/01_Eingang`)?.kind).toBe("folder");
  });

  it("Datei ablegen (Mailanhänge): nach dem Neustart genau einmal, kein „(2)“, Lauf genau einmal", async () => {
    const auto = app.ws.ATTACHMENTS_AUTOMATION;
    const m = freeMail(app);
    const { runId } = await crashAfterEffect(auto, m.id);
    // die Wirkung des ersten Versuchs liegt auf der Platte: Ordner der Mail und ihre Anhänge
    const first = onDisk();
    const clean = m.attachments.map((a) => app.ws.safeName(a.name));
    const attachments = clean.map((n, i) => (clean.indexOf(n) < i ? app.mail.numberedAttachmentName(n, 2) : n));
    expect(attachments.length).toBeGreaterThan(1);
    for (const name of attachments) expect(first.some((k) => k.endsWith(`/${name}`)), name).toBe(true);
    // Stand nach dem Absturz: Lauf begonnen, nichts davon im Zustand
    const s1 = app.store.getState();
    expect(s1.automationInflight).toBeDefined();
    expect(s1.files.some((f) => f.sourceMailId === m.id)).toBe(false);
    expect(s1.automationQueue?.length).toBe(1);

    await warte("Warteschlange", () => app.engine.drainQueue());
    await warte("Dateiabgleich", () => settle(app));

    expect(onDisk()).toEqual(first);
    // einziges „(2)“: der zweite gleichnamige Anhang aus dem ersten Versuch, kein Doppel
    expect(numbered()).toEqual(first.filter((k) => /\(\d+\)(\.[^/]*)?$/.test(k)));
    expect(numbered()).toHaveLength(1);
    const s2 = app.store.getState();
    const mine = s2.files.filter((f) => f.sourceMailId === m.id && !f.trashedAt);
    expect(mine.filter((f) => f.kind === "folder")).toHaveLength(1);
    expect(mine.filter((f) => f.kind === "file").map((f) => f.name).sort()).toEqual([...attachments].sort());
    const runs = (s2.automationRuns ?? []).filter((r) => r.automationId === auto);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.status, runs[0]!.error).toBe("ok");
    expect(runs[0]!.id).toBe(runId);
    expect(s2.automationQueue ?? []).toEqual([]);
    expect(s2.automationInflight).toBeUndefined();
    expect(s2.mails.find((x) => x.id === m.id)!.archivedFolderId).toBe(mine.find((f) => f.kind === "folder")!.id);
  });

  it("Ordner anlegen und Datei schreiben (eigene Automation): nach dem Neustart genau einmal, kein „(2)“", async () => {
    enable(app, app.ws.ATTACHMENTS_AUTOMATION, false);
    const code = `export const manifest = { name: "Planung anlegen", trigger: { event: "mail.assigned" }, permissions: ["files.write:project", "mail.read"] };
export default async function (event, bw) {
  await bw.folder_create({ projectId: event.project.id, path: "Planung/Neu" });
  await bw.file_write({ projectId: event.project.id, path: "Planung/Neu/notiz.txt", text: "Mail: " + event.mail.subject, ifExists: "keepBoth" });
}`;
    const saved = await warte("Automation speichern", () => app.engine.saveFromCode({ code, scope: "personal", enabled: true }));
    if (!("def" in saved)) throw new Error(saved.problems.join("; "));
    const id = saved.def.id;
    const m = freeMail(app);
    await crashAfterEffect(id, m.id);
    const first = onDisk();
    expect(first).toContain(`${P}/Planung/Neu`);
    expect(first).toContain(`${P}/Planung/Neu/notiz.txt`);
    expect(app.store.getState().files.some((f) => f.name === "notiz.txt")).toBe(false);

    await warte("Warteschlange", () => app.engine.drainQueue());
    await warte("Dateiabgleich", () => settle(app));

    expect(onDisk()).toEqual(first);
    expect(numbered().filter((k) => k.includes("/Planung/"))).toEqual([]);
    const s = app.store.getState();
    expect(s.files.filter((f) => f.rootId === ROOT && f.kind === "folder" && f.name === "Neu" && !f.trashedAt)).toHaveLength(1);
    expect(s.files.filter((f) => f.rootId === ROOT && f.kind === "file" && /^notiz/.test(f.name) && !f.trashedAt)).toHaveLength(1);
    const runs = (s.automationRuns ?? []).filter((r) => r.automationId === id);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.status, runs[0]!.error).toBe("ok");
    expect(s.automationInflight).toBeUndefined();
    enable(app, id, false);
  });

  it("nicht prüfbar (Aufgabe anlegen): nicht blind wiederholt, Hinweis „unterbrochen – erneut ausführen?“, auf Wunsch genau einmal", async () => {
    const code = `export const manifest = { name: "Aufgabe zur Mail", trigger: { event: "mail.assigned" }, permissions: ["tasks.write", "mail.read"] };
export default async function (event, bw) {
  await bw.task_create({ projectId: event.project.id, title: "Antworten: " + event.mail.subject });
}`;
    const saved = await warte("Automation speichern", () => app.engine.saveFromCode({ code, scope: "personal", enabled: true }));
    if (!("def" in saved)) throw new Error(saved.problems.join("; "));
    const id = saved.def.id;
    expect(app.engine.resumable(code)).toBe(false);
    const m = freeMail(app);
    const title = `Antworten: ${m.subject}`;
    const { runId } = await crashAfterEffect(id, m.id);
    expect(app.store.getState().tasks.filter((x) => x.title === title)).toHaveLength(0);

    await warte("Warteschlange", () => app.engine.drainQueue());
    for (let i = 0; i < 20; i += 1) await null;
    await new Promise((r) => setTimeout(r, 0));

    // nicht wiederholt: keine Aufgabe, Lauf als unterbrochen im Protokoll, Ereignis erledigt
    let s = app.store.getState();
    expect(s.tasks.filter((x) => x.title === title)).toHaveLength(0);
    const run = (s.automationRuns ?? []).find((r) => r.automationId === id)!;
    expect(run).toMatchObject({ id: runId, status: "error", interrupted: true });
    expect(s.automationQueue ?? []).toEqual([]);
    expect(s.automationInflight).toBeUndefined();
    // Hinweis mit Ausweg (das Hinweis-Modul lädt die Engine nach)
    const hint = await vi.waitFor(() => {
      const h = app.hinweise.getHinweise().find((x) => x.key === `automation:unterbrochen:${runId}`);
      if (!h) throw new Error("Hinweis fehlt");
      return h;
    });
    expect(hint?.was).toContain("Aufgabe zur Mail");
    expect(hint?.was).toContain("Absturz");
    expect(hint?.aktionen?.map((a) => a.label)).toEqual(["Erneut ausführen"]);

    await warte("erneut ausführen", async () => hint.aktionen![0]!.run!());
    s = app.store.getState();
    expect(s.tasks.filter((x) => x.title === title)).toHaveLength(1);
    expect((s.automationRuns ?? []).filter((r) => r.automationId === id && r.status === "ok")).toHaveLength(1);
    await vi.waitFor(() => expect(app.hinweise.getHinweise().some((h) => h.key === `automation:unterbrochen:${runId}`)).toBe(false));
    enable(app, id, false);
  });

  it("schon fertig, nur „erledigt“ fehlte: kein zweiter Lauf", async () => {
    const code = `export const manifest = { name: "Zähler", trigger: { event: "mail.assigned" }, permissions: ["tasks.write", "mail.read"] };
export default async function (event, bw) {
  await bw.task_create({ projectId: event.project.id, title: "Zähler: " + event.mail.id });
}`;
    const saved = await warte("Automation speichern", () => app.engine.saveFromCode({ code, scope: "personal", enabled: true }));
    if (!("def" in saved)) throw new Error(saved.problems.join("; "));
    const id = saved.def.id;
    for (const other of (app.store.getState().personalSetup?.[app.store.getState().me]?.automations ?? []).filter((d) => d.id !== id)) enable(app, other.id, false);
    const m = freeMail(app);
    await warte("speichern", () => app.store.flush());
    const off = app.store.onStateChange(app.engine.__test.onChange);
    app.store.mutate("Zuordnen", (d) => app.mail.assignConversation(d, m.conversationId, PROJECT));
    for (let i = 0; i < 50; i += 1) await null;
    await warte("Warteschlange", () => app.engine.drainQueue());
    off();
    // Lauf und Aufgabe gespeichert, „erledigt“ aber nicht: die Marke von Hand zurück (wie ein Absturz direkt danach)
    const runId = app.store.getState().automationRuns!.find((r) => r.automationId === id)!.id;
    const key = `${id}|mail.assigned|${m.id}`;
    app.store.mutate("zurück", (d) => {
      d.automationInflight = { [key]: { runId, automationId: id, at: new Date().toISOString() } };
      d.automationQueue = [{ key, automationId: id, trigger: "mail.assigned", target: { kind: "mail", id: m.id }, at: new Date().toISOString(), depth: 0 }];
      d.automationDone = (d.automationDone ?? []).filter((k) => k !== key);
    }, { undoable: false });
    await warte("Warteschlange", () => app.engine.drainQueue());
    const s = app.store.getState();
    expect(s.tasks.filter((x) => x.title === `Zähler: ${m.id}`)).toHaveLength(1);
    expect((s.automationRuns ?? []).filter((r) => r.automationId === id)).toHaveLength(1);
    expect(s.automationQueue ?? []).toEqual([]);
    expect(s.automationInflight).toBeUndefined();
  });
});
