// „Projekt löschen…“ in Microsoft 365 (domain/project-delete.ts): direkt aus dem Dialog, nicht über die Warteschlange –
// ein bestätigtes Löschen soll jetzt geschehen oder sichtbar scheitern, nicht Stunden später still nachlaufen. Jeder
// Schritt meldet sein Ergebnis; 404 heißt „schon weg“ und gilt als erledigt.
//
// - Projektordner: DELETE am Ordner → Papierkorb der Bibliothek (93 Tage wiederherstellbar), samt `.bergwork/`.
// - Planner-Plan: DELETE mit If-Match (Planner hat keinen Papierkorb – nur angekreuzt).
// - Outlook-Ordner: DELETE → „Gelöschte Elemente“.
// - Teams-Kanal: DELETE, nur mit `Channel.Delete.All` (optionale Stufe der IT-Freigabe) und nach zweiter Rückfrage;
//   Teambesitzer können ihn 30 Tage lang in Teams wiederherstellen.
// - `.bergwork/geloescht.json` an der Hauptablage: lesen, je Eintrag zusammenführen, bedingt schreiben (If-Match, neu nur
//   wenn es sie nicht gibt); 409/412 → von vorn. Neuere Bauart bzw. `minApp` über dieser Fassung: nie schreiben.

import type { ID, ProjectDeletion, State } from "../domain/types";
import { deleteParts, deletionEntry, effectiveChoice, folderPlace, mergeDeletion, parseDeletions, projectChannel, projectMailFolders, type DeletePartKey, type FolderInfo } from "../domain/project-delete";
import { detachProjects, folderKeys, markReleased } from "../domain/release-project";
import { t as tr } from "../i18n";
import { compareVersions, currentAppVersion } from "../domain/doc-format";
import type { GraphRequest, GraphResponse, GraphTransport } from "./types";
import { deletionsPath } from "./deletions-file";
import { docLabel, fetchDoc, meldeUnlesbar } from "./doc-file";
import { appLog, etagWechsel, kurz } from "../platform/applog";

export interface StepResult {
  ok: boolean;
  /** HTTP-Status (0 = keine Verbindung) */
  status: number;
}

const done = (status: number): StepResult => ({ ok: (status >= 200 && status < 300) || status === 404, status });

async function call(t: GraphTransport, req: GraphRequest): Promise<GraphResponse> {
  try {
    return await t.request(req);
  } catch {
    return { status: 0, headers: {}, body: undefined };
  }
}

/** Projektordner in den Papierkorb der Bibliothek */
export async function deleteDriveFolder(t: GraphTransport, driveId: string, folderId: string): Promise<StepResult> {
  return done((await call(t, { method: "DELETE", path: `/drives/${driveId}/items/${folderId}` })).status);
}

/** Größe des Projektordners (Bytes) für den Dialog; unbekannt → undefined */
export async function driveFolderSize(t: GraphTransport, driveId: string, folderId: string): Promise<number | undefined> {
  const res = await call(t, { method: "GET", path: `/drives/${driveId}/items/${folderId}?$select=id,size` });
  return res.status === 200 ? (res.body as { size?: number } | undefined)?.size : undefined;
}

/** Planner-Plan löschen (ETag frisch lesen; ändert ihn jemand dazwischen, erneut) */
export async function deletePlan(t: GraphTransport, planId: string): Promise<StepResult> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const plan = await call(t, { method: "GET", path: `/planner/plans/${planId}` });
    if (plan.status !== 200) return done(plan.status);
    const etag = (plan.body as { "@odata.etag"?: string } | undefined)?.["@odata.etag"] ?? "*";
    const res = await call(t, { method: "DELETE", path: `/planner/plans/${planId}`, headers: { "if-match": etag } });
    if (res.status === 412 || res.status === 409) continue;
    return done(res.status);
  }
  return { ok: false, status: 412 };
}

/** Teams-Kanal löschen (braucht `Channel.Delete.All`; ohne: 403) */
export async function deleteChannel(t: GraphTransport, teamId: string, channelId: string): Promise<StepResult> {
  return done((await call(t, { method: "DELETE", path: `/teams/${teamId}/channels/${channelId}` })).status);
}

