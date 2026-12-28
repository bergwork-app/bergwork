// Äußere Voraussetzungen, von denen berg:work abhängt, erkennt die App selbst (Rückmeldung 23.11.2026: die App muss
// Fehler selbst mitteilen und immer einen Weg anbieten, sie selbst zu beheben, ohne die Oberfläche oder die
// Einstellungen zu überladen). Jede Voraussetzung steht
// - beim Betroffenen dort, wo es klemmt, und gebündelt in der Aktivitätsanzeige,
// - bei dem, der sie beheben kann (Teambesitzer, Verwalter), ohne dass der Betroffene etwas tun muss,
// - mit genau einem Knopf, und verschwindet von selbst, sobald sie erfüllt ist.
// Nur, was wirklich abweicht; stimmt alles, steht nichts da (Team-Übersicht: eine Zeile). Rein, damit testbar.
// Liste aller Voraussetzungen und ihr Stand: interne Notiz voraussetzungen.

import { ohnePostfach } from "./ms-pruefung";
import type { ID, ISO, Person, State } from "./types";
import { canManageCompany, hasMsRole, isTeamOwner } from "./onboarding";
import { isSteward, noTeamChosen } from "./einrichtung";
import { companySetup } from "./workspace";
import { compareVersions, currentAppVersion } from "./doc-format";
import { lastSeen, myAad, newestApp, oldestApp, openRequest } from "./personen";
import { chatAnfragen } from "./anfragen-chat";

export type PrereqKind =
  /** ich bin nicht im Firmenteam (Planner, Kanäle, Team-Ablage gesperrt) */
  | "notInTeam"
  /** Aufträge warten, weil die Einrichtung kein Firmenteam hat (Plan anlegen) */
  | "noTeam"
  /** ein Kollege nutzt berg:work in dieser Einrichtung, ist aber nicht im Firmenteam */
  | "memberMissing"
  /** Teammitglieder nicht lesbar (TeamMember.Read.All fehlt): wer drin ist, weiß die App nicht */
  | "teamUnknown"
  /** ein Kollege nutzt eine ältere App-Fassung (bzw. eine vor 0.1.20, die sich nicht einträgt) */
  | "olderApp"
  /** ein Kollege nutzt eine neuere App-Fassung: selbst aktualisieren */
  | "newerApp"
  /** Firmenteam hat nur einen Besitzer (Microsoft empfiehlt mindestens zwei) */
  | "ownerSingle"
  /** Verwalter der Einrichtung ist nicht Besitzer des Firmenteams */
  | "stewardNotOwner"
  /** Hauptablage liegt in der Bibliothek eines anderen Teams als dem Firmenteam */
  | "storageTeam"
  /** Projektkanal liegt in einem anderen Team als dem Firmenteam */
  | "channelTeam"
  /** bei einem Kollegen ist die Hauptablage nicht synchronisiert */
  | "notSynced"
  // ---- 0.1.21
  /** auf diesem Gerät ist die Hauptablage nicht synchronisiert */
  | "selfNotSynced"
  /** ich komme nicht an die Hauptablage (403) */
  | "noStorageAccess"
  /** ich habe keinen Zugriff auf das Firmenpostfach */
  | "mailboxDenied"
  /** Kalender von Kollegen, die ich sehen will, sind nicht freigegeben */
  | "calendarDenied"
  /** ein Kollege bittet mich (Teams) um Zugriff auf die Hauptablage */
  | "storageRequest"
  /** ein Kollege bittet mich, meinen Kalender freizugeben */
  | "calendarRequest"
  /** ein Kollege bittet mich um Zugriff auf das Firmenpostfach */
  | "mailboxRequest"
  /** ein Kollege kommt an Planner-Pläne nicht (Plan außerhalb des Firmenteams bzw. nicht freigegeben) */
  | "planBlocked";

