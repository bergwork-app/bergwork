// Planner und To Do (Buckets, Aufgaben, Plan): Handler und ihre Hilfen aus graph/exec.ts (#234). Nachgeladen beim ersten Auftrag dieser Art
// (exec.ts `handlerFor`); gemeinsame Hilfen und Typen bleiben im Kern.

import { appLog } from "../platform/applog";
import { kurz } from "../platform/teamlog";
import { startTransfer } from "../platform/transfers";
import type { TaskAttachment, DuplicatePlan, FileNode, ID, Project, State, Task, TaskColor } from "../domain/types";
import { dayKey } from "../domain/dates";
import { bucketsOf, projectTitle } from "../domain/selectors";
import { plannerPercent, todoStatus } from "../domain/status";
import { moduleOn } from "../domain/modules";
import { PRIORITY_TO_GRAPH, categoriesFromColor, colorFromCategories, orderHintBetween, priorityFromGraph, toGraphTime } from "./convert";
import { frischLesen, uebernehmen, unterschied } from "./unterschied";
import { projectToDoc } from "./docs";
import type { GraphOp } from "./ops";
import { relativePath } from "../domain/files";
import { imageMime } from "../domain/task-images";
import { PLANNER_MAX_REFS, TODO_APP_NAME, TODO_DIRECT_MAX, TODO_FILE_MAX, confirmedId, refKey, refType, refUrl, tasksHome, unpushed } from "./task-attachments";
import { behobenAnhang, meldeAnhang } from "./anhang-hinweis";
import { createdByMe, encodePath, resolveStorage, type GBucket, type GTask, type GTaskDetails } from "./pull";
import { applyPlannerTasks } from "./map";
import { GraphError, batchGet, getAll, guidFrom, localId, textToBase64 } from "./util";
import { t as tr } from "../i18n";
import { bucketKey } from "../domain/bucket-dups";
import { taskAussen } from "../domain/aussen";
import { base64ToBytes } from "./http";
import "../i18n/einrichtung";
import "../i18n/vorlage-ordner";
import "../i18n/aufgaben-anhaenge";
import "../i18n/aussen";
import "../i18n/einrichtung";
import "../i18n/voraussetzungen";
import { erstNachsehen, merkeAufruf, nichtGefunden, zweiterLauf, type AttErr, type AttErrs, type DriveItemRes, Exec, type ExecResult, GRAPH_URL, type Handler, Stop, type TaskAttItem, type TodoAtt, type TodoLink, aussenOffen, b64Length, classify, clearConflict, done, find, gone, weg, handlerFor, knownBefore, logSafe, patchItem, PROJECT_FOLDER_WAIT_MS, projectDrive, readersOf, relinked, rememberKnown, same, sendChunks, shareRead, tasksIn } from "./exec";

/** Wartet ein Anhang so lange auf den Sync-Ordner, wird ein Hinweis daraus */
const WAIT_HINT_MS = 10 * 60_000;

const isItem = (x: TaskAttItem | Omit<AttErr, "at">): x is TaskAttItem => "webUrl" in x;

/** Grund ohne Methode/Pfad für die Anzeige am Anhang (der volle Text steht im Protokoll) */
const shortReason = (text: string) => text.replace(/^(GET|POST|PATCH|PUT|DELETE) \S+: /, "").slice(0, 160);

/**
 * Die Datei eines Anhangs in OneDrive/SharePoint: über ihre Graph-ID, sonst über Ablage und Pfad (Desktop: der
 * Sync-Ordner lädt sie hoch). Fehler = geht so nicht (Grund, Ausweg am Anhang); noch nicht oben → später erneut (Stop).
 */
async function taskAttItem(x: Exec, t: Task, a: TaskAttachment, f: FileNode): Promise<TaskAttItem | Omit<AttErr, "at">> {
  // die App lädt sie gerade selbst hoch (zuerst in Microsoft 365, #308): Verweis nach dem Upload, still
  // (auch nach endgültigem Fehler, bis die Datei auf der Platte steht: dann gilt der Weg über den Sync-Ordner unten)
  if (f.cloudFirst && !f.graph) x.defer(tr("taskAtt.wait.upload"));
  const sel = "id,webUrl,size,file,parentReference";
  type Item = DriveItemRes & { file?: { mimeType?: string } };
  const of = (item: Item, driveId: string): TaskAttItem => ({ webUrl: item.webUrl!, driveId: item.parentReference?.driveId ?? driveId, itemId: item.id, size: item.size ?? f.size ?? 0, mime: item.file?.mimeType ?? f.mime });
  if (f.graph?.id && f.graph.extra?.driveId) {
    const res = await x.call<Item>({ method: "GET", path: `/drives/${f.graph.extra.driveId}/items/${f.graph.id}?$select=${sel}` }, [404]);
    if (res.status === 200 && res.body.webUrl) return of(res.body, f.graph.extra.driveId);
  }
  const root = x.s.fileRoots.find((r) => r.id === f.rootId);
  const storage = root?.storage;
  const cloud = { code: "cloud" as const, text: tr("taskAtt.err.notInCloud") };
  if (!storage || storage.kind === "network") return cloud;
  const place = await resolveStorage(x.t, storage).catch((error: unknown) => (error instanceof GraphError && error.status === 404 ? null : Promise.reject(error)));
  if (!place) return cloud;
  const rel = relativePath(x.s, f).split("\\").join("/");
  const res = await x.call<Item>({ method: "GET", path: `/drives/${place.driveId}/items/${place.itemId}:/${encodePath(rel)}?$select=${sel}` }, [404]);
  if (res.status === 200 && res.body.webUrl) return of(res.body, place.driveId);
  // noch nicht in Microsoft 365 (vom Sync-Ordner übertragen): ruhig am Anhang warten, später erneut. Ein Hinweis erst,
  // wenn es lange dauert – ein normaler Zwischenzustand ist keine Warnung (#308, Rückmeldung 04.12.2026)
  const text = tr("taskAtt.wait.upload");
  const id = a.id;
  const at = a.error?.wait ? a.error.at : new Date().toISOString();
  if (Date.now() - Date.parse(at) > WAIT_HINT_MS) meldeAnhang(t, { ...a, error: { at, text, wait: true } });
  // wachsender Abstand (1 min, dann ein Viertel der Wartezeit, höchstens 15 min) – nie im Minutentakt ohne Ende (Wache 08:43)
  const afterMs = Math.min(15 * 60_000, Math.max(60_000, Math.round((Date.now() - Date.parse(at)) / 4)));
  throw new Stop({ status: "retry", error: text, afterMs, apply: (d) => patchItem(d.tasks, t.id, (y) => y.attachments?.forEach((z) => z.id === id && !z.inM365 && (z.error = { at, text, wait: true }))) });
}

/**
 * Nach dem Übertragen: was jetzt in Microsoft 365 steht (ID `ta-m-…`, wie jedes Gerät sie beim Lesen vergibt) und was
 * nicht ging (Grund am Anhang, Hinweis in der Aktivitätsanzeige). Hat sich eine ID geändert, wird projekt.json gleich
 * nachgezogen (Folgeauftrag): sonst hielte ein anderes Gerät den Eintrag für Altbestand und trüge ihn wieder ein.
 */
function settleAttachments(x: Exec, t: Task, pushed: Record<ID, Partial<TaskAttachment>>, errors: AttErrs, log: string, detailsEtag?: string): ExecResult {
  const at = new Date().toISOString();
  const renamed = new Map<ID, ID>();
  for (const a of t.attachments ?? []) {
    const p = pushed[a.id];
    if (!p) continue;
    const id = confirmedId({ ...a, ...p });
    if (id !== a.id) renamed.set(a.id, id);
  }
  // Beleg gegen echtes Microsoft 365 im Diagnose-ZIP (#308): Verweis einer zuerst hochgeladenen Datei, Zeit ab dem Einfügen
  for (const a of t.attachments ?? []) {
    const file = a.fileId ? x.s.files.find((y) => y.id === a.fileId && y.cloudFirst) : undefined;
    if (!file || (!pushed[a.id] && !errors[a.id])) continue;
    const ms = Date.now() - Date.parse(file.createdAt);
    const where = tasksHome(t) === "todo" ? "todo" : "planner";
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (pushed[a.id] && !errors[a.id]) appLog("info", "aufgabe-bild", `verweis gesetzt (${where}) ${kurz(file.id)} nach ${ms} ms`);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    else appLog("warn", "aufgabe-bild", `verweis fehlgeschlagen (${where}) ${kurz(file.id)} HTTP ${errors[a.id]!.status ?? errors[a.id]!.code ?? "?"} nach ${ms} ms`);
  }
  for (const a of t.attachments ?? []) {
    const e = errors[a.id];
    const id = renamed.get(a.id) ?? a.id;
    if (id !== a.id) behobenAnhang(t.id, a.id);
    if (e) meldeAnhang(t, { ...a, ...pushed[a.id], id, error: { at, ...e } });
    else if (pushed[a.id]) behobenAnhang(t.id, id);
  }
  const p = x.s.projects.find((y) => y.id === t.projectId);
  const doc = p?.graph?.id ? projectToDoc(x.s, p).tasks : undefined;
  const follow: GraphOp[] = renamed.size && p && doc ? [{ key: `project.doc:${p.id}`, kind: "project.doc", ref: p.id, fields: { tasks: null }, base: { tasks: doc } }] : [];
  return {
    status: "done",
    log,
    follow,
    apply: (d) =>
      patchItem(d.tasks, t.id, (y) => {
        if (detailsEtag && y.graph) y.graph.detailsEtag = detailsEtag;
        for (const a of y.attachments ?? []) {
          const p = pushed[a.id];
          const e = errors[a.id];
          if (p) {
            Object.assign(a, p, { inM365: true });
            delete a.todoSource;
            delete a.error;
          }
          if (e) a.error = { at, ...e };
          const id = renamed.get(a.id);
          if (id) a.id = id;
        }
        // Verweis, den der Abgleich schon gelesen hatte (anderes Gerät, gleiche Adresse): einmal genügt
        const seen = new Set<ID>();
        if (y.attachments) y.attachments = y.attachments.filter((a) => (seen.has(a.id) ? false : (seen.add(a.id), true)));
      }),
  };
}

/**
 * Neue Checklistenpunkte einer To-Do-Aufgabe anlegen (#269, once): nach unklarem Ausgang erst die vorhandenen lesen und
 * gleichlautende übernehmen, die keinem bekannten Punkt gehören (`taken`) – sonst stünde ein Punkt doppelt in To Do
 */
