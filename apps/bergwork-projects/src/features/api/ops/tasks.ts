// Schnittstelle › Aufgaben (Ausbau 21.11.2026): Status-Spalten (anlegen, ändern, verschieben, löschen), Reihenfolge,
// Checkliste, Anlagen, Kommentare löschen, duplizieren, wiederherstellen, kopieren/ausschneiden, aus Text,
// Externe, Erinnerung, Wiederholung.

import type { StatusDef, StatusFlag, StatusKind, TaskColor } from "../../../domain/types";
import { addBucket, addChecklistItem, deleteBucket, duplicateTask, moveBucket, placeTask, removeChecklistItem, renameBucket, renameChecklistItem, restoreTask, setBucketStatus, toggleChecklistItem } from "../../../domain/tasks";
import { attachFiles, attachLink, deleteComment, moveChecklistItem, removeAttachment, setReminder, setRepeat, type Repeat } from "../../../domain/tasks-planner";
import { pasteTasks, tasksFromText } from "../../../domain/clipboard";
import { setExternals, toggleExternal } from "../../../domain/tasks-external";
import { STATUS_FLAGS, STATUS_KINDS, type StatusPatch } from "../../../domain/status";
import { taskView, statusView } from "../../../domain/api-views";
import { arr, bool, int, obj, str } from "../schema";
import { ApiError, COLORS, P, change, check, defineOp, fileRoot, needProject, needTask, nodeAt, projectRef } from "../core";
import { t as tr } from "../../../i18n";

const tag = () => tr("common.tasks");
const taskId = str(P("taskId"), { minLength: 1 });
const statusId = str(P("statusId"), { minLength: 1 });
const MODULE = "tasks" as const;

function needBucket(s: Parameters<typeof needTask>[0], id: string) {
  const b = s.buckets.find((x) => x.id === id);
  if (!b) throw new ApiError(404, `${tr("ops.p.statusId")}: ${id}`);
  return b;
}

const flagProps = Object.fromEntries(STATUS_FLAGS.map((f) => [f, bool(P(`flag.${f}`))]));