export interface Prereq {
  /** stabil je Ursache (Schlüssel für Anzeige und „erledigt“) */
  id: string;
  kind: PrereqKind;
  /** wo: Aktivitätsanzeige (klemmt gerade) und/oder Team-Übersicht der Einrichtung */
  activity: boolean;
  /** betroffene Person (Entra-ID, Anzeige) */
  aad?: string;
  personId?: ID;
  name?: string;
  email?: string;
  team?: string;
  teamId?: string;
  /** „Aufnahme anfragen“: wer die Teams-Nachricht bekommt (Teambesitzer laut Mitarbeiterliste, sonst der Verwalter) */
  owners?: string[];
  /** wartende Aufträge */
  count?: number;
  /** Teammitglieder darf die App selbst schreiben (TeamMember.ReadWrite.All erteilt); false = nur über Teams */
  write?: boolean;
  /** ich kann es selbst beheben (z. B. Firmenteam wählen als Verwalter) */
  self?: boolean;
  /** Letzte Prüfung (domain/ms-pruefung.ts): Grund in Büro-Sprache, z. B. „nur Frei/Gebucht freigegeben“ */
  pruefung?: import("./ms-pruefung").MsPruefung;
  /** „Neu prüfen“ prüft diese Kennungen live (graph/ms-pruefen.ts) */
  pruefIds?: string[];
  /** Anfrage gestellt am (eigene bzw. des Kollegen) */
  requested?: ISO;
  /** App-Fassung des Kollegen ("" = vor 0.1.20) */
  app?: string;
  /** betroffene Projekte */
  projects?: ID[];
  /** betroffene Personen (Kalender) bzw. Plan-IDs */
  people?: ID[];
  plans?: string[];
  /** Adresse (Firmenpostfach) bzw. Ort (Hauptablage) */
  address?: string;
  /** Teams-Nachricht, auf die sich die Bitte bezieht (Erledigt) */
  messageId?: ID;
  /** Bitte schon geschickt am */
  sent?: ISO;
}

const DAY = 86_400_000;

/** Firmenteam der Einrichtung, wie dieses Gerät es kennt */
export function companyTeam(s: State): { id?: string; name: string; none: boolean } {
  const setup = companySetup(s);
  if (noTeamChosen(s)) return { name: "", none: true };
  const id = setup.teamId ?? s.graph?.docs?.team?.id;
  const name = s.graph?.joinedTeams?.find((x) => x.id === id)?.name ?? s.graph?.tasksAccess?.team ?? s.company.teamName ?? "";
  return { id, name, none: false };
}

/** Bin ich im Firmenteam? `null` = unbekannt (Teamliste nicht gelesen, kein Team) */
export function inCompanyTeam(s: State): boolean | null {
  const team = companyTeam(s);
  if (team.none || !team.id) return null;
  if (s.graph?.tasksAccess?.read === "notMember") return false;
  const joined = s.graph?.joinedTeams;
  if (!joined) return null;
  return joined.some((x) => x.id === team.id);
}

/** Teammitglieder (Entra-ID → Rolle), wenn vollständig bekannt (gelesen oder aus der Mitarbeiterliste) */
export function teamMembers(s: State): Map<string, "owner" | "member"> | null {
  if (!s.graph?.teamRolesAt) return null;
  const out = new Map<string, "owner" | "member">();
  for (const p of s.people) {
    if (!p.graph?.id) continue;
    if (hasMsRole(p, "team-owner")) out.set(p.graph.id, "owner");
    else if (hasMsRole(p, "team-member")) out.set(p.graph.id, "member");
  }
  return out;
}

/** Kann ich Mitglieder und Besitzer des Firmenteams ändern (Teambesitzer, Globaler Admin) bzw. bin ich Verwalter? */
export function canFixTeam(s: State): boolean {
  const user = s.people.find((p) => p.id === s.me);
  return isTeamOwner(user) || hasMsRole(user, "global-admin") || isSteward(s) || canManageCompany(user, s);
}

export interface Colleague {
  aad: string;
  name: string;
  email: string;
  person?: Person;
  /** verbunden (Beitrittsmarke) bzw. in personen.json eingetragen */
  joined: boolean;
}

