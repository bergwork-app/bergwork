// Bilder und eingebettete Dateien einer OneNote-Seite laden (#290). Graph verweist im Seiten-HTML auf Ressourcen
// (`…/onenote/resources/{id}/$value`), die nur mit Anmeldung laden – ein <img src> im Fenster bekäme 401. Wie die
// eingebetteten Bilder einer Mail (graph/mail-view.ts) holt berg:work sie über den Graph-Zugang (Token, Wiederholung bei
// 429/503 nach Retry-After) und zeigt sie als Blob-URL. OneNote drosselt streng: höchstens zwei gleichzeitig
// (features/notes/noteMedia.ts), Wartezeit begrenzt – danach Platzhalter mit erneutem Versuch auf Klick.

import type { Block } from "../domain/types";
import type { GraphRequest, GraphTransport } from "./types";
import { base64ToBytes } from "./http";
import { blocksToOneNoteHtml, pageMultipart, resourcesOf } from "./onenote-html";

export interface NoteResource {
  blob: Blob;
  mime: string;
}

/** Grund eines Fehlschlags fürs Protokoll (ohne Inhalte) */
export function reasonOf(status: number): string {
  // i18n-ignore-start (Protokoll, nicht für Nutzer)
  if (status === 0) return "Netz";
  if (status === 401 || status === 403) return "keine Berechtigung";
  if (status === 404) return "nicht gefunden";
  if (status === 429 || status === 503) return "gedrosselt";
  return `HTTP ${status}`;
  // i18n-ignore-end
}

export class NoteResourceError extends Error {
  constructor(
    public status: number,
    public reason = reasonOf(status),
  ) {
    super(reason);
  }
}

/** Ressource (Pfad unter `/me/onenote` bzw. `/groups/{id}/onenote`) mit Anmeldung laden */
export async function loadNoteResource(t: GraphTransport, path: string, mime?: string, maxWaitMs = 30_000): Promise<NoteResource> {
  const res = await t.request<string>({ method: "GET", path, responseType: "base64", maxWaitMs });
  if (res.status !== 200 || typeof res.body !== "string") throw new NoteResourceError(res.status);
  const type = (res.headers["content-type"] ?? "").split(";")[0]!.trim();
  const m = type && type !== "application/octet-stream" ? type : (mime ?? "application/octet-stream");
  const bytes = base64ToBytes(res.body);
  return { blob: new Blob([bytes as BlobPart], { type: m }), mime: m };
}

/**
 * Körper für `POST …/pages` (neue bzw. duplizierte Seite): ohne Bilder/Dateien schlichtes HTML, sonst multipart mit
 * den Ressourcen als Teilen – OneNote nimmt keine Graph-Adressen als Bildquelle, und die Seite verlöre ihre Bilder.
 * Nicht ladbare Ressourcen (Quelle gelöscht) fallen weg, die Seite entsteht trotzdem.
 */
export async function pageCreateBody(t: GraphTransport, title: string, blocks: Block[]): Promise<{ req: Pick<GraphRequest, "bodyText" | "bodyBase64" | "contentType">; parts: number; missing: string[] }> {
  const res = resourcesOf(blocks);
  if (!res.length) return { req: { bodyText: blocksToOneNoteHtml(title, blocks), contentType: "text/html" }, parts: 0, missing: [] };
  const names = new Map<string, string>();
  const parts: { name: string; mime: string; base64: string }[] = [];
  const missing: string[] = [];
  for (const [i, r] of res.entries()) {
    const got = await t.request<string>({ method: "GET", path: r.src, responseType: "base64" });
    if (got.status !== 200 || typeof got.body !== "string") {
      missing.push(reasonOf(got.status));
      continue;
    }
    const name = `teil${i + 1}`;
    names.set(r.src, `name:${name}`);
    parts.push({ name, mime: (got.headers["content-type"] ?? "").split(";")[0]!.trim() || r.mime || "application/octet-stream", base64: got.body });
  }
  if (!parts.length) return { req: { bodyText: blocksToOneNoteHtml(title, blocks), contentType: "text/html" }, parts: 0, missing };
  const body = pageMultipart(blocksToOneNoteHtml(title, blocks, names), parts);
  return { req: { bodyBase64: body.bodyBase64, contentType: body.contentType }, parts: parts.length, missing };
}
