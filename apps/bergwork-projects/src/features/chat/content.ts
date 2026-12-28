// Inhalte von Teams-Nachrichten beim Anzeigen nachladen (nicht im Abgleich): eingebettete Bilder (hostedContents) und
// Dateien (SharePoint/OneDrive-Verweise über /shares). Danach wie Mail-Anhänge im Zwischenspeicher (blobs) – derselbe
// Vorschau-Baustein (PreviewDialog) wie in Mail und Dateien.

import type { Attachment, FileContent } from "../../domain/types";
import { putBlob } from "../../domain/blobs";
import { applyExternal } from "../../store/store";
import { findIn } from "../../domain/draft";
import { appLog, errorText } from "../../platform/applog";
import { sniffImageMime, withImageExtension } from "../../domain/file-ext";

/** Freigabe-ID für /shares aus einer Datei-Adresse (`u!` + base64url ohne Auffüllung) */
export function shareId(url: string): string {
  const bytes = new TextEncoder().encode(url);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return `u!${btoa(bin).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_")}`;
}

/** Graph-Pfad des Inhalts einer Chat-Anlage (Bild im Text bzw. Datei-Verweis) */
export function chatContentPath(att: Pick<Attachment, "graph">): string | undefined {
  const g = att.graph;
  if (!g) return undefined;
  if (g.extra?.hosted) return g.extra.hosted;
  if (g.extra?.share && g.webUrl) return `/shares/${shareId(g.webUrl)}/driveItem/content`;
  return undefined;
}

const running = new Map<string, Promise<FileContent | undefined>>();

/** Lädt den Inhalt einer Anlage einer Teams-Nachricht (einmal je Anlage gleichzeitig) */
export function loadChatAttachment(att: Pick<Attachment, "id" | "mime" | "content" | "graph">): Promise<FileContent | undefined> {
  if (att.content) return Promise.resolve(att.content);
  const path = chatContentPath(att);
  if (!path) return Promise.resolve(undefined);
  const known = running.get(att.id);
  if (known) return known;
  const job = (async () => {
    try {
      const sync = (await import("../../graph/boot")).graphSync();
      if (!sync) return undefined;
      const { base64ToBytes } = await import("../../graph/http");
      const res = await sync.transport.request<string>({ method: "GET", path, responseType: "base64" });
      if (res.status !== 200) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("warn", "chat", `Inhalt nicht ladbar: HTTP ${res.status} (${att.graph?.extra?.hosted ? "Bild" : "Datei"})`);
        return undefined;
      }
      const bytes = base64ToBytes(res.body);
      // Bild im Text: Teams nennt keinen Typ – aus den Bytes, damit Name und Endung stimmen (#189)
      const sniffed = att.graph?.extra?.hosted ? sniffImageMime(bytes) : null;
      const mime = sniffed ?? att.mime;
      const blob = new Blob([bytes as BlobPart], { type: mime || "application/octet-stream" });
      const key = await putBlob(blob);
      applyExternal((d) => {
        const a = findIn(d.chat, (m) => !!m.attachments?.some((x) => x.id === att.id))?.attachments?.find((x) => x.id === att.id);
        if (a && !a.content) {
          a.content = { type: "blob", key };
          if (!a.size) a.size = blob.size;
          if (sniffed && sniffed !== a.mime) {
            a.name = withImageExtension(a.name, sniffed);
            a.mime = sniffed;
          }
        }
      });
      return { type: "blob", key } as FileContent;
    } catch (error) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "chat", `Inhalt nicht ladbar: ${errorText(error)}`);
      return undefined;
    } finally {
      running.delete(att.id);
    }
  })();
  running.set(att.id, job);
  return job;
}
