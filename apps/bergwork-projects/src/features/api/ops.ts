// Operationen der Schnittstelle – eine Liste für REST (`rest.ts`), MCP-Werkzeuge (`mcp.ts`) und OpenAPI
// (`openapi.ts`). Jede Operation ruft die Domänenfunktionen der Oberfläche; Änderungen laufen über `mutate`
// (Rückgängig, Microsoft-365-Abgleich) und – je nach Zugang – erst nach Bestätigung in der App.

import { sameBytes } from "../../domain/resume";
import type { FileNode, ID, ModuleId, State, StatusKind, TaskColor } from "../../domain/types";
import { moduleOn } from "../../domain/modules";
import { arr, bool, int, obj, str, validate, type ObjectSchema } from "./schema";
import { contactView, conversationView, eventView, findPerson, findProject, mailView, projectDetail, projectSummary, taskView } from "../../domain/api-views";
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
import { createFile, createFolder, replaceContent, transferNodes, ungeoeffnet, uniqueName } from "../../domain/files";
import { decodeText, encodeText, fromBase64, toBase64, TEXT_ENCODINGS, type TextEncodingName } from "../../domain/text-encoding";
import "../../i18n/automations";
import type { Access } from "../../domain/permissions";
import "../../i18n/api";

import {
  op,
  CATEGORY,
  kindOf,
  COLORS,
  PRIORITY,
  projectRef,
  personRef,
  needProject,
  needTask,
  needMail,
  people,
  check,
  range,
  change,
  fileRoot,
  FileEntry,
  folderByPath,
  statePath,
  pathParts,
  listed,
  folderAt,
  nodeAt,
  fileAt,
  fuerKopie,
  bytesOf,
  type Op,
  type Where,
  locations,
  ApiError,
  type ApiClient,
  type OpContext,
  type RawResult,
  type ConfirmPolicy,
  type ApiScope,
  type ConfirmRequest,
} from "./core";
export * from "./core";

import { FILE_OPS } from "./ops/files";
import { MAIL_OPS } from "./ops/mail";
import { TASK_OPS } from "./ops/tasks";
import { CALENDAR_OPS } from "./ops/calendar";
import { PEOPLE_OPS } from "./ops/people";
import { BILLING_OPS } from "./ops/billing";
import { PROJECT_OPS } from "./ops/projects";
import { SETTINGS_OPS } from "./ops/settings";
import { DIAGNOSE_OPS } from "./ops/diagnose";
import "../../i18n/ansichten";

// ---------------------------------------------------------------- Operationen

