// Chat (Teams): ein Team (`company.teamName`) mit Kanal „Allgemein“ und je Projekt einem Kanal,
// dazu persönliche Chats (1:1/Gruppe). Senden, Threads, Bearbeiten/Löschen, Reaktionen,
// Erwähnungen. Synchronisation nach Teams ist simuliert und wird in `state.sync` protokolliert.

import type { Attachment, ChatChannel, ChatMessage, ID, Person, Project, State } from "./types";
import { uid } from "./id";
import { companyTeamId, setTeam } from "./einrichtung";
import { companySetup } from "./workspace";
import { chatIndex } from "./indexes";
import { t as tr } from "../i18n";
import { findIn, rawItems, where } from "./draft";

const log = (s: State, direction: "to-teams" | "from-teams", text: string, at = new Date().toISOString()) => {
  s.sync.push({ id: uid("sync"), at, direction, text });
  if (s.sync.length > 200) s.sync.splice(0, s.sync.length - 200);
};

// ---------------------------------------------------------------- Kanäle und Chats

/** Projektkanal (der eine Kanal des Projekts im gemeinsamen Team) */
export function projectChannel(s: State, projectId: ID): ChatChannel | undefined {
  const p = s.projects.find((x) => x.id === projectId);
  return s.channels.find((c) => c.id === p?.teamsChannelId) ?? s.channels.find((c) => c.kind === "channel" && c.projectId === projectId);
}

/** Team eines Kanals; Kanäle ohne Microsoft-365-Bezug (Demo, noch nicht übertragen) gehören zum Firmenteam */
export function channelTeamId(s: State, c: ChatChannel): string {
  return c.graph?.extra?.teamId ?? companyTeamId(s) ?? "company";
}

/** Name des Teams, zu dem ein Kanal gehört (Firmenteam oder ein anderes Team des Kontos) */
export function teamNameOf(s: State, c: ChatChannel): string {
  const id = c.graph?.extra?.teamId;
  return (id && s.graph?.joinedTeams?.find((x) => x.id === id)?.name) || s.company.teamName;
}

/** Reihenfolge wie in Teams: Standardkanal („Allgemein“) zuerst, dann alphabetisch */
function teamsOrder(a: ChatChannel, b: ChatChannel): number {
  const primary = (c: ChatChannel) => (c.graph?.extra?.primary || (!c.graph && !c.projectId) ? 0 : 1);
  return primary(a) - primary(b) || a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
}

/** Kanäle des Firmenteams: Allgemein zuerst, dann wie in Teams alphabetisch (ohne archivierte Projekte) */
export function teamChannels(s: State): ChatChannel[] {
  const company = companyTeamId(s) ?? "company";
  return s.channels.filter((c) => c.kind === "channel" && channelTeamId(s, c) === company && (!c.projectId || !s.projects.find((p) => p.id === c.projectId)?.archived)).sort(teamsOrder);
}

export interface TeamGroup {
  /** Graph-ID bzw. „company“ (Demo) */
  id: string;
  name: string;
  /** das Firmenteam (Projektkanäle) */
  company: boolean;
  channels: ChatChannel[];
}

/**
 * „Teams und Kanäle“ wie in Microsoft Teams: jedes Team des Kontos mit allen seinen Kanälen (Allgemein + weitere);
 * das Firmenteam zuerst, die übrigen nach Name. Kanäle archivierter Projekte fehlen.
 */
