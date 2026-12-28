// Einrichtung (Einstellungsdialoge, Onboarding): Microsoft-Rollen als Text, Rechte bearbeiten, Admin-Zustimmung,
// Hauptablage, Schritte und Abschluss der Einrichtung, Postfächer/Kalender einbeziehen. Nur von nachgeladenen Ansichten
// gebraucht – deshalb getrennt von domain/onboarding.ts (das liegt im Startpfad: Rechte, persönliche Einrichtung).

import { deriveCompanyStorage } from "./company-storage";
import type { CompanySetup, ID, Mailbox, MsRole, Person, RightPolicy, State, StorageLocation } from "./types";
import { tenantLabel, companySetup, currentDevice, oneDriveStorage, sharePointLibrary, syncState } from "./workspace";
import { canManageCompany, confirmOneDrive, ensureSetup, hasMsRole as has, hasRight, personalSetupOf, updatePersonalSetup, type BergworkRight } from "./onboarding";
import { archiveFolder, companyFolder, documentsLibrary, projectsFolder, t } from "../i18n";
import { resolvePersonIds } from "./person-ref";

export const MS_ROLE_LABEL: Record<MsRole, string> = {
  get "global-admin"() { return t("setup.globalAdministrator"); },
  get "privileged-role-admin"() { return t("setup.privilegedRoleAdministrator"); },
  get "app-admin"() { return t("setup.applicationAdministrator"); },
  get "exchange-admin"() { return t("setup.exchangeAdministrator"); },
  get "sharepoint-admin"() { return t("setup.sharepointAdministrator"); },
  get "teams-admin"() { return t("setup.teamsAdministrator"); },
  get "team-owner"() { return t("setup.teamOwner"); },
  get "team-member"() { return t("setup.teamMember"); },
  get "shared-mailbox-full-access"() { return t("setup.fullAccessToCompanyMailbox"); },
  get "shared-mailbox-send-as"() { return t("setup.sendAsCompanyMailbox"); },
};

/** Darf die Admin-Zustimmung für Bergwork erteilen (inkl. Microsoft-Graph-Anwendungsberechtigungen) */
export const canConsent = (p: Person | undefined) => has(p, "global-admin", "privileged-role-admin");

export const RIGHT_LABEL: Record<BergworkRight, string> = { get createProjects() { return t("setup.createProjects"); }, get editTemplates() { return t("setup.editTemplates"); } };
export function rightHolders(s: State, right: BergworkRight): Person[] {
  return s.people.filter((p) => hasRight(s, right, p.id));
}

export function setRightPolicy(s: State, right: BergworkRight, policy: RightPolicy) {
  const setup = ensureSetup(s);
  if (right === "createProjects") setup.createProjects = policy;
  else setup.editTemplates = policy;
}

export function toggleRightPerson(s: State, right: BergworkRight, userId: ID, on: boolean) {
  const setup = ensureSetup(s);
  const key = right === "createProjects" ? "createProjectsIds" : "editTemplatesIds";
  const list = setup[key].filter((x) => x !== userId);
  setup[key] = on ? [...list, userId] : list;
}

export const ADMIN_LINKS = {
  entraApps: "https://entra.microsoft.com/#view/Microsoft_AAD_IAM/StartboardApplicationsMenuBlade/~/AppAppsPreview",
  entraRoles: "https://entra.microsoft.com/#view/Microsoft_AAD_IAM/AllRolesBlade",
  adminCenter: "https://admin.microsoft.com/",
  teamsAdmin: "https://admin.teams.microsoft.com/teams/manage",
  exchangeMailboxes: "https://admin.exchange.microsoft.com/#/mailboxes",
  myAccount: "https://myaccount.microsoft.com/",
} as const;

/**
 * SharePoint Admin Center: aus der echten SharePoint-Adresse der Projektablage (`firma.sharepoint.com` →
 * `firma-admin.sharepoint.com`), sonst aus einem `….onmicrosoft.com`-Mandanten, sonst das Microsoft 365 Admin Center –
 * nie aus einem geratenen Beispielnamen (#373)
 */
