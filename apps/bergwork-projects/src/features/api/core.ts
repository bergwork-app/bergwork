// Kern der Schnittstelle: Vertrag (Op, OpContext, ApiError) und gemeinsame Hilfen für alle Operationen – das Register
// selbst steht in ops.ts (Grundbestand) und ops/<bereich>.ts (Ausbau nach Bereichen, Rückmeldung 20./21.11.2026: die
// Schnittstelle stark ausbauen).

import type { FileNode, ID, ModuleId, State, StatusKind, TaskColor } from "../../domain/types";
import { moduleOn } from "../../domain/modules";
import { arr, bool, int, obj, str, validate, type ObjectSchema } from "./schema";
import { contactView, conversationView, eventView, findPerson, findProject, mailView, projectsMatching, projectDetail, projectSummary, taskView } from "../../domain/api-views";
import { searchAll, SEARCH_KINDS, type SearchKind } from "../../domain/search";
import { myMailboxIds, personalGroup, personalMailboxId, project as projectById, projectTitle, isCompleted, taskKind } from "../../domain/selectors";
import { STATUS_KINDS, fromLegacyClass } from "../../domain/status";
import { addTask, completeTask, deleteTask, moveTask, moveTaskToKind, renameTask, reopenTask, setAssignees, setColor, setDue, setNotes, type TaskResult } from "../../domain/tasks";
import { addComment, setPriority, type Priority } from "../../domain/tasks-planner";
import { instantiate, validateNewProject } from "../../domain/templates";
import { hasRight } from "../../domain/onboarding";
import { contextMailboxes, conversationThread, isEmail, listConversations, replyInput, saveDraft, setConversationDone, type DraftInput } from "../../domain/mail-actions";
import { assignConversation, folderId } from "../../domain/mail";
import { matchesMail, parseMailQuery } from "../../domain/mail-search";
import { childrenOf, COMPANY_ROOT, personalRootId, projectRootId, searchFiles } from "../../domain/files";
import { companyPathVariants } from "../../domain/company-storage";
import { eventsBetween } from "../../domain/calendar";
import { reachOf, segments, workDays, workSummary } from "../../domain/insights";
import { exportRows, toCsv, toJson } from "../../domain/billing";
import { createContact, visibleContacts } from "../../domain/contacts";
import { addDays, startOfDay } from "../../domain/dates";
import type { FilesApi } from "../../platform/types";
import { t as tr } from "../../i18n";
import { taskFromMail } from "../../domain/dnd";
import { numberSchemeOf, suggestNumber } from "../../domain/numbering";
import { categoryColor, mailCategories, setConversationCategory } from "../../domain/mail-tools";
import { breakRules, scheduleOf } from "../../domain/regional";
import { docTemplatesFor, documentName } from "../../domain/doc-templates";
import { createFile, createFolder, replaceContent, transferNodes, uniqueName } from "../../domain/files";
import { decodeText, encodeText, fromBase64, toBase64, TEXT_ENCODINGS, type TextEncodingName } from "../../domain/text-encoding";
import "../../i18n/automations";
import "../../i18n/api-ops";
import type { Schema } from "./schema";
import type { Access } from "../../domain/permissions";
import { FOLDER_ROLES, roleFolderId } from "../../domain/folder-roles";
import "../../i18n/api";


// ---------------------------------------------------------------- Vertrag

export type ApiScope = "read" | "write";
export type ConfirmPolicy = "all" | "delete" | "none";

export interface ApiClient {
  id: string;
  name: string;
  scopes: ApiScope[];
  confirm: ConfirmPolicy;
  paired?: boolean;
  createdAt?: string;
  lastUsedAt?: string;
}

export interface ConfirmRequest {
  client: ApiClient;
  title: string;
  detail: string;
  destructive: boolean;
}

