// `.bergwork/personen.json` lesen und schreiben (domain/personen.ts) und was der Teambesitzer per Graph beheben kann:
// Kollegen ins Firmenteam aufnehmen, zum Besitzer machen, Besitzer per Teams-Chat um die Aufnahme bitten.
// Schreiben: immer auf die gerade gelesene Fassung (If-Match); hat jemand dazwischen geschrieben (412) bzw. legt die
// Datei gleichzeitig an (409), neu lesen und je Eintrag zusammenführen – höchstens viermal, dann beim nächsten Abgleich.

import { PERSONEN_FILE, parsePersonen, patchPersonen, type PersonenDoc } from "../domain/personen";
import type { PersonenEntry } from "../domain/types";
import type { GraphTransport } from "./types";
import { appLog, kurz } from "../platform/applog";
import { dateiOk, docLabel, fetchDoc, meldeUnlesbar } from "./doc-file";

const GRAPH_URL = "https://graph.microsoft.com/v1.0";

/** Pfad an der Hauptablage (`<driveId>/<itemId>`) */
export function personenPath(anchor: string): string {
  const [driveId, itemId] = anchor.split("/");
  return `/drives/${driveId}/items/${itemId}:/.bergwork/${PERSONEN_FILE}`;
}

export interface PersonenRead {
  etag?: string;
  /** null = Datei gibt es nicht (bzw. unbekannte Bauart); undefined = unverändert (gleicher ETag) */
  doc?: PersonenDoc | null;
  /** HTTP-Status, wenn nicht lesbar (403 = keine Rechte an der Hauptablage) */
  denied?: number;
  /** Datei gibt es nicht (404) */
  missing?: true;
}

/** Lesen; gleicher ETag = Inhalt nicht neu laden */
export async function readPersonen(t: GraphTransport, anchor: string, etag?: string): Promise<PersonenRead> {
  const meta = await t.request<{ id: string; eTag?: string; webUrl?: string; parentReference?: { driveId?: string } }>({ method: "GET", path: `${personenPath(anchor)}?$select=id,eTag,webUrl,parentReference` });
  if (meta.status === 404) return { doc: null, missing: true };
  if (meta.status < 200 || meta.status >= 300) return { denied: meta.status };
  if (etag && meta.body.eTag === etag) return { etag };
  const driveId = meta.body.parentReference?.driveId ?? anchor.split("/")[0];
  let parsed;
  try {
    parsed = await fetchDoc((req) => t.request(req), `/drives/${driveId}/items/${meta.body.id}/content`);
  } catch (error) {
    return { denied: (error as { status?: number }).status ?? 0 };
  }
  if (!parsed) return { doc: null, missing: true };
  const where = { file: "personen.json", label: docLabel("personen.json"), driveId, itemId: meta.body.id, webUrl: meta.body.webUrl }; // i18n-ignore (Dateiname)
  // von Hand unlesbar gemacht: wie „unbekannte Bauart“ – nie schreiben, Hinweis
  if (!parsed.ok) meldeUnlesbar(where, parsed.problem, parsed.detail);
  else dateiOk(where);
  const json: unknown = parsed.ok ? parsed.doc : null;
  return { etag: meta.body.eTag, doc: parsePersonen(json) };
}

export interface PersonenWrite {
  ok: boolean;
  status: number;
  etag?: string;
  doc?: PersonenDoc;
}

/**
 * Eintrag einer Person ändern (`fn` wie `patchPersonen`): lesen, anwenden, mit If-Match schreiben; 409/412 → neu lesen.
 * Unbekannte Bauart (neuere App) → nicht schreiben.
 */
export async function writePersonen(t: GraphTransport, anchor: string, aad: string, fn: (entry: PersonenEntry & Record<string, unknown>) => boolean | void): Promise<PersonenWrite> {
  const path = personenPath(anchor);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const read = await readPersonen(t, anchor);
    if (read.denied) return { ok: false, status: read.denied };
    if (read.doc === null && !read.missing) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "datei", "personen.json: unbekannte Bauart (neuere App) – nicht geschrieben");
      return { ok: false, status: 0 };
    }
    const remote = read.doc ?? null;
    const next = patchPersonen(remote, aad, fn);
    if (!next) return { ok: true, status: 200, ...(remote ? { doc: remote } : {}), ...(read.etag ? { etag: read.etag } : {}) };
    const headers: Record<string, string> = read.missing ? {} : { "if-match": read.etag ?? "*" };
    const res = await t.request<{ eTag?: string }>({
      method: "PUT",
      path: `${path}:/content${read.missing ? "?@microsoft.graph.conflictBehavior=fail" : ""}`,
      bodyText: JSON.stringify(next, null, 2),
      contentType: "application/json",
      headers,
    });
    if (res.status === 409 || res.status === 412) continue;
    const done = res.status >= 200 && res.status < 300;
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog(done ? "info" : "warn", "datei", `personen.json ${done ? "geschrieben" : `nicht geschrieben: HTTP ${res.status}`} (Eintrag ${kurz(aad)}${attempt ? `, ${attempt + 1} Versuche` : ""})`);
    return done ? { ok: true, status: res.status, etag: res.body?.eTag, doc: next } : { ok: false, status: res.status };
  }
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "datei", "personen.json ändert sich gerade (4× 409/412) – nächster Abgleich");
  return { ok: false, status: 412 };
}

