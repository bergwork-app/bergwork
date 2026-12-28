// Was das angemeldete Konto kann. Persönliche Microsoft-Konten (outlook.com) haben Mail, Kalender, Kontakte,
// OneDrive, OneNote und To Do – aber keine Teams-Kanäle/-Chats über Graph, keinen Planner, keine SharePoint-Sites,
// kein Firmenpostfach und keine Admin-Zustimmung. Statt Fehlern schaltet Bergwork diese Teile ab.

import type { GraphAccountInfo, GraphTransport } from "./types";
import { appLog } from "../platform/applog";

/** Mandanten-ID aller persönlichen Microsoft-Konten */
export const MSA_TENANT_ID = "9188040d-6c67-4c5b-b112-36a304b66dad";

export interface Capabilities {
  account: "work" | "personal";
  mail: boolean;
  calendar: boolean;
  contacts: boolean;
  onenote: boolean;
  onedrive: boolean;
  /** Teams: gemeinsames Team, Kanäle (lesen), Kanal anlegen */
  teams: boolean;
  /** Kanalnachrichten lesen (Admin-Zustimmung ChannelMessage.Read.All) */
  channelMessages: boolean;
  /** Teams-Chats (nur Arbeitskonten) */
  chats: boolean;
  /** Aufgaben: Planner im gemeinsamen Team (Arbeit) oder Microsoft To Do (persönlich) */
  tasks: "planner" | "todo" | null;
  sharepoint: boolean;
  sharedMailbox: boolean;
  adminConsent: boolean;
  /** Mitglieder des gemeinsamen Teams lesen (Admin-Zustimmung TeamMember.Read.All) */
  teamMembers: boolean;
  /**
   * Mitglieder aufnehmen und zu Besitzern machen (TeamMember.ReadWrite.All, Teil der einen Liste). Fehlt es (Büro mit
   * älterer Freigabe, bis die IT den einen Link geöffnet hat): „Aufnehmen“ öffnet das Team in Teams
   */
  teamMembersWrite?: boolean;
  /** Kanäle löschen (Channel.Delete.All, Teil der Liste): Projektkanal beim „Projekt löschen…“ mitlöschen */
  channelDelete?: boolean;
  /**
   * Datenbibliothek „berg:work-Daten“ selbst anlegen (#344, Sites.Manage.All, Teil der Liste). Fehlt es (ältere
   * Freigabe): bleibt der Zustand in `.bergwork/`, Verwalter sehen den einen Link (Ablagen › berg:work-Daten)
   */
  dataLibraryCreate?: boolean;
}

const has = (scopes: string[], ...want: string[]) => want.some((w) => scopes.some((s) => s.toLowerCase() === w.toLowerCase()));

