// Benachrichtigen – der schlanke Teil ohne Verweis-Auflösung (domain/notices.ts): was die Datei tragen darf, an welchem
// Objekt und an wen benachrichtigt werden kann. Ohne Abhängigkeiten (außer IDs), damit Knöpfe und Abgleich ihn laden,
// ohne die Link-Bausteine in ihre Chunks zu ziehen (Startpfad, scripts/bundle-budget.mjs).

import type { ID, ISO, Notice, Person, State } from "./types";
import { uid } from "./id";
import { linkLabels } from "./chat-links";

/** So lange bleibt eine Benachrichtigung stehen (danach weder angezeigt noch in der Datei) */
export const NOTICE_DAYS = 30;

const iso = (ms: number): ISO => new Date(ms).toISOString();

// ---------------------------------------------------------------- Benachrichtigen (Absender)

/** Projekt und Titel des Objekts, an dem benachrichtigt wird; null = geht nicht (kein Projekt, unbekannt) */
export function noticeTarget(s: State, kind: Notice["kind"], id: ID): { projectId: ID; title: string } | null {
  switch (kind) {
    case "task": {
      const t = s.tasks.find((x) => x.id === id && !x.deleted);
      return t?.projectId ? { projectId: t.projectId, title: t.title } : null;
    }
    case "mail": {
      const m = s.mails.find((x) => x.id === id) ?? s.mails.find((x) => x.conversationId === id);
      const projectId = m ? (s.conversations[m.conversationId] ?? m.shared?.projectId) : undefined;
      return m && projectId ? { projectId, title: m.subject } : null;
    }
    case "event": {
      const e = s.events.find((x) => x.id === id) ?? s.events.find((x) => x.id === id.split("@")[0]);
      return e?.projectId ? { projectId: e.projectId, title: e.title } : null;
    }
    case "file": {
      const f = s.files.find((x) => x.id === id);
      const projectId = f ? s.fileRoots.find((r) => r.id === f.rootId)?.projectId : undefined;
      return f && projectId ? { projectId, title: f.name } : null;
    }
    case "note": {
      const page = s.pages.find((p) => p.id === id);
      const section = page && s.sections.find((x) => x.id === page.sectionId);
      const projectId = section && s.notebooks.find((b) => b.id === section.notebookId)?.projectId;
      return page && projectId ? { projectId, title: page.title } : null;
    }
    case "chat": {
      const m = s.chat.find((x) => x.id === id);
      const c = s.channels.find((x) => x.id === (m?.channelId ?? id));
      return c?.kind === "channel" && c.projectId ? { projectId: c.projectId, title: m ? linkLabels(m.text).slice(0, 80) : c.name } : null;
    }
    case "contact": {
      const c = s.contacts.find((x) => x.id === id);
      return c?.projectIds[0] ? { projectId: c.projectIds[0], title: c.name } : null;
    }
  }
}

/** Kollegen zur Auswahl: Projektteam zuerst, dann die übrigen; nie ich selbst */
export function notifyCandidates(s: State, projectId: ID): { team: Person[]; others: Person[] } {
  const p = s.projects.find((x) => x.id === projectId);
  const inTeam = new Set([p?.ownerId, ...(p?.memberIds ?? [])]);
  const all = s.people.filter((x) => x.id !== s.me).sort((a, b) => a.name.localeCompare(b.name));
  return { team: all.filter((x) => inTeam.has(x.id)), others: all.filter((x) => !inTeam.has(x.id)) };
}

const randomId = () => {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return c?.randomUUID ? `n-${c.randomUUID()}` : uid("n");
};

/** Kollegen an einem Objekt benachrichtigen (Zustand; den Rest macht der Abgleich). Liefert die neue Benachrichtigung. */
export function notifyColleague(d: State, kind: Notice["kind"], id: ID, to: ID, now = Date.now()): Notice | null {
  const target = noticeTarget(d, kind, id);
  if (!target || to === d.me || !d.people.some((p) => p.id === to)) return null;
  const n: Notice = { id: randomId(), from: d.me, to, projectId: target.projectId, kind, item: id, title: target.title, at: iso(now) };
  (d.notices ??= []).push(n);
  return n;
}

/**
 * Was die Datei vom Objekt trägt (Rückmeldung 27.11.: lesbar für alle mit Zugriff auf den Ordner, auch Gäste – so knapp
 * wie möglich): nur Kennungen aus Microsoft 365 – Planner-/Datei-/Termin-/Teams-ID, Laufwerk einer Datei, Message-ID,
 * iCalUId, Tag eines Serientermins. Kein Titel, kein Pfad, kein Ordnername, keine Adresse.
 */
// i18n-ignore (Schlüssel im Verweis, kein Text)
export const REF_KEYS = ["g", "d", "im", "ic", "at", "c"] as const;
export function minimalRef(l: Partial<Record<string, unknown>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of REF_KEYS) if (typeof l[k] === "string" && l[k]) out[k] = l[k] as string;
  return out;
}

/** Ziel in dieser App (wie domain/object-link-resolve.ts `LinkTarget`, ohne dessen Bausteine) */
export interface NoticeTarget {
  kind: Notice["kind"];
  /** lokale ID (Mail: Unterhaltung, Chat: Nachricht); null = hier nicht gefunden */
  id: ID | null;
  projectId: ID | null;
  scope: "personal" | "company";
  channelId?: ID;
}