export interface OpContext {
  client: ApiClient;
  state(): State;
  /** wie `mutate` der Oberfläche (Rückgängig, Abgleich) */
  mutate(label: string, fn: (draft: State) => void): void;
  /** Bestätigung in der App; false = abgelehnt */
  confirm(request: ConfirmRequest): Promise<boolean>;
  /** nach einer Änderung (Hinweis mit Rückgängig in der App) */
  changed?(label: string): void;
  /** Datei-Index der Desktop-App (fehlt: Suche im Zustand) */
  files?: FilesApi;
  now(): Date;
  /** Erteilte Microsoft-Berechtigungen des Kontos (fehlt: keine Prüfung, z. B. Demo) */
  granted?(): string[] | null;
  /**
   * Pakete (Automationen, später Apps): fehlende Rechte für diese Zugriffe (leer = erlaubt). Fehlt die Funktion, gilt
   * nur der Bereich des Zugangs (lesen / ändern) wie bei REST/MCP-Zugängen.
   */
  permits?(needs: Access[]): string[];
  /**
   * Wiederholung eines durch einen Absturz unterbrochenen Automationslaufs (domain/resume.ts): Operationen, die Dateien
   * oder Ordner anlegen, übernehmen Vorhandenes gleichen Namens und Inhalts statt „Name (2)“ anzulegen
   */
  resume?: boolean;
  /** Version der App (Kopf der Antworten, Fehlerbericht) */
  version?: string;
  /** Desktop-App: Übersicht und letzte Protokollzeilen, geschwärzt wie das Protokoll-ZIP (diagzip.rs); fehlt: Web, Tests */
  reportParts?(summary: string, lines: number): Promise<import("./ops/diagnose").ReportParts>;
  /** Gesammelte Änderungen jetzt schreiben (Automationen sammeln je Lauf; vor dem Einlesen von der Platte) */
  flush?(): void;
}

/** Fehler mit HTTP-Status (MCP: Werkzeugfehler bzw. JSON-RPC-Fehler) */
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: string[],
  ) {
    super(message);
  }
}

/** Rohantwort (z. B. CSV) statt JSON */
export interface RawResult {
  raw: { contentType: string; body: string };
}

