// Deep-Links in die Microsoft-365-Programme (Outlook, Teams, Planner, OneNote, OneDrive/SharePoint, Office).
// Bergwork baut selten Gebrauchtes (Einstellungen, Signaturen, Regeln …) nicht nach, sondern öffnet die passende
// Stelle direkt im Microsoft-Programm. Echte Objekte (mit `graph`) öffnen ihre echte Adresse aus Microsoft 365
// (`webUrl`/`clientUrl`, Planner über Plan-/Aufgaben-ID und Firmendomäne); erfundene Adressen aus der Firmendomäne
// (`tenantOf`, „/sites/Projekte“) gibt es nur noch für die Beispieldaten – im echten Betrieb führten sie ins Leere.

import { projectTitle } from "./selectors";
import type { CalendarEvent, ChatChannel, FileNode, FileRoot, ID, MailMessage, Notebook, NotePage, NoteSection, Project, State, Task } from "./types";
import { t as tr } from "../i18n";
import { localeTag } from "../i18n";

export type M365App = "outlook" | "teams" | "planner" | "onenote" | "onedrive" | "sharepoint" | "word" | "excel" | "powerpoint";

export const APP_NAMES: Record<M365App, string> = {
  outlook: "Outlook",
  teams: "Teams",
  planner: "Planner",
  onenote: "OneNote",
  onedrive: "OneDrive",
  sharepoint: "SharePoint",
  word: "Word",
  excel: "Excel",
  powerpoint: "PowerPoint",
};

const enc = encodeURIComponent;

/** Mandantenname aus der Firmendomain, z. B. `contoso-bau.example` → `contosobau` */
export function tenantOf(s: State): string {
  return (s.company.domain.split(".")[0] ?? "contoso").replace(/[^a-z0-9]/gi, "").toLowerCase() || "contoso";
}

const sharePoint = (s: State) => `https://${tenantOf(s)}.sharepoint.com`;
const oneDriveOf = (s: State, userId: ID) => {
  const mail = s.people.find((p) => p.id === userId)?.email ?? `${userId}@${s.company.domain}`;
  return `https://${tenantOf(s)}-my.sharepoint.com/personal/${mail.replace(/[@.]/g, "_")}`;
};
/** Bibliothek, in der die Projektordner liegen */
const PROJECT_SITE = "/sites/Projekte";
const PROJECT_LIBRARY = "Freigegebene Dokumente";  // i18n-ignore – Name der SharePoint-Bibliothek in Microsoft 365

// ---------------------------------------------------------------- Outlook

export type OutlookSetting = "signatures" | "automaticReplies" | "rules" | "categories" | "junk" | "layout" | "calendar" | "people";

const OUTLOOK_SETTINGS: Record<OutlookSetting, string> = {
  signatures: "mail/options/accounts-category/signatures-subcategory",
  automaticReplies: "mail/options/accounts-category/automaticReplies-subcategory",
  rules: "mail/options/mail/rules",
  categories: "mail/options/general/categories",
  junk: "mail/options/mail/junkEmail",
  layout: "mail/options/mail/layout",
  calendar: "calendar/options/calendar/view",
  people: "people/options/general",
};

export const outlookSettings = (key: OutlookSetting) => `https://outlook.office.com/${OUTLOOK_SETTINGS[key]}`;
export const outlookMail = (m: Pick<MailMessage, "id"> & { graph?: { webUrl?: string } }) => m.graph?.webUrl || `https://outlook.office.com/mail/deeplink/read/${enc(m.id)}`;
export const outlookCompose = () => "https://outlook.office.com/mail/deeplink/compose";
/** „Gesendete Elemente“ des Postfachs in Outlook im Web (eigenes Postfach bzw. geteiltes über die Adresse) */
export const outlookSentItems = (s: State, mailboxId: ID) => {
  const box = s.mailboxes.find((b) => b.id === mailboxId);
  const own = !box || (box.kind === "personal" && box.ownerId === s.me);
  return own ? "https://outlook.office.com/mail/sentitems" : `https://outlook.office.com/mail/${enc(box!.address)}/sentitems`;
};
export const outlookEvent = (e: Pick<CalendarEvent, "id"> & { graph?: { webUrl?: string } }) => e.graph?.webUrl || `https://outlook.office.com/calendar/item/${enc(e.id)}`;
export const outlookCalendar = () => "https://outlook.office.com/calendar/view/week";
export const outlookContact = (id: ID) => `https://outlook.office.com/people/contact/${enc(id)}`;
export const outlookPeople = () => "https://outlook.office.com/people/";

// ---------------------------------------------------------------- Teams

const threadId = (c: Pick<ChatChannel, "id" | "kind">) => `19:${c.id}@thread.${c.kind === "channel" ? "tacv2" : "v2"}`;

