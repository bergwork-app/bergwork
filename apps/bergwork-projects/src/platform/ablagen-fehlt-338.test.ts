// #338 (Windows-Abnahme 0.1.78, Schritt AB): Ein lokaler Projektordner war zugewiesen, aber leer – die Ansicht „Ablagen“
// zeigte richtig „Lokal ≠ online · lokal 0 · online 49“. Dann wurde der Ordner auf der Platte umbenannt. Die Ansicht
// blieb bei „Lokal ≠ online · lokal 0“, ohne Hinweis `ordner:…`; das Ablegen einer Mail meldete gleichzeitig richtig
// „lokal nicht sicher (Ordner fehlt), online abgelegt“. Einlesen und Schreibschutz sahen verschiedene Stände: Rust las
// aus dem Index (der Wächter hängt am umbenannten Ordner, der Index kennt den alten noch), das Schreiben prüfte die
// Platte. Das Nach-Einlesen nach dem Schreiben kam wieder aus dem Index und löschte das „fehlt“ des Schutzes.
//
// Die Platte hier rechnet wie Rust bis 0.1.78: Einlesen aus dem Index (alter Stand, solange der Ordner fehlt), Schreiben
// prüft die Platte (`bergwork:root-missing`). Rust selbst: index::tests::renamed_role_folder_is_missing_not_scanned_from_index.
// Namen erfunden.
import "fake-indexeddb/auto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { DiskOp, FilesApi, OpResult, Platform, ScanEntry, SyncRoot } from "./types";

const disk = new Map<string, { kind: "file" | "folder"; mtimeMs: number }>();
const applied: string[] = [];
let clock = 1_700_000_000_000;
const parent = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
const under = (p: string, dir: string) => p === dir || p.startsWith(`${dir}/`);
function mkdirp(p: string) {
  for (let cur = p; cur !== "/" && !disk.has(cur); cur = parent(cur)) disk.set(cur, { kind: "folder", mtimeMs: (clock += 1000) });
}
const MOUNT = "/platte/Firma - Dokumente";
const LOKAL = "/platte/lokal/Sonnenhain";
let libUrl = "";

/** angemeldete Ablagen (wie Rust `Roots`) */
let rootPaths: string[] = [];
/** Index wie Rust bis 0.1.78: je Ablage der letzte Stand von der Platte; fehlt der Ordner, liefert er den alten Stand */
const index = new Map<string, ScanEntry[]>();
const rootOf = (p: string) => rootPaths.filter((r) => under(p, r)).sort((a, b) => b.length - a.length)[0];
/** wie Rust `Roots::check_present`: Ordner der engsten Ablage auf der Platte? */
const present = (p: string) => {
  const r = rootOf(p);
  return !r || disk.get(r)?.kind === "folder";
};
const ROOT_MISSING = "bergwork:root-missing";

function live(root: string): ScanEntry[] {
  const out: ScanEntry[] = [];
  for (const [k, v] of disk) if (k !== root && under(k, root)) out.push({ rel: k.slice(root.length + 1), kind: v.kind, size: 0, mtimeMs: v.mtimeMs, birthtimeMs: v.mtimeMs });
  return out;
}

