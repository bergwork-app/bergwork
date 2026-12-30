// Bergwork-eigene Daten, die es in Microsoft 365 nicht gibt, liegen als JSON-Dateien in Microsoft 365
// (Daten bleiben in M365, alle Geräte sehen dasselbe):
// - Projekt:      <Projektordner>/.bergwork/projekt.json   (Variablen, Rollen, Team, Verknüpfungen, Status-Definition)
// - Unternehmen:  <Ablage des gemeinsamen Teams>/.bergwork/einrichtung.json   (Einrichtung, Vorlagen)
// - Persönlich:   OneDrive-App-Ordner einstellungen.json (persönliche Einrichtung, Geräte), zeiten.json (Stempeluhr)
// Querverweise auf Teams-Kanäle, Notizbücher und Planner-Aufgaben stehen dort als Graph-IDs (lokale IDs sind je Gerät verschieden).

import { applyDocCompanyName, companyNameForDoc } from "../domain/company-name";
import type { ActivityInterval, CompanySetup, Contact, ContactCard, Device, FieldConflict, FieldStamp, ID, PersonalSetup, Project, ProjectDone, ProjectTemplate, State, StatusDef, Task, TimerMemory, WorkInterval } from "../domain/types";
import { copyDef, migrateDefs, repairDataKeys } from "../domain/status";
import { docAttachments } from "./task-attachments";

export { APP_FOLDER_FALLBACK } from "./http";

export interface ProjectDoc {
  format: 1;
  id: ID;
  number: string;
  name: string;
  icon: string;
  iconColor?: Project["iconColor"];
  /** selbst gewähltes Emoji; fehlt es, steht der Schlüssel nicht in der Datei */
  emoji?: string;
  createdAt: string;
  ownerId: ID;
  memberIds: ID[];
  templateId?: ID;
  templateVersion?: number;
  archived: boolean;
  variables: Project["variables"];
  roles: Project["roles"];
  lastActivity: string;
  attachmentRule?: Project["attachmentRule"];
  /** Automationen nur dieses Projekts und Abweichungen für geerbte (docs/AUTOMATIONEN.md §1h) */
  automations?: Project["automations"];
  automationOverrides?: Project["automationOverrides"];
  contactSuggestions?: Project["contactSuggestions"];
  links?: Project["links"];
  /** Budget/Angebot und Kostenstelle (Datengrundlage Rechnung/Kalkulation) */
  budget?: Project["budget"];
  costCenter?: string;
  /** Bergwork-eigene Felder der Aufgaben (Planner/To Do kennen sie nicht), Schlüssel = Graph-ID der Aufgabe */
  tasks?: Record<string, TaskExtra>;
  /**
   * Angeheftete Nachrichten im Projektkanal (Graph kennt Anheften nur in Chats), Schlüssel = Graph-ID der Nachricht.
   * Fürs ganze Projektteam, wie das Anheften in Teams. Fehlt = ältere Datei, lokaler Stand bleibt.
   */
  channelPins?: Record<string, { by: ID; at: string }>;
  /**
   * Status-Definition je Bucket (Grundart, Eigenschaften, Symbol, Farbe) – Planner kennt nur Name und Reihenfolge.
   * Planner: über `graphId`; ohne Planner (To Do) sind die Buckets nur hier gespeichert (`id`).
   */
  statuses?: StatusDoc[];
  /** Graph-IDs der verknüpften Objekte */
  m365: { planId?: string; channelId?: string; notebookId?: string; sectionId?: string; outlookFolders?: Record<string, string> };
}

export interface StatusDoc extends StatusDef {
  order: number;
  /** Planner-Bucket */
  graphId?: string;
  /** Bucket ohne Planner-Gegenstück (lokale ID, auf allen Geräten gleich) */
  id?: ID;
}

export type TaskExtra = Partial<Pick<Task, "reminder" | "repeat" | "repeatDay" | "comments" | "attachments" | "history" | "assigneeIds">>;

export interface SetupDoc {
  format: 1;
  company: { name: string; domain: string; teamName: string; sharedMailbox?: string };
  setup: Omit<CompanySetup, "teamNotebookId"> & { teamNotebookGraphId?: string };
  templates: ProjectTemplate[];
}

