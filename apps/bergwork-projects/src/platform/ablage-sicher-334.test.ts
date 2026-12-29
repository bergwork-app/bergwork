// Schreibschutz der Ablagen (#334, Rückmeldung 17.12.2026): Die IT hatte die OneDrive-Synchronisierung umgehängt, die
// Projektordner fehlten auf der Platte. 40 Minuten danach legte „Mailanhänge ablegen“ unter dem alten Pfad neue Ordner
// samt Dateien an, außerhalb jeder Synchronisierung. Jetzt schreibt berg:work lokal nur in einen vorhandenen, richtig
// synchronisierten Ordner, sonst geht die Ablage online. Dazu der Vergleich lokal ↔ online gegen den Graph-Mock.
// Platte und OneDrive simuliert, Namen erfunden.
import "fake-indexeddb/auto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { DiskOp, FilesApi, OpResult, Platform, ScanEntry, SyncRoot } from "./types";

const disk = new Map<string, { kind: "file" | "folder"; mtimeMs: number }>();
const applied: string[] = [];
let clock = 1_700_000_000_000;
const parent = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
const under = (p: string, dir: string) => p === dir || p.startsWith(`${dir}/`);
/** wie Rust `create_dir_all`: legt fehlende Elternordner mit an (bis 0.1.78 auch die fehlende Ablage selbst) */
function mkdirp(p: string) {
  for (let cur = p; cur !== "/" && !disk.has(cur); cur = parent(cur)) disk.set(cur, { kind: "folder", mtimeMs: (clock += 1000) });
}
const removeDir = (dir: string) => {
  for (const k of [...disk.keys()]) if (under(k, dir)) disk.delete(k);
};

/** Sync-Ordner der ganzen Bibliothek */
const MOUNT = "/platte/Firma - Dokumente";
/** OneDrive des Kontos und darin eine Verknüpfung auf eine andere Bibliothek */
const OWN = "/platte/OneDrive - Firma";
const SHORTCUT = `${OWN}/Archiv - Dokumente`;
let libUrl = "";
const ARCHIV_URL = "https://firma.sharepoint.com/sites/Archiv/Freigegebene Dokumente";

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
    return [
      { kind: "sharepoint", label: "Firma - Dokumente", path: MOUNT, url: libUrl },
      { kind: "onedrive", label: "OneDrive - Firma", path: OWN, url: "https://firma-my.sharepoint.com/personal/m_firma_de/Documents" },
      { kind: "sharepoint", label: "Archiv - Dokumente", path: SHORTCUT, url: ARCHIV_URL },
    ];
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
  info: { deviceId: "pc-334", hostName: "PC-BUERO", userName: "m", platform: "linux", version: "0", sep: "/", mobile: false },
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
const zustand = await import("./ablage-zustand");
const geraet = await import("./ablage-geraet");
const { seed } = await import("../domain/seed");
const { projectRootId, createFolder, createFile } = await import("../domain/files");
const { archiveIncoming } = await import("../domain/mail");
const { getHinweise } = await import("./hinweise");
const { onAppLog, kurz } = await import("./applog");
const { harness } = await import("../graph/testing");
const { createMockGraph } = await import("../graph/mock/server");
const { putFile } = await import("../graph/mock/store");
const log: string[] = [];
onAppLog((level, text) => void log.push(`${level} ${text}`));

async function drain() {
  for (let i = 0; i < 8; i += 1) await sync.settled();
}

const dirOf = (rootId: string) => sync.localRootMap().get(rootId)!;
const nodesIn = (rootId: string, since: Set<string>) => store.getState().files.filter((f) => f.rootId === rootId && !since.has(f.id));
const ids = () => new Set(store.getState().files.map((f) => f.id));
/** Mail mit Anhang, Ablage nach der Regel der Automation (Ordner je Mail) */
const RULE = { enabled: true, path: "Korrespondenz/{Datum}", skipInlineImages: false };
/** wie die Automation „Mailanhänge ablegen“ (features/api/ops/mail.ts), Mail noch nicht abgelegt */
const ablegen = (mailId: string) =>
  store.mutate("Mailanhänge ablegen", (d) => {
    const mail = d.mails.find((m) => m.id === mailId)!;
    delete mail.archivedFolderId;
    archiveIncoming(d, mail, RULE);
  });

