// Microsoft 365 als Rückfall der Vorschau (alles über `/shares/u!…`, keine neue Berechtigung – Files.ReadWrite.All
// liegt schon vor):
//  - Vorschaubild, das Microsoft serverseitig rendert (DWG, Office alt+neu, RAW, HEIC, PSD, Visio, MSG, 3D …),
//    ohne dass OneDrive die Datei auf das Gerät legt; auf der Platte gemerkt je Datei und Stand.
//  - kleine Dateien (< 1 MB) „nur online“ direkt lesen, ohne sie zu hydrieren (Rückmeldung 20.11.: angenommen).
//  - Microsoft-Ansicht (Office Online u. a.) auf Klick: `POST …/preview` → kurzlebige Adresse für ein iframe.

import { cached } from "../../platform/diskcache";
import { graphSync } from "../../graph/boot";
import { appLog } from "../../platform/applog";
import type { PreviewSource } from "./source";

/** Freigabe-ID für /shares aus einer Datei-Adresse (`u!` + base64url ohne Auffüllung) */
export function shareId(url: string): string {
  const bytes = new TextEncoder().encode(url);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return `u!${btoa(bin).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_")}`;
}

/** Nur online: bis zu dieser Größe liest die Vorschau den Inhalt über Microsoft 365 (ohne Herunterladen) */
export const ONLINE_READ_MAX = 1_000_000;

export const hasGraph = () => !!graphSync();

/** Vorschaubild aus Microsoft 365 als data:-URL; null = keins (nicht angemeldet, Art unbekannt, Fehler) */
export function graphThumbUrl(src: Pick<PreviewSource, "webUrl" | "key">): Promise<string | null> {
  if (!src.webUrl || !graphSync()) return Promise.resolve(null);
  // „thumb2“: Einträge vor 0.1.17 enthielten wegen eines Fehlers keine Bilddaten
  return cached<string>("thumb2", `${src.webUrl}@${src.key}`, () => loadThumb(src.webUrl!)).then((x) => x ?? null);
}

async function loadThumb(webUrl: string): Promise<string | null> {
  const sync = graphSync();
  if (!sync) return null;
  try {
    const res = await sync.transport.request<string>({ method: "GET", path: `/shares/${shareId(webUrl)}/driveItem/thumbnails/0/large/content`, responseType: "base64" });
    if (res.status !== 200 || typeof res.body !== "string" || !res.body) return null;
    const type = /png/i.test(res.headers["content-type"] ?? "") ? "image/png" : "image/jpeg";
    return `data:${type};base64,${res.body}`;
  } catch {
    return null;
  }
}

/** Inhalt einer kleinen Datei über Microsoft 365 lesen, ohne dass OneDrive sie auf dem Gerät ablegt */
export async function graphContent(webUrl: string): Promise<Uint8Array | null> {
  const sync = graphSync();
  if (!sync) return null;
  try {
    const res = await sync.transport.request<string>({ method: "GET", path: `/shares/${shareId(webUrl)}/driveItem/content`, responseType: "base64" });
    if (res.status !== 200 || typeof res.body !== "string") return null;
    const { base64ToBytes } = await import("../../graph/http");
    return base64ToBytes(res.body);
  } catch {
    return null;
  }
}

/**
 * Download-Adresse einer Datei (`@microsoft.graph.downloadUrl`, #366): vorab berechtigt (ohne Token abrufbar), nur
 * Minuten gültig, Range möglich. Für Punktwolken, die nur online liegen und für die Draufsicht geladen werden
 * (./punktwolke-holen.ts); geladen wird sie in Rust (#366b), die Seite holt nur die Adresse. Nie über `$batch`.
 * null = keine (nicht angemeldet, Datei weg, keine Berechtigung).
 */
export async function graphDownloadUrl(webUrl: string): Promise<{ url: string; size: number } | null> {
  const sync = graphSync();
  if (!sync) return null;
  const res = await sync.transport.request<{ size?: number; "@microsoft.graph.downloadUrl"?: string }>({ method: "GET", path: `/shares/${shareId(webUrl)}/driveItem?$select=id,size,@microsoft.graph.downloadUrl` });
  const url = res.status === 200 ? res.body?.["@microsoft.graph.downloadUrl"] : undefined;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (!url) appLog("warn", "preview", `Download-Adresse nicht verfügbar: HTTP ${res.status}`);
  return url ? { url, size: res.body?.size ?? 0 } : null;
}

/** Kurzlebige Adresse der Microsoft-Ansicht (nie weitergeben: sie handelt als der Nutzer) */
export async function graphPreviewUrl(webUrl: string): Promise<string | null> {
  const sync = graphSync();
  if (!sync) return null;
  const res = await sync.transport.request<{ getUrl?: string }>({ method: "POST", path: `/shares/${shareId(webUrl)}/driveItem/preview`, body: {} });
  const url = res.status === 200 ? res.body?.getUrl : undefined;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (!url) appLog("warn", "preview", `Microsoft-Ansicht nicht verfügbar: HTTP ${res.status}`);
  return url && /^https:\/\/[\w.-]+\.(sharepoint\.com|officeapps\.live\.com|onedrive\.live\.com)\//i.test(url) ? url : null;
}
