// Beitreten mit eigener Einrichtung: lesen, sichern, Vorschläge an den Verwalter (domain/setup-join.ts, Rückmeldung
// 23.11.2026: was gilt, wenn jemand im Team schon anders eingerichtet hat).
// - Sicherung: `einrichtung-sicherung-<Zeit>.json` im eigenen OneDrive-App-Ordner (nur ich lese und schreibe dort).
// - Vorschläge: `.bergwork/vorschlaege.json` der Hauptablage, ein Eintrag je Person (Lesen, Ändern, If-Match), nur das
//   Verwalter-Gerät liest die Datei.

import type { SetupProposal, StorageLocation } from "../domain/types";
import type { GraphTransport } from "./types";
import { APP_FOLDER_FALLBACK } from "./docs";
import type { SetupDocLike } from "../domain/setup-join";
import { setupPath } from "./pull";

const APPROOT = "/me/drive/special/approot:";

const parse = <T,>(body: unknown): T | null => {
  try {
    return (typeof body === "string" ? JSON.parse(body) : body) as T;
  } catch {
    return null;
  }
};

/** Ganze Einrichtungsdatei eines Orts (`<driveId>/<itemId>`); null = keine bzw. nicht lesbar */
export async function readSetupDoc(t: GraphTransport, anchor: string): Promise<SetupDocLike | null> {
  // auch an einer Bibliotheks- bzw. Team-Wurzel gefunden (`team:`, `root:`, graph/pull.ts `findRival`)
  const path = setupPath(anchor, "work");
  if (!path) return null;
  // kodierung-ok: eigene JSON-Datei der App (.bergwork/einrichtung.json, immer UTF-8)
  const res = await t.request<string>({ method: "GET", path: `${path}:/content`, responseType: "text" });
  if (res.status !== 200) return null;
  return parse<SetupDocLike>(res.body);
}

/**
 * Eigene Einrichtung sichern, bevor man einer anderen beitritt. Neue Datei je Sicherung (nie überschreiben); App-Ordner
 * lehnt ab (400): Ersatzordner wie graph/exec.ts. Liefert den Pfad; wirft, wenn nicht gesichert werden konnte – dann
 * wird nicht beigetreten.
 */
export async function backupSetup(t: GraphTransport, doc: unknown, now = new Date()): Promise<string> {
  const stamp = now.toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const name = `einrichtung-sicherung-${stamp}.json`; // i18n-ignore (Dateiname)
  const body = JSON.stringify({ ...(doc as object), backup: { at: now.toISOString() } }, null, 2);
  for (const base of [APPROOT, `/me/drive/root:/${APP_FOLDER_FALLBACK}`]) {
    const path = `${base}/${name}`;
    const res = await t.request({ method: "PUT", path: `${path}:/content?@microsoft.graph.conflictBehavior=rename`, bodyText: body, contentType: "application/json" });
    if (res.status === 400 && base === APPROOT) continue;
    if (res.status >= 200 && res.status < 300) return path;
    throw new Error(`HTTP ${res.status}`);
  }
  throw new Error("HTTP 400");
}

/** Gesicherte Einrichtung lesen (Wiederherstellen) */
export async function readBackup(t: GraphTransport, path: string): Promise<SetupDocLike | null> {
  // kodierung-ok: eigene JSON-Datei der App (Sicherung der Einrichtung, immer UTF-8)
  const res = await t.request<string>({ method: "GET", path: `${path}:/content`, responseType: "text" });
  if (res.status !== 200) return null;
  const doc = parse<SetupDocLike & { backup?: unknown }>(res.body);
  if (!doc) return null;
  delete doc.backup;
  return doc;
}

interface ProposalDoc {
  format: 1;
  proposals: Record<string, Omit<SetupProposal, "itemId">>;
}

const proposalPath = (st: StorageLocation) => `/drives/${st.driveId}/items/${st.itemId}:/.bergwork/vorschlaege.json`;

/** vorschlaege.json lesen, ändern, bedingt schreiben (If-Match; neu nur, wenn es sie noch nicht gibt) */
async function updateProposals(t: GraphTransport, st: StorageLocation, change: (doc: ProposalDoc) => void | false): Promise<void> {
  const path = proposalPath(st);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const meta = await t.request<{ eTag?: string }>({ method: "GET", path: `${path}?$select=id,eTag` });
    let doc: ProposalDoc = { format: 1, proposals: {} };
    if (meta.status === 200) {
      // kodierung-ok: eigene JSON-Datei der App (Vorschläge, immer UTF-8)
      const res = await t.request<string>({ method: "GET", path: `${path}:/content`, responseType: "text" });
      const read = parse<ProposalDoc>(res.body);
      // Bauart einer neueren App-Fassung: nicht anfassen (domain/doc-format.ts)
      if (typeof (read as { format?: unknown } | null)?.format === "number" && (read as { format: number }).format > 1) throw new Error("newer");
      if (read && typeof read.proposals === "object" && read.proposals) doc = { ...read, proposals: { ...read.proposals } };
    } else if (meta.status !== 404) throw new Error(`HTTP ${meta.status}`);
    // nichts zu ändern (z. B. inzwischen neu vorgeschlagen): nicht schreiben
    if (change(doc) === false) return;
    const put = await t.request({
      method: "PUT",
      path: meta.status === 404 ? `${path}:/content?@microsoft.graph.conflictBehavior=fail` : `${path}:/content`,
      bodyText: JSON.stringify(doc, null, 1),
      contentType: "application/json",
      headers: meta.status === 404 ? undefined : { "if-match": meta.body.eTag ?? "*" },
    });
    if (put.status === 412 || put.status === 409) continue;
    if (put.status >= 300) throw new Error(`HTTP ${put.status}`);
    return;
  }
  throw new Error("busy");
}

/** Vorschlag an den Verwalter (je Person ein Eintrag; ein neuer ersetzt den eigenen älteren) */
export async function sendProposal(t: GraphTransport, st: StorageLocation, p: Omit<SetupProposal, "itemId">, key: string): Promise<void> {
  await updateProposals(t, st, (doc) => void (doc.proposals[key] = p));
}

/** Vorschlag erledigt (übernommen oder verworfen) */
export async function closeProposal(t: GraphTransport, st: StorageLocation, key: string): Promise<void> {
  await updateProposals(t, st, (doc) => void delete doc.proposals[key]);
}

/**
 * Einzelne Punkte erledigt: der Eintrag der Person bekommt den Rest (`rest` null = Eintrag weg). Hat sie inzwischen neu
 * vorgeschlagen (anderer Zeitpunkt), bleibt ihr neuer Vorschlag unberührt – er erscheint beim nächsten Abgleich.
 */
export async function settleProposal(t: GraphTransport, st: StorageLocation, seen: SetupProposal, rest: SetupProposal | null): Promise<void> {
  await updateProposals(t, st, (doc) => {
    const now = doc.proposals[seen.itemId];
    if (!now || now.at !== seen.at) return false;
    if (!rest) delete doc.proposals[seen.itemId];
    else doc.proposals[seen.itemId] = { ...now, values: rest.values, labels: rest.labels };
  });
}

export { pullProposals } from "./pull";