/** Verweis eines Objekts aus dem Zustand des Absenders: nur Kennungen aus Microsoft 365 (`REF_KEYS`); null = noch keine */
export function refOf(s: State, kind: Notice["kind"], id: ID): Record<string, string> | null {
  const out: Record<string, string> = {};
  const put = (k: (typeof REF_KEYS)[number], v: string | undefined) => void (v && (out[k] = v));
  switch (kind) {
    case "task":
      put("g", s.tasks.find((x) => x.id === id && !x.deleted)?.graph?.id);
      break;
    case "mail": {
      const list = s.mails.filter((m) => (m.conversationId === id || m.id === id) && !m.isDraft).sort((a, b) => a.date.localeCompare(b.date));
      const m = list.find((x) => x.internetMessageId) ?? list[0];
      // i18n-ignore (Schlüssel im Verweis, kein Text)
      put("im", m?.internetMessageId);
      put("g", m?.graph?.id);
      break;
    }
    case "event": {
      const [base, day] = id.split("@");
      const e = s.events.find((x) => x.id === id) ?? s.events.find((x) => x.id === base);
      put("ic", e?.linkKey);
      put("g", e?.graph?.id);
      if (e && day && /^\d{4}-\d{2}-\d{2}$/.test(day)) put("at", day);
      break;
    }
    case "file": {
      const f = s.files.find((x) => x.id === id);
      put("g", f?.graph?.id);
      put("d", f?.graph?.extra?.driveId);
      break;
    }
    case "note":
      put("g", s.pages.find((p) => p.id === id)?.graph?.id);
      break;
    case "chat": {
      const m = s.chat.find((x) => x.id === id);
      put("c", s.channels.find((x) => x.id === (m?.channelId ?? id))?.graph?.id);
      put("g", m?.graph?.id);
      break;
    }
    case "contact":
      put("g", s.contacts.find((x) => x.id === id)?.graph?.id);
      break;
  }
  return out.g || out.im || out.ic || out.c ? out : null;
}

/** Verweis aus einer Datei → Objekt in diesem Zustand (eigene Kopie, eigene lokale ID) */
export function resolveRef(s: State, kind: Notice["kind"], ref: Readonly<Record<string, string>>, local?: ID): NoticeTarget {
  const none: NoticeTarget = { kind, id: null, projectId: null, scope: "personal" };
  switch (kind) {
    case "task": {
      const t = s.tasks.find((x) => !x.deleted && ((ref.g && x.graph?.id === ref.g) || (local && x.id === local)));
      return t ? { kind, id: t.id, projectId: t.projectId ?? null, scope: "personal" } : none;
    }
    case "mail": {
      const m = (ref.im ? s.mails.find((x) => x.internetMessageId === ref.im && !x.isDraft) : undefined) ?? (ref.g ? s.mails.find((x) => x.graph?.id === ref.g) : undefined) ?? (local ? s.mails.find((x) => x.conversationId === local || x.id === local) : undefined);
      return m ? { kind, id: m.conversationId, projectId: s.conversations[m.conversationId] ?? m.shared?.projectId ?? null, scope: "personal" } : none;
    }
    case "event": {
      const base = local?.split("@")[0];
      const e = (ref.ic ? s.events.find((x) => x.linkKey === ref.ic) : undefined) ?? (ref.g ? s.events.find((x) => x.graph?.id === ref.g) : undefined) ?? (base ? s.events.find((x) => x.id === base) : undefined);
      return e ? { kind, id: ref.at ? `${e.id}@${ref.at}` : e.id, projectId: e.projectId ?? null, scope: "personal" } : none;
    }
    case "file": {
      const f = s.files.find((x) => !x.trashedAt && ((ref.g && x.graph?.id === ref.g && (!ref.d || !x.graph?.extra?.driveId || x.graph.extra.driveId === ref.d)) || (local && x.id === local)));
      const root = f && s.fileRoots.find((r) => r.id === f.rootId);
      return f ? { kind, id: f.id, projectId: root?.projectId ?? null, scope: root && !root.projectId && root.kind === "company" ? "company" : "personal" } : none;
    }
    case "note": {
      const p = s.pages.find((x) => (ref.g && x.graph?.id === ref.g) || (local && x.id === local));
      const section = p && s.sections.find((x) => x.id === p.sectionId);
      return p ? { kind, id: p.id, projectId: (section && s.notebooks.find((b) => b.id === section.notebookId)?.projectId) ?? null, scope: "personal" } : none;
    }
    case "chat": {
      const localMsg = local ? s.chat.find((m) => m.id === local) : undefined;
      const c = (ref.c ? s.channels.find((x) => x.graph?.id.toLowerCase() === ref.c!.toLowerCase()) : undefined) ?? (localMsg ? s.channels.find((x) => x.id === localMsg.channelId) : undefined);
      if (!c) return none;
      const m = (ref.g ? s.chat.find((x) => x.channelId === c.id && x.graph?.id === ref.g) : undefined) ?? localMsg;
      const projectId = c.kind === "channel" ? (c.projectId ?? null) : null;
      return { kind, id: m?.id ?? c.id, channelId: c.id, projectId, scope: c.kind === "channel" && !projectId ? "company" : "personal" };
    }
    case "contact": {
      const c = s.contacts.find((x) => (ref.g && x.graph?.id === ref.g) || (local && x.id === local));
      return c ? { kind, id: c.id, projectId: c.projectIds[0] ?? null, scope: "personal" } : none;
    }
  }
}
