// Welche Microsoft-Graph-Rechte berg:work nutzt, wofür (Klartext), was ohne sie fehlt – in fünf Gruppen für Menschen
// (Erststart, „Vollen Umfang“, Seite „Für deine IT“, IT-Anleitung als PDF/Mail). Eine Liste, eine Zustimmung (Rückmeldung
// 20.12.2026): Arbeitskonten fragen genau `WORK_SCOPES` an (graph/scopes.ts = src-tauri/src/auth/oauth.rs `SCOPES_WORK`;
// graph/scopes.test.ts hält die Gruppen hier, die Liste dort und Rust gleich), persönliche Konten `PERSONAL_SCOPES`. Nur delegiert: berg:work kann nie mehr als die angemeldete Person.
// Fehlt etwas (die IT hat bewusst etwas ausgelassen), schaltet sich nur der betroffene Teil ab (graph/capabilities.ts).
// Begründung je Recht für die IT: docs/onboarding/FUER-DIE-IT.md, docs/GRAPH.md §3.

import type { ModuleId, State } from "./types";
import { PERSONAL_SCOPES as PERSONAL, WORK_SCOPES as WORK } from "../graph/scopes";
import { moduleOn } from "./modules";
import { t } from "../i18n";
import "../i18n/onboarding";

export type AccessId = "mail" | "organize" | "files" | "teams" | "company";

export interface AccessDef {
  id: AccessId;
  /** Rechte eines Arbeitskontos (stehen so in der IT-Anleitung) */
  scopes: string[];
  /** Rechte eines persönlichen Kontos (outlook.com), falls anders */
  personalScopes?: string[];
  /** gibt es nur für Arbeitskonten (Microsoft 365 Business) */
  workOnly: boolean;
  /** Modul, ohne das die Gruppe keine Rolle spielt */
  module?: ModuleId;
  readonly label: string;
  /** wofür, in Klartext */
  readonly why: string;
  /** was ohne sie passiert */
  readonly without: string;
}

/** Reihenfolge = Anzeige */
export const ACCESS: AccessDef[] = [
  {
    id: "mail",
    scopes: ["User.Read", "Mail.ReadWrite", "Mail.Send", "MailboxSettings.Read"],
    workOnly: false,
    get label() { return t("access.mailGroup"); },
    get why() { return t("access.mailGroupWhy"); },
    get without() { return t("access.mailGroupWithout"); },
  },
  {
    id: "organize",
    scopes: ["Calendars.ReadWrite", "Contacts.ReadWrite", "Tasks.ReadWrite", "Notes.ReadWrite.All"],
    personalScopes: ["Calendars.ReadWrite", "Contacts.ReadWrite", "Tasks.ReadWrite", "Notes.ReadWrite"],
    workOnly: false,
    get label() { return t("access.organize"); },
    get why() { return t("access.organizeWhy"); },
    get without() { return t("access.organizeWithout"); },
  },
  {
    id: "files",
    scopes: ["Files.ReadWrite.All", "Sites.Read.All", "Sites.Manage.All"],
    personalScopes: ["Files.ReadWrite.All"],
    workOnly: false,
    get label() { return t("access.files"); },
    get why() { return t("access.filesWhy"); },
    get without() { return t("access.filesWithout"); },
  },
  {
    id: "teams",
    scopes: ["Team.ReadBasic.All", "Channel.ReadBasic.All", "Channel.Create", "Channel.Delete.All", "ChannelMessage.Read.All", "ChannelMessage.Send", "ChannelMessage.ReadWrite", "Chat.ReadWrite"],
    workOnly: true,
    module: "chat",
    get label() { return t("access.teams"); },
    get why() { return t("access.teamsWhy"); },
    get without() { return t("access.teamsWithout"); },
  },
  {
    id: "company",
    scopes: ["Mail.ReadWrite.Shared", "Mail.Send.Shared", "Calendars.ReadWrite.Shared", "Contacts.ReadWrite.Shared", "TeamMember.ReadWrite.All"],
    workOnly: true,
    get label() { return t("access.company"); },
    get why() { return t("access.companyWhy"); },
    get without() { return t("access.companyWithout"); },
  },
];

/** Alle Rechte eines Arbeitskontos – genau die eine Liste, der die IT einmal zustimmt (graph/scopes.ts) */
export const WORK_SCOPES: readonly string[] = WORK;
/** Alle Rechte eines persönlichen Kontos */
export const PERSONAL_SCOPES: readonly string[] = PERSONAL;

export type AccountKind = "work" | "personal" | "none";

export interface AccessStatus {
  def: AccessDef;
  /**
   * ok = erteilt; user = fehlt, die Person stimmt selbst zu (persönliches Konto: neu anmelden); admin = wartet auf die
   * eine Freigabe der IT (Arbeitskonto); na = gibt es für dieses Konto nicht; off = Modul nicht genutzt
   */
  state: "ok" | "user" | "admin" | "na" | "off";
  missing: string[];
}

