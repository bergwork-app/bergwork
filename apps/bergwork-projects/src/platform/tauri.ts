// Tauri-Plattform: Befehle der Rust-Schicht (src-tauri/src/lib.rs) über @tauri-apps/api.

import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { RolePlace } from "../domain/mounts";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { desktopDir, documentDir, downloadDir, pictureDir } from "@tauri-apps/api/path";
import type { BootState, CoordFound, DeviceEntry, DeviceInfo, DiskOp, Drive, FileIndexApi, FilesApi, FileTypeInfo, FulltextFound, FulltextHit, FulltextStatus, IndexHits, IndexItem, IndexPage, IndexRootStatus, NetRequest, NetResponse, OpenWithApp, OpResult, OrdnerStand, PageText, Platform, PointCloudInfo, PortableDevice, QuickAccessStatus, ScanEntry, Stamp, StateJournal, SyncRoot, WindowApi } from "./types";
import { installDurable } from "./durable";
import { appLog, flushLog } from "./applog";

const enc = new TextEncoder();
// kodierung-ok: gespeicherter Zustand der App (eigenes JSON, UTF-8), keine Nutzerdatei
const dec = new TextDecoder();

/** Android: Tauri spricht dort nur über postMessage (JSON) – Rohbytes kämen als Zahlenfeld an. Text deshalb als
 * `{ text }` schicken (src-tauri/src/lib.rs `body_bytes`); Antworten mit Rohdaten kommen als Zahlenfeld zurück. */
let jsonIpc = false;
const body = (s: string) => (jsonIpc ? ({ text: s } as unknown as Uint8Array) : enc.encode(s));
/** Rohdaten-Antwort (ArrayBuffer, Ansicht oder – Android – Zahlenfeld) als Bytes */
const asBytes = (data: unknown): Uint8Array | null =>
  data instanceof ArrayBuffer ? new Uint8Array(data) : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength) : Array.isArray(data) ? Uint8Array.from(data as number[]) : null;

/**
 * Gespeicherter Zustand. Komprimiert übertragen und im Fenster entpackt, wo `DecompressionStream` da ist: 55 MB über
 * IPC brauchen unter WebKitGTK über eine Sekunde, 8 MB gzip + Entpacken ~0,3 s (docs/PERFORMANCE.md, „Desktop“).
 * Ergebnis als Bytes (ganze Zeilen): dekodiert wird nur die Kernzeile, große Bereiche erst beim Parsen
 * (platform/sections.ts) – nicht 55 MB Text beim Start.
 */