async function addTodoChecklist(x: Exec, listId: string, taskId: string, items: Task["checklist"], taken: Set<string>): Promise<Record<ID, string>> {
  const ids: Record<ID, string> = {};
  if (!items.length) return ids;
  const path = `/me/todo/lists/${listId}/tasks/${taskId}/checklistItems`;
  const there = x.ctx.unknown ? (await getAll<{ id: string; displayName?: string }>(x.t, path)).filter((y) => !taken.has(y.id)) : [];
  for (const c of items) {
    const i = there.findIndex((y) => y.displayName === c.text);
    if (i >= 0) {
      ids[c.id] = there.splice(i, 1)[0]!.id;
      continue;
    }
    ids[c.id] = (await x.call<{ id: string }>({ method: "POST", path, body: { displayName: c.text, isChecked: c.done }, once: true })).body.id;
  }
  return ids;
}

/** Projektmitglieder lesen eine eigene Datei, auf die ein Planner-Verweis zeigt (nicht in der Projektablage) */
async function shareForTask(x: Exec, t: Task, item: TaskAttItem): Promise<Omit<AttErr, "at"> | null> {
  const p = x.s.projects.find((y) => y.id === t.projectId);
  const projectDrive = p?.graph?.extra?.driveId;
  if (projectDrive && item.driveId === projectDrive) return null;
  const recipients = readersOf(x, [...(p?.ownerId ? [p.ownerId] : []), ...(p?.memberIds ?? []), ...t.assigneeIds.filter((id) => x.s.people.some((y) => y.id === id))]);
  if (!recipients.length) return null;
  const res = await shareRead(x, item, recipients);
  if (res.status < 300) return null;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "aufgaben", `Freigabe einer verlinkten Datei abgelehnt (HTTP ${res.status}); Verweis steht, Kollegen ohne Zugriff`);
  return { code: "share", status: res.status, text: tr("taskAtt.err.share") };
}

/** Planner: Verweise in den Aufgabendetails (`references`), so wie Planner/Teams sie selbst anlegen */
async function plannerAttachments(x: Exec, t: Task, pending: TaskAttachment[], removed: { ref?: string }[]): Promise<ExecResult> {
  const path = `/planner/tasks/${t.graph!.id}/details`;
  const resolved: { a: TaskAttachment; url: string; item?: TaskAttItem }[] = [];
  const errors: AttErrs = {};
  for (const a of pending) {
    if (a.url) {
      resolved.push({ a, url: a.url });
      continue;
    }
    const f = x.s.files.find((y) => y.id === a.fileId && !y.trashedAt);
    if (!f) {
      errors[a.id] = { code: "gone", text: tr("taskAtt.err.fileGone") };
      continue;
    }
    const item = await taskAttItem(x, t, a, f);
    if (!isItem(item)) errors[a.id] = item;
    else resolved.push({ a, url: item.webUrl, item });
  }
  let detailsEtag: string | undefined;
  const pushed: Record<ID, Partial<TaskAttachment>> = {};
  for (let attempt = 0; ; attempt += 1) {
    const details = (await x.call<GTaskDetails>({ method: "GET", path })).body;
    const have = new Set(Object.entries(details.references ?? {}).filter(([, v]) => v).map(([k]) => refUrl(k)));
    const body: Record<string, unknown> = {};
    let count = have.size;
    for (const r of removed) {
      if (!r.ref || !have.has(r.ref)) continue;
      body[refKey(r.ref)] = null;
      count -= 1;
    }
    for (const id of Object.keys(pushed)) delete pushed[id];
    for (const { a, url } of resolved) {
      delete errors[a.id];
      // schon da (anderes Gerät, Kollege, Versuch ohne Antwort): nicht doppelt
      if (have.has(url)) {
        pushed[a.id] = { ref: url };
        continue;
      }
      if (count >= PLANNER_MAX_REFS) {
        errors[a.id] = { code: "max", text: tr("taskAtt.err.plannerMax", { max: PLANNER_MAX_REFS }) };
        continue;
      }
      body[refKey(url)] = { "@odata.type": "#microsoft.graph.plannerExternalReference", alias: a.name, type: refType(a.name), previewPriority: " !" };
      pushed[a.id] = { ref: url };
      count += 1;
    }
    detailsEtag = details["@odata.etag"];
    if (!Object.keys(body).length) break;
    // außenwirkung: Projektmitglieder sehen den Anhang in Planner/Teams (Planner mailt dafür nicht) – Nutzer hängt an oder entfernt
    const res = await x.call<GTaskDetails>({ method: "PATCH", path, body: { references: body }, headers: { "if-match": details["@odata.etag"] ?? "*", prefer: "return=representation" } }, attempt < 2 ? [412] : []);
    // Details gerade anderswo geändert (Notiz, Checkliste): neu lesen – Verweise gehen je Schlüssel, nichts geht verloren
    if (res.status === 412) continue;
    detailsEtag = res.body?.["@odata.etag"] ?? undefined;
    break;
  }
  // eigene Datei außerhalb der Projektablage (eigenes OneDrive): für die Projektmitglieder freigeben, wie im Chat
  for (const { a, item } of resolved) {
    if (!item || !pushed[a.id]) continue;
    const e = await shareForTask(x, t, item);
    if (e) errors[a.id] = e;
  }
  return settleAttachments(x, t, pushed, errors, tr("taskAtt.log.planner", { title: t.title }), detailsEtag);
}

/** To Do: Dateien als Anhang (unter 3 MB direkt, bis 25 MB in Stücken), Links und größere Dateien als Link */
async function todoAttachments(x: Exec, t: Task, pending: TaskAttachment[], removed: { todo?: TaskAttachment["todo"] }[]): Promise<ExecResult> {
  const base = `/me/todo/lists/${t.graph!.extra!.todoListId}/tasks/${t.graph!.id}`;
  // außenwirkung: niemand (eigene To-Do-Liste) – Nutzer entfernt den Anhang
  for (const r of removed) if (r.todo) await x.call({ method: "DELETE", path: `${base}/${r.todo.kind === "file" ? "attachments" : "linkedResources"}/${r.todo.id}` }, [404]);
  const pushed: Record<ID, Partial<TaskAttachment>> = {};
  const errors: AttErrs = {};
  if (!pending.length) return done();
  // schon da (anderes eigenes Gerät, Versuch ohne Antwort): übernehmen statt doppelt
  const files = await getAll<TodoAtt>(x.t, `${base}/attachments`);
  const links = await getAll<TodoLink>(x.t, `${base}/linkedResources`);
  const link = async (a: TaskAttachment, url: string) => {
    // außenwirkung: niemand (eigene To-Do-Liste) – Nutzer hängt einen Link bzw. eine große Datei an
    const hit = links.find((l) => l.webUrl === url) ?? (await x.call<TodoLink>({ method: "POST", path: `${base}/linkedResources`, body: { webUrl: url, displayName: a.name, applicationName: TODO_APP_NAME }, once: true })).body;
    links.push(hit);
    pushed[a.id] = { todo: { id: hit.id, kind: "link" } };
  };
  for (const a of pending) {
    if (a.url) {
      await link(a, a.url);
      continue;
    }
    // eingefügtes Bild ohne Projektablage (#300): Inhalt nur im Gerätespeicher, geht direkt als To-Do-Anhang
    const quelle = a.todoSource;
    let own = !a.fileId && a.blob ? await x.ctx.blob?.(a.blob) : undefined;
    if (quelle) {
      const res = await x.call<string>({ method: "GET", path: `/me/todo/lists/${quelle.listId}/tasks/${quelle.taskId}/attachments/${quelle.id}/$value`, responseType: "base64" }, [404]);
      if (res.status === 200) own = res.body;
    }
    const f = own ? undefined : x.s.files.find((y) => y.id === a.fileId && !y.trashedAt);
    if (!f && !own) {
      errors[a.id] = { code: "gone", text: tr("taskAtt.err.fileGone") };
      continue;
    }
    // Inhalt: in der App (noch nicht hochgeladen) oder aus OneDrive
    let bytes = own ?? (f!.content?.type === "blob" ? await x.ctx.blob?.(f!.content.key) : f!.content?.type === "text" ? textToBase64(f!.content.text) : undefined);
    let size = bytes ? b64Length(bytes) : f?.size ?? 0;
    let mime = f?.mime ?? quelle?.mime ?? (own ? imageMime(a.name) : undefined);
    if (f && (!bytes || size > TODO_FILE_MAX)) {
      const item = await taskAttItem(x, t, a, f);
      if (!isItem(item)) {
        errors[a.id] = item;
        continue;
      }
      size = item.size;
      mime = item.mime ?? mime;
      // zu groß für einen To-Do-Anhang: Link auf die Datei in OneDrive
      if (size > TODO_FILE_MAX) {
        await link(a, item.webUrl);
        continue;
      }
      bytes = (await x.call<string>({ method: "GET", path: `/drives/${item.driveId}/items/${item.itemId}/content`, responseType: "base64" })).body;
      size = b64Length(bytes);
    }
    if (!bytes) {
      errors[a.id] = { code: "gone", text: tr("taskAtt.err.fileGone") };
      continue;
    }
    const there = files.find((y) => y.name === a.name && y.size === size);
    if (there) {
      pushed[a.id] = { todo: { id: there.id, kind: "file", size, mime } };
      continue;
    }
    const contentType = mime || "application/octet-stream";
    let id = "";
    if (size < TODO_DIRECT_MAX) {
      // in der Übertragungsliste wie jedes Hochladen (Fehler bleiben dort stehen)
      const transfer = startTransfer({ name: a.name, kind: "upload", total: size });
      try {
        // außenwirkung: niemand (eigene To-Do-Liste) – Nutzer hängt eine Datei bzw. ein eingefügtes Bild an
        id = (await x.call<TodoAtt>({ method: "POST", path: `${base}/attachments`, body: { "@odata.type": "#microsoft.graph.taskFileAttachment", name: a.name, contentType, contentBytes: bytes }, once: true })).body.id;
        transfer.done();
      } catch (error) {
        transfer.fail(error instanceof Stop ? JSON.stringify(error.result) : error);
        throw error;
      }
    } else if (x.t.uploadChunk) {
      // außenwirkung: niemand (eigene To-Do-Liste) – Nutzer hängt eine Datei bzw. ein eingefügtes Bild an
      const session = (await x.call<{ uploadUrl: string }>({ method: "POST", path: `${base}/attachments/createUploadSession`, body: { attachmentInfo: { attachmentType: "file", name: a.name, size, contentType } } })).body;
      const last = await sendChunks(x, session.uploadUrl, base64ToBytes(bytes), a.name, "aufgaben");
      id = /attachments\('([^']+)'\)/i.exec(last?.headers.location ?? "")?.[1] ?? (await getAll<TodoAtt>(x.t, `${base}/attachments`)).find((y) => y.name === a.name && y.size === size)?.id ?? "";
    }
    if (!id) {
      errors[a.id] = { code: "failed", text: tr("taskAtt.err.failed", { where: "To Do", reason: "?" }) };
      continue;
    }
    files.push({ id, name: a.name, size });
    pushed[a.id] = { todo: { id, kind: "file", size, mime } };
  }
  return settleAttachments(x, t, pushed, errors, tr("taskAtt.log.todo", { title: t.title }));
}

