// Einrichtung: einmalig fürs Unternehmen (Admin/Chef) und je Mitarbeiter. Rollen kommen aus Microsoft 365,
// Bergwork ergänzt nur „darf Projekte anlegen“ und „darf Vorlagen ändern“. Siehe docs/ROLLEN.md.
// Hier nur, was auch der Startpfad braucht (Rechte, persönliche Einrichtung); Einrichtungsschritte, Admin-Zustimmung,
// Rollen-Texte für die Dialoge stehen in onboarding-setup.ts.

import type { CompanySetup, ID, MsRole, Person, PersonalSetup, RightPolicy, State } from "./types";
import { companySetup, oneDriveStorage, setRootStorage } from "./workspace";
import { t } from "../i18n";
import { moduleOn } from "./modules";
import { ensurePersonalSetup, updatePersonalSetup } from "./personal-setup";

// ---------------------------------------------------------------- Microsoft-Rollen

export const hasMsRole = (p: Person | undefined, ...r: MsRole[]) => (p?.msRoles ?? []).some((x) => r.includes(x));
const has = hasMsRole;

/**
 * Darf die Unternehmenseinrichtung ändern: Team-Besitzer (besitzen Team und Projekt-Site) oder Globale Admins.
 * Mit `s`: Sind die Teamrollen (noch) nicht gelesen – kein gemeinsames Team gefunden oder die IT hat
 * TeamMember.Read.All nicht freigegeben –, weiß niemand, wer Besitzer ist; dann darf jeder Angemeldete einrichten,
 * sonst könnte es niemand (Bürotest 20.11.2026). Was jemand in SharePoint/Teams darf, regelt Microsoft 365 trotzdem.
 */
export const canManageCompany = (p: Person | undefined, s?: State) => {
  // Einrichtung mit Verwalter (domain/einrichtung.ts): bis zur Übernahme nur die einrichtende Person, danach die
  // übernehmende und alle mit Chef-Rolle (Rückmeldung 20.11.: von Mitarbeiter übernehmen)
  const steward = s?.setup?.steward;
  if (steward && p) {
    const same = p.id === steward.id || (!!p.email && !!steward.email && p.email.toLowerCase() === steward.email.toLowerCase());
    if (same) return true;
    // Mitverwalter (Rückmeldung 21.11.: Chef benennt sie) dürfen ändern
    if (isCoSteward(s!, p)) return true;
    // Verwalter nicht mehr im Team (Teammitglieder gelesen, Prüfung 20.11.2026 Befund 8): Chef-Rolle darf; ist keine
    // Chef-Rolle mehr bekannt, darf jeder – sonst könnte niemand mehr etwas ändern
    if (stewardGone(s!)) return has(p, "global-admin", "team-owner") || !s!.people.some((x) => has(x, "global-admin", "team-owner"));
    return steward.via === "setup" ? false : has(p, "global-admin", "team-owner");
  }
  // Echter Betrieb, Einrichtung ohne Verwalter (älterer Stand vor 0.1.11): niemand hat übernommen – jeder darf
  // einrichten; wer die Hauptablage bestätigt, wird Verwalter (Rückmeldung 20.11.: von Mitarbeiter übernehmen)
  if (s?.graph?.account && p && !s.setup?.origin) return true;
  return has(p, "global-admin", "team-owner") || (!!s && !!p && (rolesUnknown(s) || !s.people.some((x) => has(x, "global-admin", "team-owner"))));
};

/**
 * Verwalter der Einrichtung ist nicht mehr da: Die Teammitglieder wurden vollständig gelesen (`graph.teamRolesAt`) und
 * er ist nicht darunter. Ohne gelesene Mitglieder (Admin-Freigabe fehlt) weiß es niemand – dann false.
 */
export function stewardGone(s: State): boolean {
  const steward = s.setup?.steward;
  if (!steward) return false;
  const p = s.people.find((x) => x.id === steward.id || (!!x.email && !!steward.email && x.email.toLowerCase() === steward.email.toLowerCase()));
  if (p?.id === s.me) return false;
  // Konto im Mandanten gelöscht (Probe beim Abgleich, graph/pull.ts) – auch ohne gelesene Teammitglieder (Rückmeldung 21.11.)
  const deleted = s.graph?.stewardDeleted?.toLowerCase();
  if (deleted && (deleted === steward.aad?.toLowerCase() || deleted === steward.email.toLowerCase())) return true;
  if (!s.graph?.teamRolesAt) return false;
  return !p || !has(p, "team-owner", "team-member");
}

const samePerson = (p: Person, x: { id: ID; email: string }) => p.id === x.id || (!!p.email && !!x.email && p.email.toLowerCase() === x.email.toLowerCase());

/** Mitverwalter der Einrichtung (vom Chef bzw. Verwalter benannt) */
export const isCoSteward = (s: State, p: Person | undefined) => !!p && (s.setup?.coStewards ?? []).some((x) => samePerson(p, x));