export interface Op<A = Record<string, unknown>> {
  /** Werkzeugname (MCP) und operationId (OpenAPI) */
  name: string;
  title: string;
  description: string;
  scope: ApiScope;
  destructive?: boolean;
  idempotent?: boolean;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  /** relativ zu /api/v1, Parameter in {} */
  path: string;
  /** Gruppe in OpenAPI */
  tag: string;
  /** gehört zu einem abschaltbaren Programm (Modul aus: nicht in der MCP-Werkzeugliste, Aufruf → 404) */
  module?: ModuleId;
  /**
   * Microsoft-Berechtigungen, die über die Anmeldung hinaus nötig sind (z. B. mit Admin-Zustimmung). Fehlt eine beim
   * angemeldeten Konto, antwortet die Operation mit 403 und die App zeigt sie an (Rückmeldung 20.11.: die Schnittstelle
   * darf alles, was die Microsoft-Verwaltung der App erlaubt; Heikles wird gekennzeichnet).
   */
  needs?: string[];
  /** Recht im Manifest von Automationen/Apps (domain/permissions.ts); fehlt = Tabelle PERMISSION in ops.ts */
  permission?: string;
  /** Wirkung außerhalb des Zustands, die „Lauf rückgängig“ nicht zurücknimmt (Mail gesendet, Chat gepostet, endgültig gelöscht) */
  irreversible?: boolean;
  /**
   * Außenwirkung (domain/aussen.ts): schickt anderen Post (Mail, Teams-Nachricht). Von außen (API/MCP) immer mit
   * Bestätigung in der App, gleich welche Bestätigungsregel der Zugang hat; Automationen nur mit dem ausdrücklich
   * erteilten Recht. Termine und Planner-Zuweisungen fragt der Abgleich selbst (graph/sync.ts).
   */
  aussen?: boolean;
  /** Recht + Orte dieses Aufrufs (Dateien: wo); fehlt = nur `permission` */
  access?(s: State, args: A): Access[];
  input: ObjectSchema;
  /** Text der Bestätigung in der App (Schreibaktionen) */
  describe?(s: State, args: A): string;
  run(ctx: OpContext, args: A): unknown;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const op = <A>(o: Op<A>) => o as unknown as Op<any>;

// ---------------------------------------------------------------- Hilfen

// Grundarten; die Bucketklassen bis Schnittstelle 1.x werden weiter angenommen (backlog, todo, in_progress …)
export const CATEGORY: string[] = [...STATUS_KINDS, "backlog", "todo", "in_progress", "waiting_external", "review", "completed"];
export const kindOf = (v: string): StatusKind => (STATUS_KINDS as string[]).includes(v) ? (v as StatusKind) : fromLegacyClass(v).kind;
export const COLORS: TaskColor[] = ["default", "grey", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"];
export const PRIORITY: Priority[] = ["urgent", "important", "medium", "low"];

export const projectRef = str(() => tr("api.projectRef"));
export const personRef = str(() => tr("api.personIdEmailNameOr"));

export function needProject(s: State, ref: string) {
  const p = findProject(s, ref);
  if (!p) {
    // mehrdeutig: Vorschläge nennen, damit ein Agent nachfragen oder genauer angeben kann
    const like = projectsMatching(s, ref).slice(0, 8).map((x) => `${x.number ? `${x.number} ` : ""}${x.name}`);
    throw new ApiError(404, like.length ? `${tr("api.projectNotFound2", { ref })} – ${like.join("; ")}` : tr("api.projectNotFound2", { ref }));
  }
  return p;
}

export function needTask(s: State, id: string) {
  const t = s.tasks.find((x) => x.id === id && !x.deleted);
  if (!t) throw new ApiError(404, tr("api.taskNotFound", { id }));
  return t;
}

export function needMail(s: State, id: string) {
  const boxes = myMailboxIds(s);
  const m = s.mails.find((x) => x.id === id && boxes.includes(x.mailboxId));
  if (!m) throw new ApiError(404, tr("api.emailNotFound", { id }));
  return m;
}

export function people(s: State, refs: string[]): ID[] {
  return refs.map((r) => {
    const p = findPerson(s, r);
    if (!p) throw new ApiError(404, tr("api.personNotFound", { r }));
    return p.id;
  });
}

export function check(result: TaskResult) {
  if (!result.ok) throw new ApiError(409, result.reason);
}

/** Tag `YYYY-MM-DD` oder Zeitpunkt; Tage zählen ganz (bis = einschließlich) */
export function range(from: string | undefined, to: string | undefined, now: Date, days = 7) {
  const parse = (v: string, end: boolean) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? (end ? addDays(new Date(`${v}T00:00:00`), 1) : new Date(`${v}T00:00:00`)) : new Date(v));
  const start = from ? parse(from, false) : startOfDay(now);
  const end = to ? parse(to, true) : addDays(start, days);
  if (end <= start) throw new ApiError(400, tr("api.toIsBeforeFrom"));
  return { from: start, to: end };
}

/** Änderung ausführen (ein Rückgängig-Schritt; wirft die Domäne, bleibt der Zustand unverändert) */
export function change<T>(ctx: OpContext, label: string, fn: (d: State) => T): T {
  let out!: T;
  ctx.mutate(`${label} (${ctx.client.name})`, (d) => {
    out = fn(d);
  });
  ctx.changed?.(label);
  return out;
}

export const fileRoot = (s: State, args: { projectId?: string; area?: "personal" | "company" }): ID => {
  if (args.projectId) return projectRootId(needProject(s, args.projectId).id);
  return args.area === "company" ? COMPANY_ROOT : personalRootId(s.me);
};

export interface FileEntry {
  name: string;
  path: string;
  kind: "file" | "folder";
  size?: number;
  modified?: string;
  /** nur online (Platzhalter) bzw. immer auf dem Gerät */
  cloud?: "online" | "pinned";
  count?: number;
  id?: ID;
}

/** Ordner im Zustand über den Pfad finden */
export function folderByPath(s: State, rootId: ID, path: string): ID | null {
  let parent: ID | null = null;
  for (const part of path.split("/").filter(Boolean)) {
    const next: FileNode | undefined = childrenOf(s, rootId, parent).find((n) => n.kind === "folder" && n.name === part && !n.trashedAt);
    if (!next) throw new ApiError(404, tr("api.folderNotFound", { path }));
    parent = next.id;
  }
  return parent;
}

export function statePath(s: State, id: ID): string {
  const parts: string[] = [];
  let n = s.files.find((f) => f.id === id);
  while (n) {
    parts.unshift(n.name);
    n = n.parentId ? s.files.find((f) => f.id === n!.parentId) : undefined;
  }
  return parts.join("/");
}

// ---------------------------------------------------------------- Pfade in Ablagen (auch nicht gezeigte Ordner)

/**
 * Teile eines Pfads in einer Ablage; `.` entfällt, `..` ist ein Fehler (#354): kein Pfad – auch nicht aus einer
 * Einstellung einer Automation – zeigt aus seiner Ablage bzw. seinem Projekt heraus
 */
export const pathParts = (path: string) => {
  const parts = path.replace(/\\/g, "/").split("/").map((p) => p.trim()).filter((p) => p && p !== ".");
  if (parts.includes("..")) throw new ApiError(400, tr("automations.api.pathUp", { path }));
  return parts;
};

/** Desktop: Ordner der lokalen Ablage einlesen, bevor im Zustand gesucht wird (der Zustand spiegelt nur Gezeigtes) */
export async function listed(rootId: ID, folderId: ID | null) {
  const { ensureListed } = await import("../../platform/filesync");
  // still: Schnittstelle: Index nicht bereit – Rückfall auf den Zustand
  await ensureListed(rootId, folderId).catch(() => undefined);
}

/**
 * Unternehmensablage: Pfad gegen beide Wurzeln (Bibliothek, früher die Hauptablage; domain/company-storage.ts) – der
 * erste, der trifft; sonst der Fehler bzw. das Anlegen für den Pfad wie angegeben
 */
async function eitherRoot<T>(ctx: OpContext, rootId: ID, path: string, find: (p: string) => Promise<T>, fallback: () => Promise<T>): Promise<T> {
  const variants = rootId === COMPANY_ROOT ? companyPathVariants(ctx.state(), path) : [];
  for (const p of variants.length > 1 ? variants : []) {
    try {
      return await find(p);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) throw e;
    }
  }
  return fallback();
}

