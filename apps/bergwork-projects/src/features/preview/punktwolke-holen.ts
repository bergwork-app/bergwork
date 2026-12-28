// Punktwolke, die nur online liegt, für die Draufsicht auf dieses Gerät holen (#366, Notiz
// interne Notiz punktwolke-online-366). Die Draufsicht rechnet Rust von der Platte (views/PointCloudView.tsx);
// online liest die Vorschau über Microsoft 365 nur bis 1 MB (./graph.ts ONLINE_READ_MAX), Punktwolken haben 50 MB bis
// mehrere GB. Zwei Wege, beide in Stücken (Fortschritt, Abbrechen):
//  - OneDrive-Platzhalter (Datei im Sync-Ordner, Inhalt nur online): Rust liest die Datei Stück für Stück, das Lesen
//    lässt den OneDrive-Client sie holen; danach liegt sie wie jede andere im Sync-Ordner (berg:work schreibt dort nie).
//  - Ablage ohne lokalen Ordner: die Seite holt über Graph die `@microsoft.graph.downloadUrl`, Rust lädt sie mit Range
//    in den Zwischenspeicher der App (src-tauri/src/preview/fetch.rs: begrenzt, aufgeräumt, nie im Projektordner;
//    429/503 mit Retry-After, ohne Range ein Zug auf die Platte). In Rust statt im WebView (#366b): kein CORS, keine
//    CSP. Abgelaufene Adresse: hier eine neue holen, Rust setzt beim gespeicherten Stück fort.
// Gedrosselt: immer nur ein Download zugleich. Lesen, keine Außenwirkung. Protokoll ohne Namen und Pfade.

import { platform } from "../../platform";
import { appLog } from "../../platform/applog";
import { graphDownloadUrl, hasGraph } from "./graph";
import type { PreviewSource } from "./source";

/**
 * Bis zu dieser Größe lädt die Vorschau beim Auswählen von selbst, darüber auf Knopfdruck. 100 MB: bei üblichen
 * 50–100 Mbit/s im Büro gut 10–20 s, das wartet man beim Durchklicken eines Ordners noch ab; typische Einzelscans und
 * Drohnen-Kacheln liegen darunter. Größere Wolken (Befliegungen, ganze Projekte, GB) holt nur, wer es will – sonst
 * zöge das Durchklicken eines Ordners Gigabytes über die Leitung und in den Zwischenspeicher.
 */
export const AUTO_FETCH_MAX = 100 * 1024 * 1024;
/** Stück je Lesen eines Platzhalters (die Download-Stücke wählt Rust, fetch.rs `TUNING`) */
export const FETCH_STEP = 16 * 1024 * 1024;
/** Nur für Prüfungen (tests/punktwolke-online-366.spec.ts über `__bergworkMod`): Schwelle und Stückgröße */
export const tuning = { autoMax: AUTO_FETCH_MAX, step: FETCH_STEP };

export type FetchWay = "hydrate" | "download";
export type Fetched = { path: string; hydrate: boolean };
export class FetchCanceled extends Error {}

/** Wie diese Quelle auf das Gerät kommt; null = gar nicht (Browser, Handy, nicht angemeldet) */
export function fetchWay(src: PreviewSource, env = { graph: hasGraph() }): FetchWay | null {
  const api = platform.files?.preview;
  if (!api) return null;
  if (src.cloudPath && api.hydrate) return "hydrate";
  if (src.webUrl && api.cache && env.graph) return "download";
  return null;
}

/** Bis zur Schwelle beim Auswählen von selbst laden */
export const autoFetch = (src: PreviewSource) => (src.size ?? Infinity) <= tuning.autoMax;

let queue: Promise<void> = Promise.resolve();

/** Ein Download zugleich: wartet, bis der vorige fertig bzw. abgebrochen ist */
async function turn(signal: AbortSignal): Promise<() => void> {
  const before = queue;
  let release!: () => void;
  queue = new Promise<void>((r) => (release = r));
  await before;
  if (signal.aborted) {
    release();
    throw new FetchCanceled();
  }
  return release;
}

export interface FetchDeps {
  downloadUrl: typeof graphDownloadUrl;
}

const DEPS: FetchDeps = { downloadUrl: graphDownloadUrl };

/** Holen; `progress(fertig, gesamt)` in Bytes. Abbrechen über `signal` (wirft FetchCanceled). */
export async function fetchPointCloud(src: PreviewSource, progress: (done: number, total: number) => void, signal: AbortSignal, deps: FetchDeps = DEPS): Promise<Fetched> {
  const way = fetchWay(src, { graph: true });
  if (!way) throw new Error("no way");
  const release = await turn(signal);
  const started = Date.now();
  try {
    const out = way === "hydrate" ? await hydrate(src, progress, signal) : await download(src, progress, signal, deps);
    // i18n-ignore (Protokoll, ohne Namen und Pfade)
    appLog("info", "preview", `Punktwolke geholt (${way === "hydrate" ? "OneDrive" : "Microsoft 365"}): ${mb(src.size ?? 0)} MB in ${Math.round((Date.now() - started) / 1000)} s`);
    return out;
  } catch (error) {
    if (!(error instanceof FetchCanceled) && !signal.aborted) appLog("warn", "preview", `Punktwolke nicht geholt (${way}): ${String((error as Error)?.message ?? error).slice(0, 120)}`); // i18n-ignore (Protokoll)
    throw signal.aborted ? new FetchCanceled() : error;
  } finally {
    release();
  }
}

const mb = (n: number) => Math.round(n / 1e6);

async function hydrate(src: PreviewSource, progress: (done: number, total: number) => void, signal: AbortSignal): Promise<Fetched> {
  const api = platform.files!.preview!;
  const path = src.cloudPath!;
  const total = src.size ?? 0;
  let at = 0;
  progress(0, total);
  for (;;) {
    if (signal.aborted) throw new FetchCanceled();
    const n = await api.hydrate!(path, at, tuning.step);
    if (!n) break;
    at += n;
    progress(Math.min(at, total || at), total || at);
  }
  return { path, hydrate: true };
}

async function download(src: PreviewSource, progress: (done: number, total: number) => void, signal: AbortSignal, deps: FetchDeps): Promise<Fetched> {
  const cache = platform.files!.preview!.cache!;
  const { key, name } = src;
  const known = await cache.status(key, name);
  if (known.path) return { path: known.path, hydrate: false };
  let link = await deps.downloadUrl(src.webUrl!);
  if (!link) throw new Error("downloadUrl");
  const total = link.size || src.size || 0;
  if (!total) throw new Error("size");
  progress(Math.min(known.part, total), total);
  // Adresse gilt nur Minuten: abgelaufen → einmal neu holen, Rust setzt beim gespeicherten Stück fort
  for (let renewed = false; ; renewed = true) {
    if (signal.aborted) throw new FetchCanceled();
    const out = await cache.fetch(key, name, link.url, total, (done) => progress(Math.min(done, total), total), signal);
    if (out.path) return { path: out.path, hydrate: false };
    if (out.canceled || signal.aborted) throw new FetchCanceled();
    if (!out.expired || renewed) throw new Error(`HTTP ${out.expired ?? "?"}`);
    link = await deps.downloadUrl(src.webUrl!);
    if (!link) throw new Error("downloadUrl");
  }
}