/**
 * einstellungen.json. Format 2 (ab 0.1.17): jedes Feld der persönlichen Einrichtung (`setup.<feld>`) und jedes Gerät
 * (`device.<id>`) ist ein eigener Schlüssel – exec.ts `writeDoc` führt bei gleichzeitigen Änderungen je Schlüssel
 * zusammen (Handy ändert eine Kalenderfarbe, PC eine Signatur: beides bleibt). `personalSetup`/`devices` schreibt
 * die App zusätzlich als Spiegel für ältere App-Stände (Format 1), gelesen werden sie nur aus Format-1-Dateien.
 */
export interface PersonalDoc {
  format: 1 | 2;
  personalSetup?: PersonalSetup;
  devices?: Device[];
  [field: `setup.${string}` | `device.${string}`]: unknown;
}

export interface TimeDoc {
  format: 1;
  work: WorkInterval[];
  /** taskId als Graph-ID der Planner-Aufgabe (`g:`) oder lokale ID, solange die Aufgabe nicht übertragen ist */
  activities: ActivityInterval[];
  timerMemory: TimerMemory | null;
}

const graphIdOf = <T extends { id: ID; graph?: { id: string } }>(list: T[], id: ID | undefined) => (id ? list.find((x) => x.id === id)?.graph?.id : undefined);
const localIdOf = <T extends { id: ID; graph?: { id: string } }>(list: T[], gid: string | undefined) => (gid ? list.find((x) => x.graph?.id === gid)?.id : undefined);

/**
 * `.bergwork/projekt-team.json`: was 0.1.20 zusätzlich je Projekt teilt und 0.1.19 nicht kennt (eigene Datei, weil
 * 0.1.19 projekt.json aus dem eigenen Stand neu schreibt und unbekannte Schlüssel verlöre, domain/doc-format.ts):
 * persönliche Projektkontakte als Karte, Stempel (wer hat die Projektleitung gesetzt), Widersprüche je Feld und Person.
 */
export const TEAM_FILE = "projekt-team.json";
export interface TeamDoc {
  format: 1;
  contacts?: Record<ID, ContactCard>;
  stamps?: Record<string, FieldStamp>;
  conflicts?: Record<string, Record<string, FieldConflict>>;
  /**
   * Von Hand erledigt bzw. zurückgenommen (seit 0.1.21; domain/project-done.ts). Schreibt nur `project.done` (lesen,
   * späterer Zeitpunkt gilt, bedingt schreiben); `project.team` lässt den Schlüssel stehen, wie er in der Datei ist.
   */
  done?: ProjectDone;
}

/** Gelesenes `done` nur in bekannter Form übernehmen (eine neuere Fassung könnte mehr hineinschreiben – das bleibt in der Datei) */
export function doneOf(v: unknown): ProjectDone | undefined {
  const d = v as Partial<ProjectDone> | null | undefined;
  if (!d || typeof d !== "object" || typeof d.on !== "boolean" || typeof d.at !== "string" || typeof d.by !== "string") return undefined;
  return { on: d.on, at: d.at, by: d.by, ...(typeof d.aad === "string" ? { aad: d.aad } : {}), ...(typeof d.byName === "string" ? { byName: d.byName } : {}) };
}

/** Zwei Stände desselben Häkchens: der spätere gilt (gleiche Zeit: an vor zurückgenommen, dann nach Person) */
export function laterDone(a: ProjectDone | undefined, b: ProjectDone | undefined): ProjectDone | undefined {
  if (!a) return b;
  if (!b) return a;
  if (a.at !== b.at) return a.at > b.at ? a : b;
  if (a.on !== b.on) return a.on ? a : b;
  return a.by >= b.by ? a : b;
}

