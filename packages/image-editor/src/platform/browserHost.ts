/**
 * Browser HostAdapter: file pickers through <input type=file>, downloads through an object URL.
 * Desktop shells (Tauri/Electron) supply their own adapter with native dialogs.
 */

import { fileDialogText, type FileDialogText } from './fileDialogText';
import type { ImageDecoderHost } from './imageDecoder';
import { sha256Hex } from '../io/sha256';
import type {
  CapabilityHost, CodecHost, ComputeHost, FileSaveKind, FileSaveTarget, FileSystemHost, FontHost,
  HostCapabilityMap, ModelHost, ModelRequest, SystemFont,
} from './hosts/types';
import { bindCapabilityRegistry } from './hosts/types';
import { BrowserScratchHost, OpfsScratchHost } from './opfsScratchHost';
import { downloadModelBytes, matchesModel } from './modelDownload';
import type { ScratchHostCapability } from './scratchHost';
import { productText } from '../product';

export type { HostDecodedImage, ImageDecoderHost } from './imageDecoder';

/** A place a file was saved to, which Save can overwrite later without asking again. */
export type SaveTarget = FileSaveTarget;
export interface FileByteSink {
  /** Seal the stream and inspect the actual staged bytes. close() publishes, abort() discards. */
  readPending?(): Promise<Blob>;
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

export type SaveKind = FileSaveKind;

/**
 * Optional host capabilities beyond the shared contract: choosing where to save (null when the user cancels) and
 * writing to that place, now or again later (ProjectController.save / ProjectStore atomic replacement).
 * Choosing comes first and on its own: a browser only shows its save dialog while it still counts the user's click
 * or key press, so the (possibly slow) encoding must happen afterwards.
 */
export interface FileTargetHost extends CapabilityHost, ImageDecoderHost, Partial<ScratchHostCapability> {
  chooseContent?(): Promise<File[]>;
  chooseSaveTarget?(suggestedName: string, kind: SaveKind): Promise<SaveTarget | null>;
  saveFileTo?(target: SaveTarget, blob: Blob): Promise<void>;
  readSaveTarget?: FileSystemHost['readSaveTarget'];
  openFileSink?(target: SaveTarget, signal?: AbortSignal): Promise<FileByteSink | null>;
}

const PICKER_TYPES = {
  project: { description: 'berg:work Image project or PSD', accept: {
    'application/zip': ['.fwimg', '.zip'], 'image/vnd.adobe.photoshop': ['.psd', '.psb'],
  } },
  png: { description: 'PNG image', accept: { 'image/png': ['.png'] } },
  jpeg: { description: 'JPEG image', accept: { 'image/jpeg': ['.jpg', '.jpeg'] } },
  webp: { description: 'WebP image', accept: { 'image/webp': ['.webp'] } },
  avif: { description: 'AVIF image', accept: { 'image/avif': ['.avif'] } },
  tiff: { description: 'TIFF image', accept: { 'image/tiff': ['.tif', '.tiff'] } },
  zip: { description: 'Exported images (ZIP)', accept: { 'application/zip': ['.zip'] } },
  recipe: { description: 'berg:work recipe', accept: { 'application/json': ['.fwrecipe'] } },
} as const;

/** A picker type with this product's name in its description. */
function pickerType(kind: keyof typeof PICKER_TYPES, text: (value: FileDialogText) => string) {
  const type = PICKER_TYPES[kind];
  return { ...type, description: productText(text(type.description)) };
}

interface HandleTarget extends SaveTarget { readonly handle: FileSystemFileHandle }
interface DirectoryTarget { readonly name: string; readonly handle: FileSystemDirectoryHandle }
type ShowDirectoryPicker = (options: { id?: string; mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;

/** Open takes a photo as well as a project; the picture becomes a new document. */
const OPEN_TYPE = { description: 'Projects and images', accept: {
  'application/zip': ['.fwimg', '.zip'], 'image/vnd.adobe.photoshop': ['.psd', '.psb'],
  'image/*': ['.png', '.jpg', '.jpeg', '.webp', '.avif', '.gif', '.tif', '.tiff', '.heic', '.heif'],
} } as const;

/** File types File › Batch… accepts: images, PSDs and the editor's own projects. */
const BATCH_TYPE = { description: 'Images and projects', accept: {
  'image/*': ['.png', '.jpg', '.jpeg', '.webp', '.avif', '.gif', '.tif', '.tiff', '.heic', '.heif'],
  'image/vnd.adobe.photoshop': ['.psd', '.psb'], 'application/zip': ['.fwimg'],
} } as const;

/** Writes a file into a directory handle under `name`, or `name 2`, `name 3`… when that exists (never overwrites). */
async function writeIntoDirectory(directory: FileSystemDirectoryHandle, name: string, blob: Blob): Promise<string> {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name, extension = dot > 0 ? name.slice(dot) : '';
  const exists = async (candidate: string) => {
    try { await directory.getFileHandle(candidate); return true; } catch (error) {
      if ((error as DOMException).name === 'NotFoundError') return false;
      throw error;
    }
  };
  let candidate = name;
  for (let n = 2; await exists(candidate); n++) candidate = `${stem} ${n}${extension}`;
  await writeHandle(await directory.getFileHandle(candidate, { create: true }), blob);
  return candidate;
}

interface LocalFontData { readonly family: string; readonly fullName: string; readonly postscriptName: string; blob(): Promise<Blob> }
type QueryLocalFonts = () => Promise<readonly LocalFontData[]>;

/** Writes through a writable stream: the browser swaps the file in only when the stream closes, so a failed save leaves the old file. */
async function writeHandle(handle: FileSystemFileHandle, blob: Blob, signal?: AbortSignal): Promise<void> {
  const writable = await (handle as FileSystemFileHandle & { createWritable(): Promise<FileSystemWritableFileStream> }).createWritable();
  try { await writable.write(blob); signal?.throwIfAborted(); await writable.close(); } catch (error) { await writable.abort().catch(() => {}); throw error; }
}

function pick(accept: string, multiple: boolean): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = 'none';
    let settled = false;
    const finish = (files: File[]) => { if (settled) return; settled = true; input.remove(); resolve(files); };
    input.addEventListener('change', () => finish([...(input.files ?? [])]));
    input.addEventListener('cancel', () => finish([]));
    document.body.append(input);
    input.click();
  });
}

