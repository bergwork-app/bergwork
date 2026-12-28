/// <reference path="./tauri-globals.d.ts" />

import { clipboardImage } from '../../../../packages/host-tauri/src/clipboardImage';
import { readChunks } from '../../../../packages/image-editor/src/io/readChunks';
import type { FileByteSink, FileTargetHost, SaveTarget } from '../../../../packages/image-editor/src/platform/browserHost';
import { downloadModelBytes, matchesModel } from '../../../../packages/image-editor/src/platform/modelDownload';
import type { CodecHost, ColorHost, ComputeHost, FileSaveKind, FileSystemHost, FontHost, HostCapabilityMap, HostFileReference, ModelHost, ModelRequest, ScreenColorHost } from '../../../../packages/image-editor/src/platform/hosts';
import { bindCapabilityRegistry } from '../../../../packages/image-editor/src/platform/hosts';
import { requireScratchKey, type ScratchHost } from '../../../../packages/image-editor/src/platform/scratchHost';
import { webKitGtkMemoryBudgets } from '../../../../packages/image-editor/src/platform/runtimeMemory';
import type { EditorController } from '../../../../packages/image-editor/src/ui/controller';
import { fileDialogText, type FileDialogText } from '../../../../packages/image-editor/src/platform/fileDialogText';
import { cameraExtensions, imageFilters } from './imageFilters';
import { invokeRawDecoder, rawBackendFor } from './rawCodec';

interface DialogFilter { readonly name: FileDialogText; readonly extensions: string[] }
type DialogText = (value: FileDialogText) => string;
const named = (filter: DialogFilter, text: DialogText) => ({ name: text(filter.name), extensions: filter.extensions });
interface NativeTarget extends SaveTarget { readonly path: string }
const PROJECT_FILTER: DialogFilter = { name: 'berg:work Image project or PSD', extensions: ['fwimg', 'zip', 'psd', 'psb'] };
interface NativeFolder { readonly name: string; readonly path: string }

async function nativeFileExists(path: string): Promise<boolean> {
  try { await window.__TAURI__.core.invoke<number>('file_size', { path }); return true; } catch { return false; }
}

/** Joins a folder chosen in the native dialog and a file name with the folder's own separator. */
function inFolder(folder: string, name: string): string {
  const separator = folder.includes('\\') && !folder.includes('/') ? '\\' : '/';
  return folder.endsWith(separator) ? `${folder}${name}` : `${folder}${separator}${name}`;
}
const SAVE_FILTERS: Record<'png' | 'jpeg' | 'webp' | 'avif' | 'tiff' | 'zip' | 'recipe', DialogFilter> = {
  png: { name: 'PNG image', extensions: ['png'] }, jpeg: { name: 'JPEG image', extensions: ['jpg', 'jpeg'] },
  webp: { name: 'WebP image', extensions: ['webp'] }, avif: { name: 'AVIF image', extensions: ['avif'] },
  tiff: { name: 'TIFF image', extensions: ['tif', 'tiff'] }, zip: { name: 'Exported images (ZIP)', extensions: ['zip'] },
  recipe: { name: 'berg:work recipe', extensions: ['fwrecipe'] },
};
const baseName = (path: string) => path.split(/[\\/]/).at(-1) || path;
const mimeTypes: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  tif: 'image/tiff', tiff: 'image/tiff', heic: 'image/heic', heif: 'image/heif', avif: 'image/avif',
  svg: 'image/svg+xml', pdf: 'application/pdf', dng: 'image/x-adobe-dng',
  psd: 'image/vnd.adobe.photoshop', psb: 'image/vnd.adobe.photoshop',
  fwimg: 'application/zip', zip: 'application/zip', comp: 'application/zip',
};

function fileType(path: string): string {
  const extension = baseName(path).split('.').at(-1)!.toLowerCase();
  return mimeTypes[extension] ?? (cameraExtensions.includes(extension) ? 'image/x-camera-raw' : '');
}