describe("Schreibschutz der Ablagen (#334)", () => {
  beforeAll(async () => {
    const s = seed();
    libUrl = s.setup!.projectsStorage.url;
    for (const r of s.fileRoots) if (r.kind === "project" && r.storage?.url === libUrl) mkdirp([MOUNT, ...r.storage.path.split("/").filter(Boolean)].join("/"));
    mkdirp([MOUNT, ...s.setup!.projectsStorage.path.split("/").filter(Boolean)].join("/"));
    mkdirp(OWN);
    mkdirp(`${SHORTCUT}/Waldterrassen`);
    // Ordner der Ablage auf diesem Gerät selbst gewählt – liegt aber in einer Verknüpfung auf eine andere Bibliothek
    s.fileRoots.find((r) => r.id === projectRootId("p-waldterrassen"))!.localPaths = { "pc-334": `${SHORTCUT}/Waldterrassen` };
    store.startReal(s);
    geraet.resetAblageGeraet();
    await sync.startFileSync();
    await drain();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await drain();
  });

  it("Ablage-Ordner lokal weg, Automation legt Anhänge ab: nichts auf der Platte, die Ablage geht online", async () => {
    const ROOT = projectRootId("p-sonnenhain");
    const dir = dirOf(ROOT);
    removeDir(dir);
    await sync.rescanFolder(ROOT, null);
    await drain();
    expect(disk.has(dir)).toBe(false);
    const before = ids();
    applied.length = 0;
    ablegen("m-1");
    await drain();
    const neu = nodesIn(ROOT, before);
    expect(neu.length).toBeGreaterThanOrEqual(2);
    // kein Ordner und keine Datei unter dem alten Pfad, die Ablage entsteht nicht neu
    expect(applied.filter((a) => a.includes(dir))).toEqual([]);
    expect([...disk.keys()].filter((k) => under(k, dir))).toEqual([]);
    // zuerst in Microsoft 365 (über den Pfad im Ordner der Ablage, graph/exec-dateien.ts)
    for (const f of neu) expect(f, f.kind).toMatchObject({ cloudFirst: true, onlineAbgelegt: true });
    expect(log).toContainEqual(expect.stringMatching(new RegExp(`^warn \\[ablage\\] lokal nicht sicher \\(Ordner fehlt\\), online abgelegt – ${kurz(ROOT)}: \\d+ von \\d+ Einträgen`)));
    expect(zustand.ablageZustand(ROOT)).toMatchObject({ lokal: { vorhanden: false, sync: "sync", passt: true }, leseweg: { weg: "lokal", warum: "Ordner fehlt" }, schreibweg: { weg: "online", grund: "Ordner fehlt" } });
  });

  it("Ordner der Ablage in einer Verknüpfung, die auf eine andere Bibliothek zeigt: online statt lokal", async () => {
    const ROOT = projectRootId("p-waldterrassen");
    const dir = dirOf(ROOT);
    expect(dir).toBe(`${SHORTCUT}/Waldterrassen`);
    const before = ids();
    applied.length = 0;
    store.mutate("Neuer Ordner", (d) => {
      const folder = createFolder(d, ROOT, null, "Pläne");
      createFile(d, { rootId: ROOT, parentId: folder.id, name: "Notiz.txt", content: { type: "text", text: "Grenzstein" } });
    });
    await drain();
    expect(applied.filter((a) => a.includes(dir))).toEqual([]);
    expect(disk.has(`${dir}/Pläne`)).toBe(false);
    for (const f of nodesIn(ROOT, before)) expect(f).toMatchObject({ cloudFirst: true, onlineAbgelegt: true });
    expect(log).toContainEqual(expect.stringMatching(new RegExp(`^warn \\[ablage\\] lokal nicht sicher \\(Verknüpfung zeigt woanders hin\\), online abgelegt – ${kurz(ROOT)}: 2 von 2`)));
    expect(zustand.ablageZustand(ROOT)).toMatchObject({ lokal: { sync: "verknüpfung", passt: false, gewaehlt: true, grund: "Verknüpfung zeigt woanders hin" }, schreibweg: { weg: "online" } });
    // neu zuordnen in denselben falschen Ordner: abgelehnt mit Grund
    expect(await zustand.ordnerZuordnen(ROOT, `${SHORTCUT}/Waldterrassen`)).toEqual({ ok: false, grund: "Verknüpfung zeigt woanders hin" });
  });

  it("lokal richtig synchronisiert: neue Ordner der Automation online zuerst (#346), Datei in einen vorhandenen Ordner lokal, als angelegt gemerkt", async () => {
    const ROOT = projectRootId("p-lindenweg");
    const dir = dirOf(ROOT);
    const before = ids();
    const schon = new Set(geraet.angelegt(ROOT).map((x) => x.ziel));
    applied.length = 0;
    ablegen("m-22");
    await drain();
    const neu = nodesIn(ROOT, before);
    expect(neu.length).toBeGreaterThanOrEqual(2);
    // Ordner je Mail entsteht in Microsoft 365 (`fail`, 409 übernimmt), die Anhänge darin gehen mit hoch – zwei Kollegen,
    // die in denselben neuen Ordner ablegen, bekommen so einen Ordner (graph/vorlage-ordner.contract.test.ts)
    expect(applied.filter((a) => a.includes(`${dir}/Korrespondenz`))).toEqual([]);
    expect([...disk.keys()].filter((k) => under(k, `${dir}/Korrespondenz`))).toEqual([]);
    for (const f of neu) expect(f, f.kind).toMatchObject({ cloudFirst: true, onlineAbgelegt: true });
    expect(log).toContainEqual(expect.stringMatching(new RegExp(`^info \\[ablage\\] neuer Ordner online zuerst, online abgelegt – ${kurz(ROOT)}: \\d+ von \\d+ Einträgen`)));
    // Datei in einen Ordner, der auf der Platte steht: lokal zuerst
    mkdirp(`${dir}/Pläne`);
    await sync.rescanFolder(ROOT, null);
    await drain();
    const plaene = store.getState().files.find((f) => f.rootId === ROOT && f.name === "Pläne" && !f.parentId)!;
    store.mutate("Neue Datei", (d) => void createFile(d, { rootId: ROOT, parentId: plaene.id, name: "Notiz.txt", content: { type: "text", text: "Kanal" } }));
    await drain();
    expect(applied).toContain(`write ${dir}/Pläne/Notiz.txt`);
    expect(store.getState().files.find((f) => f.parentId === plaene.id && f.name === "Notiz.txt")?.cloudFirst).toBeUndefined();
    expect(log.some((l) => l.includes("lokal nicht sicher") && l.includes(kurz(ROOT)))).toBe(false);
    expect(zustand.ablageZustand(ROOT)).toMatchObject({ lokal: { vorhanden: true, sync: "sync", passt: true }, leseweg: { weg: "lokal" }, schreibweg: { weg: "lokal" } });
    // „Bergwork hat hier angelegt“: Kennungen, Ablage, Auslöser – keine Namen
    const hier = geraet.angelegt(ROOT).filter((x) => !schon.has(x.ziel));
    expect(hier).toHaveLength(1);
    expect(hier[0]).toMatchObject({ wo: "lokal", art: "datei", ausloeser: "änderung", tiefe: 2, ablage: ROOT });
  });

  it("lokal leer bzw. anderer Inhalt als online: Zeile „lokal ≠ online“ und ein Hinweis (Graph-Mock)", async () => {
    const ROOT = projectRootId("p-uferbogen");
    const h = await harness({ mock: createMockGraph({}) });
    await h.pull();
    const project = h.store.getState().projects.find((p) => p.id === "p-uferbogen")!;
    const folderId = project.graph!.extra!.folderId!;
    const drive = [...h.mock.tenant.drives.values()].find((d) => d.items.has(folderId))!;
    for (let i = 1; i <= 6; i += 1) putFile(drive, folderId, `Plan ${i}.pdf`, btoa("pdf"), "application/pdf");
    zustand.setOnlineKopf((id) => h.sync.ablageKopf!(id));
    // auf diesem Gerät kennt der Zustand den Ordner in Microsoft 365 (Projektordner)
    store.applyExternal((d) => void (d.projects.find((p) => p.id === "p-uferbogen")!.graph = { id: "", extra: { folderId, driveId: drive.id } }));
    const dir = dirOf(ROOT);
    removeDir(`${dir}/`);
    for (const k of [...disk.keys()]) if (k.startsWith(`${dir}/`)) disk.delete(k);
    // Verdacht: oberste Ebene lokal leer
    await sync.rescanFolder(ROOT, null);
    await drain();
    await zustand.verdachtFertig();
    const v = zustand.letzterVergleich(ROOT)!;
    expect(v).toMatchObject({ gross: true, anlass: "leer", lokal: { ordner: 0, dateien: 0, darunter: 0 } });
    expect(v.online.dateien).toBeGreaterThanOrEqual(6);
    const m = v.online.ordner + v.online.dateien + v.online.darunter;
    expect(log).toContainEqual(expect.stringMatching(new RegExp(`^warn \\[ablage\\] lokal ≠ online: 0/${m} – ${kurz(ROOT)} \\(leer;`)));
    const hint = getHinweise().find((x) => x.key === `ablage:vergleich:${ROOT}`)!;
    expect(hint.warum).toBe(`hier 0, online ${m} Einträge`);
    expect(hint.aktionen?.map((a) => a.label)).toEqual(["Online lesen", "Neu einlesen", undefined]);
    // dritter Ausweg: Ansicht „Ablagen“ auf genau dieser Ablage (#335)
    expect(hint.aktionen?.[2]).toEqual({ id: "ablagen", arg: ROOT });
    // Verdacht nur einmal je Ablage in 6 h
    expect(zustand.verdacht(ROOT, "leer")).toBe(false);
    // „Online lesen“: dieses Gerät liest und schreibt die Ablage über Microsoft 365, gemerkt je Gerät
    expect(zustand.onlineLesen(ROOT, true)).toEqual({ ok: true });
    expect(geraet.onlineGestellt(ROOT)).toBe(true);
    expect(sync.localRootMap().has(ROOT)).toBe(false);
    expect(zustand.ablageZustand(ROOT)).toMatchObject({ leseweg: { weg: "online", warum: "online gestellt" }, schreibweg: { weg: "online" } });
    expect(log).toContainEqual(`info [ablage] online lesen an – ${kurz(ROOT)} (dieses Gerät)`);
    // und zurück: lokal gleich wie online → Hinweis erledigt
    expect(zustand.onlineLesen(ROOT, false)).toEqual({ ok: true });
    await drain();
    expect(sync.localRootMap().get(ROOT)).toBe(dir);
    // OneDrive bringt den Inhalt: lokal dieselben obersten Ebenen wie online
    const items = [...h.mock.tenant.drives.get(drive.id)!.items.values()];
    for (const c of items.filter((x) => x.parentId === folderId && !x.name.startsWith("."))) {
      disk.set(`${dir}/${c.name}`, { kind: c.folder ? "folder" : "file", mtimeMs: clock });
      for (const g of items.filter((x) => x.parentId === c.id)) disk.set(`${dir}/${c.name}/${g.name}`, { kind: g.folder ? "folder" : "file", mtimeMs: clock });
    }
    const again = await zustand.vergleiche(ROOT);
    expect(again?.gross).toBe(false);
    expect(getHinweise().find((x) => x.key === `ablage:vergleich:${ROOT}`)).toBeUndefined();
    zustand.setOnlineKopf(null);
  }, 60_000);

  it("Link zum Synchronisieren: odopen mit Site-, Web- und Listen-ID, ohne Kennungen die Web-Adresse", async () => {
    const { syncLink } = await import("./ablage-sicher");
    const storage = { kind: "sharepoint" as const, site: "Projekte", library: "Dokumente", path: "Projekte/Feldweg", url: "https://firma.sharepoint.com/sites/Projekte/Freigegebene Dokumente" };
    const link = syncLink(storage, { webUrl: "https://firma.sharepoint.com/sites/Projekte/Freigegebene Dokumente/Projekte/Feldweg", ids: { siteId: "s-1", webId: "w-1", listId: "l-1", listItemUniqueId: "i-1", siteUrl: "https://firma.sharepoint.com/sites/Projekte" }, email: "m@firma.de" })!;
    const q = new URL(link.replace("odopen://", "https://")).searchParams;
    expect(link.startsWith("odopen://sync/?")).toBe(true);
    expect([q.get("siteId"), q.get("webId"), q.get("listId"), q.get("folderId"), q.get("folderName"), q.get("userEmail")]).toEqual(["{s-1}", "{w-1}", "{l-1}", "i-1", "Feldweg", "m@firma.de"]);
    expect(syncLink(storage, { webUrl: "https://firma.sharepoint.com/x" })).toBe("https://firma.sharepoint.com/x");
    expect(syncLink(storage)).toBe(storage.url);
  });

  it("Protokoll: nur Kurz-IDs, keine Namen oder Pfade", () => {
    const own = log.filter((l) => /lokal nicht sicher|lokal ≠ online|lokal ≈ online|online lesen|Ordner zuordnen/.test(l));
    expect(own.length).toBeGreaterThan(0);
    for (const l of own) expect(l).not.toMatch(/platte|Pläne|Notiz|Korrespondenz|Plan \d|Waldterrassen|Sonnenhain|Lindenweg|Uferbogen/);
  });
});