// ---------------------------------------------------------------- Planner / To Do

/** Planner kennt nur 0/50/100 % – aus Grundart und „Zählt als erledigt“ des Status */
function percentOf(s: State, t: Task): number {
  if (t.completedAt) return 100;
  return plannerPercent(s.buckets.find((b) => b.id === t.bucketId));
}

/** Liegt die Aufgabe in einem zweiten Plan ihres Projekts (state.graph.duplicatePlans)? */
function secondPlanOf(x: Exec, t: Task): DuplicatePlan | undefined {
  const planId = t.graph?.extra?.planId;
  const own = x.s.projects.find((p) => p.id === t.projectId)?.graph?.extra?.planId;
  if (!planId || planId === own) return undefined;
  return x.s.graph?.duplicatePlans?.[t.projectId]?.find((d) => d.id === planId);
}

function plannerTaskBody(x: Exec, t: Task, fields?: Record<string, unknown>, before?: { assignments?: Record<string, unknown>; appliedCategories?: Record<string, boolean>; percentComplete?: number }, vorher?: { color?: TaskColor; bucketId?: ID }): Record<string, unknown> {
  const want = (k: string) => !fields || k in fields;
  const body: Record<string, unknown> = {};
  if (want("title")) body.title = t.title;
  if (want("bucketId")) {
    const b = x.s.buckets.find((y) => y.id === t.bucketId);
    const second = secondPlanOf(x, t);
    if (second) {
      // Aufgabe im zweiten Plan des Projekts (0.1.19): dort der gleichnamige Bucket, sonst bleibt sie, wo sie ist
      const target = b && second.buckets.find((y) => bucketKey(y.name) === bucketKey(b.name));
      if (target) body.bucketId = target.id;
    } else {
      if (!b?.graph) x.defer(tr("sync.bucketIsStillBeingCreated"));
      body.bucketId = b!.graph!.id;
    }
  }
  if (want("assigneeIds")) {
    const assignments: Record<string, unknown> = {};
    const ids = new Set<string>();
    for (const id of t.assigneeIds) {
      const aad = x.person(id)?.graph?.id;
      if (!aad) continue;
      ids.add(aad);
      assignments[aad] = { "@odata.type": "#microsoft.graph.plannerAssignment", orderHint: " !" };
    }
    // nur tatsächlich entfernte Zuständige austragen – nicht die, die hier (noch) unbekannt sind (Datenverlust in Planner)
    for (const old of Object.keys(before?.assignments ?? {})) {
      if (ids.has(old) || t.assigneeIds.includes(localId("u", old))) continue;
      assignments[old] = null;
    }
    body.assignments = assignments;
  }
  if (want("due")) body.dueDateTime = t.due ? `${t.due}T12:00:00Z` : null;
  if (want("color")) body.appliedCategories = categoriesFromColor(t.color, before?.appliedCategories, vorher?.color);
  if (want("priority")) body.priority = PRIORITY_TO_GRAPH[t.priority ?? "medium"];
  if (want("completedAt")) body.percentComplete = percentOf(x.s, t);
  else if (want("bucketId") && vorher && "bucketId" in vorher) {
    // Verschieben: den Fortschritt des neuen Status nur schreiben, wenn er sich vom alten unterscheidet und Planner noch
    // den Wert des alten Status hat; einen fremden Fortschritt lassen (#417/#419). Ohne frisches Lesen schützt If-Match.
    const alt = t.completedAt ? 100 : plannerPercent(x.s.buckets.find((b) => b.id === vorher.bucketId));
    const neu = percentOf(x.s, t);
    if (alt !== neu && (!before || before.percentComplete === undefined || before.percentComplete === alt)) body.percentComplete = neu;
  }
  if (want("order") || want("bucketId")) {
    // Nachbarn nur aus demselben Plan (Hinweise eines zweiten Plans desselben Projekts gelten dort nicht)
    const planId = t.graph?.extra?.planId;
    const siblings = x.s.tasks.filter((y) => y.bucketId === t.bucketId && !y.deleted && y.id !== t.id && (!planId || y.graph?.extra?.planId === planId)).sort((a, b) => a.order - b.order);
    const hint = (y: Task | undefined) => y?.graph?.extra?.orderHint as string | undefined;
    const prev = [...siblings].reverse().find((y) => y.order < t.order && hint(y));
    const next = siblings.find((y) => y.order >= t.order && hint(y));
    body.orderHint = orderHintBetween(hint(prev), hint(next), siblings.map(hint));
  }
  return body;
}

function checklistPatch(t: Task, before: Task["checklist"] | undefined) {
  const out: Record<string, unknown> = {};
  const now = new Set(t.checklist.map((c) => guidFrom(c.id)));
  t.checklist.forEach((c) => {
    out[keyOf(c.id)] = { "@odata.type": "#microsoft.graph.plannerChecklistItem", title: c.text, isChecked: c.done, orderHint: " !" };
  });
  for (const c of before ?? []) if (!now.has(guidFrom(c.id)) && !t.checklist.some((n) => n.id === c.id)) out[keyOf(c.id)] = null;
  return out;
}

/** Checklisten-Schlüssel: aus Planner übernommene behalten ihren Schlüssel, neue bekommen eine GUID */
const keyOf = (id: string) => (/^[0-9a-f-]{36}$/i.test(id) || /^\d+$/.test(id) ? id : guidFrom(id));

function todoBody(x: Exec, t: Task, fields?: Record<string, unknown>): Record<string, unknown> {
  const want = (k: string) => !fields || k in fields;
  const body: Record<string, unknown> = {};
  if (want("title")) body.title = t.title;
  if (want("bucketId") || want("completedAt")) body.status = t.completedAt ? "completed" : todoStatus(bucketsOf(x.s, t.projectId), x.s.buckets.find((b) => b.id === t.bucketId));
  if (want("priority")) body.importance = t.priority === "urgent" || t.priority === "important" ? "high" : t.priority === "low" ? "low" : "normal";
  if (want("due")) body.dueDateTime = t.due ? { dateTime: `${t.due}T00:00:00`, timeZone: "UTC" } : null;
  if (want("notes")) body.body = { contentType: "text", content: t.notes };
  if (want("reminder")) {
    body.isReminderOn = !!t.reminder;
    if (t.reminder) body.reminderDateTime = toGraphTime(t.reminder);
  }
  return body;
}

/** Bergwork-Felder eines Planner-Tasks zurückrechnen (Konfliktprüfung) */
function plannerToLocal(x: Exec, g: GTask, d: GTaskDetails | null, bekannt?: readonly (TaskColor | undefined)[]): Record<string, unknown> {
  return {
    title: g.title,
    bucketId: x.s.buckets.find((b) => b.graph?.id === g.bucketId)?.id,
    due: g.dueDateTime ? dayKey(g.dueDateTime) : undefined,
    color: colorFromCategories(g.appliedCategories, bekannt),
    priority: priorityFromGraph(g.priority),
    completedAt: g.percentComplete >= 100,
    assigneeIds: Object.keys(g.assignments ?? {}).map((aad) => x.s.people.find((p) => p.graph?.id === aad)?.id ?? aad),
    notes: d?.description ?? "",
    checklist: d ? Object.entries(d.checklist ?? {}).filter(([, v]) => v).map(([k, v]) => ({ id: k, text: v!.title, done: v!.isChecked })) : undefined,
  };
}

/**
 * Zuständige als Unterschied zum Stand vor der Änderung (#417): nur, wen ich hinzugefügt bzw. entfernt habe. Wen ein Kollege
 * inzwischen zugewiesen oder ausgetragen hat, bleibt so – bis 0.1.104 trug meine Zuweisung seine still wieder aus.
 */
function assignmentsPatch(x: Exec, t: Task, op: GraphOp, remote: Pick<GTask, "assignments">): Record<string, unknown> {
  // auch Zuständige, die hier nur als Kennung bekannt sind
  const aad = (id: ID) => x.person(id)?.graph?.id ?? Object.keys(remote.assignments ?? {}).find((uid) => uid === id || localId("u", uid) === id);
  const { dazu, weg: raus } = unterschied(op.base?.assigneeIds as ID[] | undefined, t.assigneeIds, (id) => id);
  const da = (uid: string) => !!remote.assignments?.[uid];
  const out: Record<string, unknown> = {};
  for (const id of dazu) {
    const uid = aad(id);
    if (uid && !da(uid)) out[uid] = { "@odata.type": "#microsoft.graph.plannerAssignment", orderHint: " !" };
  }
  for (const id of raus) {
    const uid = aad(id);
    if (uid && da(uid)) out[uid] = null;
  }
  return out;
}

/**
 * Ausgang unklar (Antwort verloren bzw. Auftrag aus einem älteren Stand), die Person steht nicht an der Aufgabe, und die
 * Aufgabe hat inzwischen eine andere Fassung (#417): Die Zuweisung kann schon hinausgegangen und zurückgegeben worden sein.
 * Planner mailte ein zweites Mal – nachfragen statt von selbst wiederholen
 */
function zuweisungUnklar(x: Exec, op: GraphOp, t: Task, remote: GTask): ExecResult | null {
  if (!erstNachsehen(x) || op.data?.nachgefragt || !op.fields || !("assigneeIds" in op.fields)) return null;
  const neu = taskAussen(x.s, { assigneeIds: (op.base?.assigneeIds as ID[] | undefined) ?? [] }, t);
  const an = (neu?.an ?? []).filter((a) => {
    const uid = a.ref && x.person(a.ref)?.graph?.id;
    return !!uid && !remote.assignments?.[uid];
  });
  if (!an.length) return null;
  zweiterLauf(op, "Zuweisung steht nicht in Planner, Aufgabe inzwischen geändert – nachgefragt"); // i18n-ignore (Protokoll)
  return aussenOffen(x, { ...op, data: { ...op.data, aussen: undefined, nachgefragt: true } }, { an });
}

/**
 * Ergebnis der Antwort in den eigenen Stand (#417): wen Kollegen inzwischen ein- oder ausgetragen haben. `gesendet` = Stand
 * beim Ausführen; was der Nutzer seitdem selbst geändert hat, bleibt
 */
