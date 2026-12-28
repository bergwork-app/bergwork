// Gerätebericht über die Datenbibliothek (#340 hinter austauschbarer Schnittstelle, #344): je Gerät eine Datei
// `berg:work-Daten/geraete/<Geräte-ID>.json`. Ohne Datenbibliothek gibt es keine Berichte – schreiben tut nichts,
// lesen liefert eine leere Liste (die Team-Sicht zeigt dann „—“). Kein Spiegel nach `.bergwork/`: Berichte sind neu,
// ältere Fassungen kennen sie nicht.

import { DATEN_GERAETE, type Datenbibliothek } from "./datenbibliothek";
import type { GraphTransport } from "./types";

export interface GeraeteBericht {
  deviceId: string;
  /** Inhalt, wie das Gerät ihn geschrieben hat (Bauart bestimmt #340) */
  bericht: Record<string, unknown>;
  /** zuletzt geschrieben (laut Microsoft 365) */
  at?: string;
}

/** Austauschbare Schnittstelle für #340 (heute: Datenbibliothek; später z. B. eine SharePoint-Liste) */
export interface GeraeteBerichtSpeicher {
  /** eigenen Bericht schreiben; `false` = keine Datenbibliothek bzw. nicht geschrieben */
  schreibeBericht(deviceId: string, bericht: Record<string, unknown>): Promise<boolean>;
  /** alle Berichte; ohne Datenbibliothek leer */
  leseBerichte(): Promise<GeraeteBericht[]>;
}

const ok = (s: number) => s >= 200 && s < 300;
/** Geräte-ID als Dateiname (zufällige Kennung aus graph/personen-sync.ts `deviceKey`) */
const dateiName = (id: string) => `${id.replace(/[^A-Za-z0-9_-]/g, "_")}.json`;

export function geraeteBerichte(daten: Datenbibliothek): GeraeteBerichtSpeicher {
  // Inhalt je Datei nur bei neuem ETag lesen (#340: Liste je Lesen eine Anfrage, Inhalte nur, was sich geändert hat)
  const bekannt = new Map<string, { etag: string; bericht: GeraeteBericht }>();
  return {
    async schreibeBericht(deviceId, bericht) {
      const t = daten.roh();
      const drive = daten.driveId();
      if (!t || !drive) return false;
      const res = await t.request({ method: "PUT", path: `/drives/${drive}/root:/${DATEN_GERAETE}/${dateiName(deviceId)}:/content`, bodyText: JSON.stringify({ format: 1, deviceId, ...bericht }), contentType: "application/json" });
      return ok(res.status);
    },
    async leseBerichte() {
      const t: GraphTransport | undefined = daten.roh();
      const drive = daten.driveId();
      if (!t || !drive) return [];
      const list = await t.request<{ value?: { id: string; name: string; eTag?: string; lastModifiedDateTime?: string; file?: unknown }[] }>({ method: "GET", path: `/drives/${drive}/root:/${DATEN_GERAETE}:/children?$top=999&$select=id,name,eTag,lastModifiedDateTime,file` });
      if (!ok(list.status)) return [];
      const out: GeraeteBericht[] = [];
      for (const x of list.body.value ?? []) {
        if (!x.file || !/\.json$/i.test(x.name)) continue;
        const schon = x.eTag ? bekannt.get(x.id) : undefined;
        if (schon && schon.etag === x.eTag) {
          out.push(schon.bericht);
          continue;
        }
        // kodierung-ok: eigene JSON-Datei der App in der Datenbibliothek (immer UTF-8)
        const res = await t.request<string>({ method: "GET", path: `/drives/${drive}/items/${x.id}/content`, responseType: "text" });
        if (!ok(res.status) || typeof res.body !== "string") continue;
        try {
          const doc = JSON.parse(res.body) as Record<string, unknown>;
          const b: GeraeteBericht = { deviceId: typeof doc.deviceId === "string" ? doc.deviceId : x.name.replace(/\.json$/i, ""), bericht: doc, ...(x.lastModifiedDateTime ? { at: x.lastModifiedDateTime } : {}) };
          if (x.eTag) bekannt.set(x.id, { etag: x.eTag, bericht: b });
          out.push(b);
        } catch {
          // von Hand kaputt: auslassen
        }
      }
      return out;
    },
  };
}