/** Ordner über den Pfad (Groß-/Kleinschreibung egal wie im Explorer); `create` legt fehlende an */
export async function folderAt(ctx: OpContext, rootId: ID, path: string, create: boolean): Promise<ID | null> {
  return eitherRoot(ctx, rootId, path, (p) => folderAtExact(ctx, rootId, p, false), () => folderAtExact(ctx, rootId, path, create));
}

async function folderAtExact(ctx: OpContext, rootId: ID, path: string, create: boolean): Promise<ID | null> {
  let parent: ID | null = null;
  for (const part of pathParts(path)) {
    await listed(rootId, parent);
    const next: FileNode | undefined = childrenOf(ctx.state(), rootId, parent).find((n) => n.kind === "folder" && !n.trashedAt && n.name.toLowerCase() === part.toLowerCase());
    if (next) {
      parent = next.id;
      continue;
    }
    if (!create) throw new ApiError(404, tr("api.folderNotFound", { path }));
    const within: ID | null = parent;
    change(ctx, tr("automations.api.folderCreated", { path: part }), (d) => void (parent = createFolder(d, rootId, within, part).id));
  }
  return parent;
}

/** Vor dem Kopieren: hier nie geöffnete Ordner ganz einlesen, sonst fehlte ihr Inhalt in der Kopie (platform/filesync.ts) */
export async function fuerKopie(ctx: OpContext, ids: ID[], target: { rootId: ID; parentId: ID | null }) {
  if (!ctx.files) return;
  ctx.flush?.();
  await (await import("../../platform/filesync")).listForTransfer(ids, target, "copy");
}

export async function nodeAt(ctx: OpContext, rootId: ID, path: string): Promise<FileNode> {
  return eitherRoot(ctx, rootId, path, (p) => nodeAtExact(ctx, rootId, p), () => nodeAtExact(ctx, rootId, path));
}

async function nodeAtExact(ctx: OpContext, rootId: ID, path: string): Promise<FileNode> {
  const parts = pathParts(path);
  const name = parts.pop();
  if (!name) throw new ApiError(400, tr("automations.api.filePath"));
  const parent = await folderAtExact(ctx, rootId, parts.join("/"), false);
  await listed(rootId, parent);
  const node = childrenOf(ctx.state(), rootId, parent).find((n) => !n.trashedAt && n.name.toLowerCase() === name.toLowerCase());
  if (!node) throw new ApiError(404, tr("automations.api.fileNotFound", { path }));
  return node;
}