async function asFiles(paths: readonly string[]): Promise<File[]> {
  // A Blob-shaped range reader keeps native input lazy and bounded. The previous fs.readFile →
  // Uint8Array copy → File path held two complete encoded files in WebKit/JSC and eagerly read every
  // file in a multi-import before the sequential import queue could start.
  return Promise.all(paths.map(async (path) => nativeProjectBlob(path) as unknown as File));
}
function nativeProjectBlobRange(path: string, start: number, end: number, type: string, saveId?: number): Blob {
  const size = Math.max(0, end - start);
  const stream = () => {
    let offset = 0;
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (offset >= size) { controller.close(); return; }
        const range = { offset: start + offset, length: Math.min(1024 * 1024, size - offset) };
        const { invoke } = window.__TAURI__.core;
        const bytes = new Uint8Array(saveId === undefined
          ? await invoke<ArrayBuffer>('read_file_chunk', { path, ...range })
          : await invoke<ArrayBuffer>('read_staged_chunk', { id: saveId, ...range }));
        if (!bytes.byteLength) { controller.error(new Error('Project file ended unexpectedly')); return; }
        offset += bytes.byteLength; controller.enqueue(bytes);
      },
    });
  };
  return {
    name: baseName(path), size, type, stream,
    slice(relativeStart = 0, relativeEnd = size, contentType = '') {
      const normalize = (value: number) => value < 0 ? Math.max(size + value, 0) : Math.min(value, size);
      const from = normalize(relativeStart), to = Math.max(from, normalize(relativeEnd));
      return nativeProjectBlobRange(path, start + from, start + to, contentType, saveId);
    },
    async arrayBuffer() {
      const output = new Uint8Array(size);
      let offset = 0;
      for await (const value of readChunks({ stream })) {
        output.set(value, offset); offset += value.byteLength;
      }
      return output.buffer;
    },
  } as unknown as Blob;
}

export async function nativeProjectBlob(path: string, type = fileType(path)): Promise<Blob> {
  const size = await window.__TAURI__.core.invoke<number>('file_size', { path });
  return nativeProjectBlobRange(path, 0, size, type);
}

const NATIVE_TRANSFER_CHUNK = 256 * 1024;

/** A save id owns one temporary sibling until close. No later chunk can reopen a failed transaction. */
async function openNativeSink(path: string, overwrite = true, signal?: AbortSignal): Promise<FileByteSink> {
  const { invoke } = window.__TAURI__.core;
  signal?.throwIfAborted();
  const id = await invoke<number>('begin_save', { path, overwrite });
  return nativeSink(id, path, NATIVE_TRANSFER_CHUNK, signal);
}

function nativeSink(id: number, path: string, chunkSize: number, signal?: AbortSignal): FileByteSink {
  const { invoke } = window.__TAURI__.core;
  let active = true;
  function check() {
    if (!active) throw new Error('This save is no longer active.');
    signal?.throwIfAborted();
  }
  async function abort() {
    if (!active) return;
    active = false;
    await invoke('abort_save', { id });
  }
  return {
    async readPending() {
      check();
      const size = await invoke<number>('staged_size', { id });
      return nativeProjectBlobRange(path, 0, size, fileType(path), id);
    },
    async write(chunk) {
      check();
      // WebKitGTK copies each binary IPC body into both JSC and GLib storage.
      for (let offset = 0; offset < chunk.byteLength; offset += chunkSize) {
        check();
        const part = chunk.subarray(offset, offset + chunkSize);
        const body = new Uint8Array(4 + part.byteLength);
        new DataView(body.buffer).setUint32(0, id, true);
        body.set(part, 4);
        await invoke('save_file_chunk', body);
      }
    },
    async close() {
      check();
      // A network flush or a Windows sharing retry can take time. Forward cancellation
      // until the backend reaches the atomic rename, which is the final commit point.
      const cancel = () => { void abort().catch(() => {}); };
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        await invoke('finish_save', { id });
        active = false;
      } catch (error) {
        signal?.throwIfAborted();
        throw error;
      } finally { signal?.removeEventListener('abort', cancel); }
    },
    abort,
  };
}

