// Schnittstelle › Dateien (Ausbau 21.11.2026): alles, was der Dateien-Reiter ändert, als Operation – umbenennen,
// verschieben, Papierkorb, wiederherstellen, endgültig löschen, duplizieren, Favoriten, Versionen, Freigabelinks,
// Ordnerrollen, „Einzusortieren“, verknüpfte Ordner. Pfade relativ zur Ablage (projectId/area) oder IDs.

import type { FileNode, State } from "../../../domain/types";
import { childrenOf, duplicateNodes, emptyTrash, purgeNodes, renameMany, renameNode, restoreNodes, trashNodes, trashOf, type Resolution } from "../../../domain/files";
import { setFavorite } from "../../../domain/file-favorites";
import { createShareLink, removeShareLink, restoreVersion, versionsOf } from "../../../domain/files-share";
import { canMarkIntake, intakeLevel, setIntakeFolder } from "../../../domain/intake";
import { isUnc, shareLinked, uncStorage } from "../../../domain/ablagen";
import { downloadsCountMode, downloadsRoot, openDownloads } from "../../../domain/downloads";
import { setDownloadsDone, transferSorting } from "../../../domain/downloads-edit";
import { nurKopieren } from "../../../platform/ablage-wechsel";
import { linkFolder, moveLinked, renameLinked, unlinkFolder } from "../../../domain/folder-projects";
import { arr, bool, int, obj, str } from "../schema";
import { ApiError, P, apiNode, change, defineOp, fileRoot, folderAt, fuerKopie, locations, needProject, nodeAt, people, projectRef, resolveNode, statePath, type OpContext, type Where } from "../core";
import { t as tr } from "../../../i18n";

const tag = () => tr("common.files");
const area = str(P("area"), { enum: ["personal", "company"] });
const paths = arr(P("paths"), str(P("path")));
const ids = arr(P("ids"), str(P("fileId")));

type Many = Where & { paths?: string[]; ids?: string[] };

async function many(ctx: OpContext, a: Many, includeTrashed = false): Promise<FileNode[]> {
  const out: FileNode[] = [];
  for (const id of a.ids ?? []) {
    const n = apiNode(ctx.state(), id, includeTrashed);
    if (!n) throw new ApiError(404, tr("automations.api.fileNotFound", { path: id }));
    out.push(n);
  }
  for (const p of a.paths ?? []) out.push(await nodeAt(ctx, fileRoot(ctx.state(), a), p));
  if (!out.length) throw new ApiError(400, tr("ops.p.paths"));
  return out;
}

/** Orte für die Rechteprüfung (Pfade oder IDs) */
function whereOf(s: State, a: Many): string[] {
  const out = (a.paths ?? []).flatMap((p) => locations(s, a, p));
  for (const id of a.ids ?? []) {
    const n = s.files.find((f) => f.id === id);
    const root = n && s.fileRoots.find((r) => r.id === n.rootId);
    if (n && root) out.push(...locations(s, root.kind === "project" ? { projectId: root.projectId } : { area: root.kind === "company" ? "company" : "personal" }, statePath(s, n.id)));
  }
  return out;
}

/** Ziel: angegebene Ablage, sonst dieselbe wie die Quelle */
const targetOf = (a: Where & { toProjectId?: string; toArea?: "personal" | "company" }): Where => (a.toProjectId || a.toArea ? { projectId: a.toProjectId, area: a.toArea } : { projectId: a.projectId, area: a.area });

const RES: Record<string, Resolution> = { keepBoth: "keep-both", replace: "replace", skip: "skip" };
const view = (s: State, n: FileNode) => ({ id: n.id, name: n.name, kind: n.kind, path: statePath(s, n.id) });