function zustaendigeUebernehmen(s: State, y: Task, gesendet: readonly ID[], assignments: Record<string, unknown>) {
  const uids = Object.keys(assignments).filter((uid) => assignments[uid]);
  const da = uids.map((uid) => s.people.find((p) => p.graph?.id === uid)?.id).filter((id): id is ID => !!id);
  // nur Personen mit Konto; andere Einträge (externe) bleiben, wie sie sind
  const next = uebernehmen(y.assigneeIds, gesendet.filter((id) => s.people.some((p) => p.id === id && p.graph?.id)), da, (id) => id);
  if (!same(next, y.assigneeIds)) y.assigneeIds = next;
}

/**
 * Gleiches Feld? Die Checkliste je Punkt über die Planner-Kennung (`keyOf`), unabhängig von Reihenfolge und lokaler
 * Kennung (`cl-…`). Sonst galt sie nach jeder anderen Änderung an den Details als geändert (#424)
 */
function feldGleich(k: string, a: unknown, b: unknown): boolean {
  if (k !== "checklist") return same(a, b);
  const punkte = (l: unknown) => ((l as { id: string; text: string; done: boolean }[] | undefined) ?? []).map((c) => `${keyOf(c.id)}|${c.text}|${c.done ? 1 : 0}`).sort();
  return same(punkte(a), punkte(b));
}

/** 412: Hat Microsoft 365 eines unserer Felder seit `base` verändert? */
function remoteTouched(remote: Record<string, unknown>, op: GraphOp): string[] {
  const touched: string[] = [];
  for (const k of Object.keys(op.fields ?? {})) {
    // „Kein Termin“ ist ein Wert. Unbekannter Bucket bzw. ungelesene Checkliste bleiben dagegen unbekannt.
    if (!(k in remote) || (remote[k] === undefined && k !== "due")) continue;
    let base = op.base?.[k];
    if (k === "completedAt") base = !!base;
    if (k === "assigneeIds") {
      // externe Bearbeiter (Kontakte) gibt es in Planner nicht
      const people = ((base as string[]) ?? []).filter((id) => (remote[k] as string[]).includes(id) || !id.startsWith("c-"));
      if (!same([...(remote[k] as string[])].sort(), people.sort())) touched.push(k);
      continue;
    }
    if (!feldGleich(k, remote[k], base)) touched.push(k);
  }
  return touched;
}

/** Details haben einen eigenen ETag. Auch ohne 412 kann allein der Text einer Notiz oder eines Prüfpunkts neu sein. */
async function vorLoeschen(x: Exec, op: GraphOp, path: string, ersterVersuch: boolean): Promise<GTaskDetails | null> {
  const paket = ersterVersuch && x.ctx.plannerLoeschen;
  if (paket && !paket.details.has(op) && paket.gruppe.length > 1) {
    const status: number[] = [];
    const antworten = await batchGet<GTaskDetails>(x.t, paket.gruppe.map((o) => `/planner/tasks/${o.data!.graphId}/details`), undefined, undefined, status);
    paket.gruppe.forEach((o, i) => paket.details.set(o, status[i] === 404 ? "fehlt" : antworten[i] ?? null)); // i18n-ignore (Merker, kein Text)
  }
  if (paket && paket.details.has(op)) {
    const d = paket.details.get(op);
    paket.details.delete(op);
    if (!d) throw new Stop({ status: "retry", error: tr("sync.taskIsChangingRightNow") });
    return d === "fehlt" ? null : d;
  }
  const req = { method: "GET" as const, path: `${path}/details` };
  const res = await x.t.request<GTaskDetails>(req);
  if (res.status === 404) return null;
  if (res.status !== 200 || !res.body) {
    const fehler = classify(res, req);
    if (fehler.status === "failed" || fehler.status === "conflict") throw new Stop({ status: "retry", error: fehler.text });
    throw new Stop(fehler);
  }
  return res.body;
}

/** Nur Inhalte, die man beim Löschen sah. Reihenfolge (auch in der Liste), Fortschritt und Bucket zählen nicht. */
function detailsAnders(d: GTaskDetails, base: NonNullable<GraphOp["base"]>): boolean {
  const liste = base.checklist as Task["checklist"];
  const punkte = Object.entries(d.checklist ?? {}).filter(([, p]) => p);
  return (d.description ?? "") !== base.notes || !liste || punkte.length !== liste.length || liste.some((c) => {
    const p = d.checklist?.[keyOf(c.id)];
    return !p || p.title !== c.text || p.isChecked !== c.done;
  });
}

// ---------------------------------------------------------------- Ablauf (Buckets) eines Projekts anlegen

/**
 * Sperrdatei im Projektordner, solange ein Gerät den Ablauf eines Projekts in Planner anlegt (atomar über
 * conflictBehavior=fail, wie die Sperrdateien der Automationen). Andere Geräte (ab 0.1.20) warten und übernehmen danach
 * die angelegten Buckets, statt eigene gleichnamige daneben zu legen (Rückmeldung 23.11.2026: Buckets doppelt).
 */
export const FLOW_LOCK = "ablauf-anlegen.json";

/**
 * Ältere Sperre gilt als liegengeblieben (Absturz, Netz weg mitten im Anlegen); dieselbe Frist wie das Warten auf den
 * Projektordner (graph/exec.ts `PROJECT_FOLDER_WAIT_MS`)
 */
export const FLOW_LOCK_STALE_MS = PROJECT_FOLDER_WAIT_MS;

/** Wann der Auftrag entstand (Warteschlange `createdAt`); unbekannt: 0 = nicht mehr auf den Projektordner warten */
const opSince = (op: GraphOp): number => ("createdAt" in op && typeof op.createdAt === "number" ? op.createdAt : 0);

/** Genommene Sperre (zum Freigeben genau dieser Fassung) */
type FlowLock = { path: string; etag?: string };

/**
 * Zweite Sperre in der Ablage des Firmenteams (#356): Der Plan liegt immer in einem Team, dessen Ablage gibt es also bei
 * jedem Plan – auch bei Netzlaufwerk und nur lokalem Projektordner, wo die Sperre im Projektordner fehlt. Name je Plan
 * (Buckets) bzw. je Plantitel (Plan anlegen: so suchen die Geräte ihn auch).
 */
const SPERREN = ".bergwork/sperren";
const teamLockPath = (teamId: string, name: string) => `/groups/${teamId}/drive/root:/${SPERREN}/${name}`;
/** FNV-1a über den Titel (ohne Groß-/Kleinschreibung): kurzer, gleicher Dateiname auf allen Geräten */
function titelKennung(title: string): string {
  let h = 0x811c9dc5;
  for (const ch of title.trim().toLowerCase()) h = Math.imul(h ^ ch.codePointAt(0)!, 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
}
export const planLockName = (title: string) => `plan-${titelKennung(title)}.json`;
export const flowLockName = (planId: string) => `ablauf-${planId.replace(/[^A-Za-z0-9_-]/g, "_")}.json`;

/**
 * Eine Sperrdatei nehmen (atomar über conflictBehavior=fail). Belegt: warten; liegengeblieben (dieses Gerät sieht
 * dieselbe Fassung schon länger als FLOW_LOCK_STALE_MS): genau diese Fassung entfernen und neu versuchen. Kein
 * Schreibrecht bzw. Ort weg: `null` (ohne diese Sperre weiter, frisch lesen schützt weiterhin).
 */
async function sperre(x: Exec, path: string, op: GraphOp, seenKey: "lockSeen" | "teamLockSeen", wo: string): Promise<FlowLock | null> {
  const me = x.s.people.find((y) => y.id === x.s.me);
  for (let i = 0; i < 2; i += 1) {
    const res = await x.call<{ eTag?: string }>({ method: "PUT", path: `${path}:/content?@microsoft.graph.conflictBehavior=fail`, bodyText: JSON.stringify({ by: me?.email ?? "", at: new Date().toISOString() }), contentType: "application/json" }, [403, 404, 409, 423]);
    if (res.status === 403 || res.status === 404 || res.status === 423) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "planner", `Planner-Sperre (${wo}) nicht möglich: ${res.status}, ohne sie weiter`);
      return null;
    }
    if (res.status !== 409) return { path, etag: res.body?.eTag };
    const held = await x.call<{ eTag?: string; lastModifiedDateTime?: string }>({ method: "GET", path: `${path}?$select=id,eTag,lastModifiedDateTime` }, [404]);
    if (held.status === 404) continue; // eben freigegeben
    // Liegengeblieben? Nicht Serverzeit (lastModifiedDateTime) gegen die Uhr dieses Geräts (#269: geht sie vor, galt eine
    // frische Sperre sofort als alt – zwei Geräte legten den Ablauf an), sondern: dieses Gerät sieht dieselbe Fassung
    // (eTag) schon länger als FLOW_LOCK_STALE_MS
    const seen = op.data?.[seenKey] as { etag?: string; at: number } | undefined;
    if (!seen || seen.etag !== held.body.eTag) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "planner", `Planner-Sperre (${wo}) belegt: anderes Gerät legt an, ${op.kind} #${kurz(op.ref)} wartet`);
      await x.ctx.merke?.({ data: { [seenKey]: { etag: held.body.eTag, at: Date.now() } } });
      x.defer(tr("sync.bucketsBeingCreatedElsewhere"));
    }
    if (!(Date.now() - seen!.at > FLOW_LOCK_STALE_MS)) x.defer(tr("sync.bucketsBeingCreatedElsewhere"));
    // liegengeblieben: genau diese Fassung entfernen (412 = ein anderes Gerät hat sie eben übernommen)
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "planner", `Planner-Sperre (${wo}) liegengeblieben, entfernt`);
    const del = await x.call({ method: "DELETE", path, headers: { "if-match": held.body.eTag ?? "*" } }, [404, 412]);
    if (del.status === 412) x.defer(tr("sync.bucketsBeingCreatedElsewhere"));
  }
  return x.defer(tr("sync.bucketsBeingCreatedElsewhere"));
}

/**
 * Sperren für Plan bzw. Ablauf eines Projekts, immer in derselben Reihenfolge: zuerst die im Firmenteam (#356, alle
 * Ablagen), dann die im Projektordner (Ablage in Microsoft 365; ältere Fassungen kennen nur sie). `teamName`: Datei der
 * Team-Sperre (`planLockName`, `flowLockName`).
 */