export function sharePointAdmin(s: State): string {
  const host = (() => {
    try {
      return new URL(companySetup(s).projectsStorage?.url ?? "").hostname;
    } catch {
      return "";
    }
  })();
  const sp = /^([a-z0-9-]+?)(?:-my)?\.sharepoint\.com$/i.exec(host)?.[1];
  const tenant = /^([a-z0-9-]+)\.onmicrosoft\.com$/i.exec(tenantLabel(s))?.[1];
  const name = sp && (!s.graph?.account || !/^contoso/i.test(sp)) ? sp : tenant;
  return name ? `https://${name}-admin.sharepoint.com/` : ADMIN_LINKS.adminCenter;
}

export function updateSetup(s: State, patch: Partial<CompanySetup>) {
  Object.assign(ensureSetup(s), patch);
}

/** Admin-Zustimmung (simuliert). Ohne passende Microsoft-Rolle: Grund als Text. */
export function grantConsent(s: State, userId: ID = s.me, now = new Date()): string | null {
  const p = s.people.find((x) => x.id === userId);
  if (!canConsent(p)) return t("setup.onlyAGlobalAdministratorOr");
  const setup = ensureSetup(s);
  setup.consentAt = now.toISOString();
  setup.consentBy = userId;
  s.sync.push({ id: `sync-consent-${now.getTime()}`, at: setup.consentAt, direction: "provision", text: t("setup.adminConsentGrantedForBergwork", { name: p!.name }) });
  return null;
}

export function revokeConsent(s: State) {
  const setup = ensureSetup(s);
  delete setup.consentAt;
  delete setup.consentBy;
  delete setup.completedAt;
}

/** Hauptablage wählen; bestehende Projektordner bleiben, wo sie sind */
export function setProjectsStorage(s: State, storage: StorageLocation) {
  ensureSetup(s).projectsStorage = { ...storage, path: storage.path.replace(/^\/+|\/+$/g, "") };
  // ohne eigene Unternehmensablage folgt sie der Hauptablage
  deriveCompanyStorage(s);
}

export type StepState = "done" | "open" | "blocked";

export interface SetupStep<K extends string = string> {
  key: K;
  label: string;
  state: StepState;
}

export type CompanyStep = "account" | "storage" | "team" | "modules" | "rights" | "attachments" | "work";

export function companySteps(s: State): SetupStep<CompanyStep>[] {
  const setup = companySetup(s);
  const consent = !!setup.consentAt;
  // Admin-Zustimmung ist optional (nur für Kanalverlauf, Kanal anlegen, Teamrollen – domain/access.ts): nichts sperren
  const after = (ok: boolean): StepState => (ok ? "done" : "open");
  const finished = !!setup.completedAt;
  return [
    { key: "account", label: "Microsoft 365", state: consent ? "done" : "open" },
    { key: "storage", label: t("common.mainStorage"), state: after(finished || !!s.setup) },
    { key: "team", label: t("setup.teamAndMailbox"), state: after(finished || (!!s.company.teamName && !!s.company.sharedMailboxId)) },
    { key: "modules", label: t("modules.title"), state: after(finished || !!s.setup?.modules) },
    { key: "rights", label: t("setup.permissions"), state: after(finished) },
    { key: "attachments", label: t("common.emailAttachments"), state: after(finished) },
    { key: "work", label: t("work.title"), state: after(finished) },
  ];
}

export function completeCompanySetup(s: State, userId: ID = s.me, now = new Date()): string | null {
  const saved = ensureSetup(s);
  saved.completedAt = now.toISOString();
  saved.completedBy = userId;
  return null;
}

/** SharePoint-Bibliotheken des Mandanten zur Auswahl der Hauptablage (in echt per Graph gelesen) */
/** Gewählte Bibliothek im Neu-Dialog: die Hauptablage samt Unterordner, sonst die Bibliothek der Liste (Audit Projekte P3) */
export function libraryForUrl(s: State, url: string): StorageLocation {
  const main = companySetup(s).projectsStorage;
  return url === main.url ? main : tenantLibraries(s).find((l) => l.url === url) ?? main;
}

