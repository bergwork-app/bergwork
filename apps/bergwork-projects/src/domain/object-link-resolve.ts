// Link → Objekt dieses Geräts (Format und Bauen: domain/object-link.ts). Eigene Datei, damit das Auflösen nicht im
// Startpfad liegt: gebraucht wird es erst beim Öffnen (features/locate/openLink.ts) und in Chat-Karten.

import type { CalendarEvent, ChatChannel, ChatMessage, FileNode, ID, Project, State } from "./types";
import { stableId } from "./id";
import { parseLegacyLink, parseObjectLink, type LinkKind, type ObjectLink } from "./object-link";

// ---------------------------------------------------------------- Link → Objekt

/** Wohin ein Link in der App führt. `id` = lokale ID des Objekts; fehlt sie, ist das Objekt (noch) nicht da. */
export interface LinkTarget {
  kind: LinkKind;
  /** lokale ID (Mail: Unterhaltung, Chat: Nachricht bzw. Kanal) */
  id: ID | null;
  projectId: ID | null;
  scope: "personal" | "company";
  /** Chat: lokale Kanal-ID */
  channelId?: ID;
  /** Projekt/Bereich: Reiter aus dem Link */
  tab?: string;
  /** Projekt im Link, aber hier nicht gefunden (noch nicht abgeglichen, kein Zugriff) */
  projectMissing?: boolean;
}

/** Projekt eines Links: Kennung aus projekt.json, sonst Ordner in Microsoft 365, sonst eindeutiger Ordnername */
export function projectOfLink(s: State, l: Pick<ObjectLink, "p" | "pd" | "pi" | "pn">): Project | undefined {
  // verschwunden und deshalb archiviert: nicht mehr; Ordner in Microsoft 365 gelöscht, Projekt aktiv (#357): weiter da
  const live = s.projects.filter((p) => !p.vanishedAt || !p.archived);
  return (
    (l.p ? live.find((p) => p.id === l.p) : undefined) ??
    (l.pi ? live.find((p) => p.graph?.extra?.folderId === l.pi && (!l.pd || !p.graph?.extra?.driveId || p.graph.extra.driveId === l.pd)) : undefined) ??
    (l.pn ? unique(live.filter((p) => p.name === l.pn)) : undefined)
  );
}

const unique = <T>(list: T[]): T | undefined => (list.length === 1 ? list[0] : undefined);

/** Datei über den Pfad in einer Ablage */
function walk(s: State, rootId: ID, path: string): FileNode | undefined {
  let parent: ID | null = null;
  let hit: FileNode | undefined;
  for (const name of path.split("/").filter(Boolean)) {
    const low = name.toLowerCase();
    hit = s.files.find((f) => f.rootId === rootId && f.parentId === parent && !f.trashedAt && f.name.toLowerCase() === low);
    if (!hit) return undefined;
    parent = hit.id;
  }
  return hit;
}

const channelOf = (s: State, thread: string | undefined): ChatChannel | undefined => {
  if (!thread) return undefined;
  const key = thread.toLowerCase();
  return s.channels.find((c) => c.graph?.id.toLowerCase() === key || `19:${c.id}@thread.${c.kind === "channel" ? "tacv2" : "v2"}`.toLowerCase() === key);
};

/** Link → Ziel in diesem Zustand */
export function resolveObjectLink(s: State, l: ObjectLink): LinkTarget {
  const project = l.p || l.pi || l.pn ? projectOfLink(s, l) : undefined;
  const projectMissing = !!(l.p || l.pi || l.pn) && !project;
  const base = { kind: l.kind, projectId: project?.id ?? null, scope: l.s ?? "personal", ...(projectMissing ? { projectMissing } : {}), ...(l.v ? { tab: l.v } : {}) } as const;
  const found = (id: ID | null | undefined, projectId?: ID | null, extra: Partial<LinkTarget> = {}): LinkTarget => ({ ...base, ...(projectId !== undefined ? { projectId } : {}), id: id ?? null, ...extra });
  switch (l.kind) {
    case "project":
      return found(project?.id ?? null);
    case "task": {
      const t = (l.g ? s.tasks.find((x) => !x.deleted && x.graph?.id === l.g) : undefined) ?? (l.x ? s.tasks.find((x) => !x.deleted && x.id === l.x) : undefined);
      return t ? found(t.id, t.projectId ?? null) : found(null);
    }
    case "mail": {
      const m =
        (l.im ? s.mails.find((x) => x.internetMessageId === l.im && !x.isDraft) : undefined) ??
        (l.g ? s.mails.find((x) => x.graph?.id === l.g) : undefined) ??
        (l.x ? s.mails.find((x) => x.conversationId === l.x || x.id === l.x) : undefined);
      return m ? found(m.conversationId, s.conversations[m.conversationId] ?? project?.id ?? null) : found(null);
    }
    case "event": {
      const e: CalendarEvent | undefined =
        (l.ic ? s.events.find((x) => x.linkKey === l.ic) : undefined) ?? (l.g ? s.events.find((x) => x.graph?.id === l.g) : undefined) ?? (l.x ? s.events.find((x) => x.id === l.x!.split("@")[0]) : undefined);
      return e ? found(l.at ? `${e.id}@${l.at}` : e.id, e.projectId ?? project?.id ?? null) : found(null);
    }
    case "file": {
      let f = l.g ? s.files.find((x) => !x.trashedAt && x.graph?.id === l.g && (!l.d || !x.graph?.extra?.driveId || x.graph?.extra?.driveId === l.d)) : undefined;
      if (!f && l.x) f = s.files.find((x) => x.id === l.x && !x.trashedAt);
      if (!f && l.r) {
        const roots = s.fileRoots.filter((r) => (project ? r.projectId === project.id : !r.projectId && (l.s === "company" ? r.kind === "company" : r.kind === "personal")));
        for (const r of roots) if ((f = walk(s, r.id, l.r))) break;
      }
      const root = f && s.fileRoots.find((r) => r.id === f!.rootId);
      return f ? found(f.id, root?.projectId ?? null, root && !root.projectId ? { scope: root.kind === "company" ? "company" : "personal" } : {}) : found(null);
    }
    case "note": {
      const page = (l.g ? s.pages.find((p) => p.graph?.id === l.g) : undefined) ?? (l.x ? s.pages.find((p) => p.id === l.x) : undefined);
      return page ? found(page.id) : found(null);
    }
    case "chat": {
      const local = l.x ? s.chat.find((m) => m.id === l.x) : undefined;
      const channel = channelOf(s, l.c) ?? (local ? s.channels.find((c) => c.id === local.channelId) : l.x ? s.channels.find((c) => c.id === l.x) : undefined);
      if (!channel) return found(null);
      const msg: ChatMessage | undefined = (l.g ? s.chat.find((m) => m.channelId === channel.id && (m.graph?.id === l.g || m.id === l.g)) : undefined) ?? local;
      const projectId = channel.kind === "channel" ? channel.projectId ?? null : null;
      return found(msg?.id ?? (l.g || local ? null : channel.id), projectId, { channelId: channel.id, scope: channel.kind === "channel" && !projectId ? "company" : "personal" });
    }
    case "contact": {
      const c = (l.g ? s.contacts.find((x) => x.graph?.id === l.g) : undefined) ?? (l.x ? s.contacts.find((x) => x.id === l.x) : undefined);
      return c ? found(c.id, project?.id ?? c.projectIds[0] ?? null) : found(null);
    }
  }
}