async function loadState(): Promise<BootState | null> {
  if (typeof DecompressionStream !== "function") return text(await invoke("state_load"));
  const bytes = asBytes(await invoke<ArrayBuffer | Uint8Array | number[]>("state_load", { gzip: true }));
  if (!bytes?.byteLength) return null;
  // kein gzip (z. B. älteres Programm ohne den Schalter): Rohdaten
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return [bytes];
  const plain = new Uint8Array(await new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  return plain.byteLength ? [plain] : null;
}

/** Rohdaten-Antwort (ArrayBuffer) als Text; leer = null */
const text = (data: unknown): string | null => {
  if (typeof data === "string") return data || null;
  const bytes = asBytes(data);
  return bytes?.byteLength ? dec.decode(bytes) : null;
};


// wie platform/persist.ts `yieldToMain` (dort begründet): ein dauerhafter Kanal, nie einer je Aufruf
/** Node (Tests, Skripte): ein Port mit Empfänger hält den Prozess wach – nur solange jemand wartet */
type NodePort = MessagePort & { ref?: () => void; unref?: () => void };

let channel: MessageChannel | null = null;
const waiting: (() => void)[] = [];

function yieldToMain(): Promise<void> {
  return new Promise<void>((resolve) => {
    if (!channel) {
      const ch = new MessageChannel();
      // Reihenfolge bleibt: je Nachricht genau der älteste Wartende
      ch.port1.onmessage = () => {
        const next = waiting.shift();
        if (!waiting.length) (ch.port1 as NodePort).unref?.();
        next?.();
      };
      channel = ch;
    }
    if (!waiting.length) (channel.port1 as NodePort).ref?.();
    waiting.push(resolve);
    channel.port2.postMessage(0);
  });
}

/** Teile in Scheiben nach UTF-8 kodieren und zusammensetzen (kein langer Block im Hauptthread) */
async function encodeParts(parts: string[]): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let started = performance.now();
  for (const part of parts) {
    const c = enc.encode(part);
    chunks.push(c);
    total += c.byteLength;
    if (performance.now() - started > 8) {
      await yieldToMain();
      started = performance.now();
    }
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** Größte Übergabe in einem Aufruf: WebView2 hängt oder stürzt bei großen Nachrichten ab (#444) */
const STUECK = 1024 * 1024;

/** Befehl mit Rohdaten; große erst in Stücken in eine Zwischendatei, dann der Befehl (src-tauri/src/uebergabe.rs) */
async function senden<T>(cmd: string, data: Uint8Array, headers: Record<string, string> = {}): Promise<T> {
  // Android (Text als `{ text }`) schickt wie bisher am Stück
  if (jsonIpc || data.byteLength <= STUECK) return invoke<T>(cmd, data, { headers });
  return inStuecken(cmd, data.byteLength, STUECK, headers, (at, end) => data.subarray(at, end));
}

// Android postMessage: begrenzte Zahlenfelder (body_bytes), nie das ganze Blob in den JS-Heap holen.
const androidDownloads: NonNullable<Platform["downloads"]> = {
  save(name, blob, canceled) {
    const headers = { "x-bergwork-name": encodeURIComponent(name) };
    if (canceled?.()) return Promise.reject(new DOMException("", "AbortError"));
    if (!blob.size) return invoke<string>("downloads_save", [], { headers });
    return inStuecken("downloads_save", blob.size, 64 * 1024, headers, async (at, end) =>
      Array.from(new Uint8Array(await blob.slice(at, end).arrayBuffer())), canceled);
  },
  open: (path, share) => invoke("downloads_open", { path, reveal: !!share }),
};

async function inStuecken<T>(
  cmd: string, size: number, step: number, headers: Record<string, string>,
  part: (at: number, end: number) => Uint8Array | Promise<number[]>, canceled?: () => boolean,
): Promise<T> {
  const id = crypto.randomUUID();
  try {
    for (let at = 0; at < size; at += step) {
      if (canceled?.()) throw new DOMException("", "AbortError");
      const data = await part(at, at + step);
      await invoke("transfer_part", data, { headers: { "x-bergwork-transfer": id, "x-bergwork-offset": String(at) } });
    }
    if (canceled?.()) throw new DOMException("", "AbortError");
    return await invoke<T>(cmd, jsonIpc ? [] : new Uint8Array(0), { headers: { ...headers, "x-bergwork-transfer": id, "x-bergwork-size": String(size) } });
  } catch (error) {
    // still: Reste räumt sonst der nächste Start weg
    void invoke("transfer_drop", { id }).catch(() => undefined);
    throw error;
  }
}

/** Datei lesen; große in Stücken, bei einer Änderung unterwegs von vorn */
async function lesen(path: string, download: boolean | null, dwg = false): Promise<Uint8Array> {
  for (let versuch = 1; ; versuch += 1) {
    const id = dwg ? crypto.randomUUID() : undefined;
    let aufraeumen = !!id;
    try {
      const out = await invoke<ArrayBuffer | number[] | Stamp>(id ? "preview_dwg" : "files_read", id ? { path, id, max: STUECK } : { path, download, max: STUECK });
      if (out instanceof ArrayBuffer || Array.isArray(out)) {
        aufraeumen = false;
        return bytesOf(out);
      }
      const all = new Uint8Array(out.size);
      for (let offset = 0; offset < out.size; offset += STUECK) {
        const part = { offset, length: Math.min(STUECK, out.size - offset), stamp: out };
        const bytes = await invoke<ArrayBuffer | number[]>(id ? "transfer_read_part" : "files_read_part", id ? { id, ...part } : { path, download, ...part });
        all.set(bytesOf(bytes), offset);
      }
      return all;
    } catch (error) {
      if (versuch >= 3 || String(error) !== "changed") throw error;
    } finally {
      // still: verbleibende Zwischendateien entfernt der nächste Start
      if (aufraeumen) await invoke("transfer_drop", { id }).catch(() => undefined);
    }
  }
}

/** Inkrementelles Speichern: Schnappschuss = state.json (mit Nummer des letzten Eintrags), Journal daneben */
const journal: StateJournal = {
  loadSnapshot: async () => null,
  load: async () => (text(await invoke("state_journal")) ?? "").split("\n").filter((l) => l.trim()),
  append: async (lines) => {
    await senden("state_append", body(lines.join("\n")));
  },
  // statefile.rs: `append` kehrt nach `sync_data` zurück, `save` nach `replace_file` (`sync_all`, dann umbenennen)
  durable: true,
  snapshot: async (parts, seq) => {
    await senden("state_save", jsonIpc ? body(parts.join("")) : await encodeParts(parts), { "x-bergwork-seq": String(seq) });
  },
};

const index: FileIndexApi = {
  list: (rootId, rel, opts = {}) => invoke<IndexPage | null>("files_index_list", { rootId, rel, sort: opts.sort ?? null, desc: opts.desc ?? null, mixed: opts.mixed ?? null, groups: opts.groups ?? null, offset: opts.offset ?? null, limit: opts.limit ?? null }),
  search: (query, scope, limit) => invoke<IndexHits>("files_index_search", { query, scope: scope ?? null, limit: limit ?? null }),
  stat: (rootId, rel) => invoke<IndexItem | null>("files_index_stat", { rootId, rel }),
  stats: (rootId, rels) => invoke<(IndexItem | null)[]>("files_index_stats", { rootId, rels }),
  status: () => invoke<IndexRootStatus[]>("files_index_status"),
  fulltext: (query, roots, limit) => invoke<FulltextFound>("files_fulltext_search", { query, roots: roots ?? null, limit: limit ?? null }),
  fulltextText: (rootId, rel) => invoke<PageText[]>("files_fulltext_text", { rootId, rel }),
  coordSearch: (query, roots, limit) => invoke<CoordFound>("files_coord_search", { query, system: null, roots: roots ?? null, limit: limit ?? null }),
  setFulltext: (enabled) => invoke<FulltextStatus>("files_fulltext_set", { enabled }),
  fulltextStatus: () => invoke<FulltextStatus>("files_fulltext_status"),
  onFulltext: (listener) => listen("files-fulltext", () => listener()),
  onChange: (listener) => listen<string>("files-index", (e) => listener(e.payload)),
};

const files: FilesApi = {
  setRoots: (roots, stateOnly) => invoke<RolePlace[]>("files_set_roots", { roots, stateOnly: stateOnly ?? [] }),
  scan: (root, rel, maxDepth) => invoke<ScanEntry[] | null>("files_scan", { root, rel: rel ?? null, maxDepth: maxDepth ?? null }),
  apply: (ops: DiskOp[]) => invoke<OpResult[]>("files_apply", { ops }),
  write: (path, data, opts) => senden<Stamp>("files_write", data, { "x-bergwork-path": encodeURIComponent(path), ...(opts?.createNew ? { "x-bergwork-new": "1" } : {}), ...(opts?.modifiedMs !== undefined ? { "x-bergwork-mtime": String(Math.round(opts.modifiedMs)) } : {}) }),
  read: (path, opts) => lesen(path, opts?.download ?? null),
  trashIndex: () => invoke("files_trash_index"),
  syncRoots: () => invoke<SyncRoot[]>("files_sync_roots"),
  folderStates: (paths) => invoke<OrdnerStand[]>("files_folder_states", { paths }),
  syncDirStates: (paths) => invoke<number[]>("files_sync_dir_states", { paths }),
  mkdirp: (path, base) => invoke("files_mkdirp", { path, base: base ?? null }),
  open: (path) => invoke("open_path", { path }),
  reveal: (path) => invoke("reveal_path", { path }),
  pickFolder: (title, defaultPath) => invoke<string | null>("pick_folder", { title: title ?? null, defaultPath: defaultPath ?? null }),
  // still: null = nicht erkannt; die Aufrufer melden es
  knownFolder: (kind) => ({ downloads: downloadDir, desktop: desktopDir, documents: documentDir, pictures: pictureDir })[kind]().catch(() => null),
  onChange: (listener) => listen<{ rootId: string; rel: string | null }[]>("files-changed", (e) => listener(e.payload)),
  onAdded: (listener) => listen<{ rootId: string; rels: string[] }>("files-added", (e) => listener(e.payload)),
  takeAdded: () => invoke<{ rootId: string; rels: string[] }[]>("files_added_take"),
  index,
  typeInfo: (exts) => invoke<FileTypeInfo[]>("files_type_info", { exts }),
  hasApp: (name) => invoke<boolean | null>("files_has_app", { name }),
  openWithList: (path) => invoke<OpenWithApp[]>("files_open_with_list", { path }),
  openWith: (path, id) => invoke("files_open_with", { path, id }),
  openWithDialog: (path) => invoke<boolean>("files_open_with_dialog", { path }),
  print: (path) => invoke("files_print", { path }),
  systemProperties: (path) => invoke("files_system_properties", { path }),
  setOffline: (path, keep) => invoke<number>("files_set_offline", { path, keep }),
  presence: (path) => invoke<{ size: number; onDisk: number; remote: boolean }>("files_presence", { path }),
  copyProgress: () => invoke<number>("files_copy_progress"),
  copyCancel: () => invoke<void>("files_copy_cancel"),
  dropPaths: (id) => invoke<string[] | null>("files_drop_paths", { id }),
  dropList: (sources) => invoke("files_drop_list", { sources }),
  importPaths: (sources, dest, resolution) => invoke("files_import", { sources, dest, resolution }),
  dragOut: (paths) => invoke<"copy" | "none">("files_drag_out", { paths }),
  copyToClipboard: (paths) => invoke<void>("files_copy_to_clipboard", { paths }),
  clipboardSequence: () => invoke<number>("clipboard_sequence"),
  saveDownload: (name, data) => senden<string>("downloads_save", data, { "x-bergwork-name": encodeURIComponent(name) }),
  openDownload: (path, reveal) => invoke("downloads_open", { path, reveal: reveal ?? null }),
  readRange: (path, offset, length) => invoke<ArrayBuffer | number[]>("files_read_range", { path, offset, length }).then(bytesOf),
  preview: {
    dwgToDxf: (path) => lesen(path, null, true),
    pointCloud: (path, size, hydrate) => invoke<PointCloudInfo>("preview_points", { path, size: size ?? null, hydrate: hydrate ?? null }),
    shellImage: (path, size) => invoke<ArrayBuffer | number[]>("preview_shell_image", { path, size: size ?? null }).then((b) => {
      const out = bytesOf(b);
      return out.length ? out : null;
    }),
    tempFile: (name, data) => senden<string>("preview_temp_file", data, { "x-bergwork-name": encodeURIComponent(name) }),
    hydrate: (path, offset, length) => invoke<number>("preview_hydrate", { path, offset, length }),
    cache: {
      status: (key, name) => invoke<{ path: string | null; part: number }>("preview_cache_status", { key, name }),
      fetch: async (key, name, url, size, progress, signal) => {
        const id = (fetchSeq += 1);
        const updates = new Channel<{ done: number; total: number }>();
        updates.onmessage = (p) => progress(p.done, p.total);
        // still: Abbrechen nach dem Ende ist bedeutungslos
        const stop = () => void invoke("preview_cache_cancel", { id }).catch(() => undefined);
        signal.addEventListener("abort", stop, { once: true });
        try {
          return await invoke<{ path: string | null; expired: number | null; canceled: boolean }>("preview_cache_fetch", { id, key, name, url, size, onProgress: updates });
        } finally {
          signal.removeEventListener("abort", stop);
        }
      },
      discard: (key, name) => invoke<void>("preview_cache_discard", { key, name }),
    },
  },
};

/** Kennung je Download der Vorschau (Abbrechen, #366b) */
let fetchSeq = 0;

function bytesOf(out: ArrayBuffer | number[]): Uint8Array {
  return out instanceof ArrayBuffer ? new Uint8Array(out) : Uint8Array.from(out);
}

/** „Öffnen mit“, Programm-Symbole, Drucken, Windows-Eigenschaften gibt es nur unter Windows (src-tauri/src/openwith.rs) */
const WINDOWS_ONLY = ["typeInfo", "hasApp", "openWithList", "openWith", "openWithDialog", "print", "systemProperties", "setOffline"] as const;

function windowApi(): WindowApi {
  // erst beim Aufruf: das Fenster-Objekt gibt es nur in der laufenden App
  const w = () => getCurrentWindow();
  return {
    minimize: () => w().minimize(),
    toggleMaximize: () => w().toggleMaximize(),
    close: () => w().close(),
    startDragging: () => w().startDragging(),
    isMaximized: () => w().isMaximized(),
    onResized: (listener) => w().onResized(() => listener()),
    onCloseRequested: (handler) => w().onCloseRequested(async (event) => {
      if ((await handler()) === true) {
        event.preventDefault();
        await w().hide();
      }
    }),
  };
}

/** Handy: Benachrichtigungen über das Plugin (src-tauri/src/mobile.rs) */
const nativeNotifications: NonNullable<Platform["notifications"]> = {
  permission: (request) => invoke<"granted" | "denied" | "default">("notify_permission", { request }),
  show: (n) => invoke<void>("notify_show", n),
  schedule: (items) => invoke<number>("reminders_schedule", { items }),
  take: () => invoke<number | null>("notify_take"),
};

/** Android: localStorage in Dateien der App spiegeln (platform/durable.ts); weicht der Webview-Speicher von den
 * Dateien ab, gelten die Dateien – dann einmal neu laden, weil Einstellungen schon gelesen sind */
async function durableStorage() {
  const RELOADED = "bergwork-projects:durable-reloaded";
  const api = { all: () => invoke<Record<string, string>>("durable_all"), put: (key: string, value: string | null) => invoke<void>("durable_put", { key, value }) };
  let warned = false;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  const onError = (e: unknown) => void (!warned && ((warned = true), console.warn("Speicher nicht gespiegelt", e)));
  const changed = await installDurable(localStorage, Storage.prototype, api, onError).catch((e: unknown) => (onError(e), []));
  if (!changed.length) return void sessionStorage.removeItem(RELOADED);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "speicher", `Webview-Speicher wich von den Dateien ab, hergestellt: ${changed.slice(0, 12).join(", ")}${changed.length > 12 ? ` (+${changed.length - 12})` : ""}`);
  if (!sessionStorage.getItem(RELOADED)) {
    sessionStorage.setItem(RELOADED, "1");
    flushLog();
    location.reload();
    await new Promise(() => undefined);
  }
}

/** Android: Systemleisten (Statusleiste, Navigationsleiste) folgen dem Design der Seite – helle Symbole auf dunklem
 * Grund bzw. dunkle auf hellem. Liegt hier statt in shell/theme.ts (Startpfad); die Klasse am <html> genügt. */
function followSystemBars() {
  const root = document.documentElement;
  let last = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const send = () => {
    const light = root.classList.contains("hc-theme-light");
    const m = /(\d+)\D+(\d+)\D+(\d+)/.exec(getComputedStyle(document.body).backgroundColor);
    const color = m ? `#${m.slice(1, 4).map((x) => Number(x).toString(16).padStart(2, "0")).join("")}` : light ? "#ffffff" : "#0e0e0d";
    const key = `${light}${color}`;
    if (key === last) return;
    last = key;
    // still: Systemleiste/Sprache des Fensters: nur Darstellung
    void invoke("system_bars", { light, color }).catch(() => undefined);
  };
  // nach dem Umschalten kurz warten, bis die Farben stehen
  new MutationObserver(() => (clearTimeout(timer), (timer = setTimeout(send, 250)))).observe(root, { attributes: true, attributeFilter: ["class"] });
  send();
}

/** Tauri-Plattform; mit `target` wird ein vorhandenes Objekt befüllt (platform/index.ts lädt diesen Teil nach) */
export function tauriPlatform(target: Partial<Platform> = {}): Platform {
  jsonIpc = false;
  const p: Platform = Object.assign(target, {
    kind: "tauri" as const,
    // Bis `init()` die Gerätedaten kennt: Desktop annehmen
    caps: { localFiles: true, windowControls: true, reveal: true, mobile: false },
    info: { deviceId: "", hostName: "", userName: "", platform: "linux", version: "", sep: "/", mobile: false },
    async init() {
      p.info = await invoke<DeviceInfo>("app_info");
      // App-Fassung für den Versionsschutz geteilter Dateien (domain/doc-format.ts)
      (globalThis as { __bergworkAppVersion?: string }).__bergworkAppVersion = p.info.version;
      jsonIpc = p.info.platform === "android";
      const mobile = p.info.mobile;
      p.caps = { localFiles: !mobile, windowControls: !mobile && p.info.platform !== "darwin", reveal: !mobile, mobile };
      if (p.info.platform !== "win32") for (const k of WINDOWS_ONLY) delete files[k];
      if (mobile) delete p.files;
      if (jsonIpc) p.downloads = androidDownloads;
      if (mobile) delete p.drives;
      if (mobile) p.notifications = nativeNotifications;
      // Windows-Toasts (#250) setzt App.tsx nach dem ersten Bild ein (platform/toasts.ts, nicht im Startpfad)
      // Mac: Knöpfe vom System (`caps.windowControls` aus), Ziehen und Speichern beim Schließen wie am übrigen Desktop
      if (mobile) delete p.window;
      if (mobile) delete p.background;
      if (p.info.platform !== "win32") delete p.quickAccess;
      if (p.info.platform === "android" && typeof MutationObserver !== "undefined") followSystemBars();
      if (p.info.platform === "android" && typeof Storage !== "undefined" && globalThis.localStorage) await durableStorage();
    },
    loadState: loadState,
    saveState: (json: string) => senden<void>("state_save", body(json)),
    journal,
    openUrl: (url: string) => invoke<void>("open_url", { url }),
    // Links auf berg:work-Objekte vom Betriebssystem (src-tauri/src/links.rs; nur Desktop, mobil schlägt `take` fehl)
    links: { take: () => invoke<string[]>("links_take"), on: (listener: () => void) => listen("object-link", () => listener()) },
    // still: Systemleiste/Sprache des Fensters: nur Darstellung
    setLocale: (lang: "de" | "en") => void invoke("set_locale", { lang }).catch(() => undefined),
    files,
    drives: {
      list: () => invoke<Drive[]>("drives_list"),
      onChange: (listener: (drives: Drive[]) => void) => listen<Drive[]>("drives-changed", (e) => listener(e.payload)),
      eject: (path: string) => invoke<void>("drives_eject", { path }),
      uncPath: (path: string) => invoke<string | null>("drives_unc_path", { path }),
      ordnerDa: (pfade: string[]) => invoke<boolean[]>("drives_ordner_da", { pfade }),
    },
    devices: {
      list: () => invoke<PortableDevice[]>("devices_list"),
      onChange: (listener: (devices: PortableDevice[]) => void) => listen<PortableDevice[]>("devices-changed", (e) => listener(e.payload)),
      children: (device: string, path: string[]) => invoke<DeviceEntry[]>("devices_children", { device, path }),
      copyOut: (device: string, items: string[][], dest: string) => invoke<string[]>("devices_copy_out", { device, items, dest }),
      copyIn: (paths: string[], device: string, folder: string[]) => invoke<string[]>("devices_copy_in", { paths, device, folder }),
      open: (device: string, path: string[], stamp?: { modified?: number; size?: number }) => invoke<void>("devices_open", { device, path, modified: stamp?.modified, size: stamp?.size }),
      preview: (device: string, path: string[], stamp: { modified?: number; size?: number }) => invoke<string>("devices_preview", { device, path, modified: stamp.modified, size: stamp.size }),
    },
    window: windowApi(),
    net: { fetch: (request: NetRequest) => invoke<NetResponse>("net_fetch", { request }) },
    background: { set: (keep: boolean, autostart: boolean) => invoke<void>("app_background_set", { keep, autostart }), keep: () => invoke<boolean>("app_background_keep") },
    quickAccess: { sync: (enabled: boolean | undefined, paths: string[]) => invoke<QuickAccessStatus>("quick_access_sync", { enabled: enabled ?? null, paths }) },
  } satisfies Platform);
  return p;
}