const BASE_OPS: Op[] = [
  // ------------------------------------------------ Projekte
  op<{ scope?: "personal" | "company"; includeArchived?: boolean; query?: string }>({
    name: "projects_list",
    get title() { return tr("api.listProjects"); },
    get description() { return tr("api.listsProjectsWithProgressCompleted"); },
    scope: "read",
    method: "GET",
    path: "/projects",
    get tag() { return tr("common.projects"); },
    input: obj({ scope: str(() => tr("api.personalYouReInvolvedCompany"), { enum: ["personal", "company"] }), includeArchived: bool(() => tr("api.includeArchived")), query: str(() => tr("api.filterByNumberOrName")) }),
    run: (ctx, a) => {
      const s = ctx.state();
      const q = a.query?.trim().toLowerCase();
      const list = s.projects
        .filter((p) => a.includeArchived || !p.archived)
        .filter((p) => a.scope !== "personal" || personalGroup(s, p.id) !== "none")
        .filter((p) => !q || projectTitle(p, s).toLowerCase().includes(q))
        .sort((x, y) => x.number.localeCompare(y.number));
      return { projects: list.map((p) => projectSummary(s, p)) };
    },
  }),
  op<{ projectId: string }>({
    name: "project_get",
    get title() { return tr("api.getProject"); },
    get description() { return tr("api.aProjectWithTeamVariables"); },
    scope: "read",
    method: "GET",
    path: "/projects/{projectId}",
    get tag() { return tr("common.projects"); },
    input: obj({ projectId: projectRef }, ["projectId"]),
    run: (ctx, a) => projectDetail(ctx.state(), needProject(ctx.state(), a.projectId)),
  }),
  op<{ name: string; number?: string; templateId?: string; ownerId?: string; memberIds?: string[]; variables?: Record<string, unknown>; roles?: Record<string, string[]>; noFolder?: boolean }>({
    name: "project_create",
    get title() { return tr("common.createProject"); },
    get description() { return tr("api.createsAProjectLikeNew"); },
    scope: "write",
    method: "POST",
    path: "/projects",
    get tag() { return tr("common.projects"); },
    input: obj(
      {
        name: str(() => tr("projects.projectName"), { minLength: 1, maxLength: 200 }),
        number: str(() => tr("api.projectNumberEG26031")),
        templateId: str(() => tr("api.templateIdFromTemplateslistOmitted")),
        ownerId: personRef,
        memberIds: arr(() => tr("common.projectTeam"), personRef),
        variables: { type: "object", get description() { return tr("api.templateVariablesKeyValueText"); }, properties: {}, additionalProperties: true },
        roles: { type: "object", get description() { return tr("api.rolesKeyToIds"); }, properties: {}, additionalProperties: true },
        noFolder: bool(() => tr("api.donTCreateAFolder")),
      },
      ["name"],
    ),
    describe: (s, a) => tr("api.createProject", { join: [a.number, a.name].filter(Boolean).join(" "), value: a.templateId ? tr("api.fromTemplate", { value: s.templates.find((t) => t.id === a.templateId)?.name ?? a.templateId }) : "" }),
    run: (ctx, a) => {
      const s = ctx.state();
      if (!hasRight(s, "createProjects")) throw new ApiError(403, tr("api.youReNotAllowedTo"));
      if (a.templateId && !s.templates.some((t) => t.id === a.templateId)) throw new ApiError(404, tr("api.templateNotFound", { templateId: a.templateId }));
      const variables = Object.fromEntries(Object.entries(a.variables ?? {}).map(([k, v]) => [k, String(v ?? "")]));
      // Rollen der Vorlage: interne Rollen binden Mitarbeiter, Kontaktrollen Kontakte (ID)
      const template = s.templates.find((t) => t.id === a.templateId);
      const roleContacts: Record<string, ID[]> = {};
      const rolePeople: Record<string, ID[]> = {};
      for (const [key, raw] of Object.entries(a.roles ?? {})) {
        const ids = (Array.isArray(raw) ? raw : [raw]).map(String);
        const role = template?.roles.find((r) => r.key === key);
        if (!role) throw new ApiError(400, tr("api.unknownRole", { key }));
        if (role.kind === "person") rolePeople[key] = people(s, ids);
        else roleContacts[key] = ids.map((id) => s.contacts.find((c) => c.id === id || c.emails.includes(id))?.id ?? id);
      }
      // ohne Angabe: nächste freie Nummer nach Nummernschema (Vorlage bzw. Unternehmen); "" = keine Nummer
      const number = a.number === undefined ? suggestNumber(s, a.templateId, ctx.now()) : a.number.trim();
      const input = { templateId: a.templateId ?? null, name: a.name.trim(), number, ownerId: a.ownerId ? people(s, [a.ownerId])[0]! : s.me, memberIds: a.memberIds ? people(s, a.memberIds) : undefined, variables, roleContacts, rolePeople, noFolder: a.noFolder, now: ctx.now() };
      const errors = validateNewProject(s, input);
      if (errors.length) throw new ApiError(409, errors.join("; "), errors);
      const id = change(ctx, tr("common.projectCreated"), (d) => instantiate(d, input));
      return projectDetail(ctx.state(), projectById(ctx.state(), id)!);
    },
  }),
  op({
    name: "templates_list",
    get title() { return tr("api.listTemplates"); },
    get description() { return tr("api.projectTemplatesWithVariablesKey"); },
    scope: "read",
    method: "GET",
    path: "/templates",
    get tag() { return tr("common.projects"); },
    input: obj({}),
    run: (ctx) => ({
      templates: ctx
        .state()
        .templates.filter((t) => t.active)
        .map((t) => ({
          id: t.id,
          name: t.name,
          description: t.description,
          version: t.version,
          variables: t.variables.map((v) => ({ key: v.key, label: v.label, type: v.type, required: !!v.required, default: v.value })),
          roles: t.roles.map((r) => ({ ...r, kind: r.kind ?? "contact" })),
          buckets: t.buckets,
          tasks: t.tasks.length,
          numberScheme: numberSchemeOf(ctx.state(), t.id),
          nextNumber: suggestNumber(ctx.state(), t.id, ctx.now()),
        })),
    }),
  }),
  op({
    name: "people_list",
    get title() { return tr("api.listEmployees"); },
    get description() { return tr("api.peopleInTheCompanyFor"); },
    scope: "read",
    method: "GET",
    path: "/people",
    get tag() { return tr("common.projects"); },
    input: obj({}),
    run: (ctx) => {
      const s = ctx.state();
      return { people: s.people.map((p) => ({ id: p.id, name: p.name, email: p.email, title: p.title, me: p.id === s.me })) };
    },
  }),

  // ------------------------------------------------ Aufgaben
  op<{ projectId?: string; assignee?: string; status?: string; category?: StatusKind; statusId?: string; query?: string; dueBefore?: string; createdSince?: string; limit?: number }>({
    name: "tasks_list",
    get title() { return tr("api.listTasks"); },
    get description() { return tr("api.tasksPlannerFilteredByProject"); },
    scope: "read",
    method: "GET",
    path: "/tasks",
    get tag() { return tr("common.tasks"); },
    module: "tasks",
    input: obj({
      projectId: projectRef,
      assignee: personRef,
      status: str(() => tr("api.openDoneAllBucketClass"), { enum: ["open", "done", "all", "backlog", "todo", "in_progress", "waiting_external", "review", "completed"] }),
      category: str(() => tr("api.bucketClass"), { enum: [...STATUS_KINDS] }),
      statusId: str(() => tr("api.bucketFromProjectget")),
      query: str(() => tr("api.textInTitleOrNotes")),
      dueBefore: str(() => tr("api.dueOnOrBeforeYyyymmdd"), { format: "date" }),
      createdSince: str(() => tr("api.createdSince")),
      limit: int(() => tr("api.atMostDefault200"), { minimum: 1, maximum: 2000 }),
    }),
    run: (ctx, a) => {
      const s = ctx.state();
      const projectId = a.projectId ? needProject(s, a.projectId).id : undefined;
      const assignee = a.assignee ? people(s, [a.assignee])[0] : undefined;
      // alte Bucketklasse als status = Filter auf die Grundart
      const status = a.status && !["open", "done", "all"].includes(a.status) ? "all" : a.status ?? (a.category || a.statusId ? "all" : "open");
      const category = a.category ?? (a.status && !["open", "done", "all"].includes(a.status) ? kindOf(a.status) : undefined);
      const q = a.query?.trim().toLowerCase();
      // „neue Aufgaben seit …“: Tag (00:00 Ortszeit) oder Zeitpunkt
      const since = a.createdSince ? Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(a.createdSince) ? `${a.createdSince}T00:00` : a.createdSince) : undefined;
      if (since !== undefined && Number.isNaN(since)) throw new ApiError(400, tr("api.createdSince"));
      const list = s.tasks.filter((t) => {
        if (t.deleted || (projectId && t.projectId !== projectId) || (assignee && !t.assigneeIds.includes(assignee))) return false;
        const done = isCompleted(s, t);
        if (status === "open" ? done : status === "done" ? !done : false) return false;
        if ((category && taskKind(s, t) !== category) || (a.statusId && t.bucketId !== a.statusId)) return false;
        if (a.dueBefore && (!t.due || t.due > a.dueBefore)) return false;
        if (since !== undefined && !(Date.parse(t.createdAt) >= since)) return false;
        return !q || t.title.toLowerCase().includes(q) || t.notes.toLowerCase().includes(q);
      });
      list.sort((x, y) => (x.due ?? "9999").localeCompare(y.due ?? "9999") || x.order - y.order);
      return { total: list.length, tasks: list.slice(0, a.limit ?? 200).map((t) => taskView(s, t)) };
    },
  }),
  op<{ taskId: string }>({
    name: "task_get",
    get title() { return tr("api.getTask"); },
    get description() { return tr("api.aTaskWithNotesChecklist"); },
    scope: "read",
    method: "GET",
    path: "/tasks/{taskId}",
    get tag() { return tr("common.tasks"); },
    module: "tasks",
    input: obj({ taskId: str(() => tr("api.taskId")) }, ["taskId"]),
    run: (ctx, a) => {
      const s = ctx.state();
      const t = needTask(s, a.taskId);
      const name = (id: ID) => s.people.find((p) => p.id === id)?.name;
      return {
        ...taskView(s, t),
        comments: (t.comments ?? []).map((c) => ({ id: c.id, by: name(c.by), at: c.at, text: c.text })),
        attachments: (t.attachments ?? []).map((x) => ({ id: x.id, name: x.name, fileId: x.fileId, url: x.url, conversationId: x.conversationId })),
        history: (t.history ?? []).map((h) => ({ at: h.at, by: name(h.by), text: h.text })),
      };
    },
  }),
  op<{ projectId: string; title: string; bucketId?: string; statusId?: string; status?: string; category?: string; assigneeIds?: string[]; due?: string; notes?: string; color?: TaskColor; priority?: Priority }>({
    name: "task_create",
    get title() { return tr("common.createTask"); },
    get description() { return tr("api.createsATaskInThe"); },
    scope: "write",
    method: "POST",
    path: "/tasks",
    get tag() { return tr("common.tasks"); },
    module: "tasks",
    input: obj(
      {
        projectId: projectRef,
        title: str(() => tr("common.title"), { minLength: 1, maxLength: 500 }),
        bucketId: str(() => tr("api.bucketFromProjectget")),
        statusId: str(() => tr("api.bucketFromProjectget")),
        category: str(() => tr("api.bucketClassInsteadOfBucket"), { enum: CATEGORY }),
        status: str(() => tr("api.bucketClassInsteadOfBucket"), { enum: CATEGORY }),
        assigneeIds: arr(() => tr("api.assignees"), personRef),
        due: str(() => tr("api.dueOnYyyymmdd"), { format: "date" }),
        notes: str(() => tr("common.note")),
        color: str(() => tr("common.color"), { enum: COLORS }),
        priority: str(() => tr("common.priority"), { enum: PRIORITY }),
      },
      ["projectId", "title"],
    ),
    describe: (s, a) => tr("api.createTaskIn", { title: a.title, value: findProject(s, a.projectId) ? projectTitle(findProject(s, a.projectId)!, s) : a.projectId }),
    run: (ctx, a) => {
      const s = ctx.state();
      const p = needProject(s, a.projectId);
      const bucketId = a.statusId ?? a.bucketId;
      const category = a.category ?? a.status;
      if (bucketId && !s.buckets.some((b) => b.id === bucketId && b.projectId === p.id)) throw new ApiError(404, tr("api.bucketDoesnTBelongTo", { bucketId }));
      const assigneeIds = a.assigneeIds ? people(s, a.assigneeIds) : undefined;
      const id = change(ctx, tr("common.taskCreated"), (d) => {
        const id = addTask(d, { projectId: p.id, bucketId, title: a.title, assigneeIds, due: a.due, notes: a.notes, color: a.color }, ctx.now());
        if (category && !bucketId) check(moveTaskToKind(d, id, kindOf(category), null, ctx.now()));
        if (a.priority) setPriority(d, id, a.priority);
        return id;
      });
      return taskView(ctx.state(), needTask(ctx.state(), id));
    },
  }),
  op<{ taskId: string; title?: string; notes?: string; due?: string | null; color?: TaskColor; priority?: Priority; assigneeIds?: string[]; statusId?: string; status?: string; category?: string; done?: boolean }>({
    name: "task_update",
    get title() { return tr("api.updateTask"); },
    get description() { return tr("api.changesTitleNotesDueDate"); },
    scope: "write",
    method: "PATCH",
    path: "/tasks/{taskId}",
    get tag() { return tr("common.tasks"); },
    module: "tasks",
    input: obj(
      {
        taskId: str(() => tr("api.taskId")),
        title: str(() => tr("common.title"), { minLength: 1, maxLength: 500 }),
        notes: str(() => tr("common.note")),
        due: str(() => tr("api.dueOnYyyymmddNullRemoves"), { format: "date", nullable: true }),
        color: str(() => tr("common.color"), { enum: COLORS }),
        priority: str(() => tr("common.priority"), { enum: PRIORITY }),
        assigneeIds: arr(() => tr("api.assigneesReplacesTheList"), personRef),
        statusId: str(() => tr("api.targetBucket")),
        category: str(() => tr("api.bucketClass"), { enum: CATEGORY }),
        status: str(() => tr("api.bucketClass"), { enum: CATEGORY }),
        done: bool(() => tr("api.doneOpenAgain")),
      },
      ["taskId"],
    ),
    describe: (s, a) => tr("api.updateTask2", { value: s.tasks.find((t) => t.id === a.taskId)?.title ?? a.taskId }),
    run: (ctx, a) => {
      const s = ctx.state();
      const t = needTask(s, a.taskId);
      const assignees = a.assigneeIds ? people(s, a.assigneeIds) : undefined;
      change(ctx, tr("common.taskUpdated"), (d) => {
        const now = ctx.now();
        if (a.title !== undefined) renameTask(d, t.id, a.title, now);
        if (a.notes !== undefined) setNotes(d, t.id, a.notes);
        if (a.due !== undefined) setDue(d, t.id, a.due ?? undefined, now);
        if (a.color) setColor(d, t.id, a.color);
        if (a.priority) setPriority(d, t.id, a.priority);
        if (assignees) setAssignees(d, t.id, assignees, now);
        const category = a.category ?? a.status;
        if (a.statusId) check(moveTask(d, t.id, a.statusId, null, now));
        else if (category) check(moveTaskToKind(d, t.id, kindOf(category), null, now));
        else if (a.done !== undefined) check(a.done ? completeTask(d, t.id, now) : reopenTask(d, t.id, now));
      });
      return taskView(ctx.state(), needTask(ctx.state(), t.id));
    },
  }),
  op<{ taskId: string; bucketId?: string; statusId?: string; status?: string; category?: string; beforeId?: string }>({
    name: "task_move",
    get title() { return tr("api.moveTask"); },
    get description() { return tr("api.movesATaskToAnother"); },
    scope: "write",
    method: "POST",
    path: "/tasks/{taskId}/move",
    get tag() { return tr("common.tasks"); },
    module: "tasks",
    input: obj(
      {
        taskId: str(() => tr("api.taskId")),
        statusId: str(() => tr("api.targetBucket")),
        bucketId: str(() => tr("api.targetBucket")),
        category: str(() => tr("api.targetBucketClass"), { enum: CATEGORY }),
        status: str(() => tr("api.targetBucketClass"), { enum: CATEGORY }),
        beforeId: str(() => tr("api.beforeThisTask")),
      },
      ["taskId"],
    ),
    describe: (s, a) => tr("api.moveTaskTo", { value: s.tasks.find((t) => t.id === a.taskId)?.title ?? a.taskId, value2: a.statusId ?? a.bucketId ? s.buckets.find((b) => b.id === (a.statusId ?? a.bucketId))?.name ?? a.statusId ?? a.bucketId : a.category ?? a.status }),
    run: (ctx, a) => {
      const t = needTask(ctx.state(), a.taskId);
      const bucketId = a.statusId ?? a.bucketId;
      const category = a.category ?? a.status;
      if (!bucketId && !category) throw new ApiError(400, tr("api.specifyBucketidOrStatus"));
      change(ctx, tr("common.taskMoved"), (d) => check(bucketId ? moveTask(d, t.id, bucketId, a.beforeId ?? null, ctx.now()) : moveTaskToKind(d, t.id, kindOf(category!), a.beforeId ?? null, ctx.now())));
      return taskView(ctx.state(), needTask(ctx.state(), t.id));
    },
  }),
  op<{ taskId: string; personIds: string[]; mode?: "set" | "add" | "remove" }>({
    name: "task_assign",
    get title() { return tr("api.assignTask"); },
    get description() { return tr("api.setsAddsOrRemovesA"); },
    scope: "write",
    method: "POST",
    path: "/tasks/{taskId}/assign",
    get tag() { return tr("common.tasks"); },
    module: "tasks",
    input: obj({ taskId: str(() => tr("api.taskId")), personIds: arr(() => tr("api.people"), personRef), mode: str(() => tr("api.setAddRemove"), { enum: ["set", "add", "remove"] }) }, ["taskId", "personIds"]),
    describe: (s, a) => tr("api.assignTask2", { value: s.tasks.find((t) => t.id === a.taskId)?.title ?? a.taskId, value2: a.mode === "remove" ? tr("api.noLonger") : "", join: a.personIds.map((r) => findPerson(s, r)?.name ?? r).join(", ") }).replace(/\s+/g, " "),
    run: (ctx, a) => {
      const s = ctx.state();
      const t = needTask(s, a.taskId);
      const ids = people(s, a.personIds);
      const next = a.mode === "add" ? [...new Set([...t.assigneeIds, ...ids])] : a.mode === "remove" ? t.assigneeIds.filter((id) => !ids.includes(id)) : ids;
      change(ctx, tr("api.assigneesChanged"), (d) => setAssignees(d, t.id, next, ctx.now()));
      return taskView(ctx.state(), needTask(ctx.state(), t.id));
    },
  }),
  op<{ taskId: string; text: string }>({
    name: "task_comment",
    get title() { return tr("api.commentOnTask"); },
    get description() { return tr("api.addsACommentToA"); },
    scope: "write",
    method: "POST",
    path: "/tasks/{taskId}/comments",
    get tag() { return tr("common.tasks"); },
    module: "tasks",
    input: obj({ taskId: str(() => tr("api.taskId")), text: str(() => tr("tasks.comment"), { minLength: 1, maxLength: 4000 }) }, ["taskId", "text"]),
    describe: (s, a) => tr("api.commentOn", { value: s.tasks.find((t) => t.id === a.taskId)?.title ?? a.taskId }),
    run: (ctx, a) => {
      const t = needTask(ctx.state(), a.taskId);
      const id = change(ctx, tr("tasks.comment"), (d) => addComment(d, t.id, a.text, ctx.now()));
      return { id, taskId: t.id };
    },
  }),
  op<{ taskId: string }>({
    name: "task_delete",
    get title() { return tr("api.deleteTask"); },
    get description() { return tr("api.deletesATaskCanBe"); },
    scope: "write",
    destructive: true,
    method: "DELETE",
    path: "/tasks/{taskId}",
    get tag() { return tr("common.tasks"); },
    module: "tasks",
    input: obj({ taskId: str(() => tr("api.taskId")) }, ["taskId"]),
    describe: (s, a) => tr("api.deleteTask2", { value: s.tasks.find((t) => t.id === a.taskId)?.title ?? a.taskId }),
    run: (ctx, a) => {
      const t = needTask(ctx.state(), a.taskId);
      change(ctx, tr("common.taskDeleted"), (d) => deleteTask(d, t.id, ctx.now()));
      return { deleted: t.id };
    },
  }),

  // ------------------------------------------------ Mail
  op<{ projectId?: string; mailbox?: "personal" | "company"; folder?: string; unreadOnly?: boolean; openOnly?: boolean; query?: string; limit?: number }>({
    name: "mails_list",
    get title() { return tr("api.listEmails"); },
    get description() { return tr("api.conversationsOfAProjectOr"); },
    scope: "read",
    method: "GET",
    path: "/mails",
    tag: "Mail",
    input: obj({
      projectId: projectRef,
      mailbox: str(() => tr("api.personalDefaultCompanyCompanyMailbox"), { enum: ["personal", "company"] }),
      folder: str(() => tr("common.folder"), { enum: ["inbox", "all", "sent", "drafts", "archive"] }),
      unreadOnly: bool(() => tr("api.onlyWithUnread")),
      openOnly: bool(() => tr("api.onlyWithUnhandled")),
      query: str(() => tr("api.search")),
      limit: int(() => tr("api.atMostDefault50"), { minimum: 1, maximum: 500 }),
    }),
    run: (ctx, a) => {
      const s = ctx.state();
      const projectId = a.projectId ? needProject(s, a.projectId).id : null;
      const folder = a.folder ?? (projectId ? "all" : "inbox");
      let boxes: ID[];
      let folderKey: string;
      if (projectId) {
        boxes = contextMailboxes(s, { scope: "company", projectId });
        if (folder === "archive") throw new ApiError(400, tr("api.projectsHaveNoArchive"));
        folderKey = `project:${folder}`;
      } else {
        const box = a.mailbox === "company" ? s.company.sharedMailboxId : personalMailboxId(s);
        boxes = [box];
        folderKey = folder === "all" ? `${box}:all` : folderId(box, folder as "inbox" | "sent" | "drafts" | "archive");
      }
      const query = a.query?.trim() ? parseMailQuery(a.query, ctx.now()) : null;
      const list = listConversations(s, boxes, folderKey, projectId).filter((c) => (!a.unreadOnly || c.unread > 0) && (!a.openOnly || c.open > 0) && (!query || c.mails.some((m) => matchesMail(m, query))));
      return { total: list.length, conversations: list.slice(0, a.limit ?? 50).map((c) => conversationView(s, c)) };
    },
  }),
  op<{ mailId: string }>({
    name: "mail_get",
    get title() { return tr("api.getEmail"); },
    get description() { return tr("api.anEmailWithItsText"); },
    scope: "read",
    method: "GET",
    path: "/mails/{mailId}",
    tag: "Mail",
    input: obj({ mailId: str(() => "Mail-ID") }, ["mailId"]),
    run: (ctx, a) => {
      const s = ctx.state();
      const m = needMail(s, a.mailId);
      return { ...mailView(s, m, true), thread: conversationThread(s, m.conversationId, myMailboxIds(s)).map((x) => mailView(s, x, true)) };
    },
  }),
  op<{ mailId: string; projectId: string | null }>({
    name: "mail_assign",
    get title() { return tr("api.assignEmail"); },
    get description() { return tr("api.assignsTheWholeConversationTo"); },
    scope: "write",
    method: "POST",
    path: "/mails/{mailId}/assign",
    tag: "Mail",
    input: obj({ mailId: str(() => "Mail-ID"), projectId: str(() => tr("api.projectIdNumberOrName2"), { nullable: true }) }, ["mailId", "projectId"]),
    describe: (s, a) => {
      const m = s.mails.find((x) => x.id === a.mailId);
      const p = a.projectId ? findProject(s, a.projectId) : undefined;
      return p ? tr("api.assignToProject", { value: m?.subject ?? a.mailId, project: projectTitle(p, s) }) : tr("api.removeAssignmentOf", { value: m?.subject ?? a.mailId });
    },
    run: (ctx, a) => {
      const s = ctx.state();
      const m = needMail(s, a.mailId);
      const projectId = a.projectId ? needProject(s, a.projectId).id : null;
      change(ctx, projectId ? tr("common.emailAssigned") : tr("api.assignmentRemoved"), (d) => assignConversation(d, m.conversationId, projectId));
      return mailView(ctx.state(), needMail(ctx.state(), m.id));
    },
  }),
  op<{ mailId: string; done?: boolean }>({
    name: "mail_set_done",
    get title() { return tr("api.emailDone"); },
    get description() { return tr("api.checksOffAConversationAs"); },
    scope: "write",
    method: "POST",
    path: "/mails/{mailId}/done",
    tag: "Mail",
    input: obj({ mailId: str(() => "Mail-ID"), done: bool(() => tr("api.doneDefaultTrue")) }, ["mailId"]),
    describe: (s, a) => tr("api.markAs", { value: s.mails.find((x) => x.id === a.mailId)?.subject ?? a.mailId, value2: a.done === false ? tr("common.open4") : tr("common.done3") }),
    run: (ctx, a) => {
      const s = ctx.state();
      const m = needMail(s, a.mailId);
      change(ctx, a.done === false ? tr("api.emailOpen") : tr("api.emailDone"), (d) => setConversationDone(d, m.conversationId, myMailboxIds(d), a.done !== false));
      return mailView(ctx.state(), needMail(ctx.state(), m.id));
    },
  }),
  op<{ to?: string[]; cc?: string[]; subject?: string; body: string; projectId?: string; mailbox?: "personal" | "company"; replyToMailId?: string; replyMode?: "reply" | "replyAll" | "forward" }>({
    name: "mail_draft_create",
    get title() { return tr("api.createEmailDraft"); },
    get description() { return tr("api.createsADraftNewOr"); },
    scope: "write",
    method: "POST",
    path: "/mails/drafts",
    tag: "Mail",
    input: obj(
      {
        to: arr(() => "An", str(() => tr("common.address"))),
        cc: arr(() => "Cc", str(() => tr("common.address"))),
        subject: str(() => tr("common.subject"), { maxLength: 500 }),
        body: str(() => tr("api.textPlainText")),
        projectId: projectRef,
        mailbox: str(() => tr("api.senderPersonalDefaultCompany"), { enum: ["personal", "company"] }),
        replyToMailId: str(() => tr("api.replyToThisEmail")),
        replyMode: str(() => tr("api.replyReplyAllForward"), { enum: ["reply", "replyAll", "forward"] }),
      },
      ["body"],
    ),
    describe: (s, a) => tr("api.createDraft", { value: a.subject ?? s.mails.find((m) => m.id === a.replyToMailId)?.subject ?? "", value2: a.to?.length ? ` an ${a.to.join(", ")}` : "" }),
    run: (ctx, a) => {
      const s = ctx.state();
      const parse = (v: string) => {
        const m = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(v);
        const address = { name: m ? m[1]!.replace(/^"|"$/g, "") : "", email: (m ? m[2]! : v).trim() };
        if (!isEmail(address.email)) throw new ApiError(400, tr("api.invalidAddress", { v }));
        return address;
      };
      const mailboxId = a.mailbox === "company" ? s.company.sharedMailboxId : personalMailboxId(s);
      const projectId = a.projectId ? needProject(s, a.projectId).id : undefined;
      let input: DraftInput;
      if (a.replyToMailId) {
        const base = replyInput(s, needMail(s, a.replyToMailId), a.replyMode ?? "reply", mailboxId);
        input = { ...base, to: a.to ? a.to.map(parse) : base.to, cc: a.cc ? a.cc.map(parse) : base.cc, subject: a.subject ?? base.subject, body: `${a.body}${base.body}` };
      } else input = { mailboxId, to: (a.to ?? []).map(parse), cc: (a.cc ?? []).map(parse), bcc: [], subject: a.subject ?? "", body: a.body, attachments: [], projectId };
      const id = change(ctx, tr("api.draftCreated"), (d) => saveDraft(d, input, ctx.now()));
      return mailView(ctx.state(), needMail(ctx.state(), id), true);
    },
  }),
  op<{ mailId: string; projectId?: string }>({
    name: "mail_task_create",
    get title() { return tr("common.taskFromEmail"); },
    get description() { return tr("api.turnsAnEmailIntoA"); },
    scope: "write",
    method: "POST",
    path: "/mails/{mailId}/task",
    tag: "Mail",
    module: "tasks",
    input: obj({ mailId: str(() => "Mail-ID"), projectId: projectRef }, ["mailId"]),
    describe: (s, a) => tr("api.createTaskFrom", { value: s.mails.find((m) => m.id === a.mailId)?.subject ?? a.mailId }),
    run: (ctx, a) => {
      const s = ctx.state();
      const m = needMail(s, a.mailId);
      const projectId = a.projectId ? needProject(s, a.projectId).id : s.conversations[m.conversationId];
      if (!projectId) throw new ApiError(400, tr("api.emailIsnTAssignedTo"));
      const id = change(ctx, tr("common.taskFromEmail"), (d) => taskFromMail(d, m.id, projectId, ctx.now()));
      if (!id) throw new ApiError(409, tr("common.projectHasNoBuckets"));
      return taskView(ctx.state(), needTask(ctx.state(), id));
    },
  }),

  op<{ mailbox?: "personal" | "company" }>({
    name: "mail_categories_list",
    get title() { return tr("api.mailCategories"); },
    get description() { return tr("api.mailCategoriesDescription"); },
    scope: "read",
    method: "GET",
    path: "/mail/categories",
    tag: "Mail",
    input: obj({ mailbox: str(() => tr("api.mailboxPersonalOrCompany"), { enum: ["personal", "company"] }) }),
    run: (ctx, a) => {
      const s = ctx.state();
      const boxes = a.mailbox === "company" ? [s.company.sharedMailboxId] : a.mailbox === "personal" ? [personalMailboxId(s)] : myMailboxIds(s);
      return { categories: mailCategories(s, boxes).map((c) => ({ name: c.displayName, outlookColor: c.color, color: categoryColor(s, c.displayName, boxes) })) };
    },
  }),
  op<{ mailId: string; category: string; on?: boolean }>({
    name: "mail_categorize",
    get title() { return tr("mail.categorize"); },
    get description() { return tr("api.mailCategorizeDescription"); },
    scope: "write",
    method: "POST",
    path: "/mails/{mailId}/categories",
    tag: "Mail",
    input: obj({ mailId: str(() => "Mail-ID"), category: str(() => tr("api.outlookCategoryName"), { minLength: 1 }), on: bool(() => tr("api.setDefaultTrue")) }, ["mailId", "category"]),
    describe: (s, a) => tr("api.categorizeDescribe", { value: s.mails.find((x) => x.id === a.mailId)?.subject ?? a.mailId, category: a.category }),
    run: (ctx, a) => {
      const s = ctx.state();
      const m = needMail(s, a.mailId);
      // Name wie in Outlook (Groß-/Kleinschreibung der Hauptliste); unbekannte Namen setzt Outlook ohne Farbe
      const name = mailCategories(s, myMailboxIds(s)).find((c) => c.displayName.toLowerCase() === a.category.trim().toLowerCase())?.displayName ?? a.category.trim();
      change(ctx, tr("mail.categoryChanged"), (d) => setConversationCategory(d, m.conversationId, myMailboxIds(d), name, a.on !== false));
      return mailView(ctx.state(), needMail(ctx.state(), m.id));
    },
  }),

  // ------------------------------------------------ Dateien
  op<{ projectId?: string; area?: "personal" | "company"; path?: string; offset?: number; limit?: number }>({
    name: "files_list",
    get title() { return tr("api.listFolder"); },
    get description() { return tr("api.contentsOfAFolderIn"); },
    scope: "read",
    method: "GET",
    path: "/files",
    get tag() { return tr("common.files"); },
    input: obj({
      projectId: projectRef,
      area: str(() => tr("api.withoutProjectPersonalDefaultCompany"), { enum: ["personal", "company"] }),
      path: str(() => tr("api.subfolderRelativeToTheStorage")),
      offset: int(() => tr("api.fromItem"), { minimum: 0 }),
      limit: int(() => tr("api.atMostDefault200"), { minimum: 1, maximum: 5000 }),
    }),
    run: async (ctx, a) => {
      const s = ctx.state();
      const rootId = fileRoot(s, a);
      const rel = (a.path ?? "").split("/").filter(Boolean).join("/");
      const limit = a.limit ?? 200;
      // still: Schnittstelle: Index nicht bereit – Rückfall auf den Zustand
      const page = await ctx.files?.index?.list(rootId, rel, { offset: a.offset, limit }).catch(() => null);
      if (page) return { source: "index", total: page.total, items: page.items.map((i): FileEntry => ({ name: i.name, path: i.rel, kind: i.kind, size: i.size, modified: new Date(i.mtimeMs).toISOString(), cloud: i.cloud, count: i.count })) };
      const parent = folderByPath(s, rootId, rel);
      const all = childrenOf(s, rootId, parent).filter((n) => !n.trashedAt);
      const items = all.slice(a.offset ?? 0, (a.offset ?? 0) + limit).map((n): FileEntry => ({ id: n.id, name: n.name, path: statePath(s, n.id), kind: n.kind, size: n.size, modified: n.modifiedAt, cloud: n.cloud }));
      return { source: "state", total: all.length, items };
    },
  }),
  op<{ query: string; projectId?: string; area?: "personal" | "company"; kind?: "file" | "folder"; fulltext?: boolean; limit?: number }>({
    name: "files_search",
    get title() { return tr("api.searchFiles"); },
    get description() { return tr("api.searchesFileAndFolderNames"); },
    scope: "read",
    method: "GET",
    path: "/files/search",
    get tag() { return tr("common.files"); },
    input: obj(
      {
        query: str(() => tr("shell.searchTerm"), { minLength: 1 }),
        projectId: projectRef,
        area: str(() => "personal | company", { enum: ["personal", "company"] }),
        kind: str(() => tr("api.onlyFilesOrFolders"), { enum: ["file", "folder"] }),
        fulltext: bool(() => tr("api.includeTextContentOfLocal")),
        limit: int(() => tr("api.atMostDefault50"), { minimum: 1, maximum: 2000 }),
      },
      ["query"],
    ),
    run: async (ctx, a) => {
      const s = ctx.state();
      const roots = a.projectId || a.area ? [fileRoot(s, a)] : [];
      const limit = a.limit ?? 50;
      const index = ctx.files?.index;
      // Index nur, wenn die gewünschten Ablagen auf diesem Gerät indiziert sind (Demo/ohne Sync: Zustand)
      const indexed = index ? new Set((await index.status().catch(() => [])).filter((r) => r.ready || r.files + r.folders > 0).map((r) => r.rootId)) : new Set<string>();
      if (index && (roots.length ? roots.every((r) => indexed.has(r)) : indexed.size > 0)) {
        // still: Schnittstelle: Index nicht bereit – Rückfall auf den Zustand
        const hits = await index.search(a.query, { roots, kind: a.kind }, limit).catch(() => null);
        if (hits) {
          // still: Schnittstelle: Index nicht bereit – Rückfall auf den Zustand
          const fulltext = a.fulltext ? ((await index.fulltext(a.query, roots.length ? roots : undefined, limit).catch(() => null))?.hits ?? []) : [];
          const label = (rootId: ID) => s.fileRoots.find((r) => r.id === rootId);
          // Laufwerke unter „Dieser PC“ (auch mit „In Suche aufnehmen“) sieht die Schnittstelle nicht (core.ts `apiNode`)
          const shown = (rootId: ID) => !label(rootId)?.drive;
          const where = (rootId: ID) => {
            const r = label(rootId);
            return { projectId: r?.projectId, area: r?.kind === "project" ? undefined : r?.kind };
          };
          return {
            source: "index",
            total: hits.total,
            items: hits.items.filter((i) => shown(i.rootId)).map((i) => ({ name: i.name, path: i.rel, kind: i.kind, size: i.size, modified: new Date(i.mtimeMs).toISOString(), cloud: i.cloud, ...where(i.rootId) })),
            fulltext: fulltext.filter((h) => shown(h.rootId)).map((h) => ({
              name: h.name,
              path: h.rel,
              snippet: (h.spots[0]?.parts ?? []).join(""),
              score: h.score,
              matches: h.spots.map((m) => ({ page: m.page, line: m.line, text: m.parts.join(""), ocr: m.ocr || undefined })),
              ...where(h.rootId),
            })),
          };
        }
      }
      const rootIds = roots.length ? roots : s.fileRoots.filter((r) => !r.drive).map((r) => r.id);
      const found = searchFiles(s, rootIds, null, a.query).filter((n) => !a.kind || n.kind === a.kind);
      return {
        source: "state",
        total: found.length,
        items: found.slice(0, limit).map((n) => {
          const r = s.fileRoots.find((x) => x.id === n.rootId);
          return { id: n.id, name: n.name, path: statePath(s, n.id), kind: n.kind, size: n.size, modified: n.modifiedAt, cloud: n.cloud, projectId: r?.projectId, area: r?.kind === "project" ? undefined : r?.kind };
        }),
        fulltext: [],
      };
    },
  }),

  // ------------------------------------------------ Dokumentvorlagen („Neu aus Vorlage“, auch für Apps)
  op<{ projectId?: string }>({
    name: "document_templates_list",
    get title() { return tr("docTemplates.apiListTitle"); },
    get description() { return tr("docTemplates.apiListDescription"); },
    scope: "read",
    method: "GET",
    path: "/documents/templates",
    get tag() { return tr("common.files"); },
    input: obj({ projectId: projectRef }),
    run: (ctx, a) => {
      const s = ctx.state();
      const pid = a.projectId ? needProject(s, a.projectId).id : null;
      return docTemplatesFor(s, pid).map((d) => ({ id: d.node.id, name: d.node.name, source: d.source, group: d.group, fileName: documentName(s, d.node, pid) }));
    },
  }),
  op<{ templateId: string; projectId?: string; area?: "personal" | "company"; path?: string; name?: string; pdf?: boolean }>({
    name: "document_from_template",
    get title() { return tr("docTemplates.apiCreateTitle"); },
    get description() { return tr("docTemplates.apiCreateDescription"); },
    scope: "write",
    method: "POST",
    path: "/documents/from-template",
    get tag() { return tr("common.files"); },
    input: obj(
      {
        templateId: str(() => tr("docTemplates.apiTemplateId"), { minLength: 1 }),
        projectId: projectRef,
        area: str(() => tr("api.withoutProjectPersonalDefaultCompany"), { enum: ["personal", "company"] }),
        path: str(() => tr("api.subfolderRelativeToTheStorage")),
        name: str(() => tr("docTemplates.apiName")),
        pdf: bool(() => tr("docTemplates.alsoPdf")),
      },
      ["templateId"],
    ),
    describe: (s, a) => tr("docTemplates.created", { name: a.name ?? s.files.find((f) => f.id === a.templateId)?.name ?? a.templateId }),
    run: async (ctx, a) => {
      const s = ctx.state();
      const pid = a.projectId ? needProject(s, a.projectId).id : null;
      const template = docTemplatesFor(s, pid).find((d) => d.node.id === a.templateId || d.node.name === a.templateId);
      if (!template) throw new ApiError(404, tr("docTemplates.notFound"));
      const rootId = fileRoot(s, a);
      const target = { rootId, parentId: folderByPath(s, rootId, a.path ?? "") };
      const { createFromTemplate } = await import("../files/fromTemplate");
      const r = await createFromTemplate({ templateId: template.node.id, target, projectId: pid, name: a.name, pdf: a.pdf }, { state: ctx.state, mutate: (label, fn) => change(ctx, label, fn) });
      const after = ctx.state();
      return { id: r.fileId, path: statePath(after, r.fileId), pdf: r.pdfId ? { id: r.pdfId, path: statePath(after, r.pdfId) } : undefined, missing: r.missing };
    },
  }),

  // ------------------------------------------------ Dateiinhalte (Automationen, Skripte: Konfigurationsdateien u. ä.)
  op<{ projectId?: string; area?: "personal" | "company"; path: string; encoding?: TextEncodingName | "base64" }>({
    name: "file_read",
    get title() { return tr("automations.api.fileReadTitle"); },
    get description() { return tr("automations.api.fileReadDescription"); },
    scope: "read",
    method: "GET",
    path: "/files/content",
    get tag() { return tr("common.files"); },
    input: obj(
      {
        projectId: projectRef,
        area: str(() => tr("api.withoutProjectPersonalDefaultCompany"), { enum: ["personal", "company"] }),
        path: str(() => tr("automations.api.filePath"), { minLength: 1 }),
        encoding: str(() => tr("automations.api.encoding"), { enum: [...TEXT_ENCODINGS, "base64"] }),
      },
      ["path"],
    ),
    run: async (ctx, a) => {
      const rootId = fileRoot(ctx.state(), a);
      const node = await fileAt(ctx, rootId, a.path);
      const bytes = await bytesOf(node);
      const base = { path: statePath(ctx.state(), node.id), size: bytes.length, modified: node.modifiedAt };
      if (a.encoding === "base64") return { ...base, base64: toBase64(bytes) };
      return { ...base, ...decodeText(bytes, a.encoding) };
    },
  }),
  op<{ projectId?: string; area?: "personal" | "company"; path: string; text?: string; base64?: string; encoding?: TextEncodingName; bom?: boolean; ifExists?: "replace" | "error" | "keepBoth" }>({
    name: "file_write",
    get title() { return tr("automations.api.fileWriteTitle"); },
    get description() { return tr("automations.api.fileWriteDescription"); },
    scope: "write",
    method: "POST",
    path: "/files/content",
    get tag() { return tr("common.files"); },
    input: obj(
      {
        projectId: projectRef,
        area: str(() => tr("api.withoutProjectPersonalDefaultCompany"), { enum: ["personal", "company"] }),
        path: str(() => tr("automations.api.filePath"), { minLength: 1 }),
        text: str(() => tr("automations.api.text")),
        base64: str(() => tr("automations.api.base64")),
        encoding: str(() => tr("automations.api.encodingWrite"), { enum: [...TEXT_ENCODINGS] }),
        bom: bool(() => tr("automations.api.bom")),
        ifExists: str(() => tr("automations.api.ifExists"), { enum: ["replace", "error", "keepBoth"] }),
      },
      ["path"],
    ),
    describe: (_s, a) => tr("automations.api.fileWritten", { path: a.path }),
    run: async (ctx, a) => {
      if ((a.text === undefined) === (a.base64 === undefined)) throw new ApiError(400, tr("automations.api.textOrBase64"));
      const rootId = fileRoot(ctx.state(), a);
      const parts = pathParts(a.path);
      const name = parts.pop()!;
      const parentId = await folderAt(ctx, rootId, parts.join("/"), true);
      const existing = childrenOf(ctx.state(), rootId, parentId).find((n) => n.kind === "file" && !n.trashedAt && n.name.toLowerCase() === name.toLowerCase());
      // Kodierung: angegeben, sonst die der vorhandenen Datei (Programme erwarten ihre Datei unverändert), sonst UTF-8
      let encoding = a.encoding;
      let bom = a.bom;
      if (a.text !== undefined && existing && (encoding === undefined || bom === undefined)) {
        const was = decodeText(await bytesOf(existing));
        encoding ??= was.encoding;
        bom ??= was.bom;
      }
      const bytes = a.base64 !== undefined ? fromBase64(a.base64) : encodeText(a.text!, encoding ?? "utf-8", bom ?? false);
      // Bytes → Inhalt an der einen Stelle (domain/stored-content.ts): Text nur, wenn verlustfrei UTF-8 ohne BOM
      const plain = a.text !== undefined && (encoding ?? "utf-8") === "utf-8" && !bom;
      const content = await (await import("../../domain/stored-content")).storedBytes(bytes, plain);
      const ifExists = a.ifExists ?? "replace";
      // Wiederholung nach Absturz (domain/resume.ts): schon geschrieben, gleicher Inhalt → nichts doppelt anlegen
      if (existing && ctx.resume && sameBytes(bytes, await bytesOf(existing).catch(() => new Uint8Array(0)))) return { id: existing.id, path: statePath(ctx.state(), existing.id), size: bytes.length, created: false };
      if (existing && ifExists === "error") throw new ApiError(409, tr("automations.api.exists", { path: a.path }));
      let id = existing?.id ?? "";
      if (existing && ifExists === "replace") change(ctx, tr("automations.api.fileWritten", { path: a.path }), (d) => replaceContent(d, existing.id, content, bytes.length));
      else change(ctx, tr("automations.api.fileWritten", { path: a.path }), (d) => void (id = createFile(d, { rootId, parentId, name, content, size: bytes.length }).id));
      return { id, path: statePath(ctx.state(), id), size: bytes.length, created: !existing || ifExists === "keepBoth" };
    },
  }),
  op<{ fromProjectId?: string; fromArea?: "personal" | "company"; from: string; projectId?: string; area?: "personal" | "company"; to?: string; name?: string; ifExists?: "replace" | "skip" | "keepBoth" }>({
    name: "file_copy",
    get title() { return tr("automations.api.fileCopyTitle"); },
    get description() { return tr("automations.api.fileCopyDescription"); },
    scope: "write",
    method: "POST",
    path: "/files/copy",
    get tag() { return tr("common.files"); },
    input: obj(
      {
        fromProjectId: str(() => tr("automations.api.fromProject")),
        fromArea: str(() => tr("automations.api.fromArea"), { enum: ["personal", "company"] }),
        from: str(() => tr("automations.api.fromPath"), { minLength: 1 }),
        projectId: projectRef,
        area: str(() => tr("api.withoutProjectPersonalDefaultCompany"), { enum: ["personal", "company"] }),
        to: str(() => tr("automations.api.toFolder")),
        name: str(() => tr("automations.api.newName")),
        ifExists: str(() => tr("automations.api.ifExistsCopy"), { enum: ["replace", "skip", "keepBoth"] }),
      },
      ["from"],
    ),
    describe: (_s, a) => tr("automations.api.copied", { from: a.from, to: a.to ?? "/" }),
    run: async (ctx, a) => {
      const s = ctx.state();
      const fromRoot = fileRoot(s, { projectId: a.fromProjectId, area: a.fromArea ?? (a.fromProjectId ? undefined : "company") });
      const source = await nodeAt(ctx, fromRoot, a.from);
      const rootId = fileRoot(s, a);
      const parentId = await folderAt(ctx, rootId, a.to ?? "", true);
      const name = a.name?.trim();
      if (name) {
        const clash = childrenOf(ctx.state(), rootId, parentId).find((n) => !n.trashedAt && n.name.toLowerCase() === name.toLowerCase());
        if (clash && (a.ifExists ?? "replace") === "skip") return { id: clash.id, path: statePath(ctx.state(), clash.id), skipped: true };
      }
      const resolution = a.ifExists === "skip" ? "skip" : a.ifExists === "keepBoth" ? "keep-both" : "replace";
      let ids: ID[] = [];
      await fuerKopie(ctx, [source.id], { rootId, parentId });
      change(ctx, tr("automations.api.copied", { from: a.from, to: a.to ?? "/" }), (d) => {
        ids = transferNodes(d, [source.id], { rootId, parentId }, "copy", name ? "keep-both" : resolution);
        if (name && ids[0]) {
          const node = d.files.find((f) => f.id === ids[0])!;
          const clash = childrenOf(d, rootId, parentId).find((n) => n.id !== node.id && !n.trashedAt && n.name.toLowerCase() === name.toLowerCase());
          const ersetzen = resolution === "replace" && !ungeoeffnet(d, node);
          if (clash && ersetzen) clash.trashedAt = new Date().toISOString();
          node.name = clash && !ersetzen ? uniqueName(d, rootId, parentId, name) : name;
        }
      });
      if (!ids[0]) return { skipped: true };
      return { id: ids[0], path: statePath(ctx.state(), ids[0]), skipped: false };
    },
  }),
  op<{ projectId?: string; area?: "personal" | "company"; path: string }>({
    name: "folder_create",
    get title() { return tr("automations.api.folderCreateTitle"); },
    get description() { return tr("automations.api.folderCreateDescription"); },
    scope: "write",
    method: "POST",
    path: "/files/folders",
    get tag() { return tr("common.files"); },
    input: obj({ projectId: projectRef, area: str(() => tr("api.withoutProjectPersonalDefaultCompany"), { enum: ["personal", "company"] }), path: str(() => tr("automations.api.folderPath"), { minLength: 1 }) }, ["path"]),
    describe: (_s, a) => tr("automations.api.folderCreated", { path: a.path }),
    run: async (ctx, a) => {
      const rootId = fileRoot(ctx.state(), a);
      const id = await folderAt(ctx, rootId, a.path, true);
      return { id, path: id ? statePath(ctx.state(), id) : "" };
    },
  }),

  // ------------------------------------------------ Automationen (Code + Auslöser, features/automations)
  op<Record<string, never>>({
    name: "automations_list",
    get title() { return tr("automations.api.listTitle"); },
    get description() { return tr("automations.api.listDescription"); },
    scope: "read",
    method: "GET",
    path: "/automations",
    get tag() { return tr("automations.title"); },
    input: obj({}),
    run: async (ctx) => (await import("../automations/engine")).automationsView(ctx.state()),
  }),
  op<{ automationId: string; projectId?: string; mailId?: string; fileId?: string; preview?: boolean }>({
    name: "automation_run",
    get title() { return tr("automations.api.runTitle"); },
    get description() { return tr("automations.api.runDescription"); },
    scope: "write",
    method: "POST",
    path: "/automations/{automationId}/run",
    get tag() { return tr("automations.title"); },
    input: obj(
      {
        automationId: str(() => tr("automations.api.automationId"), { minLength: 1 }),
        projectId: projectRef,
        mailId: str(() => tr("automations.api.mailId")),
        fileId: str(() => tr("automations.api.fileId")),
        preview: bool(() => tr("automations.api.preview")),
      },
      ["automationId"],
    ),
    describe: (s, a) => tr("automations.api.runs", { name: [...(s.setup?.automations ?? []), ...(s.personalSetup?.[s.me]?.automations ?? []), ...s.templates.flatMap((x) => x.automations ?? []), ...s.projects.flatMap((x) => x.automations ?? [])].find((x) => x.id === a.automationId)?.manifest.name ?? a.automationId }),
    run: async (ctx, a) => {
      const engine = await import("../automations/engine");
      const target = a.projectId ? { kind: "project" as const, id: needProject(ctx.state(), a.projectId).id } : a.mailId ? { kind: "mail" as const, id: a.mailId } : a.fileId ? { kind: "file" as const, id: a.fileId } : undefined;
      const run = await engine.runManually(a.automationId, target, { preview: a.preview, via: ctx.client.name });
      if (!run) throw new ApiError(404, tr("automations.api.notFound", { id: a.automationId }));
      return { id: run.id, status: run.status, error: run.error, calls: run.calls, logs: run.logs, ms: run.ms };
    },
  }),
  op<{ id?: string; code: string; readme?: string; scope?: "personal" | "company" | "template" | "project"; templateId?: string; projectId?: string; enabled?: boolean; values?: Record<string, unknown> }>({
    name: "automation_save",
    get title() { return tr("automations.api.saveTitle"); },
    get description() { return tr("automations.api.saveDescription"); },
    scope: "write",
    method: "POST",
    path: "/automations",
    get tag() { return tr("automations.title"); },
    input: obj(
      {
        id: str(() => tr("automations.api.saveId")),
        code: str(() => tr("automations.api.code"), { minLength: 1, maxLength: 200_000 }),
        readme: str(() => tr("automations.api.readme"), { maxLength: 20_000 }),
        scope: str(() => tr("automations.api.scope"), { enum: ["personal", "company", "template", "project"] }),
        templateId: str(() => tr("automations.api.templateId")),
        projectId: projectRef,
        enabled: bool(() => tr("automations.api.enabled")),
      },
      ["code"],
    ),
    describe: (_s, a) => tr("automations.api.saved", { scope: a.scope === "company" ? tr("common.company") : tr("automations.personal") }),
    run: async (ctx, a) => {
      const engine = await import("../automations/engine");
      const scope = a.scope ?? "personal";
      const ownerId = scope === "template" ? a.templateId : scope === "project" && a.projectId ? needProject(ctx.state(), a.projectId).id : undefined;
      const r = await engine.saveFromCode({ id: a.id, code: a.code, scope, ownerId, enabled: a.enabled ?? true, readme: a.readme, label: (l) => `${l} (${ctx.client.name})` });
      if ("problems" in r) throw new ApiError(400, r.problems.join("; "), r.problems);
      ctx.changed?.(tr("automations.saved", { name: r.def.manifest.name }));
      return engine.automationView(ctx.state(), r.def.id);
    },
  }),

  // ------------------------------------------------ Kalender und Zeiten
  op<{ from?: string; to?: string; projectId?: string; owner?: string }>({
    name: "events_list",
    get title() { return tr("api.listEvents"); },
    get description() { return tr("api.eventsInATimeRange"); },
    scope: "read",
    method: "GET",
    path: "/events",
    get tag() { return tr("api.calendarAndTime"); },
    input: obj({ from: str(() => tr("api.from")), to: str(() => tr("common.until")), projectId: projectRef, owner: personRef }),
    run: (ctx, a) => {
      const s = ctx.state();
      const { from, to } = range(a.from, a.to, ctx.now());
      const owner = a.owner ? people(s, [a.owner])[0] : s.me;
      const projectId = a.projectId ? needProject(s, a.projectId).id : undefined;
      const list = eventsBetween(s, from, to, (e) => e.ownerId === owner && (!projectId || e.projectId === projectId)).sort((x, y) => x.start.localeCompare(y.start));
      return { from: from.toISOString(), to: to.toISOString(), events: list.map((e) => eventView(s, e)) };
    },
  }),
  op<{ from?: string; to?: string; projectId?: string; userId?: string; billable?: "yes" | "no"; status?: "open" | "billed" }>({
    name: "time_segments",
    get title() { return tr("api.getTimeSegments"); },
    get description() { return tr("api.recordedActivitiesTimeClockAdded"); },
    scope: "read",
    method: "GET",
    path: "/time/segments",
    get tag() { return tr("api.calendarAndTime"); },
    module: "time",
    input: obj({ from: str(() => tr("api.from")), to: str(() => tr("common.until")), projectId: projectRef, userId: personRef, billable: str(() => "abrechenbar", { enum: ["yes", "no"] }), status: str(() => tr("api.billing"), { enum: ["open", "billed"] }) }),
    run: (ctx, a) => timeRows(ctx, a),
  }),
  op<{ from?: string; to?: string; projectId?: string; userId?: string; billable?: "yes" | "no"; status?: "open" | "billed"; format?: "csv" | "json" }>({
    name: "time_export",
    get title() { return tr("api.exportTime"); },
    get description() { return tr("api.likeTimesegmentsButAsA"); },
    scope: "read",
    method: "GET",
    path: "/time/export",
    get tag() { return tr("api.calendarAndTime"); },
    module: "time",
    input: obj({ from: str(() => tr("api.from")), to: str(() => tr("common.until")), projectId: projectRef, userId: personRef, billable: str(() => "abrechenbar", { enum: ["yes", "no"] }), status: str(() => tr("api.billing"), { enum: ["open", "billed"] }), format: str(() => tr("api.csvJson"), { enum: ["csv", "json"] }) }),
    run: (ctx, a): RawResult => {
      const s = ctx.state();
      const { rows, from, to } = timeRows(ctx, a);
      if (a.format === "json") return { raw: { contentType: "application/json", body: toJson(s, rows, { from, to }) } };
      return { raw: { contentType: "text/csv; charset=utf-8", body: toCsv(rows) } };
    },
  }),
  op<{ from?: string; to?: string }>({
    name: "work_times",
    get title() { return tr("api.getWorkingTime"); },
    get description() { return tr("api.ownWorkingTimePerDay"); },
    scope: "read",
    method: "GET",
    path: "/time/work",
    get tag() { return tr("api.calendarAndTime"); },
    module: "time",
    input: obj({ from: str(() => tr("api.fromYyyymmdd"), { format: "date" }), to: str(() => tr("api.throughYyyymmdd"), { format: "date" }) }),
    run: (ctx, a) => {
      const s = ctx.state();
      const now = ctx.now();
      const { from, to } = range(a.from ?? dayOf(addDays(now, -6)), a.to ?? dayOf(now), now);
      const days = workDays(s, s.me, from, to, now);
      const h = (ms: number) => Math.round((ms / 3_600_000) * 100) / 100;
      return {
        days: days.map((d) => ({ day: d.day, hours: h(d.work), target: h(d.target), pause: h(d.pause), first: d.first?.toISOString(), last: d.last?.toISOString(), shortBreak: d.shortBreak, absent: d.absent, holiday: d.holiday })),
        summary: (({ work, target, balance, avgPause, ...rest }) => ({ hours: h(work), target: h(target), balance: h(balance), avgPause: h(avgPause), ...rest }))(workSummary(days)),
        // Grundlage: Sollzeit (persönlich / Outlook / Rückfall) und Pausenregel des Landesprofils
        schedule: (({ days: workdays, weekHours, start, end, source }) => ({ workdays, weekHours, start, end, source }))(scheduleOf(s)),
        breakRules: breakRules(s),
      };
    },
  }),

  // ------------------------------------------------ Kontakte und Suche
  op<{ projectId?: string; query?: string; scope?: "personal" | "company" }>({
    name: "contacts_list",
    get title() { return tr("api.listContacts"); },
    get description() { return tr("api.contactsOwnAndCompanyContacts"); },
    scope: "read",
    method: "GET",
    path: "/contacts",
    get tag() { return tr("common.contacts"); },
    input: obj({ projectId: projectRef, query: str(() => tr("api.search")), scope: str(() => tr("api.personalDefaultOwnCompanyCompany"), { enum: ["personal", "company"] }) }),
    run: (ctx, a) => {
      const s = ctx.state();
      const projectId = a.projectId ? needProject(s, a.projectId).id : undefined;
      const q = a.query?.trim().toLowerCase();
      const list = visibleContacts(s, a.scope ?? "personal")
        .filter((c) => !projectId || c.projectIds.includes(projectId) || projectById(s, projectId)?.roles.some((r) => r.contactIds.includes(c.id)))
        .filter((c) => !q || [c.name, c.organization, ...c.emails].some((v) => v?.toLowerCase().includes(q)));
      return { contacts: list.map((c) => contactView(s, c)) };
    },
  }),
  op<{ name: string; emails?: string[]; phones?: string[]; organization?: string; jobTitle?: string; address?: string; notes?: string; projectId?: string; personal?: boolean }>({
    name: "contact_create",
    get title() { return tr("api.createContact"); },
    get description() { return tr("api.createsAContactDefaultCompany"); },
    scope: "write",
    method: "POST",
    path: "/contacts",
    get tag() { return tr("common.contacts"); },
    input: obj(
      {
        name: str(() => "Name", { minLength: 1 }),
        emails: arr(() => tr("api.emailAddresses"), str(() => tr("common.address"), { format: "email" })),
        phones: arr(() => tr("api.phoneNumbers"), str(() => tr("shell.number"))),
        organization: str(() => tr("api.company")),
        jobTitle: str(() => "Position"),
        address: str(() => tr("api.address")),
        notes: str(() => tr("common.note")),
        projectId: projectRef,
        personal: bool(() => tr("api.ownContactInsteadOfCompany")),
      },
      ["name"],
    ),
    describe: (_s, a) => tr("api.createContact2", { name: a.name }),
    run: (ctx, a) => {
      const s = ctx.state();
      const projectId = a.projectId ? needProject(s, a.projectId).id : undefined;
      for (const e of a.emails ?? []) if (!isEmail(e)) throw new ApiError(400, tr("api.invalidAddress2", { e }));
      const id = change(ctx, tr("common.contactCreated"), (d) => createContact(d, { name: a.name, emails: a.emails, phones: a.phones, organization: a.organization, jobTitle: a.jobTitle, address: a.address, notes: a.notes, ownerId: a.personal ? d.me : undefined, projectId }, ctx.now()));
      return contactView(ctx.state(), ctx.state().contacts.find((c) => c.id === id)!);
    },
  }),
  op<{ query: string; kinds?: string[]; limit?: number }>({
    name: "search",
    get title() { return tr("api.searchEverywhere"); },
    get description() { return tr("api.searchLikeCtrlKIn"); },
    scope: "read",
    method: "GET",
    path: "/search",
    get tag() { return tr("api.search"); },
    input: obj({ query: str(() => tr("shell.searchTerm"), { minLength: 1 }), kinds: arr(() => tr("api.onlyTheseTypes"), str(() => tr("api.kind"), { enum: SEARCH_KINDS })), limit: int(() => tr("api.atMostDefault60"), { minimum: 1, maximum: 500 }) }, ["query"]),
    run: (ctx, a) => ({ hits: searchAll(ctx.state(), a.query, { kinds: a.kinds as SearchKind[] | undefined, limit: a.limit }) }),
  }),
];