/** Outlook-Ordner in „Gelöschte Elemente“ (`base`: `/me` bzw. `/users/<Adresse>`) */
export async function deleteMailFolder(t: GraphTransport, base: string, folderId: string): Promise<StepResult> {
  return done((await call(t, { method: "DELETE", path: `${base}/mailFolders/${folderId}` })).status);
}

export type DeletionWrite = { ok: true; etag?: string; entries: Record<ID, ProjectDeletion> } | { ok: false; status: number; reason: "offline" | "denied" | "newer" | "busy" | "failed" };

/** Eintrag in die Teamdatei schreiben (lesen, zusammenführen, bedingt schreiben) */
export async function writeDeletion(t: GraphTransport, anchor: string, entry: ProjectDeletion, now = new Date()): Promise<DeletionWrite> {
  const path = deletionsPath(anchor);
  const ort = kurz(anchor);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const meta = await call(t, { method: "GET", path: `${path}?$select=id,eTag` });
    if (meta.status === 0) return { ok: false, status: 0, reason: "offline" };
    if (meta.status !== 200 && meta.status !== 404) return { ok: false, status: meta.status, reason: meta.status === 403 ? "denied" : "failed" };
    const item = meta.status === 200 ? (meta.body as { eTag?: string }) : null;
    let doc: Record<string, unknown> | null = null;
    if (item) {
      // Bytes (BOM, UTF-16), graph/doc-file.ts; von Hand unlesbar gemacht: Hinweis, nie überschreiben (unten)
      const parsed = await fetchDoc((req) => call(t, req), `${path}:/content`).catch((error: unknown) => ({ failed: (error as { status?: number }).status ?? 0 }));
      if (!parsed) continue;
      if ("failed" in parsed) return { ok: false, status: parsed.failed, reason: parsed.failed === 0 ? "offline" : "failed" };
      if (parsed.ok) doc = parsed.doc;
      else meldeUnlesbar({ file: "geloescht.json", label: docLabel("geloescht.json") }, parsed.problem, parsed.detail); // i18n-ignore (Dateiname)
      // unlesbar oder von einer neueren Fassung: nie überschreiben (Inhalt ginge verloren)
      const own = currentAppVersion();
      const newer = !doc || typeof doc !== "object" || (typeof doc.format === "number" && doc.format > 1) || (typeof doc.minApp === "string" && !!own && compareVersions(doc.minApp, own) > 0);
      if (newer || !parseDeletions(doc)) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("warn", "datei", `geloescht.json ${ort} nicht geschrieben: unlesbar oder neuere Fassung`);
        return { ok: false, status: 200, reason: "newer" };
      }
    }
    const next = mergeDeletion(doc, entry, now);
    const put = await call(t, {
      method: "PUT",
      path: item ? `${path}:/content` : `${path}:/content?@microsoft.graph.conflictBehavior=fail`,
      bodyText: JSON.stringify(next, null, 1),
      contentType: "application/json",
      headers: item ? { "if-match": item.eTag ?? "*" } : undefined,
    });
    if (put.status === 409 || put.status === 412) continue;
    if (put.status < 200 || put.status >= 300) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "datei", `geloescht.json ${ort} nicht geschrieben: HTTP ${put.status}`);
      return { ok: false, status: put.status, reason: put.status === 0 ? "offline" : put.status === 403 ? "denied" : "failed" };
    }
    const etag = (put.body as { eTag?: string } | undefined)?.eTag;
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "datei", `geloescht.json ${ort} ${item ? "geschrieben" : "angelegt"} ETag ${etagWechsel(item?.eTag, etag)}, Projekt ${kurz(entry.id)}, Teile ${entry.parts.join(",") || "–"}${attempt ? `; ${attempt + 1} Versuche (409/412)` : ""}`);
    return { ok: true, etag, entries: parseDeletions(next) ?? {} };
  }
  return { ok: false, status: 412, reason: "busy" };
}

// ---------------------------------------------------------------- Ablauf (Dialog → features/projects/delete.ts)

