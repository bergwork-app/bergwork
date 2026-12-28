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

import { vielleichtPrivat } from "./kennung-umzug";
import type { EventLinkCache, EventLinkEntry, ID, MailMessage, State } from "./types";
import { uid } from "./id";
import { t } from "../i18n";
import { projectTitle } from "./selectors";
import { ownBoxes, seesShares, setOwnAssigned, shareLinkedConversation } from "./mail-share";
import { ensureProjectFolder, folderId } from "./mail";
import { rawItems } from "./draft";
import { LINK_RETRY_MS, deniedAsNonMember, linkStorage, type EventLinkDoc } from "./event-links";
import { isClaim, knownLocks, lapsed, lockOrigin, type Lock } from "./link-claim";

export const MAIL_LINK_FILE = "mails.json";

export interface MailLinkDoc {
  format: 1;
  mails: Record<string, EventLinkEntry>;
  /** ab 0.1.65: „nur für mich“-Sperren je Message-ID (EventLinkCache.private); 0.1.64 liest nur `mails` */
  private?: Record<string, { by: ID; at: string; origin?: ID }>;
  /** ab 0.1.67: zurückgenommene Sperren (#295); 0.1.65/0.1.66 lesen nur `private` und behalten diesen Schlüssel */
  unlocked?: Record<string, { by: ID; at: string; origin?: ID }>;
}

/** Als Termin-Dokument lesen (gemeinsame Zusammenführung `mergeLinkDoc`) */
export const asLinkDoc = (doc: MailLinkDoc | null): EventLinkDoc | null =>
  doc
    ? {
        format: 1,
        events: doc.mails && typeof doc.mails === "object" ? doc.mails : {},
        ...(doc.private && typeof doc.private === "object" ? { private: doc.private } : {}),
        ...(doc.unlocked && typeof doc.unlocked === "object" ? { unlocked: doc.unlocked } : {}),
      }
    : null;

type Claim = { projectId: ID; by: ID; byName?: string; at: string };