/** Das ganze Register: Grundbestand + Ausbau nach Bereichen */
export const OPS: Op[] = [...BASE_OPS, ...FILE_OPS, ...MAIL_OPS, ...TASK_OPS, ...CALENDAR_OPS, ...PEOPLE_OPS, ...BILLING_OPS, ...PROJECT_OPS, ...SETTINGS_OPS, ...DIAGNOSE_OPS];

const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function timeRows(ctx: OpContext, a: { from?: string; to?: string; projectId?: string; userId?: string; billable?: "yes" | "no"; status?: "open" | "billed" }) {
  const s = ctx.state();
  const now = ctx.now();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const { from, to } = range(a.from ?? dayOf(monthStart), a.to ?? dayOf(addDays(new Date(now.getFullYear(), now.getMonth() + 1, 1), -1)), now);
  const projectId = a.projectId ? needProject(s, a.projectId).id : undefined;
  const userId = a.userId ? people(s, [a.userId])[0] : undefined;
  const segs = segments(s, { from, to, projectIds: projectId ? [projectId] : undefined, userIds: userId ? [userId] : undefined, billable: a.billable, status: a.status }, { reach: reachOf(s, s.me, projectId ?? null), now });
  const visible = segs.filter((x) => !x.hidden);
  const hiddenMs = segs.filter((x) => x.hidden).reduce((n, x) => n + x.ms, 0);
  const rows = exportRows(s, visible.map((x) => x.a));
  return { from: from.toISOString(), to: to.toISOString(), rows, hiddenHours: Math.round((hiddenMs / 3_600_000) * 100) / 100 };
}

