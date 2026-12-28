// Teamdatei `.bergwork/geloescht.json` lesen (graph/pull.ts) – schlank, ohne den Lösch-Ablauf (Startpfad-Budget).
// Schreiben und Ablauf: graph/project-delete.ts; Bedeutung: domain/project-delete.ts.

import type { ID, ProjectDeletion } from "../domain/types";
import { parseDeletions } from "../domain/release-project";
import type { GraphTransport } from "./types";
import { ok } from "./util";
import { appLog } from "../platform/applog";
import { dateiOk, docLabel, fetchDoc, meldeUnlesbar } from "./doc-file";

/** Pfad der Teamdatei an der Hauptablage (`<driveId>/<itemId>`) */
export function deletionsPath(anchor: string): string {
  const [driveId, itemId] = anchor.split("/");
  return `/drives/${driveId}/items/${itemId}:/.bergwork/geloescht.json`;
}

/** Teamdatei lesen; gleicher ETag = unverändert (`entries` fehlt), 404 = keine (`entries` null) */
export async function readDeletions(t: GraphTransport, anchor: string, etag: string | undefined): Promise<{ etag?: string; entries?: Record<ID, ProjectDeletion> | null }> {
  const path = deletionsPath(anchor);
  const meta = await t.request<{ id: string; eTag?: string; webUrl?: string; parentReference?: { driveId?: string } }>({ method: "GET", path: `${path}?$select=id,eTag,webUrl,parentReference` });
  if (meta.status === 404) return { entries: null };
  // kein Lesezugriff auf `.bergwork/`: wie ohne Datei für diese Person (Hinweis bleibt „Projektordner fehlt“), kein Bereichsfehler
  if (meta.status === 403) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "datei", "geloescht.json nicht lesbar (403)");
    return {};
  }
  ok(meta);
  if (etag && meta.body.eTag === etag) return { etag };
  // Bytes (BOM, UTF-16), graph/doc-file.ts; von Hand unlesbar gemacht: wie unverändert (bekannte Liste bleibt, sonst
  // tauchten gelöschte Projekte wieder auf), Hinweis, ETag nicht merken
  const parsed = await fetchDoc((req) => t.request(req), `${path}:/content`);
  if (!parsed) return { entries: null };
  const where = { file: "geloescht.json", label: docLabel("geloescht.json"), driveId: meta.body.parentReference?.driveId, itemId: meta.body.id, webUrl: meta.body.webUrl }; // i18n-ignore (Dateiname)
  // neuere Bauart: nicht deuten, bekannte Liste bleibt (kein Hinweis „unlesbar“)
  if (parsed.ok && typeof parsed.doc.format === "number" && parsed.doc.format > 1) return {};
  const entries = parsed.ok ? parseDeletions(parsed.doc) : null;
  if (!parsed.ok || !entries) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "datei", `geloescht.json nicht lesbar (${parsed.ok ? "Aufbau" : parsed.problem}) – bekannte Liste bleibt`);
    meldeUnlesbar(where, parsed.ok ? "notObject" : parsed.problem, parsed.ok ? "Aufbau" : parsed.detail); // i18n-ignore (Protokoll)
    return {};
  }
  dateiOk(where);
  return { etag: meta.body.eTag, entries };
}

