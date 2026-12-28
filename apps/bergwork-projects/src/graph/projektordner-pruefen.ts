// #357: Fehlt ein Projektordner beim Lesen der Hauptablage (graph/map.ts `folderVanished`), ist er entweder in Microsoft 365
// gelöscht oder liegt nur nicht mehr dort (Tiefe der Projekte geändert, in SharePoint woandershin verschoben). Eine
// Leseanfrage auf seine ID entscheidet: 404 → gelöscht, Projekt bleibt aktiv mit „in Microsoft 365 gelöscht“; vorhanden →
// wie bisher archiviert (der Ordner ist kein Projekt der Hauptablage mehr, kommt er zurück, ist es wieder aktiv).
// Nicht zu klären (offline, gedrosselt): beim nächsten Abgleich erneut.

import type { ID, State } from "../domain/types";
import { ordnerUngeprueft } from "../domain/ordner-geloescht";
import { appLog, kurz } from "../platform/applog";
import type { GraphTransport } from "./types";

export async function projektordnerPruefen(t: GraphTransport, s: State, apply: (fn: (d: State) => void) => void, now = Date.now()): Promise<{ geloescht: ID[]; woanders: ID[] }> {
  const geloescht: ID[] = [];
  const woanders: ID[] = [];
  for (const p of s.projects.filter(ordnerUngeprueft).slice(0, 20)) {
    const x = p.graph!.extra!;
    const res = await t.request({ method: "GET", path: `/drives/${x.driveId}/items/${x.folderId}?$select=id` }).catch(() => null);
    if (res?.status === 404) geloescht.push(p.id);
    else if (res && res.status >= 200 && res.status < 300) woanders.push(p.id);
  }
  if (!geloescht.length && !woanders.length) return { geloescht, woanders };
  const at = new Date(now).toISOString();
  apply((d) => {
    for (const p of d.projects) {
      if (!ordnerUngeprueft(p)) continue;
      if (geloescht.includes(p.id)) p.ordnerGeloeschtAt = at;
      // nicht gelöscht, nur nicht mehr in der Hauptablage: wie bis 0.1.82 archivieren (`folderBack` holt es zurück)
      else if (woanders.includes(p.id)) p.archived = true;
    }
  });
  // i18n-ignore (Protokoll, nicht für Nutzer; ohne Namen und Pfade)
  if (geloescht.length) appLog("warn", "ablage", `Projektordner in Microsoft 365 gelöscht (404): ${geloescht.map(kurz).join(" ")} – Projekte bleiben aktiv`);
  // i18n-ignore (Protokoll, nicht für Nutzer; ohne Namen und Pfade)
  if (woanders.length) appLog("info", "ablage", `Projektordner nicht mehr in der Hauptablage, aber vorhanden: ${woanders.map(kurz).join(" ")} – archiviert`);
  return { geloescht, woanders };
}
