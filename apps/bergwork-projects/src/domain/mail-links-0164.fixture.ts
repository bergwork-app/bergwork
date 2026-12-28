// Stand 0.1.64 (origin/release/projects-0164, = main 1f8ca9b7a), wörtlich: Planer und Leser von mails.json, wie Geräte mit
// 0.1.64 im Büro sie ausführen. Nur für src/graph/info-share.contract.test.ts (FUND 92: private Sperren sind für sie keine
// Zuordnung). Nicht ändern.
/* eslint-disable */
// Mail-Zuordnung gilt fürs ganze Team (Rückmeldung 23.11.2026: das muss zuverlässig funktionieren; interne Notiz team-geltung-0120).
//
// Gleiche Bauart und Regeln wie die Terminzuordnung (domain/event-links.ts): `.bergwork/mails.json` im Projektordner,
// Schlüssel = Message-ID (`internetMessageId`, in allen Postfächern dieselbe Mail gleich – Graph-ID und Konversation
// sind je Postfach verschieden). Die eigene Kopie liegt zusätzlich wie bisher im Outlook-Projektordner.
//
// Regeln (wie bei Terminen):
// - Einträge in den Projektdaten gelten; gelöste bleiben als `removed` stehen, damit ein alter Projektordner in einem
//   Postfach die Zuordnung nicht zurückholt.
// - Der eigene Projektordner gilt zusätzlich, solange sein Projekt zu dieser Mail noch keinen Eintrag hat (Altbestand,
//   Schreiben scheiterte) – er wird nachgetragen, nie verworfen.
// - Mehrere Projekte: Widerspruch. Es gilt die früheste Zuordnung (auf allen Geräten gleich), die anderen stehen
//   sichtbar an der Mail. Eine ausdrückliche Wahl (Zuordnen, Verschieben in Outlook) löst ihn: das vorige Projekt
//   bekommt einen gelösten Eintrag.
// - Aus den Projektdaten übernommen (`linkedBy`): keine zweite Ablage der Anhänge, keine Automation.
// - „Nur für mich“ schreibt nichts.

import type { EventLinkCache, EventLinkEntry, ID, MailMessage, State } from "./types";
import { uid } from "./id";
import { t } from "../i18n";
import { projectTitle } from "./selectors";
import { ownBoxes, shareLinkedConversation } from "./mail-share";
import { ensureProjectFolder, folderId } from "./mail";
import { rawItems } from "./draft";
import { LINK_RETRY_MS, deniedAsNonMember, linkStorage, type EventLinkDoc } from "./event-links";

export const MAIL_LINK_FILE = "mails.json";

export interface MailLinkDoc {
  format: 1;
  mails: Record<string, EventLinkEntry>;
}

/** Als Termin-Dokument lesen (gemeinsame Zusammenführung `mergeLinkDoc`) */
export const asLinkDoc = (doc: MailLinkDoc | null): EventLinkDoc | null => (doc ? { format: 1, events: doc.mails && typeof doc.mails === "object" ? doc.mails : {} } : null);

type Claim = { projectId: ID; by: ID; byName?: string; at: string };

/** Eigene Nachrichten je Konversation, die zum Schlüssel taugen (Message-ID, kein Entwurf, keine Kopie, nicht gelöscht) */
function ownByConversation(s: State, only?: Set<ID>): Map<ID, MailMessage[]> {
  const boxes = new Set(ownBoxes(s));
  const out = new Map<ID, MailMessage[]>();
  for (const m of rawItems(s.mails)) {
    if (only && !only.has(m.conversationId)) continue;
    if (!m.internetMessageId || m.isDraft || m.shared || !boxes.has(m.mailboxId) || m.folderId.endsWith(":trash")) continue;
    const list = out.get(m.conversationId);
    if (list) list.push(m);
    else out.set(m.conversationId, [m]);
  }
  for (const list of out.values()) list.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  return out;
}

/** Schlüssel (Message-IDs) der eigenen Nachrichten einer Konversation, älteste zuerst */
export function mailKeysOf(s: State, conversationId: ID | ID[]): string[] {
  const ids = new Set(Array.isArray(conversationId) ? conversationId : [conversationId]);
  const groups = ownByConversation(s, ids);
  return [...new Set([...groups.values()].flat().map((m) => m.internetMessageId!))];
}

function indexLinks(links: Record<ID, EventLinkCache>): Map<string, { projectId: ID; entry: EventLinkEntry }[]> {
  const idx = new Map<string, { projectId: ID; entry: EventLinkEntry }[]>();
  for (const [projectId, cache] of Object.entries(links))
    for (const [key, entry] of Object.entries(cache.entries)) {
      const list = idx.get(key);
      if (list) list.push({ projectId, entry });
      else idx.set(key, [{ projectId, entry }]);
    }
  return idx;
}

/** Eigener Projektordner zählt als Zuordnung, wenn er nicht aus den Projektdaten übernommen wurde */
const ownBinding = (s: State, c: ID): ID | undefined => {
  const p = s.conversations[c];
  return p && s.mailLinkApplied?.[c] !== p ? p : undefined;
};