async function lockFlow(x: Exec, p: Project, op: GraphOp, teamName: string): Promise<FlowLock[]> {
  const since = opSince(op);
  const folderId = p.graph?.extra?.folderId;
  const driveId = p.graph?.extra?.driveId;
  if (!folderId || !driveId) {
    // Ablage in Microsoft 365, Ordner auf diesem Gerät nur noch nicht bekannt: warten, bis er es ist – ältere Geräte
    // sperren nur im Projektordner (Büro-Tag BT04, ablauf-gleichzeitig.contract). Höchstens FLOW_LOCK_STALE_MS ab dem
    // Auftrag: bleibt der Ordner unbekannt, weiter nur mit der Team-Sperre, statt die Aufgaben für immer auf „Plan wird
    // noch angelegt“ warten zu lassen
    const storage = x.s.setup?.projectsStorage;
    if (storage && storage.kind !== "network" && !p.folderOnly && Date.now() - since < FLOW_LOCK_STALE_MS) x.defer(tr("sync.projectFolderIsStillBeing"));
  }
  const locks: FlowLock[] = [];
  try {
    const team = x.teamId();
    // Netzlaufwerk bzw. nur lokaler Ordner: die Team-Sperre ist die einzige gemeinsame
    const t = team ? await sperre(x, teamLockPath(team, teamName), op, "teamLockSeen", "Team") : null;
    if (t) locks.push(t);
    if (folderId && driveId) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      const f = await sperre(x, `/drives/${driveId}/items/${folderId}:/.bergwork/${FLOW_LOCK}`, op, "lockSeen", "Projektordner");
      if (f) locks.push(f);
    }
    return locks;
  } catch (e) {
    // zweite belegt: die erste wieder freigeben (sonst wartete das andere Gerät auf diese)
    await unlockFlow(x, locks);
    throw e;
  }
}

async function unlockFlow(x: Exec, locks: readonly FlowLock[]) {
  // Fehler beim Freigeben stören nicht: die Sperre veraltet nach FLOW_LOCK_STALE_MS von selbst
  for (const lock of [...locks].reverse()) await x.t.request({ method: "DELETE", path: lock.path, headers: lock.etag ? { "if-match": lock.etag } : undefined }).catch(() => undefined);
}

/**
 * Alle noch nicht angelegten Buckets eines Projekts nach Planner bringen – idempotent: erst die Buckets des Plans frisch
 * lesen und gleichnamige übernehmen (anderes Gerät, Kollege, früherer Versuch ohne Antwort, Neustart vor dem Speichern),
 * nur Fehlende anlegen. Läuft für den ganzen Ablauf in einem Schritt unter der Sperre; die übrigen `bucket.create` des
 * Projekts finden ihren Bucket danach verknüpft. `want`: der Bucket der auslösenden Operation (muss dabei sein).
 * `stale`: Bucket, dessen alte Planner-ID nicht mehr gilt (Rückgängig nach dem Zusammenführen, `bucket.restore`).
 */
async function createFlow(x: Exec, p: Project, planId: string, want: ID, op: GraphOp, stale?: ID): Promise<ExecResult> {
  const lock = await lockFlow(x, p, op, flowLockName(planId));
  const linked = new Map<ID, GBucket>();
  /** hier neu angelegt (nicht gleichnamig übernommen): noch von keinem Lesen bestätigt */
  const posted = new Set<ID>();
  try {
    const remote = (await x.call<{ value: GBucket[] }>({ method: "GET", path: `/planner/plans/${planId}/buckets` })).body.value;
    const taken = new Set(x.s.buckets.flatMap((y) => (y.graph ? [y.graph.id] : [])));
    const all = x.s.buckets.filter((y) => y.projectId === p.id).sort((a, c) => a.order - c.order);
    const open = all.filter((y) => !y.graph);
    // gleichnamige freie Planner-Buckets übernehmen (in Reihenfolge, je einer)
    for (const y of open) {
      const hit = remote.find((r) => !taken.has(r.id) && bucketKey(r.name) === bucketKey(y.name));
      if (!hit) continue;
      taken.add(hit.id);
      linked.set(y.id, hit);
    }
    const hintOf = (y: (typeof all)[number]) => linked.get(y.id)?.orderHint ?? y.graph?.extra?.orderHint;
    for (const y of open) {
      if (linked.has(y.id)) continue;
      const i = all.indexOf(y);
      const prev = all.slice(0, i).reverse().map(hintOf).find(Boolean);
      const next = all.slice(i + 1).map(hintOf).find(Boolean);
      // once (#269): ein zweiter Bucket stünde im Plan des Teams; der nächste Durchlauf liest frisch und übernimmt
      const res = await x.t.request<GBucket>({ method: "POST", path: "/planner/buckets", body: { name: y.name, planId, orderHint: orderHintBetween(prev, next, all.map(hintOf)) }, once: true });
      if (res.status >= 200 && res.status < 300) {
        linked.set(y.id, res.body);
        posted.add(y.id);
        continue;
      }
      // Rest beim nächsten Versuch: Angelegtes wird dann wieder gelesen und übernommen (nichts doppelt)
      if (!linked.size || y.id === want) return classify(res, { method: "POST", path: "/planner/buckets" });
      break;
    }
  } finally {
    await unlockFlow(x, lock);
  }
  if (!linked.size) return gone();
  const at = new Date().toISOString();
  return done((s) => {
    // `stale`: Rückgängig brachte den Bucket mit seiner gelöschten Planner-ID zurück – die neue gilt
    for (const [id, g] of linked) patchItem(s.buckets, id, (y) => (!y.graph || y.id === stale) && (y.graph = { id: g.id, etag: g["@odata.etag"], extra: { orderHint: g.orderHint }, ...(posted.has(id) ? { createdHere: at } : {}) }));
  });
}

/**
 * Vor jedem DELETE neu prüfen, auch nach 412. Anders als bei getAll darf weder ein Seitenlimit noch eine
 * unvollständige Antwort als „leer“ gelten. Wiederholen nach Drosselung übernimmt die Warteschlange.
 */
/** `null`: den Plan gibt es nicht mehr (Aufgabenliste 404, nur beim Bucket; der Plan prüft sich vorher selbst) */
async function vorPlanLoeschung(x: Exec, planId: string, bucketId?: string): Promise<number | null> {
  const offen = () => new Stop({ status: "retry", error: tr("sync.planIsChangingRightNow") });
  const gelesen = new Set<string>();
  let anzahl = 0;
  let path = `/planner/plans/${planId}/tasks`;
  for (;;) {
    if (gelesen.has(path)) throw offen();
    gelesen.add(path);
    const seite = await x.call<{ value: GTask[]; "@odata.nextLink"?: string }>({ method: "GET", path }, [404]);
    // Plan weg: dann auch der Bucket (vor #419 galt 404 als „keine Aufgaben“; sonst hinge der Auftrag für immer)
    if (seite.status === 404 && bucketId && gelesen.size === 1) return null;
    if (seite.status !== 200 || !Array.isArray(seite.body?.value)) throw offen();
    for (const t of seite.body.value) {
      // abbrechen nur, wenn das Feld ganz fehlt (unvollständige Antwort); leer heißt „nicht in diesem Bucket“
      if (!t?.id || (bucketId && t.bucketId === undefined)) throw offen();
      if (!bucketId || t.bucketId === bucketId) anzahl++;
    }
    const weiter = seite.body["@odata.nextLink"];
    if (weiter === undefined) return anzahl;
    if (typeof weiter !== "string" || !weiter.trim()) throw offen();
    path = weiter;
  }
}