/** Eigene Nachrichten je Konversation, die zum Schlüssel taugen (Message-ID, kein Entwurf, keine Kopie, nicht gelöscht) */
function ownByConversation(s: State, only?: Set<ID>): Map<ID, MailMessage[]> {
  const boxes = new Set(ownBoxes(s));
  const out = new Map<ID, MailMessage[]>();
  for (const m of rawItems(s.mails)) {
    if (only && !only.has(m.conversationId)) continue;
    if (!m.internetMessageId || m.isDraft || m.shared || m.aufAbruf || !boxes.has(m.mailboxId) || m.folderId.endsWith(":trash")) continue;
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
  const locks = knownLocks(links);
  for (const [projectId, cache] of Object.entries(links))
    for (const [key, entry] of Object.entries(cache.entries)) {
      // „nur für mich“ gesperrt, in welchem Projekt auch immer: weder Zuordnung noch Grabstein (FUND 92/94) – außer der
      // ausdrücklichen Zuordnung eines persönlichen Exemplars (FUND 95, gilt nur für persönliche Exemplare)
      if (locks.has(key) && !entry.personal) continue;
      const list = idx.get(key);
      if (list) list.push({ projectId, entry });
      else idx.set(key, [{ projectId, entry }]);
    }
  return idx;
}

let teamIndex: { links: State["mailLinks"]; idx: ReturnType<typeof indexLinks> } | undefined;
/**
 * Projekt einer einzelnen Nachricht laut Projektdaten (`keys`: ihre Message-ID, dann die Vorgänger aus den
 * Antwort-Kopfzeilen) – dieselbe Entscheidung wie `planMailLinks`, ohne etwas zu ändern (ältere Mails auf Abruf, #409)
 */
export function teamProjectOf(s: Pick<State, "mailLinks" | "projects">, keys: (string | undefined)[], personalCopy = false): { projectId: ID; by: ID } | undefined {
  if (!s.mailLinks) return undefined;
  if (teamIndex?.links !== s.mailLinks) teamIndex = { links: s.mailLinks, idx: indexLinks(s.mailLinks) };
  const primary = keys.find((k) => k && teamIndex!.idx.get(k)?.length);
  if (!primary) return undefined;
  const locks = knownLocks(s.mailLinks);
  const claims = teamIndex.idx.get(primary)!.filter((x) => isClaim(locks, primary, x.entry, personalCopy) && s.projects.some((p) => p.id === x.projectId));
  const first = claims.sort((a, b) => a.entry.at.localeCompare(b.entry.at) || a.projectId.localeCompare(b.projectId))[0];
  return first && { projectId: first.projectId, by: first.entry.by };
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
    if (hit.has(m.conversationId) || !m.internetMessageId || m.shared || m.aufAbruf) continue;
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
    const locks = knownLocks(links);
    const personalCopy = s.mailboxes.find((b) => b.id === msgs[0]!.mailboxId)?.kind === "personal";
    const counts = (k: string, x: { entry: EventLinkEntry }) => x.entry.removed || isClaim(locks, k, x.entry, personalCopy);
    for (const x of idx.get(primary)!) if (isClaim(locks, primary, x.entry, personalCopy)) claims.push({ projectId: x.projectId, by: x.entry.by, byName: x.entry.byName, at: x.entry.at });
    const own = ownBinding(s, c);
    if (own && !keys.some((k) => idx.get(k)?.some((x) => x.projectId === own && counts(k, x)))) claims.push({ projectId: own, by: s.me, at: "" });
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

/**
 * Protokoll (#371, Rückmeldung 21.12.2026: Antworten werden nicht mehr richtig den Projekten zugeordnet – das Protokoll zeigte
 * nicht, ob Antworten ohne Projekt blieben und warum): eigene Mails ohne Projekt, deren Antwort-Kopfzeilen eine Mail in
 * einem Projekt-Gespräch nennen (`verwaist`), und wie viele eigene Mails überhaupt Antwort-Kopfzeilen tragen (`mitKopf`;
 * 0 bei vielen Mails = Kopfzeilen werden nicht gelesen, Delta ohne $expand). Nur Anzahlen.
 */
export function replyGaps(s: State): { verwaist: number; mitKopf: number; mails: number } {
  const boxes = new Set(ownBoxes(s));
  const inProject = new Set<string>();
  for (const m of rawItems(s.mails)) if (m.internetMessageId && s.conversations[m.conversationId]) inProject.add(m.internetMessageId);
  let verwaist = 0;
  let mitKopf = 0;
  let mails = 0;
  for (const m of rawItems(s.mails)) {
    if (m.isDraft || m.shared || !m.graph || !boxes.has(m.mailboxId)) continue;
    mails += 1;
    if (!m.references?.length) continue;
    mitKopf += 1;
    if (!s.conversations[m.conversationId] && m.references.some((r) => inProject.has(r))) verwaist += 1;
  }
  return { verwaist, mitKopf, mails };
}

/** Zuordnungen der Projektdaten auf die eigenen Kopien anwenden; Zahl der geänderten Konversationen */
export function applyMailLinks(s: State, pending: Set<ID> = new Set()): number {
  const plan = planMailLinks(s, pending);
  if (plan.length) {
    const unklar = vielleichtPrivat(s);
    for (const step of plan) applyStep(s, step, unklar);
  }
  return plan.length;
}

function applyStep(s: State, { conversationId, projectId, by, conflict, current }: MailLinkStep, unklar: (c: ID) => boolean) {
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
    setOwnAssigned(s, conversationId, false);
    log(s, t("mail.teamUnassigned", { subject, name: nameOf(entry?.by), project: title(current) }));
    return;
  }
  s.conversations[conversationId] = projectId;
  s.mailLinkApplied[conversationId] = projectId;
  for (const m of mails) {
    if (!m.aufAbruf && ((m.direction === "in" && m.folderId === folderId(m.mailboxId, "inbox")) || m.folderId.includes(":p:"))) m.folderId = ensureProjectFolder(s, m.mailboxId, projectId);
    m.linkedBy = by ?? s.me;
  }
  // eigene Nachrichten der Unterhaltung mit dem Projektteam teilen (wie nach eigenem Zuordnen, „nur für mich“ bleibt);
  // Firmenpostfach-Mails zieht der angekündigte Nachzug nach (mail-share.ts shareCatchUpPlan, FUND 91)
  shareLinkedConversation(s, conversationId, new Date(), false, undefined, unklar);
  const name = nameOf(by);
  log(s, current ? t("mail.teamReassigned", { subject, name, project: title(projectId), before: title(current) }) : t("mail.teamAssigned", { subject, name, project: title(projectId) }));
}

export interface PrivateMark {
  conversationId: ID;
  projectId: ID;
  /** true: „nur für mich“ eintragen, false: eigene Wahl zurücknehmen */
  private: boolean;
  /** schon bekannte Sperren (anderes Projekt), mit ihrem `by` und ihrer Herkunft übernehmen */
  copy?: Record<string, Lock>;
  /** übernommene Sperren dieser Herkunft verfallen (#295): `keys` ohne Unterhaltung */
  lapse?: ID;
  keys?: string[];
}

/**
 * „Nur für mich“ gilt bei Firmenpostfach-Unterhaltungen fürs ganze Team und je Nachricht (FUND 91–94):
 * - eigene Wahl, die in mails.json fehlt (auch eine frühere, erster Start mit 0.1.65) – im Projekt der Unterhaltung und
 *   in jedem weiteren gelesenen Projekt, in dem sie als Eintrag auftaucht und in dem ich Mitglied bin;
 * - eine bekannte Sperre (aus welchem Projekt auch immer) im Projekt, dem die Unterhaltung hier zugeordnet ist, damit
 *   Kollegen sie dort sehen;
 * - eigene zurückgenommene Wahl, die noch steht.
 * `only`: nur diese Unterhaltungen.
 */
export function privateMarks(s: State, only?: Set<ID>): PrivateMark[] {
  const links = s.mailLinks ?? {};
  const known = knownLocks(links);
  const mine = new Set(s.personalSetup?.[s.me]?.privateMail ?? []);
  const company = new Set(s.mailboxes.filter((b) => b.kind === "shared").map((b) => b.id));
  const keys = new Map<ID, { list: string[]; company: boolean }>();
  for (const m of rawItems(s.mails)) {
    if ((only && !only.has(m.conversationId)) || m.shared || m.isDraft || m.aufAbruf || !m.internetMessageId) continue;
    const conv = keys.get(m.conversationId) ?? keys.set(m.conversationId, { list: [], company: false }).get(m.conversationId)!;
    conv.list.push(m.internetMessageId);
    if (company.has(m.mailboxId)) conv.company = true;
  }
  const out: PrivateMark[] = [];
  for (const [c, { list, company: fromCompany }] of keys) {
    const want = fromCompany && mine.has(c);
    for (const [projectId, cache] of Object.entries(links)) {
      if (!cache.known) continue;
      const locked = cache.private ?? {};
      if (want) {
        const here = s.conversations[c] === projectId || (seesShares(s, projectId) && list.some((k) => cache.entries[k] && !cache.entries[k]!.removed));
        if (here && list.some((k) => !locked[k])) out.push({ conversationId: c, projectId, private: true });
        continue;
      }
      if (fromCompany && list.some((k) => locked[k]?.by === s.me)) {
        out.push({ conversationId: c, projectId, private: false });
        continue;
      }
      // anderswo gesperrt, hier zugeordnet: Sperre mitnehmen
      if (s.conversations[c] === projectId) {
        const copy = Object.fromEntries(list.filter((k) => known.has(k) && !locked[k]).map((k) => [k, known.get(k)!]));
        if (Object.keys(copy).length) out.push({ conversationId: c, projectId, private: true, copy });
      }
    }
  }
  // übernommene Sperren, deren Herkunft hier gelesen ist und dort keine Sperre mehr hat: aus der Datei nehmen (#295) –
  // auch wenn die Person, die sie gewählt hat, im Zielprojekt kein Mitglied ist
  for (const [projectId, cache] of Object.entries(links)) {
    if (!cache.known || !cache.private) continue;
    const byOrigin = new Map<ID, string[]>();
    for (const [k, lock] of Object.entries(cache.private ?? {}))
      if (lapsed(links, k, lock, projectId)) {
        const origin = lockOrigin(lock, projectId);
        byOrigin.set(origin, [...(byOrigin.get(origin) ?? []), k]);
      }
    for (const [origin, lapsedKeys] of byOrigin) out.push({ conversationId: `lapse:${origin}`, projectId, private: false, lapse: origin, keys: lapsedKeys.sort() });
  }
  return out;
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
  const unklar = vielleichtPrivat(s, now);
  const isPrivate = (c: ID) => !!s.personalSetup?.[s.me]?.privateMail?.includes(c) || unklar(c);
  const locks = knownLocks(links);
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
      if (to && !from && keys.some((k) => links[to]?.entries[k] || locks.has(k))) continue;
      if (to && s.mailLinkApplied?.[c] === to) continue;
      if ((to && writable(to)) || (from && writable(from))) out.push({ conversationId: c, why: "moved", projectId: to ?? null, from: from ?? null });
      continue;
    }
    if (!projectId || !writable(projectId)) continue;
    // eingetragen oder „nur für mich“ gesperrt: nichts nachtragen
    if (keys.some((k) => links[projectId]!.entries[k] || locks.has(k))) continue;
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