/** Wer berg:work in dieser Einrichtung nutzt (Beitrittsmarken, personen.json), ohne mich */
export function bergworkUsers(s: State): Colleague[] {
  const me = myAad(s);
  const ids = new Set<string>([...(s.graph?.joined?.ids ?? []), ...Object.keys(s.graph?.personen?.people ?? {})]);
  const out: Colleague[] = [];
  for (const aad of ids) {
    if (!aad || aad === me) continue;
    const entry = s.graph?.personen?.people[aad];
    const person = s.people.find((p) => p.graph?.id === aad) ?? (entry?.email ? s.people.find((p) => !!p.email && p.email.toLowerCase() === entry.email) : undefined);
    out.push({ aad, name: person?.name || entry?.name || entry?.email || "", email: person?.email || entry?.email || "", person, joined: true });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Eigene offene Anfrage (Datei bzw. dieses Gerät) */
export function myRequest(s: State): ISO | undefined {
  const team = companyTeam(s);
  const local = s.graph?.teamRequest;
  if (local && (!team.id || local.teamId === team.id)) return local.at;
  const me = myAad(s);
  return (me && openRequest(s.graph?.personen?.people[me], team.id)?.at) || undefined;
}

/**
 * Alle Voraussetzungen, die gerade abweichen (für mich als Betroffenen bzw. als den, der sie beheben kann). Leer =
 * alles in Ordnung. `now` für „zuletzt gesehen“.
 */
export function prerequisites(s: State, now = Date.now()): Prereq[] {
  if (!s.signedIn || !s.graph?.account) return [];
  const out: Prereq[] = [];
  const team = companyTeam(s);
  const waits = s.graph?.waits ?? {};

  // ---- ich selbst
  if (inCompanyTeam(s) === false) out.push({ id: `notInTeam:${team.id}`, kind: "notInTeam", activity: true, team: team.name, teamId: team.id, count: waits.member || undefined, requested: myRequest(s), owners: requestOwners(s) });
  if (waits.team) out.push({ id: "noTeam", kind: "noTeam", activity: true, count: waits.team, ...(canManageCompany(s.people.find((p) => p.id === s.me), s) ? { self: true } : {}) });

  // ---- eigene Rechte und Geräte (0.1.21)
  const sent = s.graph?.requestsSent ?? {};
  const main = companySetup(s).projectsStorage;
  // dieselbe Lage meldet der Dateiabgleich als Hinweis `ablage:lokal` (platform/sync-scopes.ts): eine Ursache, ein Hinweis
  // (#368) – hier nicht noch einmal in der Aktivitätsanzeige
  if (s.graph?.thisDevice?.synced === false && main?.kind !== "network") out.push({ id: "selfNotSynced", kind: "selfNotSynced", activity: false, self: true });
  if (s.graph?.storageDenied) out.push({ id: "noStorageAccess", kind: "noStorageAccess", activity: true, address: main?.url, sent: sent["storage:"], pruefIds: ["ablage"] });
  const box = companySetup(s).companyMailbox;
  // Prüfstelle (domain/ms-pruefung.ts, Kennungen `postfach:` / `kalender:` + Adresse): Ergebnis mit Microsoft-Code
  const checks = s.graph?.msChecks ?? {};
  const boxAddress = box?.kind === "mailbox" && box.address ? box.address.toLowerCase() : "";
  const probe = boxAddress ? checks[`postfach:${boxAddress}`] : undefined;
  if (probe && !probe.ok && !probe.temp && probe.status !== 404 && probe.status !== 400) out.push({ id: `mailboxDenied:${boxAddress}`, kind: "mailboxDenied", activity: true, address: box!.address, sent: sent[`mailbox:${boxAddress}`], pruefung: probe, pruefIds: [`postfach:${boxAddress}`] });
  // Konten ohne Exchange-Postfach haben keinen Kalender, den jemand freigeben könnte (#203): kein Hinweis
  const deniedCal = Object.entries(s.graph?.calendarAccess ?? {}).filter(([, a]) => a === "denied").map(([id]) => id).filter((id) => s.people.some((p) => p.id === id && p.id !== s.me && !ohnePostfach(s, p.email)));
  if (deniedCal.length) {
    const emails = deniedCal.sort().map((id) => s.people.find((p) => p.id === id)?.email?.toLowerCase() ?? "").filter(Boolean);
    out.push({ id: `calendarDenied:${deniedCal.join(",")}`, kind: "calendarDenied", activity: true, people: deniedCal, name: deniedCal.map((id) => s.people.find((p) => p.id === id)?.name ?? "").filter(Boolean).join(", "), sent: deniedCal.map((id) => sent[`calendar:${id}`]).filter(Boolean).sort()[0], pruefung: emails.length === 1 ? checks[`kalender:${emails[0]}`] : undefined, pruefIds: emails.map((e) => `kalender:${e}`) });
  }
  // Bitten anderer an mich (Teams-Nachricht, auch ohne personen.json)
  for (const r of chatAnfragen(s, now)) {
    const p = s.people.find((x) => x.id === r.from);
    const who = { aad: p?.graph?.id, personId: r.from, name: p?.name ?? "", email: p?.email ?? "", messageId: r.messageId, requested: r.at };
    if (r.art === "calendar") out.push({ id: `calendarRequest:${r.from}`, kind: "calendarRequest", activity: true, ...who });
    else if (r.art === "storage" && canFixTeam(s)) out.push({ id: `storageRequest:${r.from}`, kind: "storageRequest", activity: true, ...who, address: main?.url });
    else if (r.art === "mailbox" && canFixTeam(s)) out.push({ id: `mailboxRequest:${r.from}`, kind: "mailboxRequest", activity: true, ...who, address: box?.address });
  }

  const own = currentAppVersion();
  const users = bergworkUsers(s);
  const people = s.graph?.personen?.people ?? {};
  if (own) {
    const newer = users.map((u) => ({ u, app: newestApp(people[u.aad]) })).filter((x) => x.app && compareVersions(x.app, own) > 0 && now - Date.parse(lastSeen(people[x.u.aad]) ?? "1970") < 30 * DAY);
    if (newer.length) {
      const top = newer.sort((a, b) => compareVersions(b.app, a.app))[0]!;
      out.push({ id: `newerApp:${top.app}`, kind: "newerApp", activity: true, aad: top.u.aad, name: top.u.name, app: top.app });
    }
  }

  // ---- was ich für andere beheben kann (Teambesitzer, Verwalter)
  const fixer = canFixTeam(s);
  if (!fixer || team.none) return out;
  const members = teamMembers(s);
  if (team.id && !members && inCompanyTeam(s) !== false) out.push({ id: "teamUnknown", kind: "teamUnknown", activity: false, team: team.name, teamId: team.id });
  // Bitte um Aufnahme per Teams (Kollege konnte personen.json nicht schreiben): wie eine Anfrage in der Datei
  const chatTeam = new Map(chatAnfragen(s, now).filter((r) => r.art === "team").map((r) => [s.people.find((p) => p.id === r.from)?.graph?.id ?? "", r] as const));
  for (const [aad, r] of chatTeam) {
    if (!aad || users.some((u) => u.aad === aad)) continue;
    const p = s.people.find((x) => x.id === r.from);
    users.push({ aad, name: p?.name ?? "", email: p?.email ?? "", person: p, joined: false });
  }
  for (const u of users) {
    const entry = people[u.aad];
    const fromChat = chatTeam.get(u.aad);
    const request = openRequest(entry, team.id) ?? (fromChat ? { kind: "team" as const, teamId: team.id ?? "", at: fromChat.at } : null);
    const blockedPlans = entry?.blocked?.plans?.length && now - Date.parse(entry.blocked.at) < 30 * DAY ? entry.blocked.plans : [];
    if (blockedPlans.length && !(members && !members.has(u.aad))) out.push({ id: `planBlocked:${u.aad}`, kind: "planBlocked", activity: true, aad: u.aad, personId: u.person?.id, name: u.name, email: u.email, plans: blockedPlans, count: blockedPlans.length });
    // fehlt im Team: Teammitglieder bekannt und er nicht drin; ohne Kenntnis nur, wer selbst angefragt hat
    const missing = team.id && (members ? !members.has(u.aad) : !!request);
    if (missing) out.push({ id: `memberMissing:${u.aad}`, kind: "memberMissing", activity: true, aad: u.aad, personId: u.person?.id, name: u.name, email: u.email, team: team.name, teamId: team.id, requested: request?.at });
    const oldest = oldestApp(entry, now);
    if (own && oldest && compareVersions(oldest, own) < 0) out.push({ id: `olderApp:${u.aad}:${oldest}`, kind: "olderApp", activity: true, aad: u.aad, personId: u.person?.id, name: u.name, email: u.email, app: oldest });
    else if (!entry?.devices) out.push({ id: `olderApp:${u.aad}:?`, kind: "olderApp", activity: false, aad: u.aad, personId: u.person?.id, name: u.name, email: u.email, app: "" });
    const devices = Object.values(entry?.devices ?? {}).filter((d) => now - Date.parse(d.seen) < 30 * DAY && d.synced === false);
    if (devices.length && companySetup(s).projectsStorage?.kind !== "network") out.push({ id: `notSynced:${u.aad}`, kind: "notSynced", activity: false, aad: u.aad, personId: u.person?.id, name: u.name, email: u.email, count: devices.length });
  }
  if (members && team.id) {
    const owners = [...members.values()].filter((r) => r === "owner").length;
    if (owners === 1) out.push({ id: "ownerSingle", kind: "ownerSingle", activity: false, team: team.name, teamId: team.id });
    const steward = s.setup?.steward;
    const sp = steward && s.people.find((p) => p.id === steward.id || (!!steward.email && p.email?.toLowerCase() === steward.email.toLowerCase()));
    if (sp?.graph?.id && members.get(sp.graph.id) !== "owner") out.push({ id: `stewardNotOwner:${sp.graph.id}`, kind: "stewardNotOwner", activity: false, aad: sp.graph.id, personId: sp.id, name: sp.name, email: sp.email, team: team.name, teamId: team.id });
  }
  // Hauptablage liegt in der Bibliothek eines anderen eigenen Teams
  const storage = companySetup(s).projectsStorage;
  const storageTeam = storage?.driveId ? s.graph?.joinedTeams?.find((x) => x.driveId === storage.driveId) : undefined;
  if (team.id && storageTeam && storageTeam.id !== team.id) out.push({ id: `storageTeam:${storageTeam.id}`, kind: "storageTeam", activity: false, team: storageTeam.name, teamId: storageTeam.id });
  // Projektkanäle in einem anderen Team
  if (team.id) {
    const wrong = s.channels.filter((c) => c.kind === "channel" && c.projectId && c.graph?.extra?.teamId && c.graph.extra.teamId !== team.id && !s.projects.find((p) => p.id === c.projectId)?.archived).map((c) => c.projectId!);
    if (wrong.length) out.push({ id: "channelTeam", kind: "channelTeam", activity: false, team: team.name, teamId: team.id, projects: [...new Set(wrong)] });
  }
  return out;
}

/** Was in der Aktivitätsanzeige steht (klemmt gerade) */
export const activePrereqs = (s: State, now = Date.now()) => prerequisites(s, now).filter((p) => p.activity);

/** Kurzfassung der Team-Übersicht: Besitzer, Mitglieder, ob alle Kollegen drin sind (null = unbekannt) */
/** Empfänger von „Aufnahme anfragen“ (wie graph/personen-sync.ts `teamOwnersFor`): Teambesitzer, sonst der Verwalter */
function requestOwners(s: State): string[] | undefined {
  const me = s.people.find((p) => p.id === s.me)?.graph?.id;
  const roster = s.graph?.roster;
  const owners = roster?.source === "team" ? roster.members.filter((m) => m.role === "owner" && m.aad && m.aad !== me).map((m) => m.name || m.email) : [];
  if (owners.length) return owners;
  const st = s.setup?.steward ?? s.setup?.origin;
  return st?.name || st?.email ? [st.name || st.email!] : undefined;
}

export function teamSummary(s: State): { team: string; owners: number | null; members: number | null; allIn: boolean | null } {
  const team = companyTeam(s);
  const members = teamMembers(s);
  const users = bergworkUsers(s);
  return {
    team: team.name,
    owners: members ? [...members.values()].filter((r) => r === "owner").length : null,
    members: members ? members.size : null,
    allIn: members ? users.every((u) => members.has(u.aad)) : null,
  };
}