const files: FilesApi = {
  async setRoots(roots) {
    rootPaths = roots.map((r) => r.path);
  },
  async scan(root, rel, maxDepth) {
    let all: ScanEntry[] | undefined;
    if (disk.get(root)?.kind === "folder") index.set(root, (all = live(root)));
    else all = index.get(root);
    if (!all) return null;
    const start = rel ?? "";
    return all.filter((e) => (start ? e.rel.startsWith(`${start}/`) : true) && (maxDepth === undefined || e.rel.slice(start ? start.length + 1 : 0).split("/").length <= maxDepth));
  },
  async apply(ops: DiskOp[]) {
    return ops.map((op): OpResult => {
      const ziel = op.op === "mkdir" ? op.path : op.op === "copy" || op.op === "move" || op.op === "restore" ? op.to : null;
      if (ziel && !present(ziel)) return { ok: false, error: ROOT_MISSING };
      if (op.op === "mkdir") {
        applied.push(`mkdir ${op.path}`);
        mkdirp(op.path);
      } else if (ziel) applied.push(`${op.op} ${ziel}`);
      else if (op.op === "trash") return { ok: false, error: "im Test nicht erwartet" };
      return { ok: true };
    });
  },
  async write(path) {
    if (!present(path)) throw new Error(ROOT_MISSING);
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
    return [{ kind: "sharepoint", label: "Firma - Dokumente", path: MOUNT, url: libUrl }];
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
  info: { deviceId: "pc-338", hostName: "PC-BUERO", userName: "m", platform: "linux", version: "0", sep: "/", mobile: false },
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
const { projectRootId } = await import("../domain/files");
const { archiveIncoming } = await import("../domain/mail");
const { getHinweise } = await import("./hinweise");
const { onAppLog, kurz } = await import("./applog");
const quelle = await import("../features/ablagen/quelle");
const modell = await import("../features/ablagen/modell");
const log: string[] = [];
onAppLog((level, text) => void log.push(`${level} ${text}`));

async function drain() {
  for (let i = 0; i < 8; i += 1) await sync.settled();
  await zustand.verdachtFertig();
  for (let i = 0; i < 4; i += 1) await sync.settled();
}

const ROOT = projectRootId("p-sonnenhain");
const RULE = { enabled: true, path: "Korrespondenz/{Datum}", skipInlineImages: false };
const ablegen = (mailId: string) =>
  store.mutate("Mailanhänge ablegen", (d) => {
    const mail = d.mails.find((m) => m.id === mailId)!;
    delete mail.archivedFolderId;
    archiveIncoming(d, mail, RULE);
  });
/** Projektordner in der Ansicht „Ablagen“ (#335): Lage, empfohlene Aktion, Vergleich */
function inDerAnsicht() {
  const a = quelle.ablagen(store.getState(), getHinweise(), Date.now(), true).projekte.find((x) => x.id === ROOT)!;
  const x = modell.aktionen(a, { lokal: true });
  return { lage: x.lage, empfohlen: x.empfohlen, lokal: a.lokal?.zustand, vergleich: a.vergleich ?? null };
}

describe("Ablagen: Ansicht und Schreibschutz sehen denselben Stand (#338)", () => {
  beforeAll(async () => {
    const s = seed();
    libUrl = s.setup!.projectsStorage.url;
    for (const r of s.fileRoots) if (r.kind === "project" && r.storage?.url === libUrl) mkdirp([MOUNT, ...r.storage.path.split("/").filter(Boolean)].join("/"));
    mkdirp([MOUNT, ...s.setup!.projectsStorage.path.split("/").filter(Boolean)].join("/"));
    // lokaler Ordner selbst zugewiesen (wie „Lokalen Ordner wählen“), leer
    mkdirp(LOKAL);
    s.fileRoots.find((r) => r.id === ROOT)!.localPaths = { "pc-338": LOKAL };
    // leer wie in der Abnahme: keine Einträge dieser Ablage im Zustand, die das Einlesen dorthin schriebe
    s.files = s.files.filter((f) => f.rootId !== ROOT);
    store.startReal(s);
    geraet.resetAblageGeraet();
    // online 49 Einträge (oberste Ebenen)
    zustand.setOnlineKopf(async () => ({ ordner: 9, dateien: 4, darunter: 36 }));
    await sync.startFileSync();
    await drain();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await drain();
  });

  it("leerer zugewiesener Ordner, umbenannt, dann Ablegen: die Ansicht zeigt „Ordner fehlt“ mit „Ordner zuordnen …“, der Hinweis ist da", async () => {
    expect(sync.localRootMap().get(ROOT)).toBe(LOKAL);
    await sync.rescanFolder(ROOT, null);
    await zustand.vergleiche(ROOT, "Test");
    await drain();
    // vorher: lokal leer gegen online 49
    expect(inDerAnsicht()).toMatchObject({ lage: "lokalUngleich", vergleich: { lokal: 0, online: 49, gross: true } });

    // auf der Platte umbenennen, dann einlesen (Abnahme: `scanLevel`) – der Index kennt den alten Ordner noch
    for (const k of [...disk.keys()]) if (under(k, LOKAL)) {
      disk.set(k.replace(LOKAL, `${LOKAL} (alt)`), disk.get(k)!);
      disk.delete(k);
    }
    await sync.rescanFolder(ROOT, null);
    await drain();

    let gemeldet = 0;
    const off = quelle.geraetAbo.subscribe(() => (gemeldet += 1));
    const stand = quelle.geraetAbo.stand();
    applied.length = 0;
    ablegen("m-1");
    await drain();
    off();

    expect(log).toContainEqual(expect.stringMatching(new RegExp(`^warn \\[ablage\\] lokal nicht sicher \\(Ordner fehlt\\), online abgelegt – ${kurz(ROOT)}`)));
    expect([...disk.keys()].filter((k) => under(k, LOKAL)), "nichts am alten Ort").toEqual([]);
    // eine Quelle: Schreibschutz, Zustand von #334 und Ansicht sagen „fehlt“
    expect(sync.ordnerFehlt(ROOT), log.filter((l) => l.includes("ablage")).slice(-15).join("\n")).toBe(true);
    expect(zustand.ablageZustand(ROOT)).toMatchObject({ lokal: { vorhanden: false }, schreibweg: { weg: "online", grund: "Ordner fehlt" } });
    const ansicht = inDerAnsicht();
    expect(ansicht, "„Ordner fehlt“ vor „lokal ≠ online“").toMatchObject({ lage: "ordnerFehlt", empfohlen: "zuordnen", lokal: "missing" });
    expect(ansicht.vergleich?.lokal ?? null, "kein „lokal 0“ mehr").toBeNull();
    // die Ansicht erfährt es sofort (Abo), nicht erst beim nächsten Takt
    expect(gemeldet).toBeGreaterThan(0);
    expect(quelle.geraetAbo.stand()).not.toBe(stand);
    // Hinweis „Ordner der Ablage fehlt“ mit „In Ablagen zeigen“ auf genau diese Ablage; „weicht ab“ ist erledigt
    const hinweis = getHinweise().find((h) => h.key === `ordner:${ROOT}`);
    expect(hinweis?.aktionen?.[0]).toMatchObject({ id: "ablagen", arg: ROOT });
    expect(getHinweise().find((h) => h.key === `ablage:vergleich:${ROOT}`)).toBeUndefined();
    expect(log).toContainEqual(expect.stringMatching(new RegExp(`\\[ablage\\] Ablage-Ordner fehlt: ${kurz(ROOT)} – beim Schreiben bemerkt`)));
  });

  it("Ordner wieder da: das nächste Einlesen findet ihn, Hinweis und „fehlt“ sind weg", async () => {
    for (const k of [...disk.keys()]) if (under(k, `${LOKAL} (alt)`)) {
      disk.set(k.replace(`${LOKAL} (alt)`, LOKAL), disk.get(k)!);
      disk.delete(k);
    }
    await sync.rescanFolder(ROOT, null);
    await drain();
    expect(sync.ordnerFehlt(ROOT)).toBe(false);
    expect(getHinweise().find((h) => h.key === `ordner:${ROOT}`)).toBeUndefined();
    expect(inDerAnsicht().lage).not.toBe("ordnerFehlt");
  });
});