export interface MailLinkStep {
  conversationId: ID;
  projectId?: ID;
  by?: ID;
  conflict?: Claim[];
  current?: ID;
}

/** Was nach einem Abruf anzuwenden ist (`pending`: Konversationen mit eigener, noch nicht geschriebener Zuordnung) */
export function planMailLinks(s: State, pending: Set<ID> = new Set()): MailLinkStep[] {
  const links = s.mailLinks ?? {};
  if (!Object.keys(links).length) return [];
  const idx = indexLinks(links);
  const exists = new Set(s.projects.map((p) => p.id));
  const out: MailLinkStep[] = [];
  // nur Konversationen, die einen Schlüssel der Projektdaten tragen (eine Runde über die Mails, ohne Gruppieren)
  const hit = new Set<ID>();
  for (const m of rawItems(s.mails)) {
    if (hit.has(m.conversationId) || !m.internetMessageId || m.shared) continue;
    if (idx.has(m.internetMessageId) || m.references?.some((r) => idx.has(r))) hit.add(m.conversationId);
  }
  if (!hit.size) return [];
  for (const [c, msgs] of ownByConversation(s, hit)) {
    if (pending.has(c)) continue;
    // eigene Nachrichten, dann ihre Vorgänger (Antwort-Header): eine spätere Antwort, die nur hier ankam, gehört zur
    // Unterhaltung, die ein Kollege zugeordnet hat – wie Outlook Unterhaltungen über die Header bildet
    const keys = [...new Set([...msgs.map((m) => m.internetMessageId!), ...msgs.flatMap((m) => m.references ?? [])])];
    const primary = keys.find((k) => idx.get(k)?.length);
    if (!primary) continue;
    const claims: Claim[] = [];
    for (const { projectId, entry } of idx.get(primary)!) if (!entry.removed) claims.push({ projectId, by: entry.by, byName: entry.byName, at: entry.at });
    const own = ownBinding(s, c);
    if (own && !keys.some((k) => idx.get(k)?.some((x) => x.projectId === own))) claims.push({ projectId: own, by: s.me, at: "" });
    const seen = new Set<ID>();
    const list = claims.filter((x) => exists.has(x.projectId) && !seen.has(x.projectId) && seen.add(x.projectId)).sort((a, b) => a.at.localeCompare(b.at) || a.projectId.localeCompare(b.projectId));
    const winner = list[0];
    const conflict = list.slice(1);
    const current = s.conversations[c];
    const conflictSame = msgs.every((m) => JSON.stringify(m.projectConflict ?? null) === JSON.stringify(conflict.length ? conflict : null));
    if ((winner?.projectId ?? undefined) === current && conflictSame) continue;
    out.push({ conversationId: c, projectId: winner?.projectId, by: winner?.by, conflict, current });
  }
  return out;
}

/** Zuordnungen der Projektdaten auf die eigenen Kopien anwenden; Zahl der geänderten Konversationen */
export function applyMailLinks(s: State, pending: Set<ID> = new Set()): number {
  const plan = planMailLinks(s, pending);
  for (const step of plan) applyStep(s, step);
  return plan.length;
}

function applyStep(s: State, { conversationId, projectId, by, conflict, current }: MailLinkStep) {
  const boxes = new Set(ownBoxes(s));
  const mails = s.mails.filter((m) => m.conversationId === conversationId && !m.shared && !m.isDraft && boxes.has(m.mailboxId));
  for (const m of mails) {
    if (conflict?.length) m.projectConflict = conflict;
    else delete m.projectConflict;
  }
  if (projectId === current) return;
  const subject = mails[0]?.subject ?? t("mail.conversation2");
  const nameOf = (id: ID | undefined) => s.people.find((p) => p.id === id)?.name ?? id ?? "";
  const title = (id: ID | undefined) => {
    const p = id ? s.projects.find((x) => x.id === id) : undefined;
    return p ? projectTitle(p, s) : (id ?? "");
  };
  s.mailLinkApplied ??= {};
  if (!projectId) {
    // gelöst: wer hat im bisherigen Projekt gelöst?
    const keys = new Set(mails.map((m) => m.internetMessageId).filter(Boolean));
    const entry = Object.entries(s.mailLinks?.[current!]?.entries ?? {}).find(([k, e]) => keys.has(k) && e.removed)?.[1];
    delete s.conversations[conversationId];
    s.mailLinkApplied[conversationId] = "";
    for (const m of mails) {
      if (m.folderId.includes(":p:")) m.folderId = folderId(m.mailboxId, "inbox");
      delete m.linkedBy;
    }
    log(s, t("mail.teamUnassigned", { subject, name: nameOf(entry?.by), project: title(current) }));
    return;
  }
  s.conversations[conversationId] = projectId;
  s.mailLinkApplied[conversationId] = projectId;
  for (const m of mails) {
    if ((m.direction === "in" && m.folderId === folderId(m.mailboxId, "inbox")) || m.folderId.includes(":p:")) m.folderId = ensureProjectFolder(s, m.mailboxId, projectId);
    m.linkedBy = by ?? s.me;
  }
  // eigene Nachrichten der Unterhaltung mit dem Projektteam teilen (wie nach eigenem Zuordnen, „nur für mich“ bleibt)
  shareLinkedConversation(s, conversationId);
  const name = nameOf(by);
  log(s, current ? t("mail.teamReassigned", { subject, name, project: title(projectId), before: title(current) }) : t("mail.teamAssigned", { subject, name, project: title(projectId) }));
}