function browserFonts(): FontHost {
  const query = (globalThis as { queryLocalFonts?: QueryLocalFonts }).queryLocalFonts?.bind(globalThis);
  const cache = new Map<string, LocalFontData>();
  return {
    version: 1,
    async listSystemFonts(): Promise<readonly SystemFont[]> {
      if (!query) return [];
      const fonts = await query().catch(() => []);
      cache.clear();
      return fonts.map((font, index) => {
        const id = `${font.postscriptName}\u0000${index}`;
        cache.set(id, font);
        return { id, family: font.family, fullName: font.fullName,
          style: font.fullName.slice(font.family.length).trim() || 'Regular', postscriptName: font.postscriptName };
      });
    },
    async loadSystemFont(id: string): Promise<Uint8Array> {
      let font = cache.get(id);
      if (!font) { await this.listSystemFonts(); font = cache.get(id); }
      if (!font) throw new Error('The selected system font is no longer available.');
      return new Uint8Array(await (await font.blob()).arrayBuffer());
    },
  };
}

function browserCompute(): ComputeHost {
  return {
    version: 1,
    async run(job, input) {
      if (job !== 'checksum-sha256') return null;
      return { bytes: new TextEncoder().encode(sha256Hex(input)), metadata: { algorithm: 'sha256' } };
    },
  };
}

const MODEL_CACHE = 'fernwork-models-v1';
const modelKey = (request: Pick<ModelRequest, 'id' | 'sha256'>) =>
  new Request(`https://fernwork-model-cache.invalid/${encodeURIComponent(request.id)}/${request.sha256}`);

/** Whether a download is kept, without reading or checking it: only to tell people if a download is due. */
export async function hasBrowserModel(request: Pick<ModelRequest, 'id' | 'sha256'>): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  return caches.open(MODEL_CACHE).then(async cache => (await cache.match(modelKey(request))) !== undefined).catch(() => false);
}

