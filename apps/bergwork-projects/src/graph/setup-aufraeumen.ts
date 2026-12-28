// Zweite, alte Einrichtung aufräumen (0.1.21; Zwischenzustand Martin: erst eine Ebene zu hoch selbst eingerichtet,
// dann Florians Einrichtung beigetreten – interne Notiz voraussetzungen). Nur auf ausdrücklichen Knopfdruck
// mit Rückfrage, nie still, nichts wird gelöscht: Die alte `einrichtung.json` wird archiviert (umbenannt in
// `einrichtung.alt-<Datum>.json`, bleibt im Ordner und in der Versionsgeschichte), ein Wegweiser der Bibliothek, der
// auf sie zeigt, zeigt danach auf die gültige Einrichtung. Projektordner und Dateien bleiben unberührt.

import type { GraphTransport } from "./types";
import { appLog, kurz } from "../platform/applog";

export interface AufraeumErgebnis {
  ok: boolean;
  /** neuer Name der archivierten Datei */
  archiv?: string;
  /** Wegweiser auf die gültige Einrichtung umgestellt */
  wegweiser?: boolean;
  status?: number;
}

/** `<driveId>/<itemId>` → Teile */
const split = (anchor: string) => anchor.split("/") as [string, string];

export async function archiveRivalSetup(t: GraphTransport, rival: string, valid: string, company: string | undefined, now = new Date()): Promise<AufraeumErgebnis> {
  if (!rival.includes("/") || !valid.includes("/") || rival === valid) return { ok: false };
  const [driveId, itemId] = split(rival);
  const file = await t.request<{ id: string; name: string }>({ method: "GET", path: `/drives/${driveId}/items/${itemId}:/.bergwork/einrichtung.json?$select=id,name` });
  if (file.status === 404) return { ok: true };
  if (file.status < 200 || file.status >= 300) return { ok: false, status: file.status };
  // i18n-ignore (Dateiname)
  const archiv = `einrichtung.alt-${now.toISOString().slice(0, 10)}.json`;
  const renamed = await t.request({ method: "PATCH", path: `/drives/${driveId}/items/${file.body.id}`, body: { name: archiv, "@microsoft.graph.conflictBehavior": "rename" } });
  if (renamed.status < 200 || renamed.status >= 300) return { ok: false, status: renamed.status };
  // Wegweiser der Bibliothek, der auf die alte Einrichtung zeigt: auf die gültige umstellen (sonst landeten neue Kollegen dort)
  let wegweiser = false;
  // kodierung-ok: eigene JSON-Datei der App (.bergwork/wegweiser.json)
  const sign = await t.request<string>({ method: "GET", path: `/drives/${driveId}/root:/.bergwork/wegweiser.json:/content`, responseType: "text" });
  if (sign.status >= 200 && sign.status < 300) {
    let json: { einrichtung?: { driveId?: string; itemId?: string } } & Record<string, unknown> = {};
    try {
      json = JSON.parse(typeof sign.body === "string" ? sign.body : JSON.stringify(sign.body));
    } catch {
      json = {};
    }
    if (json.einrichtung?.driveId === driveId && json.einrichtung?.itemId === itemId) {
      const [vd, vi] = split(valid);
      const next = { ...json, format: 1, einrichtung: { driveId: vd, itemId: vi }, ...(company ? { company } : {}) };
      const put = await t.request({ method: "PUT", path: `/drives/${driveId}/root:/.bergwork/wegweiser.json:/content`, bodyText: JSON.stringify(next), contentType: "application/json" });
      wegweiser = put.status >= 200 && put.status < 300;
    }
  }
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "einrichtung", `alte Einrichtung ${kurz(itemId)} archiviert als ${archiv}${wegweiser ? ", Wegweiser umgestellt" : ""} (nichts gelöscht)`);
  return { ok: true, archiv, wegweiser };
}