async function write(path: string, blob: Blob, signal?: AbortSignal, overwrite = true): Promise<void> {
  const sink = await openNativeSink(path, overwrite, signal);
  try {
    for await (const value of readChunks(blob)) await sink.write(value);
    await sink.close();
  } catch (error) {
    await sink.abort().catch(() => {});
    throw error;
  }
}

class TauriScratchHost implements ScratchHost {
  readonly kind = 'tauri' as const;

  async read(key: string): Promise<Uint8Array | null> {
    requireScratchKey(key);
    const response = new Uint8Array(await window.__TAURI__.core.invoke<ArrayBuffer>('scratch_read', { key }));
    return response[0] === 0 ? null : response.slice(1);
  }

  async write(key: string, bytes: Uint8Array, options: { append?: boolean } = {}): Promise<void> {
    requireScratchKey(key);
    const encoded = new TextEncoder().encode(key);
    const body = new Uint8Array(3 + encoded.byteLength + bytes.byteLength);
    body[0] = options.append ? 1 : 0;
    new DataView(body.buffer).setUint16(1, encoded.byteLength, true);
    body.set(encoded, 3);
    body.set(bytes, 3 + encoded.byteLength);
    await window.__TAURI__.core.invoke('scratch_write', body);
  }

  async remove(key: string): Promise<void> {
    requireScratchKey(key);
    await window.__TAURI__.core.invoke('scratch_remove', { key });
  }
  async list(prefix = ''): Promise<readonly string[]> {
    return window.__TAURI__.core.invoke<string[]>('scratch_list', { prefix });
  }
  async publish(): Promise<void> { await window.__TAURI__.core.invoke('scratch_publish'); }
  async flush(): Promise<void> { await window.__TAURI__.core.invoke('scratch_flush'); }
  async close(): Promise<void> { await this.flush(); }
}

export interface TauriHostOptions {
  /** Language of the titles and file types in the system's file dialogs. */
  readonly locale?: 'de' | 'en';
  readonly acceptanceArchivePath?: string;
  readonly tileBudgetBytes?: number;
  readonly gpuTextureBudgetBytes?: number;
  readonly gpuTextureChunkSize?: number;
  readonly controllerReady?: (controller: EditorController) => void;
  readonly reportError?: (error: { readonly code: string; readonly message: string }) => void;
}

/** The folder used last, for the next dialog. */
let lastFolder: string | undefined;
const folderOf = (path: string) => path.slice(0, -baseName(path).length);
function used(path: string | undefined) { if (path) lastFolder = folderOf(path); }

/** Linux only (null elsewhere): see `start_folder` in src-tauri/src/lib.rs. A dialog opens even without an answer. */
async function startFolder(beside: string | undefined, writing: boolean): Promise<string | null> {
  const wanted = [beside, lastFolder].filter((folder) => folder !== undefined);
  const folder = await window.__TAURI__.core.invoke<string | null>('start_folder', { wanted, writing }).catch(() => null);
  return typeof folder === 'string' ? folder : null;
}

async function openDialog(text: DialogText, options: { multiple: boolean; filters: { name: string; extensions: string[] }[] }): Promise<string[]> {
  const folder = await startFolder(undefined, false);
  const selected = await window.__TAURI__.dialog.open({ title: text('Open'), ...options, directory: false, ...(folder ? { defaultPath: folder } : {}) });
  const paths = typeof selected === 'string' ? [selected] : selected ?? [];
  used(paths.at(-1));
  return paths;
}

/** `source`: the file the document came from or was saved to. The dialog starts next to it. */
async function saveDialog(text: DialogText, name: string, kind: FileSaveKind, source?: NativeTarget): Promise<NativeTarget | null> {
  const beside = source?.path ? folderOf(source.path) : undefined;
  const folder = await startFolder(beside, true);
  const defaultPath = folder ? inFolder(folder, name) : beside && kind === 'project' ? beside + name : name;
  const path = await window.__TAURI__.dialog.save({ title: text('Save As'), defaultPath, filters: [named(kind === 'project' ? PROJECT_FILTER : SAVE_FILTERS[kind], text)] });
  used(path ?? undefined);
  return path ? { name: baseName(path), path } as NativeTarget : null;
}