export function tenantLibraries(s: State): StorageLocation[] {
  const current = companySetup(s).projectsStorage;
  // Echter Betrieb: die Ablagen der Teams des Kontos mit ihrer echten Adresse (graph/pull.ts teamDrives)
  const real = (s.graph?.joinedTeams ?? []).filter((x) => x.driveUrl).map((x): StorageLocation => ({ kind: "sharepoint", site: x.name, library: x.driveName || documentsLibrary(), path: "", url: x.driveUrl! }));
  // Echter Betrieb: nie erfundene Bibliotheken (gab es nicht → 404, Bürotest 20.11.); leer ist ok – dann Ordnerwahl/Link
  if (real.length || s.graph?.account) {
    // die bisher gewählte Ablage bleibt wählbar – nicht aber der geratene Standard, solange niemand gewählt hat
    const chosen = !!s.setup?.completedAt || !!s.graph?.docs?.setup;
    if (chosen && current.kind === "sharepoint" && !real.some((l) => l.url === current.url)) real.unshift({ ...current, path: "" });
    return real;
  }
  const list = [sharePointLibrary(s, projectsFolder()), sharePointLibrary(s, companyFolder()), sharePointLibrary(s, s.company.teamName), sharePointLibrary(s, projectsFolder(), archiveFolder())];
  if (current.kind === "sharepoint" && !list.some((l) => l.url === current.url)) list.unshift({ ...current, path: "" });
  return list;
}

/**
 * Wahl der Hauptablage (Einrichtungsschritt und Unternehmenseinstellungen): SharePoint-Bibliotheken, dann das eigene
 * OneDrive; ein Netzlaufwerk kommt über die Ordnerwahl dazu (`networkStorage`)
 */
export function mainStorageChoices(s: State): StorageLocation[] {
  return [...tenantLibraries(s), oneDriveStorage(s, s.me)];
}

/** Ist `loc` die gewählte Hauptablage (Unterordner zählt nicht)? */
export function isMainStorage(s: State, loc: StorageLocation): boolean {
  const cur = companySetup(s).projectsStorage;
  return loc.kind === cur.kind && loc.url === cur.url;
}

/** Hauptablage wählen; der Unterordner bleibt, wenn es dieselbe Bibliothek ist */
export function chooseMainStorage(s: State, loc: StorageLocation) {
  setProjectsStorage(s, { ...loc, path: isMainStorage(s, loc) ? companySetup(s).projectsStorage.path : loc.path });
}

/** Netzlaufwerk aus einem gewählten Ordner (`\\server\freigabe\pfad` bzw. Einhängepunkt) */
export function networkStorage(path: string): StorageLocation {
  const unc = path.match(/^[\\/]{2}([^\\/]+)[\\/]+([^\\/]+)[\\/]*(.*)$/);
  if (unc) return { kind: "network", site: unc[1]!, library: unc[2]!, path: unc[3]!.replace(/\\/g, "/").replace(/\/+$/, ""), url: path };
  const parts = path.replace(/\\/g, "/").replace(/\/+$/, "").split("/").filter(Boolean);
  const name = parts.pop() ?? path;
  return { kind: "network", site: parts.join("/") || "/", library: name, path: "", url: path };
}


/** Einbezogene Postfächer (eigenes immer dabei) */
export function includedMailboxIds(s: State, userId: ID = s.me): ID[] {
  const own = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === userId)?.id;
  // Leere Liste: bis 0.1.19 still angelegt (Downloads, Überordner) – nie eine Wahl, denn das eigene Postfach ist immer
  // dabei und `toggleMailbox` speichert es mit. Es gilt der Standard (Firmenpostfach einbezogen), wie ohne Einrichtung.
  const saved = s.personalSetup?.[userId]?.mailboxIds;
  return Array.from(new Set([...(own ? [own] : []), ...(saved?.length ? saved : s.mailboxes.filter((m) => m.kind === "shared").map((m) => m.id))]));
}

/**
 * Firmenpostfach im echten Betrieb: lesbar, sobald der eigene Abgleich es gelesen hat (Graph-Kennung am Postfach) –
 * Microsoft verrät nicht, wer sonst Vollzugriff hat (Exchange-Rechte sind ohne Admin nicht lesbar). Jede Person prüft
 * beim eigenen Abgleich selbst (Audit Personen P2-9: vorher stand im echten Betrieb immer „niemand“).
 */
export const sharedMailboxRead = (s: State, box: Mailbox) => !!s.graph && box.kind === "shared" && !!box.graph?.id;