/** Niemand hat gelesene Teamrollen (echter Betrieb ohne Team bzw. ohne Admin-Freigabe) */
export const rolesUnknown = (s: State) => !s.people.some((x) => x.msRoles?.some((r) => r === "team-owner" || r === "team-member" || r === "global-admin"));

export const isTeamOwner = (p: Person | undefined) => has(p, "team-owner");
export const isTeamMember = (p: Person | undefined) => has(p, "team-owner", "team-member");

export type BergworkRight = "createProjects" | "editTemplates";

export const POLICY_LABEL: Record<RightPolicy, string> = { get members() { return t("common.everyoneOnTheTeam"); }, get owners() { return t("setup.teamOwner"); }, get selected() { return t("setup.selected"); } };

/** Bergwork-Recht aus Richtlinie (entscheidet der Chef) und Microsoft-Rolle (wird übernommen) */
export function hasRight(s: State, right: BergworkRight, userId: ID = s.me): boolean {
  const setup = companySetup(s);
  const p = s.people.find((x) => x.id === userId);
  if (!p) return false;
  if (has(p, "global-admin")) return true;
  // Wer die Einrichtung verwaltet (bis zur Übernahme die einrichtende Person), darf auch Vorlagen und Firmen-
  // Automationen ändern – sonst könnte vor der Übernahme niemand sie speichern (Prüfung Übernahme 21.11.2026)
  if (s.setup?.steward && canManageCompany(p, s)) return true;
  const policy = right === "createProjects" ? setup.createProjects : setup.editTemplates;
  const ids = right === "createProjects" ? setup.createProjectsIds : setup.editTemplatesIds;
  // Ohne gelesene Teamrollen (ältere Stände) gilt jeder als Mitglied
  const member = !p.msRoles || isTeamMember(p);
  if (policy === "members") return member;
  if (policy === "owners") return isTeamOwner(p);
  return isTeamOwner(p) || ids.includes(userId);
}

// ---------------------------------------------------------------- Unternehmen

// Berechtigungen und Admin-Zustimmung: domain/access.ts („Vollen Umfang freischalten“)

/** Gespeicherte Einrichtung (legt sie bei Bedarf mit Standardwerten an) */
export function ensureSetup(s: State): CompanySetup {
  if (!s.setup) s.setup = companySetup(s);
  return s.setup;
}

// ---------------------------------------------------------------- Persönlich

// Anlegen und Ändern der persönlichen Einrichtung: domain/personal-setup.ts (auch für modules.ts, ohne Kreis)
export { ensurePersonalSetup, personalSetupOf, updatePersonalSetup } from "./personal-setup";

/**
 * Stempeluhr an? Modul im Unternehmen genutzt und von der Person nicht bewusst ausgeschaltet. Ein altes
 * `timeTracking: false` ohne bewusste Wahl zählt nicht (still angelegt bis 0.1.19, `needsTimeClockRestore`).
 */
export function timeTrackingEnabled(s: State, userId: ID = s.me): boolean {
  return moduleOn(s, "time") && (s.personalSetup?.[userId]?.timeClock?.on ?? true);
}

/** Stempeluhr bewusst an- bzw. ausschalten (Einstellungen, Einrichtung, Auswertung, Schnittstelle) */
export function setTimeTracking(s: State, on: boolean, now = new Date(), userId: ID = s.me) {
  const own = ensurePersonalSetup(s, userId);
  own.timeClock = { on, at: now.toISOString() };
  // Spiegel für ältere App-Stände (lesen nur `timeTracking`)
  own.timeTracking = on;
}

/**
 * Einmal nach dem Update: altes `timeTracking: false` ohne bewusste Wahl – nicht unterscheidbar, ob es die Person
 * ausgeschaltet hat oder ein stiller Weg bis 0.1.19. Die Leiste ist wieder da (Standard); der Hinweis „Stempeluhr wieder
 * eingeblendet“ bietet „Ausblenden“. Liefert true, wenn es etwas zu melden gibt.
 */
export function needsTimeClockRestore(s: State, userId: ID = s.me): boolean {
  const own = s.personalSetup?.[userId];
  return !!own && own.timeTracking === false && !own.timeClock && moduleOn(s, "time");
}

/** Wiederherstellen festhalten (Spiegel an, damit auch ältere Geräte die Leiste zeigen); Hinweis: App.tsx */
export function restoreTimeClock(s: State, now = new Date(), userId: ID = s.me) {
  if (needsTimeClockRestore(s, userId)) setTimeTracking(s, true, now, userId);
}

/** OneDrive bestätigen: persönliche Ablage zeigt auf den eigenen OneDrive-Ordner */
export function confirmOneDrive(s: State, userId: ID = s.me) {
  const rootId = `root:personal:${userId}`;
  if (!s.fileRoots.some((r) => r.id === rootId)) s.fileRoots.push({ id: rootId, kind: "personal", ownerId: userId, label: t("common.myFiles") });
  const root = s.fileRoots.find((r) => r.id === rootId)!;
  if (!root.storage) setRootStorage(s, rootId, oneDriveStorage(s, userId));
  updatePersonalSetup(s, { oneDriveConfirmed: true }, userId);
}
