// Geteilte Bergwork-Dateien lesen – eine Stelle für Abgleich und Schreiben (Rückmeldung 24.11.2026, domain/doc-read.ts):
// Inhalt als Bytes holen (UTF-8 mit BOM, UTF-16 aus dem Windows-Editor), als JSON-Objekt prüfen. Unlesbar heißt: nie
// schreiben, der bekannte Stand bleibt, Hinweis mit Auswegen „Letzte gültige Fassung wiederherstellen“ (Versionsverlauf
// von OneDrive/SharePoint), „Im Browser öffnen“, „Neu aus Microsoft 365 laden“. Ungültige Felder: Hinweis (Warnung),
// der Rest gilt.

import { checkDoc, parseDocBase64, type DocParse, type DocProblem } from "../domain/doc-read";

export { checkDoc };
// über die Fassade wie alle anderen: importiert dieser (nachgeladene) Baustein platform/activity direkt, trennt der
// Bundler die Fassade von der Umsetzung und legt sie mit doc-read in eine zusätzliche Startdatei
import { behoben, melde, type HinweisAktion } from "../platform/hinweise";
import { appLog, kurz } from "../platform/applog";
import { t as tr } from "../i18n";
import type { GraphRequest, GraphResponse, GraphTransport } from "./types";
import { ok } from "./util";

/** Inhalt einer Bergwork-Datei holen und prüfen; `null` = Datei gibt es nicht (404) */
export async function fetchDoc(request: (req: GraphRequest) => Promise<GraphResponse<unknown>>, contentPath: string): Promise<DocParse | null> {
  const req: GraphRequest = { method: "GET", path: contentPath, responseType: "base64" };
  const res = await request(req);
  if (res.status === 404) return null;
  // wie alle Leser: GraphError (Drosselung, Anmeldung, Rechte behandeln die Wächter des Abgleichs)
  ok(res, req);
  const body = res.body;
  // Transporte, die JSON schon zerlegt liefern (ältere Tests): gilt als gelesen
  if (body && typeof body === "object") return { ok: true, doc: body as Record<string, unknown> };
  return parseDocBase64(typeof body === "string" ? body : "");
}

/** Welche Datei, wo (für Hinweis, Auswege und Protokoll) */
export interface DocWhere {
  /** Dateiname (`projekt.json`) */
  file: string;
  /** für den Hinweis (Projektname, „Einrichtung“) */
  label: string;
  driveId?: string;
  itemId?: string;
  webUrl?: string;
}

/** Bezeichnung einer Bergwork-Datei für Hinweise */
export function docLabel(file: string, name?: string): string {
  if (file === "projekt.json") return tr("hw.file.project", { name: name ?? "" });
  if (file === "einrichtung.json") return tr("hw.file.setup");
  if (file === "einstellungen.json") return tr("hw.file.personal");
  if (file === "zeiten.json") return tr("hw.file.time");
  if (file === "termine.json" || file === "mails.json" || file === "index.json") return tr("hw.file.links", { name: name ?? "" });
  if (file === "wegweiser.json") return tr("hw.file.sign");
  if (file === "ansichten.json" || file === "chat.json") return tr("hw.file.views");
  if (file === "mitarbeiter.json") return tr("hw.file.roster");
  if (file === "personen.json") return tr("hw.file.people");
  if (file === "projekt-team.json") return tr("hw.file.project", { name: name ?? "" });
  if (file === "ablagen.json") return tr("hw.file.storage");
  if (file === "geloescht.json") return tr("hw.file.deleted");
  return tr("hw.file.other", { name: file });
}


const keyOf = (w: DocWhere) => `datei:${w.itemId ?? `${w.file}:${w.label}`}`;

/** Wiederherstellen über die Sitzung (lazy, wie ui/Hinweis.tsx) */
const restoreAction = (w: DocWhere): HinweisAktion[] =>
  w.driveId && w.itemId
    ? [
        {
          label: tr("hw.datei.restore"),
          run: async () => {
            const [{ graphSync }, { toast }] = await Promise.all([import("./boot"), import("../store/ui")]);
            const r = await graphSync()
              ?.restoreDoc(w)
              .catch(() => undefined);
            toast(r ? tr("hw.datei.restored", { at: r.at ? new Date(r.at).toLocaleString() : "" }) : r === null ? tr("hw.datei.noValidVersion") : tr("hw.datei.restoreFailed"));
          },
        },
      ]
    : [];

