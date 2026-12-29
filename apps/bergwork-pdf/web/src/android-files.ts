/**
 * Files in the Android app (docs/bergwork/ANDROID.md): the editor runs its phone UI as in the browser; this module
 * gives it Android's own ways in and out, through src-tauri/src/android.rs and gen/android/…/DocumentsPlugin.kt.
 *
 * - Save / Save as: the editor uses the File System Access API when `showSaveFilePicker` exists. Here a handle writes
 *   through Android's document dialog ("Save as": ACTION_CREATE_DOCUMENT) and afterwards back to the chosen document.
 * - Other exports (blob downloads) also go through the document dialog instead of nowhere (a WebView has no downloads).
 * - Share: an independent editor action sends the finished PDF to Android's share menu.
 * - Print: the finished PDF (the bytes an export writes) goes to Android's print dialog; `window.print()` does nothing in a
 *   web view, the button was dead (interne Notiz pdf-android-print).
 *   The file handle and saved version are unchanged.
 * - "Open with" / "Share to berg:work PDF": the files wait in the Kotlin plugin until [startIncoming] picks them up
 *   (on start, when the app comes back, and while it is visible).
 */
import { androidApp } from './platform';
// @ts-expect-error plain ES module without types
import { receiveFile, withSentFile } from './blocks.js';
// @ts-expect-error plain ES module without types
import { showToast } from '../../../../packages/web-kit/src/toast.js';

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
const invoke: Invoke | undefined = androidApp ? (globalThis as { __TAURI__?: { core?: { invoke?: Invoke } } }).__TAURI__?.core?.invoke : undefined;

interface Incoming {
  readonly id: string; readonly name: string; readonly mime: string; readonly data?: string;
  readonly transfer?: number; readonly size?: number;
}

/**
 * Without its own IPC protocol (Android) a block may come back as a list of numbers instead of an ArrayBuffer: blocks.js
 * would read `byteLength` as undefined and end with an empty file. Every answer to `receive_block` becomes bytes here.
 */
function asBytes(answer: unknown): Uint8Array {
  if (answer instanceof Uint8Array) return answer;
  if (answer instanceof ArrayBuffer) return new Uint8Array(answer);
  if (ArrayBuffer.isView(answer)) return new Uint8Array(answer.buffer, answer.byteOffset, answer.byteLength);
  if (Array.isArray(answer)) return Uint8Array.from(answer);
  throw new Error('A block of the document did not arrive as bytes.');
}

async function received(item: Incoming): Promise<BlobPart[]> {
  const read: Invoke = async <T>(command: string, args?: Record<string, unknown>) => {
    const answer = await invoke!<unknown>(command, args);
    return (command === 'receive_block' ? asBytes(answer) : answer) as T;
  };
  const parts: Blob[] = await receiveFile(read, item.transfer);
  const size = parts.reduce((sum, part) => sum + part.size, 0);
  if (item.size !== undefined && size !== item.size) throw new Error(`Incomplete document: ${size} of ${item.size} bytes`);
  return parts;
}

/**
 * A document to Kotlin: the contents go in blocks of 1 MiB (blocks.js, transfer.rs), the request (name, mime, uri, stamp) in
 * a header. One message with the whole PDF as Base64 needed strings of several times its size in Android's Java heap.
 */