// ---------------------------------------------------------------- Rechte je Operation (Manifest von Automationen/Apps)

/** Rechte-Name je Operation – dieselben Namen wie `permissions` im Manifest (domain/permissions.ts) */
export const PERMISSION: Record<string, string> = {
  projects_list: "projects.read",
  project_get: "projects.read",
  templates_list: "projects.read",
  project_create: "projects.create",
  people_list: "people.read",
  tasks_list: "tasks.read",
  task_get: "tasks.read",
  task_create: "tasks.write",
  task_update: "tasks.write",
  task_move: "tasks.write",
  task_assign: "tasks.write",
  task_comment: "tasks.write",
  task_delete: "tasks.write",
  mails_list: "mail.read",
  mail_get: "mail.read",
  mail_categories_list: "mail.read",
  mail_assign: "mail.write",
  mail_set_done: "mail.write",
  mail_categorize: "mail.write",
  mail_draft_create: "mail.draft",
  mail_task_create: "tasks.write",
  files_list: "files.read",
  files_search: "files.read",
  file_read: "files.read",
  document_templates_list: "files.read",
  file_write: "files.write",
  file_copy: "files.write",
  folder_create: "files.write",
  document_from_template: "documents.render",
  events_list: "calendar.read",
  time_segments: "time.read",
  time_export: "time.read",
  work_times: "time.read",
  contacts_list: "contacts.read",
  contact_create: "contacts.write",
  search: "search",
  automations_list: "automations.read",
  automation_run: "automations.write",
  automation_save: "automations.write",
};