export function teamsConversation(s: State, c: ChatChannel): string {
  // echter Kanal/Chat: Adresse aus Microsoft 365 (die lokale ID ist keine Teams-Thread-ID)
  if (c.graph) return c.graph.webUrl || "https://teams.microsoft.com";
  if (c.kind === "chat") return `https://teams.microsoft.com/l/chat/${enc(threadId(c))}/conversations`;
  return `https://teams.microsoft.com/l/channel/${enc(threadId(c))}/${enc(c.name)}?groupId=${enc(tenantOf(s))}-team&tenantId=${enc(tenantOf(s))}`;
}
/** Kanal verwalten (Mitglieder, Benachrichtigungen, Moderation) */
export const teamsChannelSettings = (s: State, c: ChatChannel) => (c.graph ? teamsConversation(s, c) : `${teamsConversation(s, c)}${c.kind === "channel" ? "&" : "?"}view=settings`);
export const teamsMessage = (s: State, c: ChatChannel, messageId: ID) => (c.graph ? teamsConversation(s, c) : `https://teams.microsoft.com/l/message/${enc(threadId(c))}/${enc(messageId)}?tenantId=${enc(tenantOf(s))}`);
export const teamsMeeting = (eventId: ID) => `https://teams.microsoft.com/l/meetup-join/${enc(`19:meeting_${eventId}@thread.v2`)}/0`;
/** „Jetzt besprechen“ im Kanal/Chat */
export const teamsMeetNow = (s: State, c: ChatChannel) => `https://teams.microsoft.com/l/meeting/new?subject=${enc(c.name)}&attendees=${enc(c.memberIds.map((id) => s.people.find((p) => p.id === id)?.email).filter(Boolean).join(","))}`;
export const teamsCall = (emails: string[], video = false) => `https://teams.microsoft.com/l/call/0/0?users=${enc(emails.join(","))}${video ? "&withVideo=true" : ""}`;
export const teamsChatWith = (emails: string[]) => `https://teams.microsoft.com/l/chat/0/0?users=${enc(emails.join(","))}`;
export const teamsSettings = () => "https://teams.microsoft.com/v2/?settings=general";

// ---------------------------------------------------------------- Planner

/** Planner im Web über die echte ID und eine bestätigte Domäne der Firma; To Do (persönlich) über die Listen-ID */
// mit Microsoft-Konto nie den geratenen Beispielnamen (#373): ohne Domain die Mandanten-ID des Kontos
const plannerBase = (s: State) => `https://tasks.office.com/${s.company.domain || s.graph?.account?.tenantId || tenantOf(s)}/${localeTag()}/Home`;
export function plannerTask(s: State, t: Pick<Task, "id"> & { graph?: { id: string; extra?: Record<string, string> } }): string {
  if (t.graph?.extra?.todoListId) return `https://to-do.office.com/tasks/id/${enc(t.graph.id)}/details`;
  if (t.graph) return `${plannerBase(s)}/Task/${enc(t.graph.id)}`;
  return `https://tasks.office.com/${tenantOf(s)}/${localeTag()}/Home/Task/${enc(t.id)}`;
}
export function plannerPlan(s: State, p: Pick<Project, "id">): string {
  const x = s.projects.find((y) => y.id === p.id)?.graph?.extra;
  if (x?.planId) return `${plannerBase(s)}/PlanViews/${enc(x.planId)}`;
  if (x?.todoListId) return `https://to-do.office.com/tasks/${enc(x.todoListId)}`;
  // echtes Projekt ohne Plan (noch keine Aufgabe): Planner allgemein statt erfundener Adresse
  if (s.projects.find((y) => y.id === p.id)?.graph) return "https://tasks.office.com";
  return `https://tasks.office.com/${tenantOf(s)}/${localeTag()}/Home/PlanViews/${enc(p.id)}`;
}

// ---------------------------------------------------------------- OneNote

function notebookBase(s: State, nb: Notebook): string {
  if (nb.scope === "personal") return tr("m365.documentsOnenoteNotebooks", { oneDriveOf: oneDriveOf(s, nb.ownerId ?? s.me), enc: enc(nb.name) });
  return `${sharePoint(s)}${nb.scope === "project" ? PROJECT_SITE : "/sites/Unternehmen"}/SiteAssets/${enc(nb.name)}`;
}

/**
 * Notizbuch, Abschnitt oder Seite in OneNote (Web) öffnen; `edit` öffnet direkt zum Bearbeiten. Nur mit echten
 * OneNote-IDs: solange das Ziel nur hier angelegt ist, gibt es keinen Link (#307, Rückmeldung 04.12.2026: der aus lokalen IDs
 * gebaute Link `wd=target(…|sec-…|pg-…)` endete in „404 FILE NOT FOUND“) – `undefined`, die Ansicht zeigt „wird angelegt“.
 * Demo (ohne Microsoft 365): wie bisher die Adresse aus dem Namen.
 */