/** Open takes a photo as well as a project; the picture becomes a new document. */
async function openFilters(filter: ReturnType<typeof imageFilters>, text: DialogText) {
  const { extensions } = await filter('images');
  return [{ name: text('Projects and images'), extensions: [...new Set([...PROJECT_FILTER.extensions, ...extensions])] }, named(PROJECT_FILTER, text)];
}

function nativeFiles(filter: ReturnType<typeof imageFilters>, text: DialogText, acceptanceProjectPath?: string): FileSystemHost {
  const files: FileSystemHost = {
    version: 1,
    async chooseFiles(kind) {
      if (acceptanceProjectPath && kind === 'project') return [{ name: baseName(acceptanceProjectPath), id: acceptanceProjectPath }];
      const paths = await openDialog(text, { multiple: kind === 'images' || kind === 'batch',
        filters: kind === 'project' ? await openFilters(filter, text)
          : kind === 'brushes' ? [{ name: text('Photoshop brushes'), extensions: ['abr', 'ABR'] }] : [await filter(kind)] });
      return paths.map((id) => ({ id, name: baseName(id) }));
    },
    async chooseSaveTarget(suggestedName, kind, source) {
      if (acceptanceProjectPath && kind === 'project') {
        return { name: baseName(acceptanceProjectPath), path: acceptanceProjectPath } as NativeTarget;
      }
      return saveDialog(text, suggestedName, kind, source as NativeTarget | undefined);
    },
    async writeFile(target, blob, signal) { await write((target as NativeTarget).path, blob, signal); },
    // Batch export into a real folder: files are written by path (save_file_chunk), never over an existing file.
    async chooseFolder() {
      const folder = await startFolder(undefined, true);
      const selected = await window.__TAURI__.dialog.open({ title: text('Choose Folder'), multiple: false, directory: true, ...(folder ? { defaultPath: folder } : {}), filters: [] });
      if (typeof selected !== 'string') return null;
      lastFolder = selected;
      return { name: baseName(selected), path: selected } as NativeFolder;
    },
    async writeFileInFolder(folder, name, blob) {
      const directory = (folder as NativeFolder).path;
      const dot = name.lastIndexOf('.');
      const stem = dot > 0 ? name.slice(0, dot) : name, extension = dot > 0 ? name.slice(dot) : '';
      let candidate = name;
      for (let n = 2; await nativeFileExists(inFolder(directory, candidate)); n++) candidate = `${stem} ${n}${extension}`;
      await write(inFolder(directory, candidate), blob, undefined, false);
      return candidate;
    },
    recentFiles: () => window.__TAURI__.core.invoke<HostFileReference[]>('recent_files'),
    recordRecentFile: (file) => window.__TAURI__.core.invoke<void>('record_recent_file', { file }),
    async readFile(file) { return nativeProjectBlob(file.id); },
    readSaveTarget(target) { return nativeProjectBlob((target as NativeTarget).path); },
    fileState: (target) => window.__TAURI__.core.invoke('project_file_state', { path: (target as NativeTarget).path }),
    claimFile: (key, activate) => window.__TAURI__.core.invoke('claim_project', { key, activate: activate ?? null }),
    releaseFile: (key) => window.__TAURI__.core.invoke('release_project', { key }),
    saveTargetFor(file) { return { name: file.name, path: file.id } as NativeTarget; },
    onOpenFiles(listener) {
      let active = true;
      const unlisten: (() => void)[] = [];
      const remember = (off: () => void) => { if (active) unlisten.push(off); else off(); };
      const listening = window.__TAURI__.event.listen<HostFileReference[]>('fernwork-open-files', (event) => {
        if (!active) return;
        used(event.payload.at(-1)?.id);
        listener(event.payload);
      }).then(remember);
      // The desktop webview handles native drops before the DOM can expose File objects.
      void window.__TAURI__.event.listen<{ paths: string[] }>('tauri://drag-drop', ({ payload }) => {
        if (!active) return;
        used(payload.paths.at(-1));
        listener(payload.paths.map((id) => ({ id, name: baseName(id) })));
      }).then(remember);
      // Taking the queue switches later launches to events, so the listener must already be live.
      void listening.then(async () => {
        if (!active) return;
        const files = await window.__TAURI__.core.invoke<HostFileReference[]>('startup_files');
        if (!active || !files.length) return;
        used(files.at(-1)?.id);
        listener(files);
      });
      return () => { active = false; for (const off of unlisten) off(); };
    },
  };
  return files;
}

