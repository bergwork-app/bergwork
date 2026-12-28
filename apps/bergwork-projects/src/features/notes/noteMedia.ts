// Bilder und Dateien einer OneNote-Seite in der Ansicht (#290): Zwischenspeicher je Sitzung (Blob-URL) und auf der
// Platte (platform/diskcache – eine Ressource ändert sich nie, ein geändertes Bild bekommt in OneNote eine neue ID),
// Schlange mit höchstens zwei gleichzeitigen Abrufen (OneNote drosselt streng), Protokoll je geöffneter Seite.

import { useEffect, useReducer } from "react";
import type { NoteImage } from "../../domain/types";
import { cacheGet, cachePut } from "../../platform/diskcache";
import { logInfo } from "../../platform/applog";
import { kurz } from "../../platform/applog";
import { isGraphResource } from "../../graph/onenote-html";

const urls = new Map<string, string>();
const failed = new Map<string, string>();
const running = new Map<string, Promise<Blob | null>>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((f) => f());

const PARALLEL = 2;
let active = 0;
const waiting: (() => void)[] = [];
const slot = () =>
  new Promise<void>((resolve) => {
    if (active < PARALLEL) {
      active += 1;
      resolve();
    } else waiting.push(() => (active += 1, resolve()));
  });
const release = () => {
  active -= 1;
  waiting.shift()?.();
};

/** Ressource als Blob (Platte → Graph); null = nicht ladbar, Grund in `failed` */
export function noteResource(src: string, mime?: string): Promise<Blob | null> {
  const busy = running.get(src);
  if (busy) return busy;
  failed.delete(src);
  const job = (async () => {
    // still: ohne Plattenspeicher wird neu geladen
    const stored = await cacheGet<Blob>("onenote", src).catch(() => undefined);
    if (stored instanceof Blob) return stored;
    const sync = (await import("../../graph/boot")).graphSync();
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (!sync) throw Object.assign(new Error("ohne Anmeldung"), { reason: "ohne Anmeldung" });
    const { loadNoteResource } = await import("../../graph/note-media");
    await slot();
    try {
      const { blob } = await loadNoteResource(sync.transport, src, mime);
      void cachePut("onenote", src, blob);
      return blob;
    } finally {
      release();
    }
  })()
    .catch((e: unknown) => {
      failed.set(src, (e as { reason?: string }).reason ?? String((e as Error)?.message ?? e));
      return null;
    })
    .finally(() => {
      running.delete(src);
      emit();
    });
  running.set(src, job);
  emit();
  return job;
}

/** Bild als URL: Graph-Ressource über den Zwischenspeicher, sonst die Adresse selbst (Web, data:) */
export function noteImageUrl(img: NoteImage): Promise<string | null> {
  if (!isGraphResource(img.src)) return Promise.resolve(/^(https?:|data:image\/|blob:)/i.test(img.src) ? img.src : null);
  const hit = urls.get(img.src);
  if (hit) return Promise.resolve(hit);
  return noteResource(img.src, img.mime).then((blob) => {
    if (!blob) return null;
    const url = urls.get(img.src) ?? URL.createObjectURL(blob);
    urls.set(img.src, url);
    return url;
  });
}

export type ImageState = { url: string | null; error: string | null; loading: boolean };

function stateOf(img: NoteImage | undefined): ImageState {
  if (!img) return { url: null, error: null, loading: false };
  if (!isGraphResource(img.src)) {
    const ok = /^(https?:|data:image\/|blob:)/i.test(img.src);
    return { url: ok ? img.src : null, error: ok ? null : "src", loading: false };
  }
  return { url: urls.get(img.src) ?? null, error: failed.get(img.src) ?? null, loading: running.has(img.src) };
}

/** Hook: Bild laden, solange es angezeigt wird */
export function useNoteImage(img: NoteImage | undefined): ImageState & { retry: () => void } {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    listeners.add(bump);
    return () => void listeners.delete(bump);
  }, []);
  const src = img?.src;
  useEffect(() => {
    if (img && isGraphResource(img.src) && !urls.has(img.src) && !failed.has(img.src)) void noteImageUrl(img);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);
  return { ...stateOf(img), retry: () => img && (failed.delete(img.src), void noteImageUrl(img)) };
}

/**
 * Alle Bilder einer geöffneten Seite laden und das Ergebnis einmal protokollieren (Rückmeldung 26.11.: wo das Protokoll nicht
 * reicht, mitloggen). Ohne Namen: Kurz-ID der Seite, Anzahlen, Gründe.
 */
export async function loadPageMedia(pageId: string, images: NoteImage[], files: number): Promise<{ ok: number; bad: number }> {
  const graph = images.filter((i) => isGraphResource(i.src));
  const results = await Promise.all(graph.map((i) => noteImageUrl(i).then((u) => ({ u, src: i.src }))));
  const ok = results.filter((r) => r.u).length;
  const bad = results.filter((r) => !r.u);
  const why = [...new Set(bad.map((r) => failed.get(r.src) ?? "?"))].join(", ");
  if (graph.length || files)
    // i18n-ignore (Protokoll, nicht für Nutzer)
    logInfo("notizen", `Seite #${kurz(pageId)}: ${ok} Bilder geladen, ${bad.length} fehlgeschlagen${bad.length ? ` (${why})` : ""}, Anlagen ${files}`);
  return { ok, bad: bad.length };
}