export function teamToDoc(s: State, p: Project): TeamDoc {
  const doc: TeamDoc = { format: 1 };
  const contacts = contactCardsOf(s, p);
  if (contacts) doc.contacts = contacts;
  if (p.stamps && Object.keys(p.stamps).length) doc.stamps = p.stamps;
  // „von älterem App-Stand überschrieben“ errechnet jedes Gerät selbst (Stempel ≠ Wert), wird nicht geteilt
  const shared = Object.fromEntries(Object.entries(p.conflicts ?? {}).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).filter(([who]) => who !== "overwritten"))]).filter(([, v]) => Object.keys(v as object).length));
  if (Object.keys(shared).length) doc.conflicts = shared;
  return doc;
}

/** Gelesene projekt-team.json ans Projekt (ohne Datei: nichts geteilt) */
export function applyTeamDoc(p: Project, doc: TeamDoc | null) {
  const set = <K extends "contactCards" | "stamps" | "conflicts">(k: K, v: Project[K] | undefined) => {
    if (v && Object.keys(v).length) p[k] = v;
    else delete p[k];
  };
  set("contactCards", doc?.contacts);
  set("stamps", doc?.stamps);
  set("conflicts", doc?.conflicts);
  const done = doneOf(doc?.done);
  if (done) p.manualDone = done;
  else delete p.manualDone;
}

export function projectToDoc(s: State, p: Project): ProjectDoc {
  const outlookFolders: Record<string, string> = {};
  for (const fid of p.outlookFolderIds) {
    const f = s.mailFolders.find((x) => x.id === fid);
    const box = f && s.mailboxes.find((m) => m.id === f.mailboxId);
    if (f?.graph && box) outlookFolders[box.address.toLowerCase()] = f.graph.id;
  }
  const tasks: Record<string, TaskExtra> = {};
  for (const t of s.tasks) {
    if (t.projectId !== p.id || !t.graph || t.deleted) continue;
    const extra: TaskExtra = {};
    if (t.reminder && !t.graph.extra?.todoListId) extra.reminder = t.reminder;
    if (t.repeat) extra.repeat = t.repeat;
    if (t.repeat && t.repeatDay) extra.repeatDay = t.repeatDay;
    if (t.comments?.length) extra.comments = t.comments;
    // ohne die Gerätefelder (inM365, Fehler …): die Quelle für Dateien und Links ist Planner bzw. To Do
    const attachments = docAttachments(t.attachments);
    if (attachments) extra.attachments = attachments;
    if (t.history?.length) extra.history = t.history.slice(-30);
    const external = t.assigneeIds.filter((id) => !s.people.some((x) => x.id === id));
    if (external.length) extra.assigneeIds = external;
    if (Object.keys(extra).length) tasks[t.graph.id] = extra;
  }
  const channelPins: Record<string, { by: ID; at: string }> = {};
  const channels = new Set(s.channels.filter((c) => c.kind === "channel" && (c.projectId === p.id || c.id === p.teamsChannelId)).map((c) => c.id));
  if (channels.size) for (const m of s.chat) if (m.pinned && m.graph && channels.has(m.channelId)) channelPins[m.graph.id] = m.pinned;
  return {
    format: 1,
    id: p.id,
    number: p.number,
    name: p.name,
    icon: p.icon,
    iconColor: p.iconColor,
    ...(p.emoji ? { emoji: p.emoji } : {}),
    createdAt: p.createdAt,
    ownerId: p.ownerId,
    memberIds: p.memberIds,
    templateId: p.templateId,
    templateVersion: p.templateVersion,
    archived: p.archived,
    variables: p.variables,
    roles: p.roles,
    lastActivity: p.lastActivity,
    attachmentRule: p.attachmentRule,
    automations: p.automations?.length ? p.automations : undefined,
    automationOverrides: p.automationOverrides,
    contactSuggestions: p.contactSuggestions,
    links: p.links,
    budget: p.budget,
    costCenter: p.costCenter,
    tasks: Object.keys(tasks).length ? tasks : undefined,
    // leer mitschreiben, sobald es einen Kanal gibt (sonst käme das Lösen der letzten Nachricht nie an)
    channelPins: channels.size ? channelPins : undefined,
    statuses: statusesOf(s, p.id),
    m365: {
      planId: p.graph?.extra?.planId,
      channelId: graphIdOf(s.channels, p.teamsChannelId) ?? p.graph?.extra?.channelId,
      notebookId: graphIdOf(s.notebooks, p.notebookId) ?? p.graph?.extra?.notebookId,
      sectionId: graphIdOf(s.sections, p.noteSectionId) ?? p.graph?.extra?.sectionId,
      outlookFolders,
    },
  };
}