const fonts: FontHost = {
  version: 1,
  listSystemFonts: () => window.__TAURI__.core.invoke('list_system_fonts'),
  loadSystemFont: async (id) => new Uint8Array(await window.__TAURI__.core.invoke<ArrayBuffer>('load_system_font', { id })),
};
const compute: ComputeHost = {
  version: 1,
  async run(job, input) {
    const result = await window.__TAURI__.core.invoke<{ bytes: number[] } | null>('run_compute_job', input, {
      headers: { 'x-compute-job': job },
    });
    return result ? { bytes: Uint8Array.from(result.bytes), metadata: { native: true } } : null;
  },
};
// WebView2 can keep several copies of a binary IPC message in different processes.
const MODEL_CHUNK = 1024 * 1024;
const modelKey = ({ id, sha256, byteLength }: ModelRequest) => ({ id, sha256, byteLength });

async function readCachedModel(request: ModelRequest, signal?: AbortSignal): Promise<Uint8Array | null> {
  const key = modelKey(request);
  let bytes: Uint8Array | undefined;
  for (let offset = 0; offset < key.byteLength; offset += MODEL_CHUNK) {
    const length = Math.min(MODEL_CHUNK, key.byteLength - offset);
    const part = await window.__TAURI__.core.invoke<ArrayBuffer>('read_cached_model', { ...key, offset, length });
    signal?.throwIfAborted();
    if (part.byteLength !== length) return null;
    bytes ??= new Uint8Array(key.byteLength);
    bytes.set(new Uint8Array(part), offset);
  }
  return bytes && matchesModel(bytes, request) ? bytes : null;
}

function modelHost(): ModelHost {
  // Retain a copy only when the disk cache failed. The worker takes ownership of the original.
  const temporary = new Map<string, Blob>();
  return {
    availableMemoryBytes: () => window.__TAURI__.core.invoke<number | null>('available_memory_bytes'),
    version: 1,
    async resolveModel(request, progress, signal) {
      signal?.throwIfAborted();
      const session = temporary.get(request.sha256);
      const cached = session && session.size === request.byteLength
        ? new Uint8Array(await session.arrayBuffer()) : await readCachedModel(request, signal).catch(() => null);
      signal?.throwIfAborted();
      if (cached) return { bytes: cached, cacheHit: true };
      const bytes = await downloadModelBytes(request, progress, signal);
      if (!bytes) return null;
      let sink: FileByteSink | undefined;
      try {
        const id = await window.__TAURI__.core.invoke<number>('begin_model_save', modelKey(request));
        sink = nativeSink(id, request.id, MODEL_CHUNK, signal);
        await sink.write(bytes);
        await sink.close();
      } catch {
        await sink?.abort().catch(() => {});
        signal?.throwIfAborted();
        temporary.set(request.sha256, new Blob([bytes as BlobPart]));
      }
      signal?.throwIfAborted();
      return { bytes, cacheHit: false };
    },
  };
}

const color: ColorHost = {
  version: 1,
  async displayProfile() {
    const profile = await window.__TAURI__.core.invoke<{ name: string; bytes: number[] | null; assumed: boolean }>('display_icc_profile');
    return { ...profile, bytes: profile.bytes ? Uint8Array.from(profile.bytes) : null };
  },
  async outputProfiles() {
    const profiles = await window.__TAURI__.core.invoke<{ name: string; bytes: number[] }[]>('list_output_profiles');
    return profiles.map((profile) => ({ name: profile.name, bytes: Uint8Array.from(profile.bytes) }));
  },
};