export const opPermission = (o: Pick<Op, "name" | "permission">) => o.permission ?? PERMISSION[o.name] ?? o.name;

/** Was ein Aufruf braucht (Recht + Orte) – geprüft gegen `permissions` des Pakets */
export function opAccess(s: State, o: Op, args: Record<string, unknown>): Access[] {
  const a = args as Where & { path?: string; from?: string; fromProjectId?: string; fromArea?: "personal" | "company"; to?: string; name?: string };
  const permission = opPermission(o);
  if (o.access) return o.access(s, args);
  switch (o.name) {
    case "file_read":
    case "file_write":
    case "folder_create":
    case "files_list":
      return [{ permission, where: locations(s, a, a.path ?? "") }];
    case "files_search":
      return [{ permission, ...(a.projectId || a.area ? { where: locations(s, a, "") } : {}) }];
    case "file_copy": {
      const from = { projectId: a.fromProjectId, area: a.fromArea ?? (a.fromProjectId ? undefined : "company") };
      const name = a.name ?? pathParts(a.from ?? "").pop() ?? "";
      return [
        { permission: "files.read", where: locations(s, from, a.from ?? "") },
        { permission, where: locations(s, a, `${a.to ?? ""}/${name}`) },
      ];
    }
    case "document_from_template":
      return [{ permission }, { permission: "files.write", where: locations(s, a, a.path ?? "") }];
    case "mail_task_create":
      return [{ permission }, { permission: "mail.write" }];
    default:
      return [{ permission }];
  }
}