/** This and hasBrowserModel also serve fernwork.net's Image Tools, which share the downloaded models with Image Pro. */
export function browserModels(): ModelHost {
  return {
    version: 1,
    async resolveModel(request, progress, signal) {
      signal?.throwIfAborted();
      const key = modelKey(request);
      const storage = typeof caches === 'undefined' ? null : await caches.open(MODEL_CACHE).catch(() => null);
      const saved = await storage?.match(key);
      if (saved) {
        const bytes = new Uint8Array(await saved.arrayBuffer());
        signal?.throwIfAborted();
        if (matchesModel(bytes, request)) return { bytes, cacheHit: true };
        await storage?.delete(key).catch(() => false);
      }
      const bytes = await downloadModelBytes(request, progress, signal);
      if (!bytes) return null;
      await storage?.put(key, new Response(bytes.slice())).catch(() => undefined);
      signal?.throwIfAborted();
      return { bytes, cacheHit: false };
    },
  };
}

/** `locale` names the file types in the browser's file dialogs; the browser writes the rest in its own language. */
export function createBrowserHost({ locale }: { readonly locale?: 'de' | 'en' } = {}): FileTargetHost {
  const text = fileDialogText(locale);
  // Bound to window: called detached, the browser throws "Illegal invocation".
  const pickerFunction = (globalThis as { showSaveFilePicker?: (options: unknown) => Promise<FileSystemFileHandle> }).showSaveFilePicker;
  const picker = pickerFunction?.bind(globalThis);
  const openFunction = (globalThis as { showOpenFilePicker?: (options: unknown) => Promise<FileSystemFileHandle[]> }).showOpenFilePicker?.bind(globalThis);
  const directoryFunction = (globalThis as { showDirectoryPicker?: ShowDirectoryPicker }).showDirectoryPicker?.bind(globalThis);
  const listeners = new Set<(files: readonly { name: string; id: string }[]) => void>();
  const recent: { name: string; id: string }[] = [];
  const openHandles = new Map<string, FileSystemFileHandle>();
  let nextHandle = 1;
  const saveTargets = picker ? {
    async chooseSaveTarget(suggestedName: string, kind: SaveKind): Promise<SaveTarget | null> {
      let handle: FileSystemFileHandle;
      try { handle = await picker({ suggestedName, types: [pickerType(kind, text)] }); } catch (error) {
        if ((error as DOMException).name === 'AbortError') return null;
        throw error;
      }
      return { name: handle.name, handle } as HandleTarget;
    },
    async saveFileTo(target: SaveTarget, blob: Blob, signal?: AbortSignal): Promise<void> { await writeHandle((target as HandleTarget).handle, blob, signal); },
  } : null;
  const files: FileSystemHost | undefined = saveTargets && openFunction ? {
    version: 1,
    async chooseFiles(kind) {
      let handles: FileSystemFileHandle[];
      try {
        handles = await openFunction({ multiple: kind === 'images' || kind === 'batch', types: kind === 'batch' ? [{ ...BATCH_TYPE, description: text(BATCH_TYPE.description) }]
          : kind === 'project' ? [{ ...OPEN_TYPE, description: text(OPEN_TYPE.description) }, pickerType('project', text)]
          : kind === 'brushes' ? [{ description: text('Photoshop brushes'), accept: { 'application/octet-stream': ['.abr'] } }]
          : kind === 'content' ? [{ description: text('Placeable content'), accept: {
            'image/*': ['.png', '.jpg', '.jpeg', '.webp', '.avif', '.gif', '.tif', '.tiff', '.heic', '.heif', '.svg'],
            'application/pdf': ['.pdf'], 'application/zip': ['.fwimg'],
          } }] : [{ description: text('Images'), accept: { 'image/*': ['.png', '.jpg', '.jpeg', '.webp', '.avif', '.gif', '.tif', '.tiff', '.heic', '.heif'],
            'image/vnd.adobe.photoshop': ['.psd', '.psb'] } }] });
      } catch (error) { if ((error as DOMException).name === 'AbortError') return []; throw error; }
      return handles.map((handle) => { const id = `browser-handle-${nextHandle++}`; openHandles.set(id, handle); return { id, name: handle.name }; });
    },
    chooseSaveTarget: saveTargets.chooseSaveTarget,
    writeFile: saveTargets.saveFileTo,
    async recentFiles() { return recent.slice(); },
    async recordRecentFile(file) { const index = recent.findIndex((item) => item.id === file.id); if (index >= 0) recent.splice(index, 1); recent.unshift(file); recent.splice(20); },
    onOpenFiles(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async readFile(file) { const handle = openHandles.get(file.id); if (!handle) throw new Error('The browser file handle has expired.'); return handle.getFile(); },
    async fileState(target) {
      const handle = (target as HandleTarget).handle;
      let key: string | undefined;
      for (const [id, other] of openHandles) {
        if (handle === other || await handle.isSameEntry?.(other)) { key = id; break; }
      }
      if (!key) { key = `browser-handle-${nextHandle++}`; openHandles.set(key, handle); }
      try {
        const file = await handle.getFile?.();
        return { key, stamp: file ? `${file.lastModified}:${file.size}` : null };
      } catch (error) {
        if ((error as DOMException).name === 'NotFoundError') return { key, stamp: null };
        throw error;
      }
    },
    saveTargetFor(file) { const handle = openHandles.get(file.id); return handle ? { name: file.name, handle } as HandleTarget : null; },
    ...(directoryFunction ? {
      async chooseFolder() {
        try {
          const handle = await directoryFunction({ id: 'fernwork-batch', mode: 'readwrite' });
          return { name: handle.name, handle } as DirectoryTarget;
        } catch (error) { if ((error as DOMException).name === 'AbortError') return null; throw error; }
      },
      writeFileInFolder: (folder, name, blob) => writeIntoDirectory((folder as DirectoryTarget).handle, name, blob),
    } satisfies Pick<FileSystemHost, 'chooseFolder' | 'writeFileInFolder'> : {}),
  } : undefined;
  const codecs: CodecHost = { version: 1 };
  const capabilities: HostCapabilityMap = {
    files,
    fonts: browserFonts(),
    codecs,
    compute: browserCompute(),
    models: browserModels(),
    color: { version: 1, async displayProfile() { return { name: 'sRGB', bytes: null, assumed: true }; } },
  };
  // Choosing a save destination needs only the save picker (B1); the full FileSystemHost also needs the open picker.
  const targets = saveTargets ?? {};
  const host: FileTargetHost = {
    defaultProfile: 'lite',
    capabilities,
    ...targets,
    async readSaveTarget(target) {
      return (target as HandleTarget).handle?.getFile?.() ?? null;
    },
    ...(picker ? {
      async openFileSink(target: SaveTarget): Promise<FileByteSink | null> {
        if (!('handle' in target) || !(target as HandleTarget).handle.getFile) return null;
        const writable = await (target as HandleTarget).handle.createWritable();
        return {
          async write(chunk) { await writable.write(chunk.slice() as Uint8Array<ArrayBuffer>); },
          async close() { await writable.close(); },
          async abort() { await writable.abort(); },
        };
      },
    } : {}),
    ...(OpfsScratchHost.available() || typeof indexedDB !== 'undefined'
      ? { scratchHost: new BrowserScratchHost(), editorProfile: 'lite' as const } : {}),
    async chooseImages() {
      return pick('image/jpeg,image/png,image/heic,image/heif,image/tiff,image/webp,image/avif,image/gif,image/x-adobe-dng,image/vnd.adobe.photoshop,.heic,.heif,.tif,.tiff,.webp,.avif,.gif,.dng,.psd,.psb', true);
    },
    async chooseContent() {
      return pick('image/jpeg,image/png,image/heic,image/heif,image/tiff,image/webp,image/avif,image/gif,image/svg+xml,application/pdf,application/zip,.heic,.heif,.tif,.tiff,.webp,.avif,.gif,.svg,.pdf,.fwimg', false);
    },
    async chooseProject() { return (await pick('.fwimg,.zip,.comp,.psd,.psb,application/zip,image/vnd.adobe.photoshop,'
      + 'image/jpeg,image/png,image/heic,image/heif,image/tiff,image/webp,image/avif,image/gif,.heic,.heif,.tif,.tiff,.webp,.avif,.gif,.dng', false))[0] ?? null; },
    async saveFile(blob, suggestedName) {
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = suggestedName;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
    reportError(error) { console.warn(`[compositor] ${error.code}: ${error.message}`); },
  };
  return bindCapabilityRegistry(host);
}