/** Screen eyedropper in Rust (X11 XGetImage, Windows GetPixel); WebView2 usually has the EyeDropper API first. */
const screenColor: ScreenColorHost = {
  version: 1,
  async pickScreenColor() {
    const rgb = await window.__TAURI__.core.invoke<[number, number, number] | null>('pick_screen_color');
    return rgb ? { red: rgb[0], green: rgb[1], blue: rgb[2] } : null;
  },
};

const isWindows = rawBackendFor(navigator.userAgent) === 'wic';
const rawPreferenceKey = 'fernwork.useSystemLibRaw';
const codecs: CodecHost = {
  version: 1,
  desktop: true,
  rawBackend: isWindows ? 'wic' : 'system-libraw',
  systemRawEnabled: () => isWindows || globalThis.localStorage?.getItem(rawPreferenceKey) === 'on',
  setSystemRawEnabled(enabled) { if (!isWindows) globalThis.localStorage?.setItem(rawPreferenceKey, enabled ? 'on' : 'off'); },
  decodeRaw(bytes, options) {
    const enabled = this.systemRawEnabled?.() ?? false;
    if (!isWindows && !enabled) return Promise.resolve(null);
    return invokeRawDecoder(window.__TAURI__.core.invoke, bytes, options, enabled, isWindows ? 'srgb' : 'linear-prophoto');
  },
};

/** Tauri implementation of the same optional capability registry as the browser host. */
export function createTauriHost(options: TauriHostOptions = {}): FileTargetHost {
  const acceptance = options.acceptanceArchivePath;
  const text = fileDialogText(options.locale);
  const filter = imageFilters(codecs, text);
  const files = nativeFiles(filter, text, acceptance);
  const constrained = webKitGtkMemoryBudgets(navigator.userAgent);
  const capabilities: HostCapabilityMap = {
    files, fonts, codecs, compute, models: modelHost(), color, screenColor,
    clipboard: { version: 1, changeCount: () => window.__TAURI__.core.invoke<number | null>('clipboard_change_count'),
      readImage: /Linux|Windows/u.test(navigator.userAgent) ? () => clipboardImage(window.__TAURI__.core.invoke) : undefined },
  };
  const host: FileTargetHost = {
    defaultProfile: 'pro', capabilities,
    scratchHost: new TauriScratchHost(),
    editorProfile: 'pro',
    ...({ tileBudgetBytes: options.tileBudgetBytes ?? constrained?.tileBudgetBytes,
      gpuTextureBudgetBytes: options.gpuTextureBudgetBytes ?? constrained?.gpuTextureBudgetBytes,
      gpuTextureChunkSize: options.gpuTextureChunkSize ?? constrained?.gpuTextureChunkSize,
      saveWithoutCompositorBarrier: !!constrained }),
    ...(options.controllerReady ? { controllerReady: options.controllerReady } : {}),
    async chooseImages() {
      return asFiles(await openDialog(text, { multiple: true, filters: [await filter('images')] }));
    },
    async chooseContent() {
      return asFiles(await openDialog(text, { multiple: false, filters: [await filter('content')] }));
    },
    async chooseProject() {
      if (acceptance) return nativeProjectBlob(acceptance);
      const [selected] = await openDialog(text, { multiple: false, filters: await openFilters(filter, text) });
      return selected ? nativeProjectBlob(selected) : null;
    },
    // Choosing and writing are separate (B1): the editor asks for the path first and encodes afterwards.
    async chooseSaveTarget(suggestedName, kind) {
      if (acceptance && kind === 'project') return { name: baseName(acceptance), path: acceptance } as NativeTarget;
      return saveDialog(text, suggestedName, kind);
    },
    async saveFileTo(target, blob) { await write((target as NativeTarget).path, blob); },
    openFileSink(target, signal) { return openNativeSink((target as NativeTarget).path, true, signal); },
    async saveFile(blob, suggestedName) {
      const target = await host.chooseSaveTarget?.(suggestedName, 'project');
      if (target) await host.saveFileTo?.(target, blob);
    },
    reportError(error) {
      if (options.reportError) options.reportError(error);
      else console.warn(`[berg:work Image] ${error.code}: ${error.message}`);
    },
  };
  return bindCapabilityRegistry(host);
}
