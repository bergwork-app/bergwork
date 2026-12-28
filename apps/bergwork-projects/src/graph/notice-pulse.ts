// Puls (graph/sync.ts `pulseDrive_`): eine im Delta der Hauptablage gemeldete Hinweis-Datei („Benachrichtigen“, #174,
// graph/notice-share.ts) gezielt nachlesen – eine Anfrage statt eines vollen Durchgangs durch alle Projektordner.
// Erst geladen, wenn das Delta eine solche Datei meldet. Unbekannter Ordner (erste Benachrichtigung in einem Projekt):
// voller Abgleich, der den Ordner dann kennt.

import type { ID, State } from "../domain/types";
import type { GraphTransport } from "./types";
import { fetchDoc } from "./doc-file";
import { applyNoticeFile, NOTICE_DIR_NAME, noticeDirs } from "./notice-share";
import { personId } from "./map";

export interface NoticePulseItem {
  id: string;
  name?: string;
  folder?: unknown;
  deleted?: unknown;
  eTag?: string;
  parentReference?: { id?: string; driveId?: string };
}

export interface NoticePulseHost {
  t: GraphTransport;
  state(): State;
  apply(fn: (d: State) => void): void;
  /** eigene Entra-ID */
  me(): string | undefined;
  syncNow(): void;
  log(text: string): void;
}

/** höchstens so viele Dateien je Takt gezielt lesen (mehr liest der volle Abgleich) */
const READS = 5;

/** Anzahl übernommener Benachrichtigungen an mich; -1 = voller Abgleich angestoßen */
export async function pulseNotices(h: NoticePulseHost, driveId: string, items: NoticePulseItem[]): Promise<number> {
  const s = h.state();
  const dirs = noticeDirs(s);
  const me = h.me();
  const known = (x: NoticePulseItem) => !!x.parentReference?.id && dirs.has(x.parentReference.id);
  const files = items.filter((x) => !x.deleted && !x.folder && /\.json$/i.test(x.name ?? "") && known(x) && x.name !== `${me}.json`);
  // neuer Ordner „hinweise“ bzw. Datei darin verschwunden: der volle Abgleich ordnet zu
  const fresh = items.some((x) => !x.deleted && x.folder && x.name === NOTICE_DIR_NAME && !dirs.has(x.id));
  const removed = items.some((x) => x.deleted && Object.values(s.noticeFiles ?? {}).some((f) => !!f[x.id]));
  if (fresh || removed || files.length > READS) {
    h.syncNow();
    return -1;
  }
  let got = 0;
  for (const x of files) {
    const pid = dirs.get(x.parentReference!.id!)!;
    const etag = s.noticeFiles?.[pid]?.[x.id]?.etag;
    if (etag && x.eTag && etag === x.eTag) continue;
    const parsed = await fetchDoc((req) => h.t.request(req), `/drives/${x.parentReference?.driveId ?? driveId}/items/${x.id}/content`).catch(() => null);
    if (!parsed?.ok) continue;
    const people = new Map(s.people.flatMap((p) => (p.graph?.id ? [[p.graph.id, p.id] as const] : [])));
    let n = 0;
    h.apply((d) => void (n = applyNoticeFile(d, pid as ID, { id: x.id, name: x.name!, eTag: x.eTag, parentReference: x.parentReference }, parsed.doc, me, (aad) => people.get(aad) ?? personId(aad))));
    got += n;
  }
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (files.length) h.log(`Puls: ${files.length} Hinweis-Dateien gemeldet, ${got} Benachrichtigungen an mich`);
  return got;
}