/** Wer hat Vollzugriff aufs Firmenpostfach? Demo: aus den Rollen; echt: ich, wenn gelesen – andere unbekannt */
export function mailboxAccess(s: State, box: Mailbox): { people: Person[]; othersUnknown: boolean } {
  if (!s.graph) return { people: s.people.filter((p) => has(p, "shared-mailbox-full-access")), othersUnknown: false };
  const me = s.people.find((p) => p.id === s.me);
  return { people: me && sharedMailboxRead(s, box) ? [me] : [], othersUnknown: true };
}

/** Postfächer, die jemand einbeziehen kann: eigenes + Firmenpostfach bei Vollzugriff (echt: wenn gelesen) */
export function availableMailboxes(s: State, userId: ID = s.me): Mailbox[] {
  const p = s.people.find((x) => x.id === userId);
  const shared = (m: Mailbox) => (s.graph ? userId === s.me && sharedMailboxRead(s, m) : !p?.msRoles || has(p, "shared-mailbox-full-access"));
  return s.mailboxes.filter((m) => (m.kind === "personal" && m.ownerId === userId) || (m.kind === "shared" && shared(m)));
}

export function toggleMailbox(s: State, mailboxId: ID, on: boolean, userId: ID = s.me) {
  const own = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === userId)?.id;
  if (mailboxId === own && !on) return;
  // vom wirksamen Stand aus (mit eigenem Postfach): eine gespeicherte Wahl ist so nie leer
  const cur = includedMailboxIds(s, userId).filter((x) => x !== mailboxId);
  updatePersonalSetup(s, { mailboxIds: on ? [...cur, mailboxId] : cur }, userId);
}

export function toggleCalendar(s: State, personId: ID, on: boolean, userId: ID = s.me) {
  if (personId === userId && !on) return;
  // Einträge eines anderen Geräts unter der Adress-ID gleich mit auf die gemeinsame ID bringen (domain/person-ref.ts);
  // ohne `calendarIds` (Eintrag aus einem anderen Einrichtungsschritt bzw. einer älteren einstellungen.json) warf das
  // – Einblenden in der Kalenderleiste band den Kalender dann nie ein (E2E ms-pruefen, 24.11.2026)
  const cur = resolvePersonIds(s, personalSetupOf(s, userId).calendarIds ?? []).filter((x) => x !== personId);
  updatePersonalSetup(s, { calendarIds: on ? [...cur, personId] : cur }, userId);
}

export type PersonalStepKey = "account" | "onedrive" | "sync" | "mail" | "time";

export function personalSteps(s: State, mobile: boolean, userId: ID = s.me): SetupStep<PersonalStepKey>[] {
  const setup = personalSetupOf(s, userId);
  const sync = syncState(currentDevice(s, mobile), companySetup(s).projectsStorage);
  const done = !!setup.completedAt;
  return [
    { key: "account", label: t("common.account"), state: s.signedIn ? "done" : "open" },
    { key: "onedrive", label: "OneDrive", state: setup.oneDriveConfirmed ? "done" : "open" },
    { key: "sync", label: mobile ? t("common.thisDevice") : t("common.sync"), state: sync === "missing" ? "open" : "done" },
    { key: "mail", label: t("setup.mailboxesAndCalendars"), state: done ? "done" : "open" },
    { key: "time", label: t("work.workingTime"), state: done ? "done" : "open" },
  ];
}

export function completePersonalSetup(s: State, userId: ID = s.me, now = new Date()) {
  confirmOneDrive(s, userId);
  // Beginn mit berg:work nur beim ersten Abschluss (Mails davor gelten auf Wunsch als erledigt, domain/selectors.ts)
  updatePersonalSetup(s, { completedAt: now.toISOString(), since: s.personalSetup?.[userId]?.since ?? now.toISOString() }, userId);
}

/** Muss eine Einrichtung gezeigt werden? (Unternehmen nur für Admins/Team-Besitzer) */
export function needsOnboarding(s: State, userId: ID = s.me): "company" | "personal" | null {
  const p = s.people.find((x) => x.id === userId);
  if (!companySetup(s).completedAt && canManageCompany(p)) return "company";
  if (!s.personalSetup?.[userId]?.completedAt) return "personal";
  return null;
}