export interface DeleteContext {
  state: () => State;
  /** Microsoft 365 (null = nicht angemeldet bzw. ohne Konto) */
  transport: GraphTransport | null;
  /** nur lokal ändern (kein Abgleich → keine Löschaufträge für Aufgaben, Dateien, Mails) */
  apply: (fn: (d: State) => void) => void;
  /** Änderung, die dem Konto folgt (Merker „nicht mehr als Projekt führen“) */
  mutate: (label: string, fn: (d: State) => void) => void;
  /** Projektordner auf der Platte (Rust `files_trash_project`); fehlt = keine Platte (Web, Handy) */
  trashOnDisk?: (path: string, permanent: boolean) => Promise<{ ok: true; purged: boolean } | { ok: false; reason: string }>;
  /** Berechtigung `Channel.Delete.All` erteilt (domain/project-delete.ts `mayDeleteChannels`); fehlt = nein */
  channelDelete?: boolean;
}

export interface DeleteOutcome {
  /** nichts gelöscht */
  stopped?: { kind: "offline" | "noAccount" | "folder"; /** Grund vom System (Rust) */ reason?: string; /** HTTP-Status (Microsoft 365) */ status?: number };
  /** Teile, die nicht gingen (der Rest ist gelöscht) */
  failed: DeletePartKey[];
  /** Ordner endgültig (kein Papierkorb) */
  purged?: boolean;
  /** Teamdatei nicht geschrieben: Kollegen sehen nur „Ordner fehlt“ */
  noRecord?: boolean;
  /** tatsächlich gelöscht */
  done: DeletePartKey[];
}

/**
 * Projekt löschen. Reihenfolge: zuerst der Ordner (geht er nicht, wird sonst nichts gelöscht – das Projekt bliebe),
 * dann der Eintrag in der Teamdatei, dann Outlook-Ordner und Plan; zuletzt hier lösen. `permanent` = „endgültig“
 * bestätigt (ohne fallen Plan und Ordner ohne Papierkorb weg – Lösch-Bremse).
 */