export const TASK_OPS = [
  defineOp<{ projectId: string; name: string; kind?: StatusKind; afterId?: string; color?: TaskColor; icon?: string }>({
    name: "status_create",
    permission: "projects.write",
    module: MODULE,
    scope: "write",
    method: "POST",
    path: "/statuses",
    get tag() { return tag(); },
    input: obj({ projectId: projectRef, name: str(P("statusName"), { minLength: 1 }), kind: str(P("kind"), { enum: [...STATUS_KINDS] }), afterId: str(P("afterStatus")), color: str(P("color"), { enum: COLORS }), icon: str(P("icon")) }, ["projectId", "name"]),
    run: (ctx, a) => {
      const p = needProject(ctx.state(), a.projectId);
      const def: Partial<StatusDef> & { name: string } = { name: a.name, ...(a.kind ? { kind: a.kind } : {}), ...(a.color ? { color: a.color } : {}), ...(a.icon ? { icon: a.icon } : {}) };
      const id = change(ctx, tr("ops.status_create.t"), (d) => addBucket(d, p.id, def, a.afterId));
      return statusView(ctx.state(), needBucket(ctx.state(), id));
    },
  }),
  defineOp<{ statusId: string; name?: string; kind?: StatusKind; color?: TaskColor | null; icon?: string | null; isDefault?: boolean } & Partial<Record<StatusFlag, boolean>>>({
    name: "status_update",
    permission: "projects.write",
    module: MODULE,
    scope: "write",
    method: "PATCH",
    path: "/statuses/{statusId}",
    get tag() { return tag(); },
    input: obj({ statusId, name: str(P("statusName")), kind: str(P("kind"), { enum: [...STATUS_KINDS] }), color: str(P("color"), { enum: COLORS, nullable: true }), icon: str(P("icon"), { nullable: true }), isDefault: bool(P("isDefault")), ...flagProps }, ["statusId"]),
    run: (ctx, a) => {
      const b = needBucket(ctx.state(), a.statusId);
      const patch: StatusPatch = {};
      if (a.kind) patch.kind = a.kind;
      if (a.color !== undefined) patch.color = a.color ?? undefined;
      if (a.icon !== undefined) patch.icon = a.icon ?? undefined;
      if (a.isDefault) patch.isDefault = true;
      for (const f of STATUS_FLAGS) if (a[f] !== undefined) patch[f] = a[f];
      change(ctx, tr("ops.status_update.t"), (d) => {
        if (a.name) renameBucket(d, b.id, a.name);
        if (Object.keys(patch).length) check(setBucketStatus(d, b.id, patch, ctx.now()));
      });
      return statusView(ctx.state(), needBucket(ctx.state(), b.id));
    },
  }),
  defineOp<{ statusId: string; dir: number }>({
    name: "status_move",
    permission: "projects.write",
    module: MODULE,
    scope: "write",
    method: "POST",
    path: "/statuses/{statusId}/move",
    get tag() { return tag(); },
    input: obj({ statusId, dir: int(P("moveDir"), { minimum: -1, maximum: 1 }) }, ["statusId", "dir"]), // i18n-ignore (Parametername)
    run: (ctx, a) => {
      const b = needBucket(ctx.state(), a.statusId);
      change(ctx, tr("ops.status_move.t"), (d) => moveBucket(d, b.id, a.dir < 0 ? -1 : 1));
      return { ok: true };
    },
  }),
  defineOp<{ statusId: string; moveTo?: string | null }>({
    name: "status_delete",
    permission: "projects.write",
    module: MODULE,
    scope: "write",
    destructive: true,
    method: "DELETE",
    path: "/statuses/{statusId}",
    get tag() { return tag(); },
    input: obj({ statusId, moveTo: str(P("moveTo"), { nullable: true }) }, ["statusId"]),
    run: (ctx, a) => {
      const b = needBucket(ctx.state(), a.statusId);
      change(ctx, tr("ops.status_delete.t"), (d) => check(deleteBucket(d, b.id, a.moveTo ?? null, ctx.now())));
      return { deleted: b.id };
    },
  }),
  defineOp<{ taskId: string; statusId: string; aboveId?: string | null; belowId?: string | null }>({
    name: "task_place",
    permission: "tasks.write",
    module: MODULE,
    scope: "write",
    method: "POST",
    path: "/tasks/{taskId}/place",
    get tag() { return tag(); },
    input: obj({ taskId, statusId, aboveId: str(P("aboveId"), { nullable: true }), belowId: str(P("belowId"), { nullable: true }) }, ["taskId", "statusId"]),
    run: (ctx, a) => {
      const t = needTask(ctx.state(), a.taskId);
      change(ctx, tr("ops.task_place.t"), (d) => check(placeTask(d, t.id, a.statusId, a.aboveId ?? null, a.belowId ?? null, ctx.now())));
      return taskView(ctx.state(), needTask(ctx.state(), t.id));
    },
  }),
  defineOp<{ taskId: string; text: string }>({
    name: "task_checklist_add",
    permission: "tasks.write",
    module: MODULE,
    scope: "write",
    method: "POST",
    path: "/tasks/{taskId}/checklist",
    get tag() { return tag(); },
    input: obj({ taskId, text: str(P("checkText"), { minLength: 1 }) }, ["taskId", "text"]),
    run: (ctx, a) => {
      const t = needTask(ctx.state(), a.taskId);
      const id = change(ctx, tr("ops.task_checklist_add.t"), (d) => addChecklistItem(d, t.id, a.text));
      return { itemId: id, task: taskView(ctx.state(), needTask(ctx.state(), t.id)) };
    },
  }),
  defineOp<{ taskId: string; itemId: string; text?: string; done?: boolean; index?: number; remove?: boolean }>({
    name: "task_checklist_update",
    permission: "tasks.write",
    module: MODULE,
    scope: "write",
    method: "PATCH",
    path: "/tasks/{taskId}/checklist/{itemId}",
    get tag() { return tag(); },
    input: obj({ taskId, itemId: str(P("itemId"), { minLength: 1 }), text: str(P("checkText")), done: bool(P("checkDone")), index: int(P("index"), { minimum: 0 }), remove: bool(P("remove")) }, ["taskId", "itemId"]),
    run: (ctx, a) => {
      const t = needTask(ctx.state(), a.taskId);
      const item = t.checklist.find((c) => c.id === a.itemId);
      if (!item) throw new ApiError(404, a.itemId);
      change(ctx, tr("ops.task_checklist_update.t"), (d) => {
        if (a.remove) return removeChecklistItem(d, t.id, item.id);
        if (a.text) renameChecklistItem(d, t.id, item.id, a.text);
        if (a.done !== undefined && a.done !== item.done) toggleChecklistItem(d, t.id, item.id);
        if (a.index !== undefined) moveChecklistItem(d, t.id, item.id, a.index);
      });
      return taskView(ctx.state(), needTask(ctx.state(), t.id));
    },
  }),
  defineOp<{ taskId: string; fileIds?: string[]; paths?: string[]; projectId?: string; area?: "personal" | "company"; url?: string; name?: string }>({
    name: "task_attach",
    permission: "tasks.write",
    module: MODULE,
    scope: "write",
    method: "POST",
    path: "/tasks/{taskId}/attachments",
    get tag() { return tag(); },
    input: obj({ taskId, fileIds: arr(P("ids"), str(P("fileId"))), paths: arr(P("paths"), str(P("path"))), projectId: projectRef, area: str(P("area"), { enum: ["personal", "company"] }), url: str(P("url")), name: str(P("label")) }, ["taskId"]),
    run: async (ctx, a) => {
      const t = needTask(ctx.state(), a.taskId);
      const ids = [...(a.fileIds ?? [])];
      for (const p of a.paths ?? []) ids.push((await nodeAt(ctx, fileRoot(ctx.state(), a), p)).id);
      if (!ids.length && !a.url) throw new ApiError(400, tr("ops.p.url"));
      change(ctx, tr("ops.task_attach.t"), (d) => {
        if (ids.length) attachFiles(d, t.id, ids);
        if (a.url) attachLink(d, t.id, a.url, a.name);
      });
      return taskView(ctx.state(), needTask(ctx.state(), t.id));
    },
  }),
  defineOp<{ taskId: string; attachmentId: string }>({
    name: "task_attachment_remove",
    permission: "tasks.write",
    module: MODULE,
    scope: "write",
    method: "DELETE",
    path: "/tasks/{taskId}/attachments/{attachmentId}",
    get tag() { return tag(); },
    input: obj({ taskId, attachmentId: str(P("attachmentId"), { minLength: 1 }) }, ["taskId", "attachmentId"]),
    run: (ctx, a) => {
      const t = needTask(ctx.state(), a.taskId);
      change(ctx, tr("ops.task_attachment_remove.t"), (d) => removeAttachment(d, t.id, a.attachmentId));
      return taskView(ctx.state(), needTask(ctx.state(), t.id));
    },
  }),
  defineOp<{ taskId: string; commentId: string }>({
    name: "task_comment_delete",
    permission: "tasks.write",
    module: MODULE,
    scope: "write",
    destructive: true,
    method: "DELETE",
    path: "/tasks/{taskId}/comments/{commentId}",
    get tag() { return tag(); },
    input: obj({ taskId, commentId: str(P("commentId"), { minLength: 1 }) }, ["taskId", "commentId"]),
    run: (ctx, a) => {
      const t = needTask(ctx.state(), a.taskId);
      let ok = false;
      change(ctx, tr("ops.task_comment_delete.t"), (d) => void (ok = deleteComment(d, t.id, a.commentId)));
      if (!ok) throw new ApiError(404, a.commentId);
      return { ok };
    },
  }),
  defineOp<{ taskId: string }>({
    name: "task_duplicate",
    permission: "tasks.write",
    module: MODULE,
    scope: "write",
    method: "POST",
    path: "/tasks/{taskId}/duplicate",
    get tag() { return tag(); },
    input: obj({ taskId }, ["taskId"]),
    run: (ctx, a) => {
      const t = needTask(ctx.state(), a.taskId);
      const id = change(ctx, tr("ops.task_duplicate.t"), (d) => duplicateTask(d, t.id, ctx.now()));
      if (!id) throw new ApiError(409, t.id);
      return taskView(ctx.state(), needTask(ctx.state(), id));
    },
  }),
  defineOp<{ taskId: string }>({
    name: "task_restore",
    permission: "tasks.write",
    module: MODULE,
    scope: "write",
    method: "POST",
    path: "/tasks/{taskId}/restore",
    get tag() { return tag(); },
    input: obj({ taskId }, ["taskId"]),
    run: (ctx, a) => {
      const t = ctx.state().tasks.find((x) => x.id === a.taskId);
      if (!t) throw new ApiError(404, a.taskId);
      change(ctx, tr("ops.task_restore.t"), (d) => restoreTask(d, t.id, ctx.now()));
      return taskView(ctx.state(), needTask(ctx.state(), t.id));
    },
  }),
  defineOp<{ taskIds: string[]; projectId: string; statusId?: string; afterId?: string; cut?: boolean }>({
    name: "tasks_copy",
    permission: "tasks.write",
    module: MODULE,
    scope: "write",
    method: "POST",
    path: "/tasks/copy",
    get tag() { return tag(); },
    input: obj({ taskIds: arr(P("taskIds"), taskId), projectId: projectRef, statusId: str(P("statusId")), afterId: str(P("afterTask")), cut: bool(P("cut")) }, ["taskIds", "projectId"]),
    run: (ctx, a) => {
      a.taskIds.forEach((id) => needTask(ctx.state(), id));
      const p = needProject(ctx.state(), a.projectId);
      const ids = change(ctx, tr(a.cut ? "ops.tasks_copy.moved" : "ops.tasks_copy.t"), (d) => pasteTasks(d, a.taskIds, { projectId: p.id, bucketId: a.statusId, afterId: a.afterId }, a.cut ? "cut" : "copy", ctx.now()));
      return { tasks: ids.map((id) => taskView(ctx.state(), needTask(ctx.state(), id))) };
    },
  }),
  defineOp<{ projectId: string; text: string; statusId?: string }>({
    name: "tasks_from_text",
    permission: "tasks.write",
    module: MODULE,
    scope: "write",
    method: "POST",
    path: "/tasks/from-text",
    get tag() { return tag(); },
    input: obj({ projectId: projectRef, text: str(P("tasksText"), { minLength: 1 }), statusId: str(P("statusId")) }, ["projectId", "text"]),
    run: (ctx, a) => {
      const p = needProject(ctx.state(), a.projectId);
      const ids = change(ctx, tr("ops.tasks_from_text.t"), (d) => tasksFromText(d, a.text, { projectId: p.id, bucketId: a.statusId }, ctx.now()));
      return { tasks: ids.map((id) => taskView(ctx.state(), needTask(ctx.state(), id))) };
    },
  }),
  defineOp<{ taskId: string; contacts?: string[]; toggle?: string }>({
    name: "task_externals",
    permission: "tasks.write",
    module: MODULE,
    scope: "write",
    method: "POST",
    path: "/tasks/{taskId}/externals",
    get tag() { return tag(); },
    input: obj({ taskId, contacts: arr(P("contactIds"), str(P("contactId"))), toggle: str(P("toggleContact")) }, ["taskId"]),
    run: (ctx, a) => {
      const t = needTask(ctx.state(), a.taskId);
      const known = (id: string) => {
        if (!ctx.state().contacts.some((c) => c.id === id)) throw new ApiError(404, id);
        return id;
      };
      change(ctx, tr("ops.task_externals.t"), (d) => {
        if (a.contacts) setExternals(d, t.id, a.contacts.map(known), ctx.now().toISOString());
        if (a.toggle) toggleExternal(d, t.id, known(a.toggle), ctx.now().toISOString());
      });
      return taskView(ctx.state(), needTask(ctx.state(), t.id));
    },
  }),
  defineOp<{ taskId: string; at: string | null }>({
    name: "task_reminder",
    permission: "tasks.write",
    module: MODULE,
    scope: "write",
    method: "POST",
    path: "/tasks/{taskId}/reminder",
    get tag() { return tag(); },
    input: obj({ taskId, at: str(P("reminderAt"), { nullable: true }) }, ["taskId", "at"]),
    run: (ctx, a) => {
      const t = needTask(ctx.state(), a.taskId);
      change(ctx, tr("ops.task_reminder.t"), (d) => setReminder(d, t.id, a.at ?? undefined));
      return taskView(ctx.state(), needTask(ctx.state(), t.id));
    },
  }),
  defineOp<{ taskId: string; repeat: Repeat | null }>({
    name: "task_repeat",
    permission: "tasks.write",
    module: MODULE,
    scope: "write",
    method: "POST",
    path: "/tasks/{taskId}/repeat",
    get tag() { return tag(); },
    input: obj({ taskId, repeat: str(P("repeat"), { enum: ["daily", "weekdays", "weekly", "monthly", "yearly"], nullable: true }) }, ["taskId", "repeat"]),
    run: (ctx, a) => {
      const t = needTask(ctx.state(), a.taskId);
      change(ctx, tr("ops.task_repeat.t"), (d) => setRepeat(d, t.id, a.repeat ?? undefined));
      return taskView(ctx.state(), needTask(ctx.state(), t.id));
    },
  }),
];