export const opByName = (name: string) => OPS.find((o) => o.name === name);

/** Operation verfügbar: ihr Programm wird im Unternehmen genutzt */
export const opAvailable = (s: State, o: Op) => !o.module || moduleOn(s, o.module);

/** Berechtigungen, die dem Konto für diese Operation fehlen (leer = alles da oder nicht prüfbar) */
export function missingScopes(o: Pick<Op, "needs">, granted: string[] | null): string[] {
  if (!o.needs?.length || !granted) return [];
  const have = new Set(granted.map((g) => g.toLowerCase()));
  return o.needs.filter((n) => !have.has(n.toLowerCase()));
}

/** Muss diese Operation in der App bestätigt werden? */
export function needsConfirm(client: ApiClient, o: Op): boolean {
  if (o.scope !== "write") return false;
  return client.confirm === "all" || (client.confirm === "delete" && !!o.destructive);
}

/** Eine Operation ausführen: Bereich, Eingabe, Anmeldung, Bestätigung, dann die Domänenfunktion */
export async function execute(ctx: OpContext, o: Op, args: Record<string, unknown>): Promise<unknown> {
  if (o.scope === "write" && !ctx.client.scopes.includes("write")) throw new ApiError(403, tr("api.isReadonly", { name: ctx.client.name }));
  const errors = validate(o.input, args);
  if (errors.length) throw new ApiError(400, errors.join("; "), errors);
  const s = ctx.state();
  if (!s.signedIn) throw new ApiError(503, tr("api.nobodyIsSignedInTo"));
  if (!opAvailable(s, o)) throw new ApiError(404, tr("modules.notUsed", { name: o.name }));
  if (ctx.permits) {
    const denied = ctx.permits(opAccess(s, o, args));
    if (denied.length) throw new ApiError(403, tr("automations.notAllowed", { name: o.name, permissions: denied.join(", ") }), denied);
  }
  const missing = missingScopes(o, ctx.granted?.() ?? null);
  if (missing.length) throw new ApiError(403, tr("automations.missingPermission", { scopes: missing.join(", ") }), missing);
  // außenwirkung: Mail/Teams-Nachricht an andere von außen nur nach Bestätigung in der App (Automationen: erteiltes Recht)
  if (needsConfirm(ctx.client, o) || (o.scope === "write" && o.aussen && !ctx.permits)) {
    const ok = await ctx.confirm({ client: ctx.client, title: o.title, detail: o.describe?.(s, args) ?? o.title, destructive: !!o.destructive });
    if (!ok) throw new ApiError(403, tr("api.declinedInTheApp"));
  }
  return o.run(ctx, args);
}