export function teamGroups(s: State): TeamGroup[] {
  const company = companyTeamId(s) ?? "company";
  const names = new Map((s.graph?.joinedTeams ?? []).map((x) => [x.id, x.name]));
  const groups = new Map<string, TeamGroup>();
  for (const c of s.channels) {
    if (c.kind !== "channel" || (c.projectId && s.projects.find((p) => p.id === c.projectId)?.archived)) continue;
    const id = channelTeamId(s, c);
    let g = groups.get(id);
    if (!g) groups.set(id, (g = { id, name: names.get(id) ?? (id === company ? s.company.teamName : "") ?? "", company: id === company, channels: [] }));
    g.channels.push(c);
  }
  for (const g of groups.values()) g.channels.sort(teamsOrder);
  return [...groups.values()].sort((a, b) => Number(b.company) - Number(a.company) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

/** Meine Chats (1:1/Gruppe), zuletzt aktive zuerst */
export function myChats(s: State, userId = s.me): ChatChannel[] {
  return s.channels.filter((c) => c.kind === "chat" && c.memberIds.includes(userId)).sort((a, b) => lastActivity(s, b.id).localeCompare(lastActivity(s, a.id)));
}

/** Kanäle, in denen ich Mitglied bin */
export function myChannels(s: State, userId = s.me): ChatChannel[] {
  return teamChannels(s).filter((c) => c.memberIds.includes(userId));
}

/** Besprechungschat (Teams-Besprechung) */
export const isMeetingChat = (c: ChatChannel) => c.kind === "chat" && c.graph?.extra?.chatType === "meeting";

export function lastActivity(s: State, channelId: ID): string {
  const ix = chatIndex(s);
  if (ix) return ix.last.get(channelId) ?? "";
  let last = "";
  for (const m of s.chat) if (m.channelId === channelId && m.at > last) last = m.at;
  return last;
}

/**
 * „Letzte Aktivität“ eines Projekts zum Anzeigen und Sortieren: gespeicherter Wert (`projekt.json`, Aufgaben und Mails)
 * oder der letzte Beitrag im Projektkanal, je nachdem, was später ist. Der Kanal gehört Teams; ein Beitrag schreibt
 * deshalb nicht mehr in `projekt.json` (interne Notiz wahrheitsquellen #31).
 */
export function projectLastActivity(s: State, p: Pick<Project, "id" | "lastActivity" | "teamsChannelId">): string {
  let last = p.lastActivity ?? "";
  for (const c of s.channels) if (c.kind === "channel" && (c.projectId === p.id || c.id === p.teamsChannelId)) {
    const at = lastActivity(s, c.id);
    if (at > last) last = at;
  }
  return last;
}

/** Anzeigename: Kanalname, bei Chats die anderen Teilnehmer */
export function channelTitle(s: State, c: ChatChannel, userId = s.me): string {
  // Kanal: sein Name wie in Teams (das zugeordnete Projekt zeigt die Liste zusätzlich)
  // Standardkanal: Graph liefert immer „General“, Teams zeigt ihn in der Sprache der Oberfläche („Allgemein“)
  if (c.kind === "channel") return c.graph?.extra?.primary && c.name === "General" ? tr("teams.general") : c.name || (s.projects.find((p) => p.id === c.projectId)?.name ?? "");
  if (isMeetingChat(c)) return c.name;
  const others = c.memberIds.filter((id) => id !== userId).map((id) => s.people.find((p) => p.id === id)?.name);
  // Teilnehmer, die (noch) keine Person in Bergwork sind (Gäste, andere Firmen): Name aus Teams
  if (!others.length || others.some((x) => !x)) return c.name || others.filter(Boolean).join(", ");
  return c.memberIds.length > 2 && c.name && !others.includes(c.name) ? c.name : others.join(", ");
}

/** Firmenteam festlegen (Wahl in der Chat-Ansicht bzw. Einrichtung): über die ID, Herkunft „gewählt“, in der Einrichtung gespeichert */
export function chooseCompanyTeam(s: State, teamId: string) {
  const team = s.graph?.joinedTeams?.find((x) => x.id === teamId);
  if (!team) return;
  setTeam(s, { id: teamId, name: team.name }, "chosen");
}

/**
 * Kanal ↔ Projekt selbst wählen (Grundsatz 7): Kanal des Firmenteams oder keiner. Gespeichert über die Graph-ID in
 * projekt.json (`m365.channelId`); „keiner“ als `none`, damit kein gleichnamiger Kanal wieder zugeordnet wird.
 */
export function setProjectChannel(s: State, projectId: ID, channelId: ID | null) {
  const p = s.projects.find((x) => x.id === projectId);
  if (!p) return;
  for (const c of s.channels) if (c.kind === "channel" && c.projectId === projectId && c.id !== channelId) delete c.projectId;
  const ch = channelId ? s.channels.find((c) => c.id === channelId && c.kind === "channel") : undefined;
  if (ch) {
    // Kanal hing an einem anderen Projekt: dort lösen
    for (const q of s.projects) {
      if (q.id === projectId || (q.teamsChannelId !== ch.id && !(ch.graph && q.graph?.extra?.channelId === ch.graph.id))) continue;
      q.teamsChannelId = "";
      if (q.graph) q.graph = { ...q.graph, extra: { ...(q.graph.extra ?? {}), channelId: "none" } };
    }
    ch.projectId = projectId;
    p.teamsChannelId = ch.id;
  } else p.teamsChannelId = "";
  if (p.graph) p.graph = { ...p.graph, extra: { ...(p.graph.extra ?? {}), channelId: ch?.graph?.id ?? "none" } };
}

/** Beschreibung, die Bergwork einem Projektkanal gibt (i18n „sync.project“), in jeder Sprache der App */
export const CHANNEL_DESC = /^(?:Projekt|Project):? (.+)$/;
/** Passt der Kanal über den Namen oder die Beschreibung „Projekt …“ zum Projekt (Ableitung, kein gespeicherter Verweis)? */
export const channelFits = (c: Pick<ChatChannel, "name" | "graph">, label: string, desc = c.graph?.extra?.desc ?? "") => c.name === label || CHANNEL_DESC.exec(desc)?.[1] === label;

/** Freier Kanal mit dem Namen bzw. der Beschreibung „Projekt …“ eines Projekts (Ableitung, kein gespeicherter Verweis) */
export function channelByName(s: State, label: string): ChatChannel | undefined {
  const free = s.channels.filter((c) => c.kind === "channel" && !c.projectId);
  return free.find((c) => c.name === label) ?? free.find((c) => channelFits(c, label));
}

/** Wie das Projekt zu seinem Kanal kam: gespeichert (ID in projekt.json/angelegt) oder nur über den gleichen Namen */
export function projectChannelSource(s: State, projectId: ID): "stored" | "name" | null {
  const p = s.projects.find((x) => x.id === projectId);
  const ch = p && projectChannel(s, projectId);
  if (!p || !ch) return null;
  if (!ch.graph) return "stored";
  return p.graph?.extra?.channelId === ch.graph.id ? "stored" : "name";
}

/** Chat mit genau diesen Personen (vorhandenen wiederverwenden) */
export function createChat(s: State, memberIds: ID[], name?: string, userId = s.me): ID {
  const members = Array.from(new Set([userId, ...memberIds]));
  const key = [...members].sort().join("|");
  const existing = s.channels.find((c) => c.kind === "chat" && [...c.memberIds].sort().join("|") === key && (!name || c.name === name));
  if (existing) return existing.id;
  const id = uid("chat");
  const others = members.filter((m) => m !== userId).map((m) => s.people.find((p) => p.id === m)?.name ?? "?");
  s.channels.push({ id, kind: "chat", name: name?.trim() || others.join(", "), memberIds: members });
  log(s, "to-teams", tr("chat.chatCreated", { value: name?.trim() || others.join(", ") }));
  return id;
}

/** „Erneut versuchen“ an einem nicht angelegten Gruppenchat (#261): der Abgleich sucht zuerst, dann legt er an */
export function retryCreateChat(s: State, channelId: ID): boolean {
  const c = s.channels.find((x) => x.id === channelId && x.kind === "chat");
  if (!c || c.graph || !c.createError) return false;
  delete c.createError;
  return true;
}

export function renameChat(s: State, channelId: ID, name: string) {
  const c = s.channels.find((x) => x.id === channelId && x.kind === "chat");
  if (c && name.trim()) c.name = name.trim();
}

export function addChatMembers(s: State, channelId: ID, memberIds: ID[]) {
  const c = s.channels.find((x) => x.id === channelId);
  if (!c) return;
  for (const id of memberIds) if (!c.memberIds.includes(id)) c.memberIds.push(id);
}

// ---------------------------------------------------------------- Nachrichten

/** Hauptnachrichten eines Kanals (ohne Thread-Antworten), chronologisch */
export function rootMessages(s: State, channelId: ID): ChatMessage[] {
  const list = chatIndex(s)?.byChannel.get(channelId) ?? (chatIndex(s) ? [] : s.chat);
  return list.filter((m) => m.channelId === channelId && !m.parentId).sort((a, b) => a.at.localeCompare(b.at));
}

export function threadReplies(s: State, parentId: ID): ChatMessage[] {
  const list = chatIndex(s)?.byParent.get(parentId) ?? (chatIndex(s) ? [] : s.chat);
  return list.filter((m) => m.parentId === parentId).sort((a, b) => a.at.localeCompare(b.at));
}

export interface SendOptions {
  parentId?: ID;
  /** zitierte Nachricht */
  replyTo?: ID;
  attachments?: Attachment[];
  authorId?: ID;
  now?: Date;
}

export function sendChat(s: State, channelId: ID, text: string, opts: SendOptions = {}): ID | null {
  const channel = s.channels.find((c) => c.id === channelId);
  const body = text.trim();
  if (!channel || (!body && !opts.attachments?.length)) return null;
  const at = (opts.now ?? new Date()).toISOString();
  const id = uid("msg");
  s.chat.push({ id, channelId, authorId: opts.authorId ?? s.me, text: body, at, parentId: opts.parentId, reactions: [], attachments: opts.attachments?.length ? opts.attachments : undefined, ...(opts.replyTo ? { replyTo: opts.replyTo } : {}) });
  const where = channel.kind === "channel" ? `${teamNameOf(s, channel)} › ${channelTitle(s, channel)}` : `Chat ${channelTitle(s, channel)}`;
  if ((opts.authorId ?? s.me) === s.me) log(s, "to-teams", tr("chat.message", { where, value: opts.parentId ? tr("chat.reply") : "" }), at);
  else log(s, "from-teams", `${s.people.find((p) => p.id === opts.authorId)?.name ?? "Teams"} in ${where}`, at);
  return id;
}

/** Nur eigene Nachrichten lassen sich bearbeiten/löschen */
export function editChat(s: State, messageId: ID, text: string, userId = s.me): boolean {
  const m = findIn(s.chat, (x) => x.id === messageId);
  if (!m || m.authorId !== userId || m.deleted || !text.trim()) return false;
  if (m.text === text.trim()) return true;
  m.text = text.trim();
  m.edited = true;
  return true;
}

export function deleteChat(s: State, messageId: ID, userId = s.me): boolean {
  const m = findIn(s.chat, (x) => x.id === messageId);
  if (!m || m.authorId !== userId) return false;
  // Schon in Teams: als gelöscht markieren (Teams zeigt einen Platzhalter; nur so erreicht das Löschen Teams)
  if (m.graph || rawItems(s.chat).some((x) => x.parentId === m.id)) {
    m.deleted = true;
    m.text = "";
    m.attachments = undefined;
    m.reactions = [];
  } else s.chat = rawItems(s.chat).filter((x) => x.id !== messageId);
  return true;
}

/**
 * Nicht (vollständig) angekommene eigene Nachricht neu senden: als neue Nachricht mit demselben Text und denselben
 * Anhängen; die alte verschwindet (liegt sie schon – ohne Anhang – in Teams, wird sie dort gelöscht)
 */
export function resendChat(s: State, messageId: ID, now = new Date()): ID | null {
  const m = findIn(s.chat, (x) => x.id === messageId);
  if (!m || m.authorId !== s.me || !m.sendError || m.deleted) return null;
  // Graph-Verweise an Anhängen stammen nur aus Teams (weitergeleitet) – beim Scheitern setzt der Abgleich keine
  const attachments = m.attachments?.map((a) => ({ ...a, id: uid("att") }));
  const id = uid("msg");
  const copy: ChatMessage = { id, channelId: m.channelId, authorId: m.authorId, text: m.text, at: now.toISOString(), parentId: m.parentId, reactions: [], ...(attachments?.length ? { attachments } : {}), ...(m.replyTo ? { replyTo: m.replyTo } : {}), ...(m.forwardedFrom ? { forwardedFrom: m.forwardedFrom } : {}) };
  if (m.graph) deleteChat(s, m.id);
  else s.chat = rawItems(s.chat).filter((x) => x.id !== m.id);
  s.chat.push(copy);
  return id;
}

export function toggleReaction(s: State, messageId: ID, emoji: string, userId = s.me) {
  const m = findIn(s.chat, (x) => x.id === messageId);
  if (!m || m.deleted) return;
  let r = m.reactions.find((x) => x.emoji === emoji);
  if (!r) {
    r = { emoji, userIds: [] };
    m.reactions.push(r);
  }
  r.userIds = r.userIds.includes(userId) ? r.userIds.filter((u) => u !== userId) : [...r.userIds, userId];
  m.reactions = m.reactions.filter((x) => x.userIds.length);
}

// ---------------------------------------------------------------- Erwähnungen

/** Personen, die mit @Vorname oder @Vorname Nachname erwähnt werden */
export function mentionedPeople(s: State, text: string): Person[] {
  const out: Person[] = [];
  for (const p of s.people) {
    const first = p.name.split(" ")[0]!;
    const re = new RegExp(`(^|\\s)@(${escape(p.name)}|${escape(first)})(?![\\p{L}])`, "iu");
    if (re.test(text)) out.push(p);
  }
  return out;
}

const escape = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Zerlegt Text in Teile mit Erwähnungen (für die Hervorhebung) */
export function splitMentions(s: State, text: string): { text: string; personId?: ID }[] {
  const names = s.people.flatMap((p) => [{ name: p.name, id: p.id }, { name: p.name.split(" ")[0]!, id: p.id }]).sort((a, b) => b.name.length - a.name.length);
  if (!names.length) return [{ text }];
  const re = new RegExp(`@(${names.map((n) => escape(n.name)).join("|")})(?![\\p{L}])`, "giu");
  const parts: { text: string; personId?: ID }[] = [];
  let last = 0;
  for (const match of text.matchAll(re)) {
    const i = match.index ?? 0;
    if (i > last) parts.push({ text: text.slice(last, i) });
    const n = names.find((x) => x.name.toLowerCase() === match[1]!.toLowerCase());
    parts.push({ text: match[0], personId: n?.id });
    last = i + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

/** Plausible Antwort einer erwähnten Kollegin/eines Kollegen (Teams-Rückrichtung) */
export function simulatedChatReply(s: State, original: ChatMessage): string {
  const t = original.text.toLowerCase();
  const author = s.people.find((p) => p.id === original.authorId)?.name.split(" ")[0] ?? "";
  if (/\?/.test(t) && /(schaffst|kannst|könntest|hast du|machst)/.test(t)) return tr("chat.sureILlDoIt", { value: author ? `, ${author}` : "" });
  if (/plan|zeichn|entwurf|layout/.test(t)) return tr("chat.iLlTakeALook");
  if (/termin|morgen|montag|dienstag|mittwoch|donnerstag|freitag|uhr/.test(t)) return tr("chat.worksForMeItS");
  if (/datei|liegt|abgelegt|hochgeladen|anbei/.test(t)) return "Danke, hab's gefunden 👍";  // i18n-ignore – simulierte Antwort einer Kollegin (Nutzerdaten)
  return tr("chat.gotItILlTake");
}
