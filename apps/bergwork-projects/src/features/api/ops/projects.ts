// Schnittstelle › Projekte und Verknüpfungen (Ausbau 21.11.2026): Projekt-Einstellungen (Name, Nummer, Symbol,
// Team, Leitung, archiviert, Eigenschaften, Rollen), Nummer vergeben, Projekt aus Mail, Ordner-Vorschläge übernehmen
// bzw. ignorieren, als Vorlage speichern, Anhangsregel, Kanal/Notizbuch, Spaltenreihenfolge, Werte für f{}-Felder –
// und die Kombinationen, die die Oberfläche per Ziehen kennt (Aufgabe/Termin aus Mail, Aufgabe aus Dateien/Text,
// Mail/Notiz als Datei ablegen, anderem Projekt zuordnen). Dazu Automationen ein-/ausschalten, Einstellungen,
// Freigabe, Löschen und die Entscheidung beim Nachholen.

import type { AttachmentRule, Project, State, VariableType } from "../../../domain/types";
import { assignNumber } from "../../../domain/numbering";
import { attachMailToProject, mailProjectSeed } from "../../../domain/project-from-mail";
import { importFolders } from "../../../domain/folder-projects";
import { ignoreFolder, linkProjectFolder, createProjectChannel, createProjectNotes, setAttachmentRule } from "../../../domain/workspace";
import { renameProject } from "../../../domain/naming";
import { saveAsTemplate, setTokenValue, type TokenOrigin } from "../../../domain/templates";
import { setProjectChannel } from "../../../domain/chat";
import { setDeadlineVariable } from "../../../domain/deadline";
import { reorderBucket } from "../../../domain/tasks";
import { attachConversationToTask, attachFilesToTask, contactOnTask, eventFromConversation, eventFromTask, eventWithContact, fileConversation, fileNotePage, moveToProject, taskFromConversation, taskFromFiles, taskFromText, type MovableKind } from "../../../domain/dnd";
import { approveAutomation, approveForMe, approveValues, deleteAutomation, mayEditAutomations, README_MAX, setAutomationEnabled, setAutomationReadme, setAutomationTrigger, setAutomationValues, setOverride, findAutomation, triggerChangeProblem, type AutomationTrigger } from "../../../domain/automations";
import { decideCatchUp, decideHeld, heldGroups } from "../../../domain/automation-backlog";
import { hasRight } from "../../../domain/onboarding";
import { movePinned, setPinned, visiblePinned } from "../../../domain/pins";
import { projectDetail, taskView } from "../../../domain/api-views";
import { arr, bool, int, obj, str } from "../schema";
import { ApiError, P, change, defineOp, fileRoot, folderAt, needMail, needProject, needTask, nodeAt, people, projectRef, type OpContext } from "../core";
import { t as tr } from "../../../i18n";
import { setProjectDone } from "../../../domain/project-done";

const tag = () => tr("common.projects");
const VAR_TYPES: VariableType[] = ["text", "number", "date", "money", "address", "boolean"];
const detail = (s: State, id: string) => projectDetail(s, s.projects.find((p) => p.id === id)!);

function needRight(ctx: OpContext, right: "createProjects" | "editTemplates") {
  if (!hasRight(ctx.state(), right)) throw new ApiError(403, tr(right === "createProjects" ? "ops.p.createRight" : "ops.p.companyRight"));
}

type VarEdit = { key: string; label?: string; type?: VariableType; value?: string; required?: boolean; remove?: boolean };
type RoleEdit = { key: string; label?: string; kind?: "contact" | "person"; required?: boolean; contacts?: string[]; people?: string[]; remove?: boolean };