/** „Erneut versuchen“: nach dem Ändern im Editor gleich neu lesen */
const recheck = () => import("./boot").then((m) => m.graphSync()?.recheckDocs());

/** Datei unlesbar (leer, kaputt, kein Objekt): Hinweis „bekannter Stand gilt, nichts überschrieben“ */
export function meldeUnlesbar(w: DocWhere, problem: DocProblem, detail: string) {
  melde({
    key: keyOf(w),
    bereich: "abgleich",
    was: tr("hw.datei.unreadable", { name: w.label }),
    protokoll: tr("hw.datei.unreadable", { name: `${w.file} ${kurz(w.itemId)}` }),
    warum: tr(`hw.datei.problem.${problem}` as "hw.datei.problem.syntax"),
    wer: "du",
    ziel: { art: "datei", name: w.file, ...(w.webUrl ? { webUrl: w.webUrl } : {}) },
    aktionen: restoreAction(w),
    erneut: recheck,
    detail: `${w.file}: ${detail}`,
  });
}

/** Einzelne Felder ungültig (falscher Typ, fehlendes Pflichtfeld): dort gilt der bekannte Wert, der Rest ist übernommen */
export function meldeUngueltig(w: DocWhere, invalid: string[]) {
  if (!invalid.length) return void behoben(keyOf(w));
  const shown = invalid.slice(0, 3).join(", ") + (invalid.length > 3 ? ` +${invalid.length - 3}` : "");
  melde({
    key: keyOf(w),
    bereich: "abgleich",
    schwere: "warnung", // i18n-ignore (Fachwert)
    was: tr("hw.datei.invalid", { name: w.label }),
    protokoll: tr("hw.datei.invalid", { name: `${w.file} ${kurz(w.itemId)}` }),
    warum: shown,
    wer: "du",
    ziel: { art: "datei", name: w.file, ...(w.webUrl ? { webUrl: w.webUrl } : {}) },
    aktionen: restoreAction(w),
    erneut: recheck,
    detail: `${w.file}: ${invalid.join(", ")}`,
  });
}

/** Datei wieder in Ordnung (gelesen bzw. geschrieben) */
export const dateiOk = (w: DocWhere) => behoben(keyOf(w));

interface GVersion {
  id: string;
  lastModifiedDateTime?: string;
}

/**
 * Jüngste gültige frühere Fassung aus dem Versionsverlauf wiederherstellen (die aktuelle bleibt dort erhalten).
 * Liefert deren Zeitpunkt bzw. `null`, wenn es keine gibt (Versionsverlauf aus, nur kaputte Fassungen).
 */
export async function restoreLastValid(t: GraphTransport, driveId: string, itemId: string): Promise<{ at?: string } | null> {
  const base = `/drives/${driveId}/items/${itemId}`;
  const listReq: GraphRequest = { method: "GET", path: `${base}/versions` };
  const list = await t.request<{ value?: GVersion[] }>(listReq);
  ok(list, listReq);
  const versions = [...(list.body?.value ?? [])].sort((a, b) => (b.lastModifiedDateTime ?? "").localeCompare(a.lastModifiedDateTime ?? ""));
  // die erste ist die aktuelle (unlesbare) Fassung
  for (const v of versions.slice(1, 30)) {
    const parsed = await fetchDoc((req) => t.request(req), `${base}/versions/${encodeURIComponent(v.id)}/content`).catch(() => null);
    if (!parsed?.ok) continue;
    const restoreReq: GraphRequest = { method: "POST", path: `${base}/versions/${encodeURIComponent(v.id)}/restoreVersion` };
    ok(await t.request(restoreReq), restoreReq);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "datei", `Fassung ${v.id} vom ${v.lastModifiedDateTime ?? "?"} wiederhergestellt`);
    return { at: v.lastModifiedDateTime };
  }
  return null;
}