export async function runProjectDelete(ctx: DeleteContext, projectId: ID, chosen: ReadonlySet<DeletePartKey>, folder: FolderInfo | null, permanent: boolean, now = new Date()): Promise<DeleteOutcome> {
  const s = ctx.state();
  const p = s.projects.find((x) => x.id === projectId);
  if (!p) return { failed: [], done: [] };
  const choice = effectiveChoice(deleteParts(s, p, folder, { channelDelete: ctx.channelDelete }), chosen);
  if (!permanent) {
    choice.delete("plan");
    choice.delete("channel");
    if (!folder?.bin) {
      choice.delete("folder");
      choice.delete("data");
    }
  }
  const place = folderPlace(s, p);
  const t = ctx.transport;
  // ohne Microsoft-365-Anbindung (Beispieldaten, nur Netzlaufwerk): dort nichts
  const m365 = !!s.graph;
  const needsGraph = m365 && ((place.kind === "graph" && choice.has("folder")) || choice.has("plan") || choice.has("outlook") || choice.has("channel"));
  // i18n-ignore-start (Protokoll, nicht für Nutzer)
  const ids = `Projekt ${kurz(p.id)}`;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "projekt-loeschen", `${ids}: gewählt ${[...choice].sort().join(",") || "–"}, Ordner ${place.kind}${folder ? (folder.bin ? " mit Papierkorb" : " ohne Papierkorb") : ""}`);
  const stop = (kind: "offline" | "noAccount" | "folder", log: string, why: { reason?: string; status?: number } = {}): DeleteOutcome => {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "projekt-loeschen", `${ids}: nichts gelöscht – ${log}`);
    return { stopped: { kind, ...why }, failed: [], done: [] };
  };
  if (needsGraph && !t) return stop("noAccount", "nicht angemeldet");
  // i18n-ignore-end

  // 1. Ordner (samt berg:work-Daten darin)
  let purged = false;
  if (choice.has("folder")) {
    if (place.kind === "graph" && m365) {
      const r = await deleteDriveFolder(t!, place.driveId, place.folderId);
      // i18n-ignore-start (Protokoll, nicht für Nutzer)
      if (!r.ok) return r.status === 0 ? stop("offline", "keine Verbindung", { status: 0 }) : stop("folder", `Ordner HTTP ${r.status}`, { status: r.status });
      // i18n-ignore-end
    } else if (place.kind === "disk" && ctx.trashOnDisk) {
      const r = await ctx.trashOnDisk(place.path, permanent && !folder?.bin);
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (!r.ok) return stop("folder", "Ordner auf der Platte abgelehnt", { reason: r.reason });
      purged = r.purged;
    }
  }

  // 2. Teamdatei: Kollegen sehen, dass und von wem (Hauptablage in Microsoft 365)
  const entry = deletionEntry(s, p, choice, choice.has("folder") ? (purged ? "purged" : "trash") : "kept", now);
  let noRecord = false;
  let written: { etag?: string; entries: Record<ID, ProjectDeletion> } | undefined;
  const anchor = s.graph?.docs?.setup?.extra?.anchor;
  if (m365 && t && anchor?.includes("/")) {
    const w = await writeDeletion(t, anchor, entry, now);
    if (w.ok) written = { etag: w.etag, entries: w.entries };
    else noRecord = true;
  }

  // 3. Outlook-Ordner, Plan, Kanal
  const failed: DeletePartKey[] = [];
  const goneFolders: ID[] = [];
  if (choice.has("outlook")) {
    for (const f of projectMailFolders(s, p)) {
      if (!m365 || !t) {
        goneFolders.push(f.id);
        continue;
      }
      const box = s.mailboxes.find((m) => m.id === f.mailboxId);
      const base = !box || box.ownerId === s.me ? "/me" : `/users/${encodeURIComponent(box.address)}`;
      const r = await deleteMailFolder(t, base, f.graph!.id);
      if (r.ok) goneFolders.push(f.id);
      else if (!failed.includes("outlook")) failed.push("outlook");
    }
  }
  if (choice.has("plan") && m365 && t) {
    const r = await deletePlan(t, p.graph!.extra!.planId!);
    if (!r.ok) failed.push("plan");
  }
  let goneChannel: ID | null = null;
  const channel = projectChannel(s, p);
  if (choice.has("channel") && channel?.graph) {
    const team = channel.graph.extra?.teamId ?? s.graph?.docs?.team?.id ?? s.setup?.teamId;
    const r = m365 && t && team ? await deleteChannel(t, team, channel.graph.id) : { ok: !m365, status: 0 };
    if (r.ok) goneChannel = channel.id;
    else failed.push("channel");
  }

  // 4. Hier lösen (nur lokal). Ohne Ordner: für mich nicht mehr als Projekt führen (folgt dem Konto)
  const keys = folderKeys(s, p);
  if (!choice.has("folder")) ctx.mutate(tr("pdel.entry"), (d) => markReleased(d, keys));
  ctx.apply((d) => {
    const gone = new Set(goneFolders);
    if (gone.size) {
      d.mails = d.mails.filter((m) => !gone.has(m.folderId));
      d.mailFolders = d.mailFolders.filter((f) => !gone.has(f.id));
    }
    if (goneChannel) {
      d.chat = d.chat.filter((m) => m.channelId !== goneChannel);
      d.channels = d.channels.filter((c) => c.id !== goneChannel);
    }
    detachProjects(d, [p.id]);
    if (written) d.graph = { pending: d.graph?.pending ?? 0, ...d.graph, deletions: written };
  });
  const done = [...choice].filter((k) => !failed.includes(k));
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog(failed.length ? "warn" : "info", "projekt-loeschen", `${ids} gelöscht: Ordner ${choice.has("folder") ? (purged ? "endgültig" : "Papierkorb") : "geblieben"}, Outlook-Ordner ${goneFolders.length}, Plan ${choice.has("plan") ? (failed.includes("plan") ? "fehlgeschlagen" : "gelöscht") : "geblieben"}, Kanal ${choice.has("channel") ? (goneChannel ? "gelöscht" : "fehlgeschlagen") : "geblieben"}, Teamdatei ${noRecord ? "nicht geschrieben" : written ? "geschrieben" : "–"}`);
  return { failed, purged, noRecord, done };
}