export const HANDLERS: Partial<Record<GraphOp["kind"], Handler>> = {
  async "project.plan"(op, x) {
    // Aufgaben nicht genutzt (Modul aus): kein Plan, keine Buckets/Aufgaben in Planner bzw. To Do
    if (!moduleOn(x.s, "tasks")) return gone();
    const p = find(x.s.projects, op.ref, tr("common.project"));
    const title = projectTitle(p, x.s);
    if (tasksIn(x, p) === "planner" && x.teamId()) {
      if (p.graph?.extra?.planId) return gone();
      let plan: { id: string; "@odata.etag"?: string } | undefined;
      // Ein anderes Gerät oder ein Kollege kann den Plan schon angelegt haben, bevor dieses Gerät dessen projekt.json
      // gelesen hat: Ordner-Projekt geweckt, aber auch ein Projekt mit projekt.json ohne Plan (Leitung gesetzt), dessen
      // Aufgaben aus 0.1.19 noch warten und das zwei Geräte nach dem Update gleichzeitig anlegen (Bestand Martin/Florian,
      // interne Notiz bestand-martin). Darum immer erst gleichnamigen Plan übernehmen, den kein anderes
      // Projekt nutzt (sonst zwei Pläne, die Aufgaben des einen sieht das andere Gerät nie)
      const taken = new Set(x.s.projects.filter((q) => q.id !== p.id).map((q) => q.graph?.extra?.planId).filter(Boolean));
      // Suchen und Anlegen unter derselben Sperre wie der Ablauf (FLOW_LOCK): weckten zwei Geräte das Projekt im selben
      // Moment, fanden beide keinen Plan und legten je einen an – darin dann je den ganzen Ablauf (Büro-Tag BT04,
      // ablauf-gleichzeitig.contract)
      const lock = await lockFlow(x, p, op, planLockName(title));
      try {
        plan = (await x.call<{ value: { id: string; title: string }[] }>({ method: "GET", path: `/groups/${x.teamId()}/planner/plans` })).body.value.find((y) => y.title === title && !taken.has(y.id));
        // once (#269): ein zweiter Plan im Team; nach unklarem Ausgang findet die Suche oben ihn über den Titel
        plan ??= (await x.call({ method: "POST", path: "/planner/plans", body: { container: { url: `${GRAPH_URL}/groups/${x.teamId()}` }, title }, once: true })).body;
      } finally {
        await unlockFlow(x, lock);
      }
      // Projekt hat schon projekt.json (Leitung gesetzt, Ordner-Projekt geweckt, Bestand aus 0.1.19): Plan-Verweis und
      // Bucket-Bedeutung dort nachtragen (project.doc wartet, bis die Buckets angelegt sind). Sonst kennt nur dieses
      // Gerät den Plan: ein Kollege mit 0.1.19 legt einen zweiten an, und die Bedeutung der Buckets sieht niemand
      // (Bestand Martin/Florian, Endstand 24.11.2026)
      const known = p.graph?.id ? (projectToDoc(x.s, p) as unknown as Record<string, unknown>) : undefined;
      const follow: GraphOp[] = known ? [{ key: `project.doc:${p.id}`, kind: "project.doc", ref: p.id, fields: { m365: null, statuses: null }, base: { m365: known.m365, statuses: known.statuses } }] : [];
      return { ...done((s) => patchItem(s.projects, p.id, (y) => (y.graph = { id: y.graph?.id ?? "", ...y.graph, extra: { ...(y.graph?.extra ?? {}), planId: plan!.id } })), tr("sync.plannerPlanCreated", { title })), follow };
    }
    // Planner, aber (noch) kein Firmenteam: der Plan entfiel bisher still, Aufgaben warteten bis zum Verwerfen
    // (Rückmeldung 23.11.2026). Jetzt wartet der Auftrag sichtbar („Firmenteam wählen“) und läuft nach der Wahl weiter
    if (tasksIn(x, p) === "planner" && x.ctx.caps.account === "work" && !p.graph?.extra?.planId) return { status: "member", error: tr("vor.sync.waitTeam"), noTeam: true };
    if (tasksIn(x, p) === "todo") {
      if (p.graph?.extra?.todoListId) return gone();
      // gleichnamige Liste übernehmen, wenn ein früherer Versuch sie evtl. schon angelegt hat (wie beim Plan) oder das
      // Projekt kein Ordner-Projekt ist (dann ordnet der Abgleich sie ohnehin über den Namen zu, map.ts `applyTodo`:
      // ein anderes eigenes Gerät kann sie gerade angelegt haben). Bei Ordner-Projekten sonst nicht – sonst hinge eine
      // eigene Liste „Einkauf“ still am Projektordner „Einkauf“
      let list: { id: string } | undefined;
      const taken = new Set(x.s.projects.filter((q) => q.id !== p.id).map((q) => q.graph?.extra?.todoListId).filter(Boolean));
      if (x.ctx.unknown || (!p.folderOnly && p.graph?.id)) list = (await x.call<{ value: { id: string; displayName: string }[] }>({ method: "GET", path: "/me/todo/lists" })).body.value.find((l) => l.displayName === title && !taken.has(l.id));
      list ??= (await x.call<{ id: string }>({ method: "POST", path: "/me/todo/lists", body: { displayName: title }, once: true })).body;
      return done((s) => patchItem(s.projects, p.id, (y) => (y.graph = { id: y.graph?.id ?? "", ...y.graph, extra: { ...(y.graph?.extra ?? {}), todoListId: list!.id } })), tr("sync.toDoListCreated", { title }));
    }
    return gone();
  },

  // ------------------------------------------------------------ Planner / To Do
  async "bucket.create"(op, x) {
    // Aufgaben nicht genutzt (Modul aus): kein Plan, keine Buckets/Aufgaben in Planner bzw. To Do
    if (!moduleOn(x.s, "tasks")) return gone();
    const b = find(x.s.buckets, op.ref, "Bucket");
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (b.graph) return appLog("info", "bucket", `${kurz(b.id)}: übersprungen, hat schon Planner-ID ${kurz(b.graph.id)} (nicht doppelt anlegen)`), gone();
    const p = x.s.projects.find((y) => y.id === b.projectId);
    if (tasksIn(x, p) !== "planner") return gone(); // To Do: Buckets bleiben lokal (Status)
    const planId = p?.graph?.extra?.planId;
    if (!planId) x.defer(tr("sync.planIsStillBeingCreated"));
    return createFlow(x, p!, planId!, b.id, op);
  },
  async "bucket.restore"(op, x) {
    // Rückgängig nach dem Zusammenführen doppelter Buckets: noch in Planner → nichts zu tun, sonst neu anlegen
    const b = find(x.s.buckets, op.ref, "Bucket");
    if (!b.graph) return gone();
    const p = x.s.projects.find((y) => y.id === b.projectId);
    const planId = p?.graph?.extra?.planId;
    if (!p || !planId || tasksIn(x, p) !== "planner") return gone();
    const remote = (await x.call<{ value: GBucket[] }>({ method: "GET", path: `/planner/plans/${planId}/buckets` })).body.value;
    if (remote.some((r) => r.id === b.graph!.id)) return done();
    const fresh = Object.create(x) as Exec;
    const id = b.id;
    Object.defineProperty(fresh, "s", { get: () => ({ ...x.s, buckets: x.s.buckets.map((y) => (y.id === id ? { ...y, graph: undefined } : y)) }) });
    return createFlow(fresh, p, planId, b.id, op, b.id);
  },
  async "bucket.patch"(op, x) {
    const b = find(x.s.buckets, op.ref, "Bucket");
    if (!b.graph) return gone();
    const body: Record<string, unknown> = {};
    if ("name" in (op.fields ?? {})) body.name = b.name;
    if ("order" in (op.fields ?? {})) {
      const siblings = x.s.buckets.filter((y) => y.projectId === b.projectId && y.id !== b.id).sort((a, c) => a.order - c.order);
      const hint = (y: (typeof siblings)[number] | undefined) => y?.graph?.extra?.orderHint as string | undefined;
      body.orderHint = orderHintBetween(hint([...siblings].reverse().find((y) => y.order < b.order && hint(y))), hint(siblings.find((y) => y.order >= b.order && hint(y))), siblings.map(hint));
    }
    let etag = b.graph.etag;
    for (let i = 0; i < 2; i += 1) {
      const res = await x.call<GBucket>({ method: "PATCH", path: `/planner/buckets/${b.graph.id}`, body, headers: { "if-match": etag ?? "*", prefer: "return=representation" } }, [412]);
      if (res.status !== 412) return done((s) => patchItem(s.buckets, b.id, (y) => y.graph && ((y.graph.etag = res.body?.["@odata.etag"] ?? y.graph.etag), (y.graph.extra = { orderHint: res.body?.orderHint ?? y.graph.extra?.orderHint ?? "" }), clearConflict(y))));
      const remote = (await x.call<GBucket>({ method: "GET", path: `/planner/buckets/${b.graph.id}` })).body;
      if ("name" in body && remote.name !== op.base?.name) return { status: "conflict", text: tr("sync.bucketRenamedInPlannerTo", { name: remote.name }) };
      etag = remote["@odata.etag"];
    }
    return { status: "retry", error: tr("sync.bucketIsChangingRightNow") };
  },
  async "bucket.delete"(op, x) {
    // Planner löscht die Aufgaben eines Buckets mit: nur leer löschen (eine hier noch unbekannte Aufgabe eines Kollegen
    // ginge sonst still verloren; Doppelte Buckets zusammenführen, Rückmeldung 23.11.2026)
    const planId = op.data?.planId as string | undefined;
    if (!planId || !op.data?.graphId) return { status: "conflict", text: tr("sync.bucketIsChangingRightNow") };
    let etag = op.data.etag as string | undefined;
    for (let i = 0; i < 2; i += 1) {
      const left = await vorPlanLoeschung(x, planId, op.data.graphId);
      if (left === null) return done();
      if (left) return { status: "conflict", text: tr("sync.bucketNotEmptyKept", { count: left }) };
      const res = await x.call({ method: "DELETE", path: `/planner/buckets/${op.data.graphId}`, headers: { "if-match": etag ?? "*" }, once: true, maxWaitMs: 0 }, [404, 412]);
      if (res.status !== 412) return done();
      // neue Fassung aus der Bucket-Liste des Plans (dieselbe Abfrage wie beim Lesen); fehlt er dort, ist er schon weg
      const neu = (await getAll<GBucket>(x.t, `/planner/plans/${planId}/buckets`)).find((b) => b.id === op.data!.graphId);
      if (!neu) return done();
      etag = neu["@odata.etag"];
    }
    return { status: "retry", error: tr("sync.bucketIsChangingRightNow") };
  },
  async "plan.delete"(op, x) {
    // „Doppelte Pläne zusammenführen“: zweiter Plan eines Projekts, nur leer und nur nach Bestätigung (domain/plan-dups.ts)
    const planId = op.data!.planId as string;
    if (!planId) return { status: "conflict", text: tr("sync.planIsChangingRightNow") };
    // Neue Aufgaben können in der Liste noch fehlen. Auch „Jetzt versuchen“ und Neustart wahren den Abstand.
    const jetzt = () => x.ctx.now?.() ?? Date.now();
    const abstand = 5 * 60_000;
    const leerSeit = op.data?.leerSeit as number | undefined;
    const warten = (afterMs: number): ExecResult => ({ status: "defer", reason: tr("sync.planIsChangingRightNow"), afterMs });
    const rest = leerSeit === undefined ? 0 : leerSeit + abstand - jetzt();
    if (rest > 0) return warten(rest);
    for (let i = 0; i < 2; i += 1) {
      const plan = await x.call<{ "@odata.etag"?: string }>({ method: "GET", path: `/planner/plans/${planId}` }, [404]);
      if (plan.status === 404) break;
      const left = await vorPlanLoeschung(x, planId);
      if (left) return { status: "conflict", text: tr("sync.planNotEmptyKept", { count: left }) };
      if (leerSeit === undefined) {
        await x.ctx.merke?.({ data: { leerSeit: jetzt() }, nurAuftrag: true });
        return warten(abstand);
      }
      const res = await x.call({ method: "DELETE", path: `/planner/plans/${planId}`, headers: { "if-match": plan.body["@odata.etag"] ?? "*" }, once: true, maxWaitMs: 0 }, [404, 412]);
      if (res.status !== 412) break;
      if (i === 1) return { status: "retry", error: tr("sync.planIsChangingRightNow") };
    }
    const title = op.data!.title as string;
    const projectId = op.data!.projectId as ID;
    return done((s) => {
      const all = s.graph?.duplicatePlans;
      if (!all?.[projectId]) return;
      const list = all[projectId]!.filter((d) => d.id !== planId);
      if (list.length) all[projectId] = list;
      else delete all[projectId];
    }, tr("sync.secondPlanDeleted", { title }));
  },
  async "task.create"(op, x) {
    // Aufgaben nicht genutzt (Modul aus): kein Plan, keine Buckets/Aufgaben in Planner bzw. To Do
    if (!moduleOn(x.s, "tasks")) return gone();
    const t = find(x.s.tasks, op.ref, tr("common.task"));
    if (t.graph || t.deleted) return gone();
    const p = x.s.projects.find((y) => y.id === t.projectId);
    if (tasksIn(x, p) === "todo") {
      const listId = p?.graph?.extra?.todoListId;
      if (!listId) x.defer(tr("sync.toDoListIsStill"));
      type TodoListed = { id: string; title: string; "@odata.etag"?: string };
      const sameTitle = async () => (await getAll<TodoListed>(x.t, `/me/todo/lists/${listId}/tasks`)).filter((y) => y.title === t.title);
      // letzter Versuch ohne Antwort: schon angelegt? Gleichnamige, die vor dem Anlegen nicht da war (#269: ohne Geräteuhr)
      const known = knownBefore(op);
      const earlier = x.ctx.unknown && known ? (await sameTitle()).find((y) => !known.includes(y.id)) : undefined;
      if (earlier) relinked("task.create (To Do)", t.id, earlier.id);
      if (earlier) {
        // Checkliste des ersten Versuchs vervollständigen (ging dessen Antwort verloren, fehlten die Punkte sonst)
        const ids = await addTodoChecklist(x, listId!, earlier.id, t.checklist, new Set());
        return done((s) => patchItem(s.tasks, t.id, (y) => {
          y.graph = { id: earlier.id, etag: earlier["@odata.etag"], extra: { todoListId: listId! } };
          y.checklist = y.checklist.map((c) => ({ ...c, id: ids[c.id] ?? c.id }));
        }), tr("sync.taskCreatedInToDo", { title: t.title }));
      }
      if (!(x.ctx.unknown && known)) await rememberKnown(x, (await sameTitle()).map((y) => y.id));
      // außenwirkung: keine Post an andere (eigene To-Do-Liste des Projekts) – Nutzer legt eine Aufgabe an
      // once (#269): eine zweite Aufgabe sähe der Nutzer in To Do; nach unklarem Ausgang die Suche über gemerkte IDs oben
      const created = (await x.call<{ id: string; "@odata.etag"?: string }>({ method: "POST", path: `/me/todo/lists/${listId}/tasks`, body: todoBody(x, t), once: true })).body;
      const ids = await addTodoChecklist(x, listId!, created.id, t.checklist, new Set());
      const at = new Date().toISOString();
      return done((s) => patchItem(s.tasks, t.id, (y) => {
        // noch nicht durch ein Lesen bestätigt: To Do listet Neues verzögert (graph/map.ts applyTodo)
        y.graph = { id: created.id, etag: created["@odata.etag"], extra: { todoListId: listId! }, createdHere: at };
        y.checklist = y.checklist.map((c) => ({ ...c, id: ids[c.id] ?? c.id }));
      }), tr("sync.taskCreatedInToDo", { title: t.title }));
    }
    if (tasksIn(x, p) !== "planner") return gone();
    const planId = p?.graph?.extra?.planId;
    if (!planId) x.defer(tr("sync.planIsStillBeingCreated"));
    let created: GTask | undefined;
    const sameTitle = async () => (await getAll<GTask>(x.t, `/planner/plans/${planId}/tasks`)).filter((y) => y.title === t.title);
    // letzter Versuch ohne Antwort: schon angelegt? Eigene gleichnamige, die vor dem Anlegen nicht da war (alle Seiten;
    // #269: ohne Geräteuhr – geht sie vor, galt die eigene als zu alt und Planner mailte ein zweites Mal)
    const known = knownBefore(op);
    if (erstNachsehen(x) && (known || x.ctx.wieder)) {
      const mine = x.s.people.find((q) => q.id === x.s.me)?.graph?.id;
      // nur die eigene: legt ein Kollege inzwischen eine gleichnamige an, bleibt sie seine (Rückmeldung 26.11.)
      // ohne gemerkte Liste (Auftrag aus einem älteren Stand, #401): nicht älter als diese und keiner anderen zugeordnet
      const seit = Date.parse(t.createdAt) - 5 * 60_000;
      const frei = (y: GTask) => !x.s.tasks.some((z) => z.id !== t.id && z.graph?.id === y.id) && !(Date.parse(y.createdDateTime ?? "") < seit);
      created = (await sameTitle()).find((y) => (known ? !known.includes(y.id) : frei(y)) && createdByMe(y, mine));
      if (created && x.ctx.wieder) zweiterLauf(op, "Aufgabe steht schon in Planner"); // i18n-ignore (Protokoll)
      if (created) relinked("task.create (Planner)", t.id, created.id);
    }
    // gerade angelegt (nicht aus der Liste übernommen): bis ein Lesen sie liefert, gilt ihr Fehlen nicht als gelöscht
    const createdHere = created ? undefined : new Date().toISOString();
    if (!created) {
      const offen = await nichtGefunden(x, op, () => ({ status: "failed", text: tr("sync.sendUnsure") }), t.assigneeIds.some((id) => id !== x.s.me));
      if (offen) return offen;
      const held = aussenOffen(x, op, taskAussen(x.s, undefined, t), true);
      if (held) return held;
      // vorhandene gleichnamige festhalten, unmittelbar vor dem Anlegen
      const vorhanden = x.ctx.unknown && known ? undefined : (await sameTitle()).map((y) => y.id);
      if (t.assigneeIds.some((id) => id !== x.s.me)) await merkeAufruf(x, op, vorhanden && { knownIds: vorhanden });
      else if (vorhanden) await rememberKnown(x, vorhanden);
    }
    // außenwirkung: Planner mailt jedem Zuständigen außer mir („Someone assigns a task to you“) – Nutzer wählt die Person ausdrücklich im Personenwähler bzw. bestätigt die Rückfrage
    created ??= (await x.call<GTask>({ method: "POST", path: "/planner/tasks", body: { planId, ...plannerTaskBody(x, t) } })).body;
    // Notiz und Checkliste stehen in den Details (eigener ETag, ändert sich kurz nach dem Anlegen oft noch: 412 →
    // neu lesen). Die Aufgabe ist angelegt – scheitern die Details, wird sie trotzdem verknüpft (sonst entstünde sie
    // beim nächsten Versuch doppelt) und trägt einen Hinweis.
    let detailsEtag: string | undefined;
    let detailsFailed: string | undefined;
    if (t.notes || t.checklist.length) {
      try {
        for (let attempt = 0; ; attempt += 1) {
          const details = (await x.call<GTaskDetails>({ method: "GET", path: `/planner/tasks/${created.id}/details` })).body;
          const res = await x.call<GTaskDetails>(
            {
              method: "PATCH",
              path: `/planner/tasks/${created.id}/details`,
              body: { description: t.notes, checklist: checklistPatch(t, []), previewType: t.checklist.length ? "checklist" : "description" },
              headers: { "if-match": details["@odata.etag"] ?? "*", prefer: "return=representation" },
            },
            attempt < 2 ? [412] : [],
          );
          if (res.status === 412) continue;
          detailsEtag = res.body?.["@odata.etag"];
          break;
        }
      } catch (error) {
        if (!(error instanceof Stop)) throw error;
        detailsFailed = error.result.status;
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("warn", "aufgaben", `Planner-Details nach dem Anlegen nicht gespeichert: ${detailsFailed}`);
      }
    }
    const c = created;
    return {
      status: "done",
      apply: (s) =>
        patchItem(s.tasks, t.id, (y) => {
          y.graph = { id: c.id, etag: c["@odata.etag"], detailsEtag, extra: { orderHint: c.orderHint ?? "", planId: planId! }, ...(createdHere ? { createdHere } : {}) };
          if (detailsFailed) y.graph.conflict = { at: new Date().toISOString(), text: tr("sync.taskDetailsNotSaved") };
        }),
      log: tr("sync.taskCreatedInPlanner", { title: t.title }),
      keepMark: !!detailsFailed,
    };
  },
  async "task.patch"(op, x) {
    const aktuell = find(x.s.tasks, op.ref, tr("common.task"));
    if (!aktuell.graph || aktuell.deleted) return gone();
    const f = op.fields ?? {};
    // Nach einer Rückkehr kann der Abruf bereits den alten Planner-Stand zeigen.
    const t = { ...aktuell, ...f, graph: aktuell.graph };
    if (t.graph.extra?.todoListId) {
      const listId = t.graph.extra.todoListId;
      const body = todoBody(x, t, f);
      if (Object.keys(body).length) await x.call({ method: "PATCH", path: `/me/todo/lists/${listId}/tasks/${t.graph.id}`, body }, [404]);
      const ids: Record<ID, string> = {};
      if ("checklist" in f) {
        const before = (op.base?.checklist as Task["checklist"]) ?? [];
        Object.assign(ids, await addTodoChecklist(x, listId, t.graph.id, t.checklist.filter((c) => !before.some((b) => b.id === c.id)), new Set(before.map((b) => b.id))));
        for (const c of t.checklist) {
          const old = before.find((b) => b.id === c.id);
          if (!old) continue;
          if (old.text !== c.text || old.done !== c.done) await x.call({ method: "PATCH", path: `/me/todo/lists/${listId}/tasks/${t.graph.id}/checklistItems/${c.id}`, body: { displayName: c.text, isChecked: c.done } }, [404]);
        }
        for (const old of before) if (!t.checklist.some((c) => c.id === old.id)) await x.call({ method: "DELETE", path: `/me/todo/lists/${listId}/tasks/${t.graph.id}/checklistItems/${old.id}` }, [404]);
      }
      return done((s) => patchItem(s.tasks, t.id, (y) => ((y.checklist = y.checklist.map((c) => ({ ...c, id: ids[c.id] ?? c.id }))), clearConflict(y))));
    }
    const taskKeys = Object.keys(f).filter((k) => k !== "notes" && k !== "checklist");
    let etag = t.graph.etag;
    let detailsEtag = t.graph.detailsEtag;
    let orderHint = t.graph.extra?.orderHint;
    /** zuletzt gelesene bzw. geschriebene Fassung (nur bei Zuständigen und Farbe) */
    let before: GTask | null = null;
    if (taskKeys.length) {
      if ("assigneeIds" in f) {
        const held = aussenOffen(x, op, taskAussen(x.s, { assigneeIds: (op.base?.assigneeIds as ID[] | undefined) ?? [] }, t));
        if (held) return held;
      }
      /** seit dem letzten Lesen fremd geänderte Felder; Zuständige nicht: die werden zusammengeführt */
      const fremd = (g: GTask) => {
        const remote = plannerToLocal(x, g, null, [t.color, op.base?.color as TaskColor | undefined]);
        const mein = (k: string) => (k === "completedAt" ? !!f[k] : f[k]);
        return remoteTouched(remote, { ...op, fields: Object.fromEntries(taskKeys.filter((k) => k !== "assigneeIds").map((k) => [k, f[k]])) }).filter((k) => !feldGleich(k, remote[k], mein(k)));
      };
      const konflikt = (felder: string[]): ExecResult => ({ status: "conflict", text: tr("sync.changedInPlannerAtThe", { value: felder.join(", ") || tr("common.task") }) });
      const bauen = () => {
        const body = plannerTaskBody(x, t, Object.fromEntries(taskKeys.filter((k) => k !== "assigneeIds").map((k) => [k, f[k]])), before ?? undefined, { color: op.base?.color as TaskColor | undefined, ...(op.base && "bucketId" in op.base ? { bucketId: op.base.bucketId as ID } : {}) });
        if ("assigneeIds" in f && before) {
          const zuweisen = assignmentsPatch(x, t, op, before);
          if (Object.keys(zuweisen).length) body.assignments = zuweisen;
        }
        return body;
      };
      /** weicht in etwas ab, das diesen Auftrag betrifft: Feld, Zuständige, unklare Zuweisung */
      const auffaellig = (g: GTask) => {
        if (fremd(g).length) return true;
        if (!("assigneeIds" in f)) return false;
        const war = ((op.base?.assigneeIds as ID[] | undefined) ?? []).map((id) => x.person(id)?.graph?.id).filter((uid) => !!uid);
        return !same([...war].sort(), Object.keys(g.assignments ?? {}).filter((uid) => g.assignments![uid]).sort());
      };
      const fassung = (g: GTask) => g["@odata.etag"];
      const lesen = (o: { bekannt?: string; abgelehnt?: string }) =>
        frischLesen(async () => {
          const res = await x.call<GTask>({ method: "GET", path: `/planner/tasks/${t.graph!.id}` }, [404]);
          return res.status === 404 ? null : res.body;
        }, { ...o, fassung, auffaellig });
      // Verschieben in einen Status mit anderem Fortschritt: frisch lesen, ob Planner noch den alten Wert hat (#419)
      const altBucket = op.base && "bucketId" in op.base ? x.s.buckets.find((b) => b.id === op.base!.bucketId) : undefined;
      const fortschritt = "bucketId" in f && !("completedAt" in f) && !!altBucket && !t.completedAt && plannerPercent(altBucket) !== percentOf(x.s, t);
      if (f.assigneeIds || f.color || fortschritt) {
        before = await lesen({ bekannt: etag });
        if (!before) return weg(tr("sync.taskNoLongerExistsIn"));
      }
      if (before && before["@odata.etag"] !== etag) {
        // frisch gelesen heißt: es kommt kein 412 – fremde Änderungen deshalb hier prüfen (#417)
        const touched = fremd(before);
        if (touched.length) return konflikt(touched);
        const frage = zuweisungUnklar(x, op, t, before);
        if (frage) return frage;
        etag = before["@odata.etag"] ?? etag;
      }
      let body = bauen();
      for (let i = 0; Object.keys(body).length; i += 1) {
        // außenwirkung: Planner mailt neu Zuständigen – Nutzer wählt die Person ausdrücklich bzw. bestätigt die Rückfrage
        const res = await x.call<GTask>({ method: "PATCH", path: `/planner/tasks/${t.graph.id}`, body, headers: { "if-match": etag ?? "*", prefer: "return=representation" } }, [404, 409, 412]);
        // Planner-Kennungen ändern sich nie: 404 heißt gelöscht – „gibt es nicht mehr“, kein Konflikt (#291)
        if (res.status === 404) return weg(tr("sync.taskNoLongerExistsIn"));
        // 409: Planner meldet dasselbe manchmal so („conflicted with already accepted changes“, wie beim Löschen)
        if (res.status !== 412 && res.status !== 409) {
          etag = res.body?.["@odata.etag"] ?? etag;
          orderHint = res.body?.orderHint ?? orderHint;
          if ("assigneeIds" in f) before = res.body ?? null;
          break;
        }
        const remote = await lesen({ abgelehnt: etag });
        if (!remote) return weg(tr("sync.taskNoLongerExistsIn"));
        const touched = fremd(remote);
        if (touched.length || i > 1) return konflikt(touched);
        etag = remote["@odata.etag"];
        if (before) {
          before = remote;
          body = bauen();
        }
      }
    }
    if ("notes" in f || "checklist" in f) {
      const details = (await x.call<GTaskDetails>({ method: "GET", path: `/planner/tasks/${t.graph.id}/details` })).body;
      const remote = plannerToLocal(x, { title: "", percentComplete: 0 } as GTask, details);
      const touched = remoteTouched({ notes: remote.notes, checklist: remote.checklist }, { ...op, fields: { ...("notes" in f ? { notes: f.notes } : {}), ...("checklist" in f ? { checklist: f.checklist } : {}) } });
      if (details["@odata.etag"] !== detailsEtag && touched.length) return { status: "conflict", text: tr("sync.changedInPlannerAtThe2", { join: touched.join(", ") }) };
      const body: Record<string, unknown> = {};
      if ("notes" in f) body.description = t.notes;
      if ("checklist" in f) body.checklist = checklistPatch(t, op.base?.checklist as Task["checklist"]);
      const res = await x.call<GTaskDetails>({ method: "PATCH", path: `/planner/tasks/${t.graph.id}/details`, body, headers: { "if-match": details["@odata.etag"] ?? "*", prefer: "return=representation" } });
      detailsEtag = res.body?.["@odata.etag"];
    }
    return done((s) =>
      patchItem(s.tasks, t.id, (y) => {
        if (!y.graph) return;
        y.graph = { ...y.graph, etag, detailsEtag, extra: { ...(y.graph.extra ?? {}), orderHint: orderHint ?? "" } };
        if ("assigneeIds" in f && before?.assignments) zustaendigeUebernehmen(s, y, t.assigneeIds, before.assignments);
        clearConflict(y);
      }),
    );
  },
  async "task.restore"(op, x) {
    const t = find(x.s.tasks, op.ref, tr("common.task"));
    if (!t.graph || t.deleted) return gone();
    const listId = t.graph.extra?.todoListId;
    const res = await x.call({ method: "GET", path: listId ? `/me/todo/lists/${listId}/tasks/${t.graph.id}` : `/planner/tasks/${t.graph.id}` }, [404]);
    if (res.status !== 404) return done();
    // in Planner/To Do schon gelöscht: neu anlegen, damit Rückgängig echt ist (sonst entfernt der nächste Abgleich sie)
    const fresh = Object.create(x) as Exec;
    const id = t.id;
    Object.defineProperty(fresh, "s", { get: () => ({ ...x.s, tasks: x.s.tasks.map((y) => (y.id === id ? { ...y, graph: undefined } : y)) }) });
    return (await handlerFor("task.create"))(op, fresh);
  },
  async "task.delete"(op, x) {
    const t = x.s.tasks.find((y) => y.id === op.ref);
    const listId = t?.graph?.extra?.todoListId;
    if (listId) {
      // außenwirkung: keine Post an andere (eigene To-Do-Liste des Projekts) – Nutzer löscht eine Aufgabe
      await x.call({ method: "DELETE", path: `/me/todo/lists/${listId}/tasks/${op.data!.graphId}` }, [404]);
      return done();
    }
    const path = `/planner/tasks/${op.data!.graphId}`;
    const base = Array.isArray(op.base?.assigneeIds) && Array.isArray(op.base?.checklist) ? op.base : undefined;
    let etag = op.data!.etag as string | undefined;
    const anders = (g: GTask) => {
      if (!base) return true;
      const remote = plannerToLocal(x, g, null);
      const personen = (base.assigneeIds as ID[]).filter((id) => !id.startsWith("c-"));
      return g.title !== base.title || !same(remote.due, base.due) || !same((remote.assigneeIds as ID[]).sort(), personen.sort());
    };
    // 409/412 bei verschobenen oder abgehakten Aufgaben (Rückmeldung 25.11.): mit neuer Fassung weiter, aber erst nach Vergleich.
    for (let i = 0; i < 3; i += 1) {
      const details = base ? await vorLoeschen(x, op, path, i === 0) : null;
      // Nie gelesene Details (Notiz und Checkliste lokal leer) oder unveränderte Fassung: keine fremde Änderung (#419)
      const gesehen = op.data?.detailsEtag as string | null | undefined;
      const unberuehrt = gesehen === null || (!!gesehen && details?.["@odata.etag"] === gesehen);
      const abweichung = !!base && !!details && !unberuehrt && detailsAnders(details, base);
      if (i || !etag || abweichung || (base && !details)) {
        const jetzt = await frischLesen(async () => {
          const res = await x.call<GTask>({ method: "GET", path }, [404]);
          return res.status === 404 ? null : res.body;
        }, { fassung: (g) => g["@odata.etag"], abgelehnt: etag, auffaellig: anders });
        if (!jetzt) return done();
        if (base && !details) break;
        if (abweichung || anders(jetzt)) return {
          status: "conflict", text: tr("sync.changedInPlannerAtThe", { value: tr("common.task") }),
          apply: (s) => {
            const lokal = s.tasks.find((y) => y.id === op.ref);
            if (lokal && (!lokal.deleted || lokal.graph?.id !== jetzt.id)) return;
            if (lokal) delete lokal.deleted;
            applyPlannerTasks(s, { tasks: [jetzt], details: details ? { [jetzt.id]: details } : {} });
          },
        };
        etag = jetzt["@odata.etag"];
        if (!etag) break;
      }
      // außenwirkung: niemand laut Doku (Planner-Mail beim Löschen nicht belegt) – Nutzer löscht die Aufgabe
      const res = await x.call({ method: "DELETE", path, headers: { "if-match": etag } }, [404, 409, 412]);
      if (res.status !== 412 && res.status !== 409) return done();
    }
    return { status: "retry", error: tr("sync.taskIsChangingRightNow") };
  },
  async "task.attachments"(op, x) {
    // Anhänge nach Planner (`references`) bzw. To Do (`attachments`, `linkedResources`) – graph/task-attachments.ts
    const t = find(x.s.tasks, op.ref, tr("common.task"));
    if (t.deleted) return gone();
    const removed = Object.entries(op.data ?? {})
      .filter(([k]) => k.startsWith("rm:"))
      .map(([, v]) => v as { ref?: string; todo?: TaskAttachment["todo"] });
    const pending = (t.attachments ?? []).filter(unpushed);
    if (!pending.length && !removed.length) return gone();
    if (!t.graph) x.defer(tr("taskAtt.wait.task"));
    const home = tasksHome(t);
    if (!home) return gone();
    try {
      return home === "todo" ? await todoAttachments(x, t, pending, removed) : await plannerAttachments(x, t, pending, removed);
    } catch (error) {
      // abgelehnt (nicht nur „später“): am Anhang sichtbar, mit „Erneut versuchen“ – nie still verworfen
      if (!(error instanceof Stop) || (error.result.status !== "failed" && error.result.status !== "conflict")) throw error;
      const text = error.result.text;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "aufgaben", `Anhänge nicht nach ${home === "todo" ? "To Do" : "Planner"} übertragen (${pending.length}): ${logSafe(text)}`);
      // Hinweis je Anhang (nicht zusätzlich der allgemeine der Warteschlange): Grund, wer es behebt, „Erneut versuchen“
      const status = Number(/:\s(\d{3})\b/.exec(text)?.[1]) || undefined;
      const errors: AttErrs = Object.fromEntries(pending.map((a) => [a.id, { code: "failed" as const, ...(status ? { status } : {}), text: shortReason(text) }]));
      return settleAttachments(x, t, {}, errors, tr("taskAtt.log.failed", { title: t.title }));
    }
  }
};
