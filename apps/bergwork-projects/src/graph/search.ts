// Inhaltssuche in Microsoft 365 (Graph `/search/query`, driveItem): Volltext aller SharePoint/OneDrive-Dateien, auch
// solcher, die nur online liegen, mit Rechteprüfung durch Microsoft und Textausschnitt. Braucht Files.Read.All bzw.
// Sites.Read.All – beides hat die App schon (graph/capabilities.ts), keine neue Zustimmung. Persönliche Konten kennen
// `/search/query` nicht: dort sucht `/me/drive/root/search` (Namen und Inhalt, ohne Ausschnitt).

import type { ContentSpot } from "../platform/types";
import type { GraphTransport } from "./types";
import { ok } from "./util";

export interface DriveHit {
  driveId: string;
  itemId: string;
  name: string;
  webUrl: string;
  modified?: string;
  size?: number;
  /** Ausschnitt mit Markierung (ohne Seitenangabe) */
  spots: ContentSpot[];
}

/** Graph-Ausschnitt „… <c0>Wort</c0> …<ddd/>“ → Fundstelle (Teile abwechselnd normal/markiert) */
export function summarySpot(summary: string): ContentSpot | null {
  const text = summary.replace(/<ddd\/>/g, "…").replace(/\s+/g, " ").trim();
  if (!text) return null;
  const parts: string[] = [];
  let rest = text;
  for (;;) {
    const open = rest.indexOf("<c0>");
    if (open < 0) break;
    const close = rest.indexOf("</c0>", open);
    if (close < 0) break;
    parts.push(rest.slice(0, open), rest.slice(open + 4, close));
    rest = rest.slice(close + 5);
  }
  parts.push(rest);
  return { parts: parts.map(decodeEntities) };
}

function decodeEntities(s: string): string {
  return s.replace(/&(amp|lt|gt|quot|#39|apos);/g, (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'" })[e] ?? _);
}

/** KQL: Suchwörter (Anführungszeichen entfernt) und optional nur unter diesen Adressen */
export function kql(query: string, paths: string[]): string {
  const words = query.replace(/["\\()]/g, " ").trim();
  if (!paths.length) return words;
  const scope = paths.map((p) => `path:"${p.replace(/"/g, "")}"`).join(" OR ");
  return `${words} (${scope})`;
}

interface SearchResponse {
  value?: {
    hitsContainers?: {
      total?: number;
      moreResultsAvailable?: boolean;
      hits?: { summary?: string; resource?: { id?: string; name?: string; webUrl?: string; lastModifiedDateTime?: string; size?: number; parentReference?: { driveId?: string } } }[];
    }[];
  }[];
}

/**
 * Dateien, deren Inhalt (oder Name) `query` enthält, optional nur unter `paths` (Web-Adressen von Ordnern bzw.
 * Bibliotheken). `personal`: Microsoft-Konto statt Arbeitskonto.
 */
export async function searchDrives(t: GraphTransport, query: string, paths: string[], opts: { personal?: boolean; size?: number } = {}): Promise<{ hits: DriveHit[]; total: number; more: boolean }> {
  const size = opts.size ?? 25;
  if (opts.personal) {
    const q = query.replace(/'/g, "''").trim();
    const res = await t.request<{ value?: { id: string; name: string; webUrl: string; lastModifiedDateTime?: string; size?: number; folder?: unknown; parentReference?: { driveId?: string } }[] }>({ method: "GET", path: `/me/drive/root/search(q='${encodeURIComponent(q)}')?$top=${size}&$select=id,name,webUrl,lastModifiedDateTime,size,folder,parentReference` });
    const items = (ok(res).value ?? []).filter((i) => !i.folder);
    return { hits: items.map((i) => ({ driveId: i.parentReference?.driveId ?? "", itemId: i.id, name: i.name, webUrl: i.webUrl, modified: i.lastModifiedDateTime, size: i.size, spots: [] })), total: items.length, more: false };
  }
  const body = {
    requests: [{ entityTypes: ["driveItem"], query: { queryString: kql(query, paths) }, from: 0, size, fields: ["id", "name", "webUrl", "lastModifiedDateTime", "size", "parentReference"] }],
  };
  const res = ok(await t.request<SearchResponse>({ method: "POST", path: "/search/query", body }));
  const box = res.value?.[0]?.hitsContainers?.[0];
  const hits: DriveHit[] = [];
  for (const h of box?.hits ?? []) {
    const r = h.resource;
    if (!r?.id || !r.name || !r.webUrl) continue;
    const spot = h.summary ? summarySpot(h.summary) : null;
    hits.push({ driveId: r.parentReference?.driveId ?? "", itemId: r.id, name: r.name, webUrl: r.webUrl, modified: r.lastModifiedDateTime, size: r.size, spots: spot ? [spot] : [] });
  }
  return { hits, total: box?.total ?? hits.length, more: !!box?.moreResultsAvailable };
}