export interface MailLinkRepair {
  conversationId: ID;
  /** heal: eigener Projektordner ohne Eintrag nachtragen; moved: in Outlook verschoben (ausdrückliche Wahl); restore: Datei verschwunden */
  why: "heal" | "moved" | "restore";
  projectId: ID | null;
  from?: ID | null;
}

/**
 * Was nach einem Abruf in die Projektdaten zu schreiben ist (nur Projekte mit Ablage, deren Datei gesichert gelesen
 * ist): eigene Projektordner ohne Eintrag (Altbestand, früher gescheitert), in Outlook Verschobenes (`moved`: vorige
 * Zuordnung je Konversation) und verschwundene Dateien.
 */
export function planMailLinkRepairs(s: State, options: { pending: Set<ID>; moved?: Map<ID, ID | undefined>; now?: number }): MailLinkRepair[] {
  const now = options.now ?? Date.now();
  const links = s.mailLinks ?? {};
  const projects = new Map(s.projects.map((p) => [p.id, p]));
  const writable = (projectId: ID) => {
    const p = projects.get(projectId);
    return linkStorage(p) && !!links[projectId]?.known;
  };
  const isPrivate = (c: ID) => !!s.personalSetup?.[s.me]?.privateMail?.includes(c);
  const out: MailLinkRepair[] = [];
  const own = ownByConversation(s);
  for (const [c, msgs] of own) {
    if (options.pending.has(c) || isPrivate(c)) continue;
    const projectId = ownBinding(s, c);
    const keys = msgs.map((m) => m.internetMessageId!);
    const moved = options.moved?.has(c);
    if (moved) {
      const from = options.moved!.get(c);
      const to = s.conversations[c];
      // nur die Verschiebung eines anderen eigenen Geräts gelesen, dessen Wahl im Projekt schon steht: nichts stempeln
      if (to && !from && keys.some((k) => links[to]?.entries[k])) continue;
      if (to && s.mailLinkApplied?.[c] === to) continue;
      if ((to && writable(to)) || (from && writable(from))) out.push({ conversationId: c, why: "moved", projectId: to ?? null, from: from ?? null });
      continue;
    }
    if (!projectId || !writable(projectId)) continue;
    if (keys.some((k) => links[projectId]!.entries[k])) continue;
    // Schreiben scheiterte (z. B. keine Rechte): nicht im Minutentakt erneut, wie bei Terminen
    const err = msgs.find((m) => m.linkError?.projectId === projectId)?.linkError;
    if (err && !err.local && !deniedAsNonMember(err.text) && now - Date.parse(err.at) < LINK_RETRY_MS) continue;
    out.push({ conversationId: c, why: "heal", projectId });
  }
  for (const [projectId, cache] of Object.entries(links)) if (cache.lost && writable(projectId)) out.push({ conversationId: `restore:${projectId}`, why: "restore", projectId });
  return out;
}

function log(s: State, text: string) {
  s.sync.push({ id: uid("sync"), at: new Date().toISOString(), direction: "from-teams", text });
  if (s.sync.length > 200) s.sync.splice(0, s.sync.length - 200);
}

// event-links.ts mergeLinkDoc, Stand 0.1.64
/** Gelesene Datei mit dem bekannten Stand zusammenführen: je Schlüssel gewinnt der neuere Eintrag (`at`) */
export function mergeLinkDoc0164(cache: EventLinkCache | undefined, doc: EventLinkDoc | null, item: { id: string; eTag?: string } | null, now = Date.now()): EventLinkCache {
  // nicht (mehr) vorhanden: Bekanntes bleibt und wird wiederhergestellt, nie still vergessen
  if (!item) return { entries: { ...(cache?.entries ?? {}) }, known: true, ...(Object.keys(cache?.entries ?? {}).length ? { lost: true } : {}) };
  const entries: Record<string, EventLinkEntry> = {};
  const remote = doc?.events && typeof doc.events === "object" ? doc.events : {};
  for (const [k, v] of Object.entries(remote)) if (v && typeof v.at === "string" && typeof v.by === "string") entries[k] = v;
  for (const [k, local] of Object.entries(cache?.entries ?? {})) {
    const r = entries[k];
    // eigener, gerade geschriebener Eintrag, den ein vorher begonnener Abruf noch nicht sah
    if (r ? local.at > r.at : now - Date.parse(local.at) < 3600_000) entries[k] = local;
  }
  return { etag: item.eTag, itemId: item.id, entries, known: true };
}