const norm = (x: string) => x.replace(/^https:\/\/graph\.microsoft\.com\//i, "").toLowerCase();
/** Breitere Berechtigung deckt die engere ab (Arbeitskonten bekommen z. B. Notes.ReadWrite.All statt Notes.ReadWrite) */
const BROADER: Record<string, string[]> = {
  "notes.readwrite": ["notes.readwrite.all"],
  "files.readwrite": ["files.readwrite.all"],
  "sites.read.all": ["sites.readwrite.all"],
  "channelmessage.read.all": ["channelmessage.readwrite.all"],
};

/** Stand je Gruppe aus den erteilten Berechtigungen des Kontos */
export function accessReport(s: Pick<State, "setup" | "graph">, granted: readonly string[], account: AccountKind): AccessStatus[] {
  const have = new Set(granted.map(norm));
  return ACCESS.map((def) => {
    if (def.module && !moduleOn(s, def.module)) return { def, state: "off" as const, missing: [] };
    if (account === "personal" && def.workOnly) return { def, state: "na" as const, missing: [] };
    const need = account === "personal" ? def.personalScopes ?? def.scopes : def.scopes;
    const missing = need.filter((x) => !have.has(norm(x)) && !(BROADER[norm(x)] ?? []).some((b) => have.has(b)));
    return { def, state: !missing.length ? ("ok" as const) : account === "personal" ? ("user" as const) : ("admin" as const), missing };
  });
}

/** Alles erteilt, was es für dieses Konto gibt */
export const fullAccess = (report: AccessStatus[]) => report.every((r) => r.state === "ok" || r.state === "na" || r.state === "off");
/** Gruppen, die auf die eine Freigabe der IT warten */
export const waitingForAdmin = (report: AccessStatus[]) => report.filter((r) => r.state === "admin");

/**
 * Erteilte Berechtigungen ohne echte Anmeldung (Beispieldaten): Beispielmandant = Arbeitskonto, alles erteilt, sobald
 * die Zustimmung eingetragen ist (eine Zustimmung, keine Stufen); davor nur das Konto.
 */
export function simulatedScopes(s: Pick<State, "setup">, local: boolean): string[] {
  if (local) return [];
  return s.setup?.consentAt ? [...WORK_SCOPES] : ["User.Read"];
}

export interface ConsentUrlInput {
  clientId: string;
  /** Mandant (Domain oder GUID); leer/common → organizations */
  tenant?: string;
  /** Anmeldedienst, Standard login.microsoftonline.com (Mock: eigener Host) */
  authorityHost?: string;
  /** registrierte Umleitungsadresse der App (Standard: `consentRedirect(clientId)`) */
  redirectUri?: string;
}

/**
 * Rücksprung nach der Admin-Zustimmung über den Link für die IT (Rückmeldung 20.11., Punkt 63: echte Seite statt localhost).
 * Seit 0.1.17 an: Florian hat die Adresse am 22.11.2026 in der App-Registrierung eingetragen, die Seite ist online
 * (ohne Eintrag lehnte Microsoft ab, AADSTS50011). Gegenstück für den Desktop: `CONSENT_PAGE_LIVE` in
 * src-tauri/src/auth/mod.rs (Test hält beide gleich). Die Zustimmung am eigenen Rechner (lokaler Empfänger,
 * `graph_auth_admin_consent`) bleibt immer auf localhost.
 */
export const CONSENT_PAGE_LIVE = true;
export const CONSENT_PAGE_URL = "https://bergwork.app/freigabe";
/** App-Registrierung von berg:work (release.config.json `graphClientId`); nur sie kennt die Freigabe-Seite */
export const BERGWORK_CLIENT_ID = "2dfbee8d-69e4-42d8-8d73-f3a5b8e0fdb3";
/**
 * Rücksprung des IT-Links: die Freigabe-Seite nur für die Registrierung von berg:work. Eine eigene Registrierung der
 * Firma (IT-Anleitung) kennt nur http://localhost – mit der Seite lehnte Microsoft ab (AADSTS50011).
 */
export const consentRedirect = (clientId: string = BERGWORK_CLIENT_ID): string => (CONSENT_PAGE_LIVE && clientId.toLowerCase() === BERGWORK_CLIENT_ID ? CONSENT_PAGE_URL : "http://localhost");

/** Adresse für die Administratorzustimmung (Microsoft identity platform v2.0, `/adminconsent`): die eine Liste für die ganze Firma */
export function adminConsentUrl(input: ConsentUrlInput): string {
  const tenant = !input.tenant || input.tenant === "common" || input.tenant === "consumers" ? "organizations" : input.tenant;
  const host = (input.authorityHost ?? "https://login.microsoftonline.com").replace(/\/$/, "");
  // `.default` = die Liste der App-Registrierung (= `WORK_SCOPES`, Florian trägt sie im Entra-Portal ein): kurz genug für
  // Mail und Zwischenablage. Die Zustimmung direkt in der App fragt die Liste ausdrücklich an (src-tauri/src/auth/oauth.rs)
  const q = new URLSearchParams({ client_id: input.clientId, scope: "https://graph.microsoft.com/.default", redirect_uri: input.redirectUri ?? consentRedirect(input.clientId) });
  return `${host}/${encodeURIComponent(tenant)}/v2.0/adminconsent?${q}`;
}

/** Client-ID wie eine Entra-App-ID (GUID) */
export const isClientId = (v: string | undefined) => !!v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v.trim());