// ---------------------------------------------------------------- Firmenteam (Teambesitzer)

export interface TeamMemberRow {
  id: string;
  userId?: string;
  roles?: string[];
}

/** Kollegen ins Team aufnehmen (TeamMember.ReadWrite.All, nur Besitzer); schon Mitglied (409) zählt als erledigt */
export async function addTeamMember(t: GraphTransport, teamId: string, aad: string, owner = false): Promise<{ ok: boolean; status: number }> {
  // außenwirkung: aufgenommene Person (Teams meldet „zum Team hinzugefügt“) – Teambesitzer klickt „Aufnehmen“ bei genau dieser Person
  const res = await t.request({
    method: "POST",
    path: `/teams/${teamId}/members`,
    body: { "@odata.type": "#microsoft.graph.aadUserConversationMember", roles: owner ? ["owner"] : [], "user@odata.bind": `${GRAPH_URL}/users('${aad}')` },
  });
  const ok = (res.status >= 200 && res.status < 300) || res.status === 409;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog(ok ? "info" : "warn", "team", `Aufnahme ins Firmenteam ${kurz(aad)}${owner ? " als Besitzer" : ""}: HTTP ${res.status}`);
  return { ok, status: res.status };
}

/** Mitglied zum Besitzer machen (bzw. aufnehmen und Besitzer, wenn noch nicht drin) */
export async function makeTeamOwner(t: GraphTransport, teamId: string, aad: string): Promise<{ ok: boolean; status: number }> {
  const list = await t.request<{ value: TeamMemberRow[] }>({ method: "GET", path: `/teams/${teamId}/members` });
  if (list.status < 200 || list.status >= 300) return { ok: false, status: list.status };
  const row = list.body.value.find((m) => m.userId === aad);
  if (!row) return addTeamMember(t, teamId, aad, true);
  // außenwirkung: Person wird Teambesitzer (Teams-Aktivität) – Nutzer klickt „Zum Besitzer machen“ bei genau dieser Person
  const res = await t.request({ method: "PATCH", path: `/teams/${teamId}/members/${row.id}`, body: { "@odata.type": "#microsoft.graph.aadUserConversationMember", roles: ["owner"] } });
  const ok = res.status >= 200 && res.status < 300;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog(ok ? "info" : "warn", "team", `Zum Teambesitzer ${kurz(aad)}: HTTP ${res.status}`);
  return { ok, status: res.status };
}

/**
 * Teams-Nachricht (1:1-Chat, Chat.ReadWrite) an eine Person: vorhandenen Chat nutzt Graph von selbst (gleiche
 * Mitglieder). Text als einfaches HTML.
 */
export async function chatTo(t: GraphTransport, me: string, to: string, text: string): Promise<{ ok: boolean; status: number }> {
  const member = (id: string) => ({ "@odata.type": "#microsoft.graph.aadUserConversationMember", roles: ["owner"], "user@odata.bind": `${GRAPH_URL}/users('${id}')` });
  // außenwirkung: Teambesitzer bekommen einen 1:1-Chat – Nutzer klickt „Aufnahme anfragen“ (Empfänger im Tooltip)
  const chat = await t.request<{ id: string }>({ method: "POST", path: "/chats", body: { chatType: "oneOnOne", members: [member(me), member(to)] } });
  if (chat.status < 200 || chat.status >= 300) return { ok: false, status: chat.status };
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // außenwirkung: Teambesitzer bekommen die Teams-Nachricht – Nutzer klickt „Aufnahme anfragen“ (Empfänger im Tooltip)
  const res = await t.request({ method: "POST", path: `/chats/${chat.body.id}/messages`, body: { body: { contentType: "html", content: text.split("\n").map((l) => `<p>${esc(l)}</p>`).join("") } } });
  const ok = res.status >= 200 && res.status < 300;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog(ok ? "info" : "warn", "team", `Nachricht an ${kurz(to)}: HTTP ${res.status}`);
  return { ok, status: res.status };
}