/** Kontakte nach ID und persönliche Kontakte je Projekt – einmal je Fassung der Liste (projectToDoc läuft je Projekt) */
const contactIndexes = new WeakMap<object, { byId: Map<ID, Contact>; byProject: Map<ID, ID[]> }>();
function contactIndex(contacts: Contact[]) {
  let ix = contactIndexes.get(contacts);
  if (!ix) {
    ix = { byId: new Map(), byProject: new Map() };
    for (const c of contacts) {
      ix.byId.set(c.id, c);
      if (!c.ownerId && !c.fromProject) continue;
      for (const pid of c.projectIds) ix.byProject.set(pid, [...(ix.byProject.get(pid) ?? []), c.id]);
    }
    contactIndexes.set(contacts, ix);
  }
  return ix;
}

/**
 * Karten der persönlichen Projektkontakte: eigene (im eigenen Postfach) frisch, die anderer so, wie sie in der Datei
 * stehen (sonst nähme ein Mitglied ohne Zugriff sie beim nächsten Schreiben wieder heraus)
 */
function contactCardsOf(s: State, p: Project): Record<ID, ContactCard> | undefined {
  const { byId, byProject } = contactIndex(s.contacts);
  const ids = new Set([...(p.roles ?? []).flatMap((r) => r.contactIds), ...(byProject.get(p.id) ?? [])]);
  if (!ids.size) return undefined;
  const out: Record<ID, ContactCard> = {};
  for (const id of ids) {
    const c = byId.get(id);
    if (c && c.ownerId && !c.fromProject && c.status === "confirmed") {
      const card: ContactCard = { name: c.name, emails: c.emails, phones: c.phones };
      if (c.organization) card.organization = c.organization;
      if (c.jobTitle) card.jobTitle = c.jobTitle;
      if (c.address) card.address = c.address;
      out[id] = card;
    } else if ((!c || c.fromProject) && p.contactCards?.[id]) out[id] = p.contactCards[id]!;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Nur bestätigte Bedeutung wird gespeichert: ein geratener Status (fremder Planner-Bucket) bleibt Vorschlag, bis jemand bestätigt */
function statusesOf(s: State, projectId: ID): StatusDoc[] | undefined {
  const list = s.buckets.filter((b) => b.projectId === projectId && !b.unconfirmed).sort((a, b) => a.order - b.order);
  if (!list.length) return undefined;
  return list.map((b) => ({ ...copyDef(b), order: b.order, ...(b.graph ? { graphId: b.graph.id } : { id: b.id }) }));
}

/** Projekt aus der Datei; lokale Verknüpfungen (Kanal, Notizbuch …) setzt map.ts über die Graph-IDs */
export function projectFromDoc(doc: ProjectDoc, existing: Project | undefined): Project {
  return {
    ...(existing ?? { outlookFolderIds: [], teamsChannelId: "", notebookId: "" }),
    id: doc.id,
    number: doc.number,
    name: doc.name,
    icon: doc.icon,
    iconColor: doc.iconColor,
    emoji: typeof doc.emoji === "string" && doc.emoji ? doc.emoji : undefined,
    createdAt: doc.createdAt,
    ownerId: doc.ownerId,
    memberIds: doc.memberIds,
    templateId: doc.templateId,
    templateVersion: doc.templateVersion,
    archived: doc.archived,
    variables: doc.variables,
    roles: doc.roles,
    lastActivity: existing && existing.lastActivity > doc.lastActivity ? existing.lastActivity : doc.lastActivity,
    attachmentRule: doc.attachmentRule,
    automations: doc.automations,
    automationOverrides: doc.automationOverrides,
    contactSuggestions: doc.contactSuggestions,
    links: doc.links,
    budget: doc.budget,
    costCenter: doc.costCenter,
    // ältere App-Stände (≤ 0.1.19) schreiben die ganze Datei ohne diese Schlüssel: Bekanntes bleibt, bis es nachgetragen ist
    // aus .bergwork/projekt-team.json (eigene Datei, applyTeamDoc): bleibt, bis sie neu gelesen ist
    contactCards: existing?.contactCards,
    stamps: existing?.stamps,
    conflicts: existing?.conflicts,
    manualDone: existing?.manualDone,
  } as Project;
}

export function setupToDoc(s: State): SetupDoc | null {
  if (!s.setup) return null;
  const { teamNotebookId, ...rest } = s.setup;
  const shared = s.mailboxes.find((m) => m.id === s.company.sharedMailboxId);
  return {
    format: 1,
    company: { name: companyNameForDoc(s), domain: s.company.domain, teamName: s.company.teamName, sharedMailbox: shared?.address },
    setup: { ...rest, teamNotebookGraphId: graphIdOf(s.notebooks, teamNotebookId) },
    templates: s.templates,
  };
}

export function applySetupDoc(s: State, doc: SetupDoc) {
  const { teamNotebookGraphId, ...rest } = doc.setup;
  s.setup = { ...rest, teamNotebookId: localIdOf(s.notebooks, teamNotebookGraphId) ?? s.setup?.teamNotebookId };
  s.templates = doc.templates;
  // von älteren App-Ständen gespeichert: Bucketklassen → Statusmodell
  for (const t of s.templates) migrateDefs(t.buckets);
  if (s.setup.workflow) migrateDefs(s.setup.workflow);
  // #347: einrichtung.json eines Standes mit Katalogschlüsseln als Namen – nur hier reparieren, die Datei bleibt
  repairDataKeys(s);
  applyDocCompanyName(s, doc.company.name);
  s.company.domain = doc.company.domain || s.company.domain;
  s.company.teamName = doc.company.teamName || s.company.teamName;
  const shared = doc.company.sharedMailbox && s.mailboxes.find((m) => m.address.toLowerCase() === doc.company.sharedMailbox!.toLowerCase());
  if (shared) s.company.sharedMailboxId = shared.id;
}

export function personalToDoc(s: State): PersonalDoc {
  const doc: PersonalDoc = { format: 2 };
  for (const [k, v] of Object.entries(s.personalSetup?.[s.me] ?? {})) if (v !== undefined) doc[`setup.${k}`] = v;
  for (const d of s.devices ?? []) if (d.userId === s.me) doc[`device.${d.id}`] = d;
  return doc;
}

/** Format 1 → Schlüssel je Feld (zum Zusammenführen mit einer Datei älterer App-Stände) */
export function flattenPersonal(doc: Record<string, unknown>): Record<string, unknown> {
  if (isFlat(doc)) return doc;
  const out: Record<string, unknown> = { format: 2 };
  for (const [k, v] of Object.entries((doc.personalSetup as Record<string, unknown> | undefined) ?? {})) out[`setup.${k}`] = v;
  for (const d of (doc.devices as Device[] | undefined) ?? []) out[`device.${d.id}`] = d;
  return out;
}

/** Spiegel für ältere App-Stände dazuschreiben */
export function withPersonalMirror(doc: Record<string, unknown>): Record<string, unknown> {
  const { personalSetup, devices } = readPersonal(doc as unknown as PersonalDoc);
  return { ...doc, personalSetup, devices };
}

/** Format 2 (je Feld ein Schlüssel) – auch wenn jemand `format` von Hand gelöscht oder verstellt hat */
const isFlat = (doc: object) => (doc as { format?: unknown }).format === 2 || Object.keys(doc).some((k) => k.startsWith("setup.") || k.startsWith("device."));

export function readPersonal(doc: PersonalDoc): { personalSetup?: PersonalSetup; devices: Device[] } {
  if (!isFlat(doc)) return { personalSetup: doc.personalSetup, devices: doc.devices ?? [] };
  const setup: Record<string, unknown> = {};
  const devices: Device[] = [];
  for (const [k, v] of Object.entries(doc)) {
    if (k.startsWith("setup.")) setup[k.slice(6)] = v;
    else if (k.startsWith("device.")) devices.push(v as Device);
  }
  return { personalSetup: Object.keys(setup).length ? (setup as unknown as PersonalSetup) : undefined, devices };
}

export function applyPersonalDoc(s: State, doc: PersonalDoc) {
  const { personalSetup, devices } = readPersonal(doc);
  if (personalSetup) s.personalSetup = { ...(s.personalSetup ?? {}), [s.me]: personalSetup };
  const others = (s.devices ?? []).filter((d) => d.userId !== s.me);
  const mine = new Map((s.devices ?? []).filter((d) => d.userId === s.me).map((d) => [d.id, d]));
  for (const d of devices) {
    const local = mine.get(d.id);
    mine.set(d.id, local && local.lastSeen > d.lastSeen ? local : d);
  }
  s.devices = [...others, ...mine.values()];
}

export function timeToDoc(s: State): TimeDoc {
  const taskRef = (id: ID | undefined) => {
    const gid = graphIdOf(s.tasks, id);
    return gid ? `g:${gid}` : id;
  };
  return {
    format: 1,
    work: s.work.filter((w) => w.userId === s.me),
    activities: s.activities.filter((a) => a.userId === s.me).map((a) => ({ ...a, taskId: taskRef(a.taskId) })),
    timerMemory: s.timerMemory ? { ...s.timerMemory, taskId: taskRef(s.timerMemory.taskId) } : null,
  };
}

/**
 * Zusammenführen nach ID: abgeschlossene Segmente gewinnen, sonst die lokale Fassung. Ist ein abgeschlossenes Segment
 * in der Datei anders (von Hand bzw. auf einem anderen Gerät korrigiert) und hier keine eigene Änderung unterwegs
 * (`free`), gilt die Datei.
 */
/**
 * `ownWaits`: eigenes Schreiben von zeiten.json wartet noch. Dann fehlt ein Segment lokal womöglich, weil es eben
 * gelöscht wurde – die gelesene (ältere) Datei darf es nicht zurückholen (#208, Rückmeldung 26.11.: nach dem Löschen
 * eines Termins und dem Ziehen eines anderen kommt der Fehler weiterhin). Neue Segmente anderer Geräte kommen dann eben mit dem
 * nächsten Abgleich (das Schreiben führt je Eintrag zusammen).
 */
export function applyTimeDoc(s: State, doc: TimeDoc, free: (id: ID) => boolean = () => false, ownWaits = false): { held: number } {
  const taskLocal = (ref: ID | undefined) => (ref?.startsWith("g:") ? localIdOf(s.tasks, ref.slice(2)) : ref);
  let held = 0;
  const merge = <T extends { id: ID; end?: string; userId: ID }>(local: T[], remote: T[]): T[] => {
    const mine = new Map(local.filter((x) => x.userId === s.me).map((x) => [x.id, x]));
    for (const r of remote) {
      const l = mine.get(r.id);
      if (!l && (ownWaits || !free(r.id))) {
        held += 1;
        continue;
      }
      if (!l || (!l.end && r.end) || (l.end && r.end && free(r.id) && JSON.stringify({ ...l, graph: undefined }) !== JSON.stringify({ ...r, graph: undefined }))) mine.set(r.id, (l as { graph?: unknown } | undefined)?.graph && !(r as { graph?: unknown }).graph ? ({ ...r, graph: (l as { graph?: unknown }).graph } as T) : r);
    }
    return [...local.filter((x) => x.userId !== s.me), ...mine.values()].sort((a, b) => (a as { start?: string }).start!.localeCompare((b as { start?: string }).start!));
  };
  s.work = merge(s.work, doc.work);
  s.activities = merge(
    s.activities,
    doc.activities.map((a) => ({ ...a, taskId: taskLocal(a.taskId) })),
  );
  if (!s.timerMemory && doc.timerMemory) s.timerMemory = { ...doc.timerMemory, taskId: taskLocal(doc.timerMemory.taskId) };
  return { held };
}