function sendTo<T>(command: string, request: Record<string, unknown>, contents: Blob): Promise<T> {
  // Header values are ASCII: names with umlauts travel as \u escapes inside the JSON.
  const meta = JSON.stringify(request).replace(/[\u007f-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return withSentFile(invoke!, contents, (run: (command: string, headers: Record<string, string>) => Promise<T>) =>
    run(command, { 'x-bergwork-android': meta })) as Promise<T>;
}

const german = () => (globalThis.document?.documentElement?.lang || navigator.language).startsWith('de');

/**
 * Fehler aus DocumentsPlugin.kt in Worten (nie still): `no-activity`/`dialog-failed` – der Android-Dialog ließ sich nicht
 * öffnen (z. B. gleich nach dem Neuerzeugen der App), `write-failed: …` – die Datei ließ sich nicht schreiben.
 */
function friendly(error: unknown, what: 'save' | 'share' | 'print'): string {
  const text = String((error as { message?: string })?.message ?? error);
  const detail = text.replace(/^(write-failed|share-failed|print-failed|dialog-failed):\s*/, '');
  if (text.includes('write-unverified')) {
    return german() ? 'Die gespeicherte Datei konnte nicht bestätigt werden. Wähle mit „Speichern unter“ einen anderen Ort.'
      : 'The saved file could not be verified. Use “Save as” to choose a different location.';
  }
  if (text.includes('write-restored')) {
    return german() ? 'Speichern fehlgeschlagen. Die bisherige Datei ist wiederhergestellt. Deine Änderungen bleiben offen.'
      : 'Saving failed. The original file is intact. Your changes remain open.';
  }
  if (text.includes('write-recovery')) {
    return german() ? 'Die gespeicherte Datei konnte nicht bestätigt werden. Das Original liegt in der App. Wähle „Original sichern“ jetzt oder beim nächsten Start.'
      : 'The saved file could not be verified. The app kept the original. Choose “Save original” now or on the next launch.';
  }
  if (what === 'print') {
    if (text.includes('no-print-service')) {
      return german() ? 'Drucken geht hier nicht: Auf diesem Gerät ist kein Android-Druckdienst verfügbar.'
        : 'Printing is not available: this device has no Android print service.';
    }
    if (text.includes('no-activity')) {
      return german() ? 'Drucken ging nicht: Der Android-Druckdialog ließ sich nicht öffnen. Bitte noch einmal versuchen.'
        : 'Printing failed: Android\'s print dialog did not open. Please try again.';
    }
    return german() ? `Drucken ging nicht: ${detail}. Bitte noch einmal versuchen.` : `Printing failed: ${detail}. Please try again.`;
  }
  if (what === 'share') return german() ? `Teilen ging nicht: ${detail}. Bitte noch einmal versuchen.` : `Sharing failed: ${detail}. Please try again.`;
  if (/^(no-activity|dialog-failed)/.test(text)) {
    return german() ? 'Speichern unter ging nicht: Der Android-Dialog ließ sich nicht öffnen. Bitte noch einmal versuchen – das Dokument bleibt offen.'
      : 'Save as failed: Android\'s dialog did not open. Please try again – the document stays open.';
  }
  return german() ? `Speichern ging nicht: ${detail}. Das Dokument bleibt offen und ungespeichert.` : `Saving failed: ${detail}. The document stays open and unsaved.`;
}

function aborted(): DOMException {
  return new DOMException('The user aborted a request.', 'AbortError');
}

function bytesOf(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const mimeOf = (name: string) => (/\.pdf$/i.test(name) ? 'application/pdf' : /\.png$/i.test(name) ? 'image/png' : /\.jpe?g$/i.test(name) ? 'image/jpeg' : /\.txt$/i.test(name) ? 'text/plain' : 'application/octet-stream');

interface SaveReply { uri: string; name?: string; stamp: string; verified: boolean }

// A provider can report success for a partial write. Keep the old handle and the open draft.
function requireVerified(result: SaveReply): SaveReply {
  if (result.verified !== true) throw new Error('write-unverified');
  return result;
}

/** A FileSystemFileHandle that writes through the Kotlin plugin; `uri` is set once Android's dialog chose a place. */
function documentHandle(suggestedName: string) {
  const handle = {
    kind: 'file' as const,
    name: suggestedName,
    uri: undefined as string | undefined,
    stamp: undefined as string | undefined,
    async createWritable() {
      const parts: BlobPart[] = [];
      return {
        async write(data: unknown) {
          parts.push(data instanceof Blob ? data : new Blob([(data as { data?: BlobPart })?.data ?? (data as BlobPart)]));
        },
        async close() {
          try {
            const result = await sendTo<SaveReply>('android_save',
              { name: handle.name, mime: mimeOf(handle.name), uri: handle.uri, stamp: handle.stamp }, new Blob(parts))
              .then(requireVerified);
            handle.uri = result.uri;
            handle.stamp = result.stamp;
            if (result.name) handle.name = result.name;
          } catch (error) {
            if (String(error).includes('cancelled')) throw aborted();
            throw new Error(friendly(error, 'save'));
          }
        },
        async abort() {
          parts.length = 0;
        },
      };
    },
  };
  return handle;
}

/** Exports are complete only after the Android picker and the verified write, never on a link click. */
export async function androidDownload(blob: Blob, name: string): Promise<boolean> {
  try {
    await sendTo<SaveReply>('android_save', { name, mime: blob.type || mimeOf(name) }, blob).then(requireVerified);
    return true;
  } catch (error) {
    if (!String(error).includes('cancelled')) showToast(friendly(error, 'save'), 'error', 0);
    return false;
  }
}

/** Call before the editor bundle loads (downloads must be intercepted from the first object URL on). */
export function installAndroidFiles(): void {
  if (!invoke) return;
  (window as unknown as { showSaveFilePicker: unknown }).showSaveFilePicker = async (options: { suggestedName?: string } = {}) => documentHandle(options.suggestedName || 'document.pdf');
  // Remaining one-way downloads (OCR text, CSV, XFDF) have no success message to wait for.
  const blobs = new Map<string, Blob>();
  const createObjectURL = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (object: Blob | MediaSource) => {
    const url = createObjectURL(object);
    if (object instanceof Blob) {
      blobs.set(url, object);
      setTimeout(() => blobs.delete(url), 60_000);
    }
    return url;
  };
  document.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[download]') as HTMLAnchorElement | null : null;
    const blob = link && blobs.get(link.href);
    if (!link || !blob) return;
    event.preventDefault();
    const name = link.download || 'download';
    void androidDownload(blob, name);
  }, true);
}

/** One connection per mounted editor. A slow share owns its result, never a later file write. */
export function androidShare() {
  let request: (() => Promise<unknown>) | undefined;
  return {
    connect(handler: () => Promise<unknown>) {
      request = handler;
      return () => { if (request === handler) request = undefined; };
    },
    request: () => request?.(),
    async send(name: string, pdf: Blob) {
      try {
        await sendTo('android_share', { name, mime: 'application/pdf' }, pdf);
      } catch (error) {
        throw new Error(friendly(error, 'share'));
      }
    },
  };
}

/** Android's print dialog (PrintManager in DocumentsPlugin.kt) with the bytes an export would write. */
export function androidPrint() {
  return {
    async send(name: string, pdf: Uint8Array) {
      try {
        await sendTo('android_print', { name, mime: 'application/pdf' }, new Blob([pdf as BlobPart]));
      } catch (error) {
        throw new Error(friendly(error, 'print'));
      }
    },
  };
}

/** Picks up files the app was opened with or that were shared to it, now and whenever it comes back. */
export function startIncoming(open: (file: File) => Promise<void>): void {
  if (!invoke) return;
  let busy = false;
  const pending = new Set<string>();
  const accepted = new Set<string>();
  /** Every ID once handed to the editor: a late answer must not open its file a second time. */
  const seen = new Set<string>();
  /** How long to wait for Android's answer; doubled after each miss, a large file takes its time. */
  let patience = 15_000;
  const deliver = async (item: Incoming) => {
    seen.add(item.id);
    pending.add(item.id);
    try {
      // Kotlin keeps the document in a file, the page fetches it in blocks (android_take_incoming, transfer.rs)
      const parts: BlobPart[] = item.transfer !== undefined ? await received(item)
        : item.data !== undefined ? [bytesOf(item.data) as BlobPart] : [];
      if (item.transfer === undefined && item.data === undefined) throw new Error('Unreadable document');
      await open(new File(parts, item.name, { type: item.mime || 'application/pdf' }));
    } catch {
      showToast(german() ? `„${item.name}“ konnte nicht gelesen werden. Bitte erneut teilen.`
        : `Could not read “${item.name}”. Please share it again.`, 'error', 0);
    }
    pending.delete(item.id);
    accepted.add(item.id);
  };
  const take = async () => {
    if (busy || document.visibilityState !== 'visible') return;
    busy = true;
    try {
      while (document.visibilityState === 'visible') {
        const acknowledged = [...accepted];
        const answer = invoke<{ files?: Incoming[] }>('android_take_incoming', { acknowledged, pending: [...pending] })
          .then(({ files: sent = [] }) => {
            acknowledged.forEach(id => accepted.delete(id));
            return sent.filter(item => !seen.has(item.id));
          });
        // One answer that never came kept `busy` set: no file opened or shared after it was ever fetched.
        let limit: ReturnType<typeof setTimeout> | undefined;
        const files = await Promise.race([answer, new Promise<undefined>(resolve => { limit = setTimeout(() => resolve(undefined), patience); })])
          .finally(() => clearTimeout(limit));
        if (!files) {
          console.warn(`[bergwork] no answer from Android for ${patience / 1000} s, asking again`);
          patience = Math.min(patience * 2, 120_000);
          void answer.then(late => late.forEach(item => { if (!seen.has(item.id)) void deliver(item); }), () => {});
          break;
        }
        patience = 15_000;
        if (!files.length) break;
        for (const item of files) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            // A late reply can still acknowledge this ID. Do not send it to the editor twice.
            await Promise.race([deliver(item), new Promise<void>(resolve => {
              timer = setTimeout(() => {
                showToast(german() ? `„${item.name}“ wartet noch auf das Öffnen.` : `“${item.name}” is still waiting to open.`, 'warning');
                resolve();
              }, 15_000);
            })]);
          } finally {
            clearTimeout(timer);
          }
        }
      }
    } catch (error) {
      console.error('[bergwork] files from Android could not be opened', error);
    } finally {
      busy = false;
    }
  };
  void take();
  document.addEventListener('visibilitychange', () => void take());
  window.addEventListener('focus', () => void take());
  setInterval(() => void take(), 1500);
}