/** Ist diese Berechtigung erteilt? Eine Stelle für Funktionen, die ein einzelnes Recht der Liste brauchen. Ohne Konto: nein. */
export function scopeGranted(account: Pick<GraphAccountInfo, "scopes"> | null | undefined, scope: string): boolean {
  return !!account && has(account.scopes ?? [], scope.replace(/^https:\/\/graph\.microsoft\.com\//i, ""));
}

export function isPersonal(account: Pick<GraphAccountInfo, "tenantId">): boolean {
  return account.tenantId === MSA_TENANT_ID;
}

/** Aus Konto und erteilten Berechtigungen (ohne Netz) */
export function capabilitiesOf(account: GraphAccountInfo): Capabilities {
  const s = account.scopes;
  if (isPersonal(account))
    return {
      account: "personal",
      mail: has(s, "Mail.ReadWrite"),
      calendar: has(s, "Calendars.ReadWrite"),
      contacts: has(s, "Contacts.ReadWrite"),
      onenote: has(s, "Notes.ReadWrite", "Notes.ReadWrite.All"),
      onedrive: has(s, "Files.ReadWrite", "Files.ReadWrite.All"),
      teams: false,
      channelMessages: false,
      chats: false,
      tasks: has(s, "Tasks.ReadWrite") ? "todo" : null,
      sharepoint: false,
      sharedMailbox: false,
      adminConsent: false,
      teamMembers: false,
    };
  return {
    account: "work",
    mail: has(s, "Mail.ReadWrite"),
    calendar: has(s, "Calendars.ReadWrite"),
    contacts: has(s, "Contacts.ReadWrite"),
    onenote: has(s, "Notes.ReadWrite.All", "Notes.ReadWrite"),
    onedrive: has(s, "Files.ReadWrite.All", "Files.ReadWrite"),
    teams: has(s, "Team.ReadBasic.All"),
    channelMessages: has(s, "ChannelMessage.Read.All"),
    chats: has(s, "Chat.ReadWrite"),
    tasks: has(s, "Tasks.ReadWrite") ? "planner" : null,
    sharepoint: has(s, "Sites.Read.All", "Sites.ReadWrite.All") && has(s, "Files.ReadWrite.All"),
    sharedMailbox: has(s, "Mail.ReadWrite.Shared"),
    adminConsent: true,
    teamMembers: has(s, "TeamMember.Read.All", "TeamMember.ReadWrite.All"),
    teamMembersWrite: scopeGranted(account, "TeamMember.ReadWrite.All"),
    channelDelete: scopeGranted(account, "Channel.Delete.All"),
    dataLibraryCreate: scopeGranted(account, "Sites.Manage.All"),
  };
}

/**
 * Zusätzlich per Probe (eine Anfrage je Dienst): Ein Arbeitskonto ohne Teams-/Exchange-Lizenz
 * bekommt dort 4xx – dann aus statt Dauerfehler.
 */
export async function probeCapabilities(t: GraphTransport, caps: Capabilities): Promise<Capabilities> {
  if (caps.account === "personal") return caps;
  const out = { ...caps };
  // Nur eine echte Absage (keine Lizenz/kein Dienst: 401/403/404) schaltet ab. Eine abgelehnte Anfrage (400) ist ein
  // Fehler der App, kein fehlender Dienst; Drosselung/Störung (429/5xx/Netz) ist vorübergehend – beides bleibt an.
  const probe = async (name: string, path: string) => {
    const res = await t.request({ method: "GET", path });
    const code = (res.body as { error?: { code?: string } } | null)?.error?.code ?? "";
    // „signin“ = kein Token (Anmeldung abgelaufen): sagt nichts über Lizenz/Dienst, bleibt an
    const off = [401, 403, 404].includes(res.status) && code !== "signin";
    // i18n-ignore (Protokoll, nicht für Nutzer) – protokoll-namen-ok: Name der Probe (Dienst), kein Name aus Daten
    if (res.status < 200 || res.status >= 300) appLog(off ? "info" : "warn", "konto", `Probe ${name}: HTTP ${res.status} ${code} → ${off ? "aus" : "bleibt an"}`);
    return !off;
  };
  // /me/joinedTeams kennt keine OData-Parameter: `?$top=1` lehnte Graph mit 400 ab, so blieb Teams in 0.1.9–0.1.11
  // trotz erteilter Rechte aus (keine Kanäle, kein Team; Rückmeldung 20.11.2026: Teams-Kanäle werden nicht erkannt)
  if (out.teams && !(await probe("teams", "/me/joinedTeams"))) {
    out.teams = false;
    out.channelMessages = false;
    out.teamMembers = false;
    out.teamMembersWrite = false;
    out.channelDelete = false;
    if (out.tasks === "planner") out.tasks = "todo";
  }
  if (out.mail && !(await probe("mail", "/me/mailFolders/inbox?$select=id"))) out.mail = false;
  return out;
}

/** Alles an (Tests/Mock eines Arbeitskontos) */
export const ALL_WORK: Capabilities = {
  account: "work",
  mail: true,
  calendar: true,
  contacts: true,
  onenote: true,
  onedrive: true,
  teams: true,
  channelMessages: true,
  chats: true,
  tasks: "planner",
  sharepoint: true,
  sharedMailbox: true,
  adminConsent: true,
  teamMembers: true,
};