export function oneNoteLink(s: State, nb: Notebook, section?: NoteSection, page?: NotePage, edit = true): string | undefined {
  const real = (page ?? section ?? nb).graph;
  if (real) return real.webUrl || nb.graph?.webUrl || "https://www.onenote.com/notebooks";
  if (s.graph?.lastSync) return undefined;
  const base = `${notebookBase(s, nb)}?web=1${edit ? "&action=edit" : ""}`;
  if (!section) return base;
  const target = page ? `${section.name}.one|${section.id}/${page.title || tr("common.untitledPage")}|${page.id}` : `${section.name}.one|${section.id}/`;
  return `${base}&wd=target(${enc(target)})`;
}
/** OneNote-Desktop-App (onenote:-Protokoll); `undefined` wie bei `oneNoteLink` */
export const oneNoteDesktop = (s: State, nb: Notebook, section?: NoteSection, page?: NotePage): string | undefined => {
  const client = (page ?? section ?? nb).graph?.clientUrl;
  if (client) return client;
  const web = oneNoteLink(s, nb, section, page, false);
  return web ? `onenote:${web}` : undefined;
};

// ---------------------------------------------------------------- OneDrive / SharePoint / Office

/** Ordnerpfad einer Datei innerhalb ihrer Wurzel (ohne Dateinamen) */
function folderSegments(s: State, node: FileNode | null): string[] {
  const out: string[] = [];
  let cur = node ? s.files.find((f) => f.id === node.parentId) : undefined;
  while (cur) {
    out.unshift(cur.name);
    cur = s.files.find((f) => f.id === cur!.parentId);
  }
  return out;
}

/** Web-Adresse der Wurzel (Projektordner in SharePoint, persönlich OneDrive, Unternehmensablage) */
export function rootWebUrl(s: State, root: FileRoot): string {
  // echter Ordner: seine Adresse aus Microsoft 365 bzw. dem gewählten Ablageort (nie „/sites/Projekte“ geraten)
  if (root.graph?.webUrl) return root.graph.webUrl;
  if (root.storage && root.storage.kind !== "network") return root.storage.path ? `${root.storage.url}/${root.storage.path.split("/").map(enc).join("/")}` : root.storage.url;
  if (root.kind === "personal") return `${oneDriveOf(s, root.ownerId ?? s.me)}/Documents`;
  if (root.kind === "company") return `${sharePoint(s)}/sites/Unternehmen/${enc(PROJECT_LIBRARY)}`;  // i18n-ignore – Adresse der SharePoint-Site
  const p = s.projects.find((x) => x.id === root.projectId);
  return `${sharePoint(s)}${PROJECT_SITE}/${enc(PROJECT_LIBRARY)}/${enc(p ? `${projectTitle(p, s)}` : root.label)}`;
}

/** Ordner oder Datei im Browser (OneDrive/SharePoint) zeigen */
export function fileWebUrl(s: State, root: FileRoot, node: FileNode | null): string {
  if (node?.graph?.webUrl) return node.graph.webUrl;
  const parts = [...folderSegments(s, node), ...(node ? [node.name] : [])];
  return [rootWebUrl(s, root), ...parts.map(enc)].join("/");
}

export type OfficeApp = "word" | "excel" | "powerpoint";

export function officeAppOf(name: string): OfficeApp | null {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (["doc", "docx", "docm", "dot", "dotx", "rtf", "odt"].includes(ext)) return "word";
  if (["xls", "xlsx", "xlsm", "xlsb", "csv", "ods"].includes(ext)) return "excel";
  if (["ppt", "pptx", "pptm", "odp"].includes(ext)) return "powerpoint";
  return null;
}

/** Office für das Web (Bearbeiten im Browser) */
export function officeWebUrl(s: State, root: FileRoot, node: FileNode, edit = true): string | null {
  const app = officeAppOf(node.name);
  if (!app) return null;
  const site = root.kind === "personal" ? oneDriveOf(s, root.ownerId ?? s.me) : `${sharePoint(s)}${root.kind === "project" ? PROJECT_SITE : "/sites/Unternehmen"}`;
  return `${site}/_layouts/15/Doc.aspx?sourcedoc=${enc(`{${node.id}}`)}&file=${enc(node.name)}&action=${edit ? "edit" : "view"}&mobileredirect=true`;
}

/** Office-Desktop-App über das ms-word:/ms-excel:-Protokoll (öffnet die synchronisierte Datei) */
export function officeDesktopUrl(s: State, root: FileRoot, node: FileNode): string | null {
  const app = officeAppOf(node.name);
  if (!app) return null;
  return `ms-${app}:ofe|u|${fileWebUrl(s, root, node)}`;
}