export const PROJECT_OPS = [
  defineOp<{ projectId: string; name?: string; number?: string; icon?: string; iconColor?: string; archived?: boolean; done?: boolean; owner?: string | null; addMembers?: string[]; removeMembers?: string[]; variables?: VarEdit[]; roles?: RoleEdit[]; assignNumber?: boolean }>({
    name: "project_update",
    permission: "projects.write",
    scope: "write",
    method: "PATCH",
    path: "/projects/{projectId}",
    get tag() { return tag(); },
    input: obj(
      {
        projectId: projectRef,
        name: str(P("projectName")),
        number: str(P("projectNumber")),
        assignNumber: bool(P("assignNumber")),
        icon: str(P("icon")),
        iconColor: str(P("color")),
        archived: bool(P("archived2")),
        done: bool(P("doneByHand")),
        owner: str(P("projectLead"), { nullable: true }),
        addMembers: arr(P("people"), str(P("person"))),
        removeMembers: arr(P("people"), str(P("person"))),
        variables: arr(P("variables"), obj({ key: str(P("varKey"), { minLength: 1 }), label: str(P("label")), type: str(P("varType"), { enum: VAR_TYPES }), value: str(P("varValue")), required: bool(P("required")), remove: bool(P("remove")) }, ["key"])),
        roles: arr(P("roles"), obj({ key: str(P("roleKey"), { minLength: 1 }), label: str(P("label")), kind: str(P("roleKind"), { enum: ["contact", "person"] }), required: bool(P("required")), contacts: arr(P("contactIds"), str(P("contactId"))), people: arr(P("people"), str(P("person"))), remove: bool(P("remove")) }, ["key"])),
      },
      ["projectId"],
    ),
    run: (ctx, a) => {
      const s = ctx.state();
      const p = needProject(s, a.projectId);
      const add = a.addMembers ? people(s, a.addMembers) : [];
      const drop = a.removeMembers ? people(s, a.removeMembers) : [];
      const owner = a.owner ? people(s, [a.owner])[0]! : a.owner;
      change(ctx, tr("ops.project_update.t"), (d) => {
        const x = d.projects.find((y) => y.id === p.id)!;
        if (a.name !== undefined && a.name.trim() !== x.name) {
          const problem = renameProject(d, p.id, a.name);
          if (problem) throw new ApiError(409, problem);
        }
        if (a.number !== undefined) x.number = a.number.trim();
        if (a.assignNumber) assignNumber(d, p.id, ctx.now());
        if (a.icon) x.icon = a.icon;
        if (a.iconColor) x.iconColor = a.iconColor as Project["iconColor"];
        if (a.archived !== undefined) x.archived = a.archived;
        // von Hand erledigt bzw. zurückgenommen (#141): fürs Team, mit Zeitpunkt und Person
        if (a.done !== undefined) setProjectDone(d, p.id, a.done, ctx.now());
        if (owner !== undefined) {
          x.ownerId = owner ?? "";
          if (owner && !x.memberIds.includes(owner)) x.memberIds.push(owner);
        }
        for (const id of add) if (!x.memberIds.includes(id)) x.memberIds.push(id);
        if (drop.length) x.memberIds = x.memberIds.filter((m) => !drop.includes(m));
        for (const v of a.variables ?? []) {
          const i = x.variables.findIndex((y) => y.key === v.key);
          if (v.remove) {
            if (i >= 0) x.variables.splice(i, 1);
            continue;
          }
          const cur = i >= 0 ? x.variables[i]! : { key: v.key, label: v.label ?? v.key, type: v.type ?? "text", value: "" };
          if (v.label !== undefined) cur.label = v.label;
          if (v.type) cur.type = v.type;
          if (v.value !== undefined) cur.value = v.value;
          if (v.required !== undefined) cur.required = v.required;
          if (i < 0) x.variables.push(cur);
        }
        for (const r of a.roles ?? []) {
          const i = x.roles.findIndex((y) => y.key === r.key);
          if (r.remove) {
            if (i >= 0) x.roles.splice(i, 1);
            continue;
          }
          const cur = i >= 0 ? x.roles[i]! : { key: r.key, label: r.label ?? r.key, contactIds: [] as string[] };
          if (r.label !== undefined) cur.label = r.label;
          if (r.kind) cur.kind = r.kind;
          if (r.required !== undefined) cur.required = r.required;
          if (r.contacts) {
            for (const c of r.contacts) if (!d.contacts.some((y) => y.id === c)) throw new ApiError(404, c);
            cur.contactIds = r.contacts;
          }
          if (r.people) {
            cur.personIds = people(d, r.people);
            for (const id of cur.personIds) if (!x.memberIds.includes(id)) x.memberIds.push(id);
          }
          if (i < 0) x.roles.push(cur);
        }
      });
      return detail(ctx.state(), p.id);
    },
  }),
  // persönlich: oben in der Projektleiste (domain/pins.ts); `position` = Stelle unter den angehefteten (0 = oben),
  // `move` = um so viele Stellen verschieben (wie Alt ↑/↓)
  defineOp<{ projectId: string; pinned?: boolean; position?: number; move?: number }>({
    name: "project_pin",
    permission: "settings.personal",
    scope: "write",
    method: "POST",
    path: "/projects/{projectId}/pin",
    get tag() { return tag(); },
    input: obj({ projectId: projectRef, pinned: bool(P("pinned")), position: int(P("pinPosition"), { minimum: 0 }), move: int(P("pinMove")) }, ["projectId"]),
    run: (ctx, a) => {
      const p = needProject(ctx.state(), a.projectId);
      if (p.archived && a.pinned !== false) throw new ApiError(409, tr("ops.p.archived2"));
      change(ctx, tr("ops.project_pin.t"), (d) => {
        if (a.move !== undefined && a.pinned !== false) {
          if (!visiblePinned(d).includes(p.id)) setPinned(d, p.id, true);
          movePinned(d, p.id, a.move);
        } else setPinned(d, p.id, a.pinned !== false, a.position);
      });
      return { pinned: visiblePinned(ctx.state()) };
    },
  }),
  defineOp<{ projectId: string; token: TokenOrigin; value: string }>({
    name: "project_value_set",
    permission: "projects.write",
    scope: "write",
    method: "POST",
    path: "/projects/{projectId}/values",
    get tag() { return tag(); },
    input: obj({ projectId: projectRef, token: obj({ kind: str(P("tokenKind"), { enum: ["project", "variable", "role", "me"] }), field: str(P("tokenField")), key: str(P("varKey")) }, ["kind"], P("token")), value: str(P("varValue")) }, ["projectId", "token", "value"]),
    run: (ctx, a) => {
      const p = needProject(ctx.state(), a.projectId);
      let ok = false;
      change(ctx, tr("ops.project_value_set.t"), (d) => void (ok = setTokenValue(d, p.id, a.token, a.value)));
      if (!ok) throw new ApiError(409, tr("ops.project_value_set.d"));
      return detail(ctx.state(), p.id);
    },
  }),
  defineOp<{ projectId: string; mailId: string }>({
    name: "project_attach_mail",
    permission: "projects.write",
    scope: "write",
    method: "POST",
    path: "/projects/{projectId}/from-mail",
    get tag() { return tag(); },
    input: obj({ projectId: projectRef, mailId: str(P("mailId"), { minLength: 1 }) }, ["projectId", "mailId"]),
    run: (ctx, a) => {
      const s = ctx.state();
      const p = needProject(s, a.projectId);
      const seed = mailProjectSeed(s, needMail(s, a.mailId).conversationId);
      if (!seed) throw new ApiError(404, a.mailId);
      change(ctx, tr("ops.project_attach_mail.t"), (d) => attachMailToProject(d, p.id, seed, ctx.now()));
      return detail(ctx.state(), p.id);
    },
  }),
  defineOp<{ candidateIds?: string[]; ignore?: string[]; unignore?: string[]; linkTo?: { projectId: string; candidateId?: string }; templates?: Record<string, string | null> }>({
    name: "folder_candidates",
    permission: "projects.create",
    scope: "write",
    method: "POST",
    path: "/projects/folder-candidates",
    get tag() { return tag(); },
    input: obj({ candidateIds: arr(P("candidateIds"), str(P("candidateId"))), ignore: arr(P("ignoreCandidates"), str(P("candidateId"))), unignore: arr(P("unignoreCandidates"), str(P("candidateId"))), linkTo: obj({ projectId: projectRef, candidateId: str(P("candidateId")) }, ["projectId"], P("linkCandidate")) }),
    run: (ctx, a) => {
      needRight(ctx, "createProjects");
      let created: string[] = [];
      change(ctx, tr("ops.folder_candidates.t"), (d) => {
        if (a.candidateIds?.length) created = importFolders(d, a.candidateIds, ctx.now(), a.templates ?? {});
        for (const id of a.ignore ?? []) ignoreFolder(d, id, true);
        for (const id of a.unignore ?? []) ignoreFolder(d, id, false);
        if (a.linkTo) linkProjectFolder(d, needProject(d, a.linkTo.projectId).id, a.linkTo.candidateId);
      });
      return { created, candidates: (ctx.state().folderCandidates ?? []).map((c) => ({ id: c.id, name: c.name, ignored: !!c.ignored })) };
    },
  }),
  defineOp<{ projectId: string; name: string; description?: string; folders?: boolean; statuses?: boolean; tasks?: boolean; variables?: boolean; roles?: boolean; rules?: boolean; draftMailIds?: string[] }>({
    name: "template_from_project",
    permission: "templates.write",
    scope: "write",
    method: "POST",
    path: "/templates/from-project",
    get tag() { return tag(); },
    input: obj({ projectId: projectRef, name: str(P("templateName"), { minLength: 1 }), description: str(P("description")), folders: bool(P("incFolders")), statuses: bool(P("incStatuses")), tasks: bool(P("incTasks")), variables: bool(P("incVariables")), roles: bool(P("incRoles")), rules: bool(P("incRules")), draftMailIds: arr(P("mailIds"), str(P("mailId"))) }, ["projectId", "name"]),
    run: (ctx, a) => {
      needRight(ctx, "editTemplates");
      const p = needProject(ctx.state(), a.projectId);
      const y = (v: boolean | undefined) => v !== false;
      const id = change(ctx, tr("ops.template_from_project.t"), (d) => saveAsTemplate(d, { projectId: p.id, name: a.name, description: a.description ?? "", include: { folders: y(a.folders), buckets: y(a.statuses), tasks: y(a.tasks), variables: y(a.variables), roles: y(a.roles), rules: y(a.rules) }, draftMailIds: a.draftMailIds ?? [] }));
      return { templateId: id };
    },
  }),
  defineOp<{ projectId: string; rule?: AttachmentRule | null; channel?: string | null; createChannel?: boolean; notes?: "notebook" | "section"; statusOrder?: { statusId: string; index: number } }>({
    name: "project_links",
    permission: "projects.write",
    scope: "write",
    method: "POST",
    path: "/projects/{projectId}/links",
    get tag() { return tag(); },
    input: obj({
      projectId: projectRef,
      rule: { ...obj({ enabled: bool(P("ruleEnabled")), path: str(P("rulePath")), skipInlineImages: bool(P("skipInline")), emptyFolders: bool(P("emptyFolders")) }, ["enabled", "path", "skipInlineImages"], P("rule")), nullable: true } as never,
      channel: str(P("channelId"), { nullable: true }),
      createChannel: bool(P("createChannel")),
      notes: str(P("notesMode"), { enum: ["notebook", "section"] }),
      statusOrder: obj({ statusId: str(P("statusId"), { minLength: 1 }), index: int(P("index"), { minimum: 0 }) }, ["statusId", "index"], P("statusOrder")),
    }, ["projectId"]),
    run: (ctx, a) => {
      const p = needProject(ctx.state(), a.projectId);
      change(ctx, tr("ops.project_links.t"), (d) => {
        if (a.rule !== undefined) setAttachmentRule(d, p.id, a.rule);
        if (a.channel !== undefined) setProjectChannel(d, p.id, a.channel);
        if (a.createChannel) createProjectChannel(d, p.id);
        if (a.notes) createProjectNotes(d, p.id, a.notes);
        if (a.statusOrder) reorderBucket(d, a.statusOrder.statusId, a.statusOrder.index);
      });
      return detail(ctx.state(), p.id);
    },
  }),
  defineOp<{ key: string | null }>({
    name: "deadline_variable",
    permission: "settings.write",
    scope: "write",
    method: "POST",
    path: "/settings/deadline-variable",
    get tag() { return tag(); },
    input: obj({ key: str(P("varKey"), { nullable: true }) }, ["key"]),
    run: (ctx, a) => {
      needRight(ctx, "editTemplates");
      change(ctx, tr("ops.deadline_variable.t"), (d) => setDeadlineVariable(d, a.key ?? undefined));
      return { key: a.key };
    },
  }),
  // ------------------------------------------------ Kombinationen wie beim Ziehen
  defineOp<{ projectId: string; mailId?: string; fileIds?: string[]; paths?: string[]; area?: "personal" | "company"; title?: string; notes?: string; statusId?: string; assignees?: string[] }>({
    name: "task_from",
    permission: "tasks.write",
    module: "tasks",
    scope: "write",
    method: "POST",
    path: "/tasks/from",
    get tag() { return tr("common.tasks"); },
    input: obj({ projectId: projectRef, mailId: str(P("mailId")), fileIds: arr(P("ids"), str(P("fileId"))), paths: arr(P("paths"), str(P("path"))), area: str(P("area"), { enum: ["personal", "company"] }), title: str(P("taskTitle")), notes: str(P("description")), statusId: str(P("statusId")), assignees: arr(P("people"), str(P("person"))) }, ["projectId"]),
    run: async (ctx, a) => {
      const s = ctx.state();
      const p = needProject(s, a.projectId);
      const target = { projectId: p.id, bucketId: a.statusId, assigneeIds: a.assignees ? people(s, a.assignees) : undefined };
      const ids = [...(a.fileIds ?? [])];
      for (const path of a.paths ?? []) ids.push((await nodeAt(ctx, fileRoot(s, a.area ? { area: a.area } : { projectId: p.id }), path)).id);
      const id = change(ctx, tr("ops.task_from.t"), (d) => (a.mailId ? taskFromConversation(d, needMail(d, a.mailId).conversationId, target, ctx.now(), a.mailId) : ids.length ? taskFromFiles(d, ids, target, ctx.now()) : taskFromText(d, a.title ?? "", a.notes ?? "", target, ctx.now())));
      if (!id) throw new ApiError(409, tr("ops.task_from.t"));
      return taskView(ctx.state(), needTask(ctx.state(), id));
    },
  }),
  defineOp<{ taskId: string; mailId?: string; fileIds?: string[]; contactId?: string }>({
    name: "task_link",
    permission: "tasks.write",
    module: "tasks",
    scope: "write",
    method: "POST",
    path: "/tasks/{taskId}/link",
    get tag() { return tr("common.tasks"); },
    input: obj({ taskId: str(P("taskId"), { minLength: 1 }), mailId: str(P("mailId")), fileIds: arr(P("ids"), str(P("fileId"))), contactId: str(P("contactId")) }, ["taskId"]),
    run: (ctx, a) => {
      const t = needTask(ctx.state(), a.taskId);
      change(ctx, tr("ops.task_link.t"), (d) => {
        if (a.mailId) attachConversationToTask(d, t.id, needMail(d, a.mailId).conversationId, a.mailId);
        if (a.fileIds?.length) attachFilesToTask(d, t.id, a.fileIds);
        if (a.contactId) contactOnTask(d, t.id, a.contactId);
      });
      return taskView(ctx.state(), needTask(ctx.state(), t.id));
    },
  }),
  defineOp<{ start: string; minutes?: number; allDay?: boolean; taskId?: string; mailId?: string; contactId?: string; projectId?: string }>({
    name: "event_from",
    permission: "calendar.write",
    scope: "write",
    method: "POST",
    path: "/events/from",
    get tag() { return tr("ops.tag.calendar"); },
    input: obj({ start: str(P("start"), { format: "date-time" }), minutes: int(P("minutes"), { minimum: 5 }), allDay: bool(P("allDay")), taskId: str(P("taskId")), mailId: str(P("mailId")), contactId: str(P("contactId")), projectId: projectRef }, ["start"]),
    run: (ctx, a) => {
      const start = new Date(a.start);
      const id = change(ctx, tr("ops.event_from.t"), (d) =>
        a.taskId ? eventFromTask(d, needTask(d, a.taskId).id, start, a.minutes, a.allDay) : a.mailId ? eventFromConversation(d, needMail(d, a.mailId).conversationId, start, a.minutes, a.allDay) : a.contactId ? eventWithContact(d, a.contactId, start, a.minutes, a.projectId ? needProject(d, a.projectId).id : undefined) : null,
      );
      if (!id) throw new ApiError(400, tr("ops.p.eventSource"));
      return { eventId: id };
    },
  }),
  defineOp<{ mailId?: string; pageId?: string; projectId?: string; area?: "personal" | "company"; path?: string }>({
    name: "save_as_file",
    permission: "files.write",
    scope: "write",
    method: "POST",
    path: "/files/save-as",
    get tag() { return tr("common.files"); },
    input: obj({ mailId: str(P("mailId")), pageId: str(P("pageId")), projectId: projectRef, area: str(P("area"), { enum: ["personal", "company"] }), path: str(P("toFolder")) }),
    run: async (ctx, a) => {
      const rootId = fileRoot(ctx.state(), a);
      const parentId = await folderAt(ctx, rootId, a.path ?? "", true);
      const target = { rootId, parentId };
      const ids = change(ctx, tr("ops.save_as_file.t"), (d) => (a.mailId ? fileConversation(d, needMail(d, a.mailId).conversationId, target, ctx.now()) : a.pageId ? [fileNotePage(d, a.pageId, target, ctx.now())].filter((x): x is string => !!x) : []));
      if (!ids.length) throw new ApiError(400, tr("ops.p.saveSource"));
      return { ids };
    },
  }),
  defineOp<{ kind: MovableKind; id: string; projectId: string }>({
    name: "move_to_project",
    permission: "projects.write",
    scope: "write",
    method: "POST",
    path: "/move-to-project",
    get tag() { return tag(); },
    input: obj({ kind: str(P("movableKind"), { enum: ["task", "event", "contact", "note", "mail"] }), id: str(P("objectId"), { minLength: 1 }), projectId: projectRef }, ["kind", "id", "projectId"]),
    run: (ctx, a) => {
      const p = needProject(ctx.state(), a.projectId);
      let ok = false;
      change(ctx, tr("ops.move_to_project.t"), (d) => void (ok = moveToProject(d, a.kind, a.id, p.id, ctx.now())));
      if (!ok) throw new ApiError(409, tr("ops.move_to_project.d"));
      return { ok };
    },
  }),
  // ------------------------------------------------ Automationen verwalten
  defineOp<{ automationId: string; enabled?: boolean; values?: Record<string, string | number | boolean>; readme?: string | null; trigger?: AutomationTrigger | null; override?: { templateId?: string; projectId?: string; enabled?: boolean | null; values?: Record<string, string | number | boolean> | null; trigger?: AutomationTrigger | null; reset?: boolean }; files?: { group?: string; how: "all" | "skip" }; approve?: boolean; approveForMe?: boolean; approveValues?: boolean; remove?: boolean; catchUp?: { mailboxId: string; how: "all" | "from" | "skip"; from?: string } }>({
    name: "automation_update",
    permission: "automations.write",
    scope: "write",
    method: "PATCH",
    path: "/automations/{automationId}",
    get tag() { return tr("automations.title"); },
    input: obj({
      automationId: str(P("automationId"), { minLength: 1 }),
      enabled: bool(P("enabled")),
      approve: bool(P("approve")),
      approveForMe: bool(P("approveForMe")),
      approveValues: bool(P("approveValues")),
      values: { ...obj({}, [], P("settingValues")), additionalProperties: true } as never,
      readme: { ...str(P("readme"), { maxLength: README_MAX }), nullable: true } as never,
      trigger: { ...obj({}, [], P("triggerOverride")), additionalProperties: true, nullable: true } as never,
      override: { ...obj({ templateId: str(P("templateId")), projectId: projectRef, enabled: { ...bool(P("enabled")), nullable: true } as never, values: { ...obj({}, [], P("settingValues")), additionalProperties: true, nullable: true } as never, trigger: { ...obj({}, [], P("triggerOverride")), additionalProperties: true, nullable: true } as never, reset: bool(P("overrideReset")) }, [], P("automationOverride")) } as never,
      remove: bool(P("remove")),
      files: obj({ group: str(P("heldGroup")), how: str(P("catchUpHow"), { enum: ["all", "skip"] }) }, ["how"], P("heldFiles")),
      catchUp: obj({ mailboxId: str(P("mailboxId"), { minLength: 1 }), how: str(P("catchUpHow"), { enum: ["all", "from", "skip"] }), from: str(P("start"), { format: "date-time" }) }, ["mailboxId", "how"], P("catchUp")),
    }, ["automationId"]),
    run: (ctx, a) => {
      const e = findAutomation(ctx.state(), a.automationId);
      if (!e) throw new ApiError(404, a.automationId);
      const own = a.approve || a.remove || a.values || a.enabled !== undefined || a.trigger !== undefined || a.readme !== undefined;
      if (own && !mayEditAutomations(ctx.state(), e.scope, e.ownerId)) throw new ApiError(403, e.scope === "project" ? tr("automations.noProjectRight") : tr("automations.noCompanyRight"));
      // Abweichung in einer Vorlage (Vorlagen-Recht) bzw. einem Projekt (Team/Verwaltung): nur für geerbte Automationen
      const level = a.override ? (a.override.projectId ? { kind: "project" as const, id: needProject(ctx.state(), a.override.projectId).id } : a.override.templateId ? { kind: "template" as const, id: a.override.templateId } : null) : null;
      if (a.override) {
        if (!level || (level.kind === "template" && !ctx.state().templates.some((x) => x.id === level.id))) throw new ApiError(400, tr("automations.noOwner"));
        if (!mayEditAutomations(ctx.state(), level.kind, level.id)) throw new ApiError(403, level.kind === "project" ? tr("automations.noProjectRight") : tr("automations.noCompanyRight"));
        if (e.scope === "personal" || e.scope === "project" || (e.scope === "template" && level.kind === "template")) throw new ApiError(400, tr("automations.notInherited"));
        if (a.override.trigger) {
          const problem = triggerChangeProblem(e.def.manifest, a.override.trigger);
          if (problem) throw new ApiError(400, problem);
        }
      }
      if (a.trigger) {
        const problem = triggerChangeProblem(e.def.manifest, a.trigger);
        if (problem) throw new ApiError(400, problem);
      }
      change(ctx, tr("ops.automation_update.t"), (d) => {
        if (a.trigger !== undefined) setAutomationTrigger(d, e.def.id, a.trigger);
        if (a.override && level) {
          const o = a.override;
          if (o.reset) setOverride(d, level, e.def.id, null);
          else setOverride(d, level, e.def.id, { ...(o.enabled !== undefined ? { enabled: o.enabled ?? undefined } : {}), ...(o.values !== undefined ? { values: o.values ?? undefined } : {}), ...(o.trigger !== undefined ? { trigger: o.trigger ?? undefined } : {}) });
        }
        if (a.remove) return deleteAutomation(d, e.def.id);
        if (a.enabled !== undefined) setAutomationEnabled(d, e.def.id, a.enabled);
        if (a.values) setAutomationValues(d, e.def.id, { ...e.def.values, ...a.values });
        // README: nur Beschreibung, berührt keine Freigabe (nicht im Fingerabdruck)
        if (a.readme !== undefined) setAutomationReadme(d, e.def.id, a.readme);
        if (a.approve) approveAutomation(d, e.def.id, ctx.now());
        // nur für mich (mein Konto, eigene einstellungen.json) – braucht kein Recht an der Automation
        else if (a.approveForMe) approveForMe(d, e.def.id, ctx.now());
        // Werte, die über das Projekt hinaus wirken: wie heute eingestellt für mich (#354); ohne eigene Freigabe wirkungslos
        if (a.approveValues) approveValues(d, e.def.id, ctx.now());
        if (a.catchUp) decideCatchUp(d, e.def.id, a.catchUp.mailboxId, a.catchUp.how, a.catchUp.from, ctx.now());
        if (a.files) for (const g of heldGroups(d).filter((x) => x.automationId === e.def.id && (!a.files!.group || x.group === a.files!.group))) decideHeld(d, g.group, a.files.how);
      });
      return { ok: true };
    },
  }),
];