export async function fileAt(ctx: OpContext, rootId: ID, path: string): Promise<FileNode> {
  const node = await nodeAt(ctx, rootId, path);
  if (node.kind !== "file") throw new ApiError(400, tr("automations.api.isFolder", { path }));
  return node;
}

export async function bytesOf(node: FileNode): Promise<Uint8Array> {
  if (node.content?.type === "text") return new TextEncoder().encode(node.content.text);
  if (!node.content) return new Uint8Array();
  const { fileBlob } = await import("../files/download");
  const { blob } = await fileBlob(node);
  return new Uint8Array(await blob.arrayBuffer());
}


// ---------------------------------------------------------------- Ausbau nach Bereichen (ops/<bereich>.ts)

/** Titel/Beschreibung aus dem Katalog i18n/api-ops.ts (`ops.<name>.t`, `ops.<name>.d`) */
const anyText = tr as unknown as (key: string) => string;
export const opText = (name: string, part: "t" | "d") => anyText(`ops.${name}.${part}`);
/** Parameterbeschreibung aus dem Katalog (`ops.p.<schlüssel>`) */
export const P = (key: string) => () => anyText(`ops.p.${key}`);

/** Operation mit Texten aus dem Katalog */
export function defineOp<A>(o: Omit<Op<A>, "title" | "description">): Op {
  return op<A>({
    ...o,
    get title() {
      return opText(o.name, "t");
    },
    get description() {
      return opText(o.name, "d");
    },
  } as Op<A>);
}

/** Datei/Ordner über ID oder Pfad (mit projectId/area) */
export interface NodeRef {
  id?: string;
  path?: string;
  projectId?: string;
  area?: "personal" | "company";
}

/**
 * Knoten über seine ID, aber nie auf einem Laufwerk unter „Dieser PC“ (auch kein angehefteter Ordner darauf): Dort
 * arbeitet nur der Nutzer selbst, Automationen und Schnittstelle sehen nur die Ablagen (Sicherheitsprüfung 0.1.20 –
 * sonst erreichten sie per ID die ganze Platte, als „persönlich“ eingestuft).
 */
export function apiNode(s: State, id: string, includeTrashed = false): FileNode | undefined {
  const n = s.files.find((f) => f.id === id && (includeTrashed || !f.trashedAt));
  return n && !s.fileRoots.find((r) => r.id === n.rootId)?.drive ? n : undefined;
}

export async function resolveNode(ctx: OpContext, ref: NodeRef): Promise<FileNode> {
  if (ref.id) {
    const n = apiNode(ctx.state(), ref.id);
    if (!n) throw new ApiError(404, tr("automations.api.fileNotFound", { path: ref.id }));
    return n;
  }
  if (!ref.path) throw new ApiError(400, tr("automations.api.filePath"));
  return nodeAt(ctx, fileRoot(ctx.state(), ref), ref.path);
}

export const nodeRefSchema = (extra: Record<string, Schema> = {}) =>
  obj({ id: str(P("fileId")), path: str(P("path")), projectId: projectRef, area: str(P("area"), { enum: ["personal", "company"] }), ...extra });

export type Where = { projectId?: string; area?: "personal" | "company" };

/** Orte eines Pfads: `project/<pfad>` und, liegt er in einem Rollenordner, zusätzlich `project/<rolle>/<rest>` */
export function locations(s: State, ref: Where, path: string): string[] {
  const literal = pathParts(path).join("/");
  if (!ref.projectId) return [`${ref.area ?? "personal"}/${literal}`.replace(/\/$/, "")];
  const out = [`project/${literal}`.replace(/\/$/, "")];
  const p = findProject(s, ref.projectId);
  if (!p) return out;
  for (const role of FOLDER_ROLES) {
    const id = roleFolderId(s, p.id, role);
    const rp = id ? statePath(s, id) : "";
    if (!rp) continue;
    const lower = literal.toLowerCase();
    if (lower === rp.toLowerCase() || lower.startsWith(`${rp.toLowerCase()}/`)) out.push(`project/${role}${literal.slice(rp.length)}`);
  }
  return out;
}

