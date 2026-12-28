// Mitarbeiterliste der Einrichtung (Rückmeldung 23.11.2026: zwei Geräte zeigen verschiedene Mitarbeiter an).
// Die Liste unter „Mitarbeiter“ kam je Gerät aus den Mitgliedern des gemeinsamen Teams – nur mit der IT-Freigabe
// „Rollen aus dem Team“ und nur, wenn das Gerät das Team kennt und selbst darin ist –, sonst aus eigenen Chats, Terminen
// und Mails. Zwei Personen derselben Firma sahen so verschiedene Kollegen.
//
// Jetzt hält die Einrichtung das gemeinsame Team fest (`setup.teamId`, ein Schlüssel, den 0.1.19 kennt), und das Gerät
// der verwaltenden Person schreibt die Mitarbeiterliste nach `.bergwork/mitarbeiter.json` der Hauptablage (neue Datei:
// 0.1.19 fasst sie nicht an, team-staende.md): die Teammitglieder, wenn es sie lesen kann; hat die Einrichtung kein
// Team, seine Kollegenliste. Wer die Teammitglieder selbst nicht lesen kann bzw. ohne Team, nimmt diese Liste
// (graph/map.ts, domain/einrichtung.ts `employees`). Nur ein Gerät schreibt (sonst schrieben Geräte mit verschiedenen
// Mails abwechselnd ihre Liste), nur bei Änderung, sortiert.

import type { SetupMember, SetupRoster, State } from "../domain/types";
import { isSteward, noTeamChosen, ownStaff } from "../domain/einrichtung";
import type { GraphSnapshot, GTeamMember } from "./pull";

/** Pfad der Mitarbeiterliste an der Hauptablage (`<driveId>/<itemId>`) */
export function rosterPath(anchor: string): string {
  const [driveId, itemId] = anchor.split("/");
  return `/drives/${driveId}/items/${itemId}:/.bergwork/mitarbeiter.json`;
}

/** Teammitglieder → Einträge der Liste (sortiert nach Entra-ID, Adresse klein) */
export function rosterMembers(members: GTeamMember[]): SetupMember[] {
  return members
    .filter((m): m is GTeamMember & { userId: string } => !!m.userId)
    .map((m) => ({ aad: m.userId, name: m.displayName ?? m.email ?? "", email: (m.email ?? "").toLowerCase(), role: m.roles?.includes("owner") ? ("owner" as const) : ("member" as const) }))
    .sort((a, b) => a.aad.localeCompare(b.aad));
}

/** Gelesene Datei prüfen: unbekannte Bauart bzw. kaputter Inhalt gilt als nicht vorhanden */
export function parseRoster(json: unknown): SetupRoster | null {
  const r = json as Partial<SetupRoster> | null;
  if (!r || r.format !== 1 || !Array.isArray(r.members)) return null;
  const source = r.source === "colleagues" ? "colleagues" : "team";
  if (source === "team" && typeof r.teamId !== "string") return null;
  const members = r.members.filter((m): m is SetupMember => !!m && typeof m.aad === "string" && typeof m.email === "string");
  return { format: 1, source, ...(source === "team" ? { teamId: r.teamId } : {}), at: typeof r.at === "string" ? r.at : "", members };
}

/** Kollegenliste des Verwalter-Geräts (Einrichtung ohne Team), sortiert nach Adresse */
function colleagueMembers(s: State): SetupMember[] {
  return ownStaff(s)
    .list.filter((p) => !!p.email)
    .map((p) => ({ aad: p.graph?.id ?? "", name: p.name, email: p.email.toLowerCase(), role: "member" as const }))
    .sort((a, b) => a.email.localeCompare(b.email));
}

export interface RosterWrite {
  /** gemeinsames Team in der Einrichtung festhalten (fehlte, Gerät hat es aus der Ablage erkannt bzw. gewählt) */
  teamId?: string;
  teamName?: string;
  /** neue Mitarbeiterliste (nur bei Änderung) */
  roster?: SetupRoster;
}

/**
 * Was das Gerät der verwaltenden Person nach dem Abgleich schreibt: das Team in die Einrichtung (falls es dort fehlt)
 * und die Mitarbeiterliste (falls sie sich geändert hat). Nur mit gelesener, gestempelter Einrichtung an der
 * Hauptablage; Teammitglieder nur vollständig gelesen und nur die des Einrichtungs-Teams.
 */
export function rosterWrite(s: State, snap: Pick<GraphSnapshot, "team" | "members" | "setupAnchor" | "at">, account: "work" | "personal"): RosterWrite | null {
  const setup = s.setup;
  if (account !== "work" || !setup?.origin || !s.graph?.docs?.setup || !snap.setupAnchor?.includes("/") || !isSteward(s)) return null;
  const out: RosterWrite = {};
  // fehlt in der Einrichtung bzw. dort „ohne Team“ von ≤ 0.1.21 (ohne Zeitpunkt): das Team, das dieses Gerät nutzt
  if (snap.team && !setup.teamId && !noTeamChosen(s)) {
    out.teamId = snap.team.id;
    out.teamName = snap.team.displayName;
  }
  const teamId = setup.teamId ?? out.teamId;
  const before = s.graph.roster;
  let next: SetupRoster | undefined;
  if (teamId && teamId === snap.team?.id && snap.members?.length) next = { format: 1, source: "team", teamId, at: snap.at, members: rosterMembers(snap.members) };
  else if (!teamId) next = { format: 1, source: "colleagues", at: snap.at, members: colleagueMembers(s) };
  if (next?.members.length && (!before || before.source !== next.source || before.teamId !== next.teamId || JSON.stringify(before.members) !== JSON.stringify(next.members))) out.roster = next;
  return out.teamId || out.roster ? out : null;
}