// ---------------------------------------------------------------- alte Links (vor 0.1.22)

const TAB_KIND: Record<string, LinkKind> = { tasks: "task", files: "file", mail: "mail", calendar: "event", contacts: "contact", notes: "note", chat: "chat" };
/** Präfix, mit dem `graph/util.ts` `localId` lokale IDs aus Graph-IDs bildet – so trifft ein alter Link auch ein Objekt, das hier eine andere lokale ID hat */
const PREFIX: Partial<Record<LinkKind, string>> = { task: "t", file: "f", note: "pg", event: "ev", chat: "msg", contact: "c" };

/** Alten Hash-Pfad auflösen: lokale ID, sonst über die Graph-ID (gleicher Hash wie auf dem Gerät des Absenders) */
export function resolveLegacyLink(s: State, hash: string): LinkTarget | null {
  const m = hash.match(/^\/(?:project\/([\w.:-]+)|(personal|company))\/([a-z]+)(?:\?(.*))?$/i);
  if (!m) return null;
  const [, projectId, scope, tab, q] = m;
  const item = q ? new URLSearchParams(q).get("item") : null;
  const project = projectId ? s.projects.find((p) => p.id === projectId) : undefined;
  const base: LinkTarget = { kind: (item && TAB_KIND[tab!]) || "project", id: null, projectId: project?.id ?? null, scope: scope === "company" ? "company" : "personal", ...(projectId && !project ? { projectMissing: true } : {}) };
  // Reiter-Link (`#/personal/mail`, `#/project/<id>/tasks`)
  if (!item) return { ...base, kind: "project", id: project?.id ?? null, tab: tab! };
  const hashed = (prefix: string | undefined, graphId: string | undefined, id = item) => !!prefix && !!graphId && stableId(prefix, graphId) === id;
  const pre = PREFIX[base.kind];
  switch (base.kind) {
    case "task": {
      const t = s.tasks.find((x) => !x.deleted && (x.id === item || hashed(pre, x.graph?.id)));
      return t ? { ...base, id: t.id, projectId: t.projectId ?? base.projectId } : base;
    }
    case "file": {
      const f = s.files.find((x) => !x.trashedAt && (x.id === item || hashed(pre, x.graph?.id)));
      const root = f && s.fileRoots.find((r) => r.id === f.rootId);
      return f ? { ...base, id: f.id, projectId: root?.projectId ?? base.projectId } : base;
    }
    case "mail": {
      const hit = s.mails.some((x) => x.conversationId === item) ? item : (s.mails.find((x) => x.id === item || hashed("m", x.graph?.id))?.conversationId ?? null);
      return { ...base, id: hit };
    }
    case "event": {
      const [masterId, day] = item.split("@");
      const e = s.events.find((x) => x.id === item || x.id === masterId || hashed(pre, x.graph?.id, masterId));
      return e ? { ...base, id: day ? `${e.id}@${day}` : e.id, projectId: e.projectId ?? base.projectId } : base;
    }
    case "note": {
      const page = s.pages.find((x) => x.id === item || hashed(pre, x.graph?.id));
      return page ? { ...base, id: page.id } : base;
    }
    case "chat": {
      const msg = s.chat.find((x) => x.id === item || hashed(pre, x.graph?.id));
      return msg ? { ...base, id: msg.id, channelId: msg.channelId } : base;
    }
    case "contact": {
      const c = s.contacts.find((x) => x.id === item || hashed(pre, x.graph?.id));
      return c ? { ...base, id: c.id } : base;
    }
    default:
      return base;
  }
}

/** Neuer oder alter Link → Ziel (null = kein berg:work-Link) */
export function resolveAnyLink(s: State, text: string): { target: LinkTarget; link: ObjectLink | null } | null {
  const link = parseObjectLink(text);
  if (link) return { target: resolveObjectLink(s, link), link };
  const legacy = parseLegacyLink(text);
  const target = legacy ? resolveLegacyLink(s, legacy) : null;
  return target ? { target, link: null } : null;
}