export const FILE_OPS = [
  defineOp<Where & { id?: string; path?: string; name: string }>({
    name: "file_rename",
    permission: "files.write",
    scope: "write",
    method: "POST",
    path: "/files/rename",
    get tag() { return tag(); },
    input: obj({ id: str(P("fileId")), path: str(P("path")), projectId: projectRef, area, name: str(P("newName"), { minLength: 1 }) }, ["name"]),
    access: (s, a) => [{ permission: "files.write", where: whereOf(s, { ...a, paths: a.path ? [a.path] : [], ids: a.id ? [a.id] : [] }) }],
    describe: (_s, a) => tr("ops.file_rename.t") + `: ${a.path ?? a.id} → ${a.name}`,
    run: async (ctx, a) => {
      const n = await resolveNode(ctx, a);
      const error = change(ctx, tr("ops.file_rename.t"), (d) => renameNode(d, n.id, a.name));
      if (error) throw new ApiError(409, error);
      return view(ctx.state(), ctx.state().files.find((f) => f.id === n.id)!);
    },
  }),
  defineOp<Many & { to?: string; toProjectId?: string; toArea?: "personal" | "company"; copy?: boolean; ifExists?: "keepBoth" | "replace" | "skip" }>({
    name: "files_move",
    permission: "files.write",
    scope: "write",
    method: "POST",
    path: "/files/move",
    get tag() { return tag(); },
    input: obj({ projectId: projectRef, area, paths, ids, toProjectId: projectRef, toArea: area, to: str(P("toFolder")), copy: bool(P("copy")), ifExists: str(P("ifExists"), { enum: ["keepBoth", "replace", "skip"] }) }),
    access: (s, a) => [
      { permission: a.copy ? "files.read" : "files.write", where: whereOf(s, a) },
      { permission: "files.write", where: locations(s, targetOf(a), a.to ?? "") },
    ],
    run: async (ctx, a) => {
      const nodes = await many(ctx, a);
      const rootId = fileRoot(ctx.state(), targetOf(a));
      const parentId = await folderAt(ctx, rootId, a.to ?? "", true);
      if (!a.copy && nurKopieren(ctx.state(), nodes.map((n) => n.id), { rootId })) throw new ApiError(409, tr("sync.onlyCopyBetweenStorages"));
      let out: string[] = [];
      if (a.copy) await fuerKopie(ctx, nodes.map((n) => n.id), { rootId, parentId });
      change(ctx, tr(a.copy ? "ops.files_move.copied" : "ops.files_move.t"), (d) => void (out = transferSorting(d, nodes.map((n) => n.id), { rootId, parentId }, a.copy ? "copy" : "move", RES[a.ifExists ?? "keepBoth"])));
      return { items: out.map((id) => view(ctx.state(), ctx.state().files.find((f) => f.id === id)!)) };
    },
  }),
  defineOp<Many & { name: string }>({
    name: "files_rename_many",
    permission: "files.write",
    scope: "write",
    method: "POST",
    path: "/files/rename-many",
    get tag() { return tag(); },
    input: obj({ projectId: projectRef, area, paths, ids, name: str(P("newName"), { minLength: 1 }) }, ["name"]),
    access: (s, a) => [{ permission: "files.write", where: whereOf(s, a) }],
    describe: (_s, a) => tr("ops.files_rename_many.t") + `: ${(a.paths ?? a.ids ?? []).length} → ${a.name}`,
    run: async (ctx, a) => {
      const nodes = await many(ctx, a);
      let result: ReturnType<typeof renameMany> = { error: "" };
      change(ctx, tr("ops.files_rename_many.t"), (d) => void (result = renameMany(d, nodes.map((n) => n.id), a.name)));
      if ("error" in result) throw new ApiError(409, result.error);
      return { items: nodes.map((n) => view(ctx.state(), ctx.state().files.find((f) => f.id === n.id)!)) };
    },
  }),
  defineOp<Many & { copies?: number }>({
    name: "files_duplicate",
    permission: "files.write",
    scope: "write",
    method: "POST",
    path: "/files/duplicate",
    get tag() { return tag(); },
    input: obj({ projectId: projectRef, area, paths, ids }),
    access: (s, a) => [{ permission: "files.write", where: whereOf(s, a) }],
    run: async (ctx, a) => {
      const nodes = await many(ctx, a);
      let out: string[] = [];
      change(ctx, tr("ops.files_duplicate.t"), (d) => void (out = duplicateNodes(d, nodes.map((n) => n.id))));
      return { items: out.map((id) => view(ctx.state(), ctx.state().files.find((f) => f.id === id)!)) };
    },
  }),
  defineOp<Many>({
    name: "files_trash",
    permission: "files.write",
    scope: "write",
    destructive: true,
    method: "POST",
    path: "/files/trash",
    get tag() { return tag(); },
    input: obj({ projectId: projectRef, area, paths, ids }),
    access: (s, a) => [{ permission: "files.write", where: whereOf(s, a) }],
    describe: (_s, a) => `${tr("ops.files_trash.t")}: ${[...(a.paths ?? []), ...(a.ids ?? [])].join(", ")}`,
    run: async (ctx, a) => {
      const nodes = await many(ctx, a);
      change(ctx, tr("ops.files_trash.t"), (d) => trashNodes(d, nodes.map((n) => n.id)));
      return { trashed: nodes.map((n) => n.id) };
    },
  }),
  defineOp<Where>({
    name: "trash_list",
    permission: "files.read",
    scope: "read",
    method: "GET",
    path: "/files/trash",
    get tag() { return tag(); },
    input: obj({ projectId: projectRef, area }),
    access: (s, a) => [{ permission: "files.read", where: locations(s, a, "") }],
    run: (ctx, a) => {
      const s = ctx.state();
      return { items: trashOf(s, [fileRoot(s, a)]).map((n) => ({ ...view(s, n), trashedAt: n.trashedAt })) };
    },
  }),
  defineOp<{ ids: string[] }>({
    name: "files_restore",
    permission: "files.write",
    scope: "write",
    method: "POST",
    path: "/files/restore",
    get tag() { return tag(); },
    input: obj({ ids }, ["ids"]),
    access: (s, a) => [{ permission: "files.write", where: whereOf(s, a) }],
    run: async (ctx, a) => {
      const nodes = await many(ctx, a, true);
      change(ctx, tr("ops.files_restore.t"), (d) => restoreNodes(d, nodes.map((n) => n.id)));
      return { restored: nodes.map((n) => view(ctx.state(), ctx.state().files.find((f) => f.id === n.id)!)) };
    },
  }),
  defineOp<{ ids: string[] }>({
    name: "files_purge",
    permission: "files.write",
    scope: "write",
    destructive: true,
    irreversible: true,
    method: "POST",
    path: "/files/purge",
    get tag() { return tag(); },
    input: obj({ ids }, ["ids"]),
    access: (s, a) => [{ permission: "files.write", where: whereOf(s, a) }],
    describe: (s, a) => `${tr("ops.files_purge.t")}: ${a.ids.map((id) => s.files.find((f) => f.id === id)?.name ?? id).join(", ")}`,
    run: async (ctx, a) => {
      const nodes = await many(ctx, a, true);
      change(ctx, tr("ops.files_purge.t"), (d) => void purgeNodes(d, nodes.map((n) => n.id)));
      return { purged: nodes.map((n) => n.id) };
    },
  }),
  defineOp<Where>({
    name: "trash_empty",
    permission: "files.write",
    scope: "write",
    destructive: true,
    irreversible: true,
    method: "POST",
    path: "/files/trash/empty",
    get tag() { return tag(); },
    input: obj({ projectId: projectRef, area }),
    access: (s, a) => [{ permission: "files.write", where: locations(s, a, "") }],
    run: (ctx, a) => {
      let count = 0;
      change(ctx, tr("ops.trash_empty.t"), (d) => void (count = emptyTrash(d, [fileRoot(d, a)]).length));
      return { purgedBlobs: count };
    },
  }),
  defineOp<Many & { favorite: boolean }>({
    name: "files_favorite",
    permission: "files.write",
    scope: "write",
    method: "POST",
    path: "/files/favorite",
    get tag() { return tag(); },
    input: obj({ projectId: projectRef, area, paths, ids, favorite: bool(P("favorite")) }, ["favorite"]),
    access: (s, a) => [{ permission: "files.write", where: whereOf(s, a) }],
    run: async (ctx, a) => {
      const nodes = await many(ctx, a);
      change(ctx, tr("ops.files_favorite.t"), (d) => setFavorite(d, nodes.map((n) => n.id), a.favorite));
      return { ids: nodes.map((n) => n.id), favorite: a.favorite };
    },
  }),
  defineOp<Where & { id?: string; path?: string }>({
    name: "file_versions",
    permission: "files.read",
    scope: "read",
    method: "GET",
    path: "/files/versions",
    get tag() { return tag(); },
    input: obj({ id: str(P("fileId")), path: str(P("path")), projectId: projectRef, area }),
    access: (s, a) => [{ permission: "files.read", where: whereOf(s, { ...a, paths: a.path ? [a.path] : [], ids: a.id ? [a.id] : [] }) }],
    run: async (ctx, a) => ({ versions: versionsOf(await resolveNode(ctx, a)) }),
  }),
  defineOp<Where & { id?: string; path?: string; versionId: string }>({
    name: "file_version_restore",
    permission: "files.write",
    scope: "write",
    method: "POST",
    path: "/files/versions/restore",
    get tag() { return tag(); },
    input: obj({ id: str(P("fileId")), path: str(P("path")), projectId: projectRef, area, versionId: str(P("versionId"), { minLength: 1 }) }, ["versionId"]),
    access: (s, a) => [{ permission: "files.write", where: whereOf(s, { ...a, paths: a.path ? [a.path] : [], ids: a.id ? [a.id] : [] }) }],
    run: async (ctx, a) => {
      const n = await resolveNode(ctx, a);
      let ok = false;
      change(ctx, tr("ops.file_version_restore.t"), (d) => void (ok = restoreVersion(d, n.id, a.versionId, ctx.now())));
      if (!ok) throw new ApiError(404, `${tr("ops.p.versionId")}: ${a.versionId}`);
      return { versions: versionsOf(ctx.state().files.find((f) => f.id === n.id)!) };
    },
  }),
  defineOp<Where & { id?: string; path?: string; scope?: "org" | "people"; edit?: boolean; people?: string[] }>({
    name: "share_link_create",
    permission: "files.share",
    scope: "write",
    method: "POST",
    path: "/files/share",
    get tag() { return tag(); },
    input: obj({ id: str(P("fileId")), path: str(P("path")), projectId: projectRef, area, scope: str(P("shareScope"), { enum: ["org", "people"] }), edit: bool(P("edit")), people: arr(P("people"), str(P("person"))) }),
    access: (s, a) => [{ permission: "files.share", where: whereOf(s, { ...a, paths: a.path ? [a.path] : [], ids: a.id ? [a.id] : [] }) }],
    run: async (ctx, a) => {
      const n = await resolveNode(ctx, a);
      const peopleIds = a.people ? people(ctx.state(), a.people) : undefined;
      let link: ReturnType<typeof createShareLink> = null;
      change(ctx, tr("ops.share_link_create.t"), (d) => void (link = createShareLink(d, n.id, { scope: a.scope ?? "org", edit: !!a.edit, peopleIds }, ctx.now())));
      if (!link) throw new ApiError(409, tr("ops.share_link_create.t"));
      return link;
    },
  }),
  defineOp<Where & { id?: string; path?: string; linkId: string }>({
    name: "share_link_remove",
    permission: "files.share",
    scope: "write",
    method: "POST",
    path: "/files/share/remove",
    get tag() { return tag(); },
    input: obj({ id: str(P("fileId")), path: str(P("path")), projectId: projectRef, area, linkId: str(P("linkId"), { minLength: 1 }) }, ["linkId"]),
    access: (s, a) => [{ permission: "files.share", where: whereOf(s, { ...a, paths: a.path ? [a.path] : [], ids: a.id ? [a.id] : [] }) }],
    run: async (ctx, a) => {
      const n = await resolveNode(ctx, a);
      change(ctx, tr("ops.share_link_remove.t"), (d) => removeShareLink(d, n.id, a.linkId));
      return { ok: true };
    },
  }),
  defineOp<Where & { id?: string; path?: string; on: boolean }>({
    name: "intake_folder_set",
    permission: "files.write",
    scope: "write",
    method: "POST",
    path: "/files/intake",
    get tag() { return tag(); },
    input: obj({ id: str(P("fileId")), path: str(P("path")), area, on: bool(P("intakeOn")) }, ["on"]),
    run: async (ctx, a) => {
      const n = await resolveNode(ctx, a);
      if (n.kind !== "folder") throw new ApiError(400, tr("ops.p.folderOnly"));
      // wie die Oberfläche (canMarkIntake): eigene Ordner immer, Firmenordner nur mit dem Recht „Vorlagen bearbeiten“
      if (!canMarkIntake(ctx.state(), n)) throw new ApiError(403, tr(intakeLevel(ctx.state(), n) === "company" ? "ops.p.companyRight" : "ops.p.intakeHere"));
      change(ctx, tr("ops.intake_folder_set.t"), (d) => setIntakeFolder(d, n.id, a.on));
      return { id: n.id, on: a.on };
    },
  }),
  defineOp<Record<string, never>>({
    name: "downloads_open",
    permission: "files.read",
    scope: "read",
    method: "GET",
    path: "/files/downloads",
    get tag() { return tag(); },
    input: obj({}),
    run: (ctx) => {
      const s = ctx.state();
      return { mode: downloadsCountMode(s), folder: downloadsRoot(s) ? true : false, open: openDownloads(s).map((n) => view(s, n)) };
    },
  }),
  defineOp<{ ids?: string[]; names?: string[]; done?: boolean }>({
    name: "downloads_done",
    permission: "settings.personal",
    scope: "write",
    method: "POST",
    path: "/files/downloads/done",
    get tag() { return tag(); },
    input: obj({ ids, names: arr(P("names"), str(P("name"), { minLength: 1 })), done: bool(P("downloadsDone")) }),
    run: (ctx, a) => {
      const s = ctx.state();
      const root = downloadsRoot(s);
      if (!root) throw new ApiError(404, tr("ops.p.noDownloads"));
      const nodes: { name: string }[] = [];
      for (const id of a.ids ?? []) {
        const n = s.files.find((f) => f.id === id && f.rootId === root.id && f.parentId === null && !f.trashedAt);
        if (!n) throw new ApiError(404, tr("automations.api.fileNotFound", { path: id }));
        nodes.push(n);
      }
      // Namen wie IDs nur, wenn die Datei oben im Downloads-Ordner liegt (sonst entstünden Merker ohne Datei)
      for (const name of a.names ?? []) {
        const n = s.files.find((f) => f.rootId === root.id && f.parentId === null && !f.trashedAt && f.name.toLowerCase() === name.toLowerCase());
        if (!n) throw new ApiError(404, tr("automations.api.fileNotFound", { path: name }));
        nodes.push(n);
      }
      if (!nodes.length) throw new ApiError(400, tr("ops.p.paths"));
      change(ctx, tr("ops.downloads_done.t"), (d) => setDownloadsDone(d, nodes, a.done !== false, ctx.now()));
      const after = ctx.state();
      return { open: openDownloads(after).map((n) => view(after, n)) };
    },
  }),
  defineOp<{ projectId: string; label: string; location: string }>({
    name: "linked_folder_add",
    permission: "projects.write",
    scope: "write",
    method: "POST",
    path: "/projects/{projectId}/linked-folders",
    get tag() { return tag(); },
    input: obj({ projectId: projectRef, label: str(P("label"), { minLength: 1 }), location: str(P("location"), { minLength: 1 }) }, ["projectId", "label", "location"]),
    run: (ctx, a) => {
      const p = needProject(ctx.state(), a.projectId);
      let id = "";
      change(ctx, tr("ops.linked_folder_add.t"), (d) => {
        // UNC-Pfad: gilt fürs Team (domain/ablagen.ts)
        id = linkFolder(d, p.id, { label: a.label, location: a.location, ...(isUnc(a.location) ? { storage: uncStorage(a.location!) } : {}) });
        shareLinked(d, id);
      });
      return { rootId: id };
    },
  }),
  defineOp<{ projectId: string; rootId: string; label?: string; move?: number; remove?: boolean }>({
    name: "linked_folder_update",
    permission: "projects.write",
    scope: "write",
    method: "PATCH",
    path: "/projects/{projectId}/linked-folders/{rootId}",
    get tag() { return tag(); },
    input: obj({ projectId: projectRef, rootId: str(P("rootId"), { minLength: 1 }), label: str(P("label")), move: int(P("moveDir"), { minimum: -1, maximum: 1 }), remove: bool(P("unlink")) }, ["projectId", "rootId"]),
    run: (ctx, a) => {
      const p = needProject(ctx.state(), a.projectId);
      const root = ctx.state().fileRoots.find((r) => r.id === a.rootId && r.projectId === p.id && r.linked);
      if (!root) throw new ApiError(404, a.rootId);
      change(ctx, tr("ops.linked_folder_update.t"), (d) => {
        if (a.label) renameLinked(d, root.id, a.label);
        if (a.move) moveLinked(d, root.id, a.move < 0 ? -1 : 1);
        if (a.remove) unlinkFolder(d, root.id);
      });
      return { ok: true };
    },
  }),
];

/** Kinder eines Ordners (für Tests/Hilfen) */
export const childNames = (s: State, rootId: string, parentId: string | null) => childrenOf(s, rootId, parentId).map((n) => n.name);
