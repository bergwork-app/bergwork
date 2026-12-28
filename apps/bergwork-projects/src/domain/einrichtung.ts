// Firmen-Einrichtung als Anker (ABLAUF.md, 20.11.2026): wer sie angelegt hat, wer sie verwaltet, Übernahme durch die
// Chef-Rolle, Beitreten/Warten für Kollegen, Firmenpostfach-Schritt, „Dieser PC“. Rein (ohne Netz), damit testbar.
//
// Rückmeldung 20.11.: ein Mitarbeiter richtet das Unternehmen ein, die Chefin oder der Chef übernimmt später mit einem
// Klick und hat ab dann diese Rolle ⇒ Jeder darf einrichten, solange niemand mit Chef-Rolle übernommen hat; bis dahin verwaltet die
// einrichtende Person. Nach der Übernahme gelten die Microsoft-Rollen.

import type { CompanyMailboxSetup, ID, MailboxProbe, Person, SetupPerson, State, StorageLocation } from "./types";
import { canManageCompany, ensureSetup, hasMsRole, isCoSteward, personalSetupOf, rolesUnknown, stewardGone, updatePersonalSetup } from "./onboarding";
import { setProjectsStorage } from "./onboarding-setup";
import { childStorage, companySetup } from "./workspace";
import { instantiate } from "./templates";
import { folderOnlyAsleep } from "./folder-projects";
import { projectRootId } from "./files";
import type { SyncedRoot } from "./storage-pick";
import { firstRunOf } from "./firstrun";
import { msId, msPruefung, setMsPruefung } from "./ms-pruefung";
import { localPathIn } from "./sync-scope";

// ---------------------------------------------------------------- Personen

export function setupPersonOf(s: State, id: ID = s.me): SetupPerson {
  const p = s.people.find((x) => x.id === id);
  return { id, name: p?.name ?? "", email: p?.email ?? "", ...(p?.graph?.id ? { aad: p.graph.id } : {}) };
}

const samePerson = (p: Person | undefined, x: SetupPerson | undefined) => !!p && !!x && (p.id === x.id || (!!p.email && !!x.email && p.email.toLowerCase() === x.email.toLowerCase()));

// ---------------------------------------------------------------- Mitarbeiter (Rückmeldung 23.11.: zwei Geräte zeigen verschiedene Mitarbeiter an)

const inTeam = (p: Person) => !!p.msRoles?.some((r) => r === "team-owner" || r === "team-member");

/** Die Einrichtung hat kein gemeinsames Team, aber eine Kollegenliste des Verwalter-Geräts (graph/setup-roster.ts) */
export function colleagueRoster(s: State) {
  const r = s.graph?.roster;
  return r?.source === "colleagues" && !s.setup?.teamId && r.members.length ? r : null;
}

/**
 * Mitarbeiter, wie dieses Gerät sie selbst kennt: Teammitglieder (gelesen oder aus der Liste der Einrichtung); solange
 * keine bekannt sind, Kollegen aus Chats, Terminen und Mails. Ehemalige (Teamrolle entfallen) und – sobald die
 * Teammitglieder bekannt sind – Kollegen, die nur aus Mails stammen, zählen nicht.
 */
export function ownStaff(s: State): { list: Person[]; former: number } {
  const former = (p: Person) => p.id !== s.me && !!p.msRoles && !rolesUnknown(s) && !inTeam(p);
  const outside = (p: Person) => p.id !== s.me && !p.msRoles && !!s.graph?.teamRolesAt && !rolesUnknown(s);
  return { list: s.people.filter((p) => !former(p) && !outside(p)), former: s.people.filter(former).length };
}

/**
 * Unternehmen › Mitarbeiter: in derselben Einrichtung dieselbe Liste. Ohne gemeinsames Team gilt die Kollegenliste des
 * Verwalter-Geräts (sonst sähe jedes Gerät die Kollegen aus seinen eigenen Mails), sonst `ownStaff`.
 */
export function employees(s: State): { list: Person[]; former: number } {
  const r = colleagueRoster(s);
  if (!r) return ownStaff(s);
  const ids = new Set(r.members.map((m) => m.aad).filter(Boolean));
  const mails = new Set(r.members.map((m) => m.email.toLowerCase()).filter(Boolean));
  return { list: s.people.filter((p) => p.id === s.me || (!!p.graph?.id && ids.has(p.graph.id)) || (!!p.email && mails.has(p.email.toLowerCase()))), former: 0 };
}

/** Bin ich die verwaltende Person (bzw. ohne Verwalter: wer eingerichtet hat)? Nur deren Gerät schreibt die Mitarbeiterliste */
export function isSteward(s: State): boolean {
  const me = s.people.find((x) => x.id === s.me);
  return samePerson(me, s.setup?.steward ?? s.setup?.origin);
}

/** Chef-Rolle: Besitzer des gemeinsamen Teams oder Globaler Admin (aus Microsoft 365 gelesen) */
export const hasChefRole = (p: Person | undefined) => hasMsRole(p, "team-owner", "global-admin");

/** Die Einrichtung (Hauptablage, Firmen-Einstellungen) wird gerade angelegt bzw. ist angelegt */
export function stampOrigin(s: State, now = new Date()) {
  const setup = ensureSetup(s);
  if (setup.origin) return;
  const me = setupPersonOf(s);
  const at = now.toISOString();
  setup.origin = { ...me, at };
  setup.steward ??= { ...me, since: at, via: "setup" };
  setup.history = [...(setup.history ?? []), { at, action: "created", by: me }];
}

/**
 * Darf diese Person die Einrichtung übernehmen (Chef-Rolle, nicht selbst Verwalter, noch nicht übernommen)? Ist der
 * Verwalter nicht mehr im Team (Prüfung 20.11.2026, Befund 8), auch nach einer früheren Übernahme – mit Chef-Rolle,
 * oder von jedem, wenn keine Chef-Rolle mehr bekannt ist (sonst bliebe die Einrichtung ohne Verwalter).
 */
export function canTakeOver(s: State, p: Person | undefined = s.people.find((x) => x.id === s.me)): boolean {
  const steward = s.setup?.steward;
  if (!steward || !p || samePerson(p, steward)) return false;
  // Verwalter weg (nicht mehr im Team bzw. Konto gelöscht): Chef-Rolle – ist keine erkennbar, jeder (Rückmeldung 21.11.)
  if (stewardGone(s)) return hasChefRole(p) || !s.people.some(hasChefRole);
  if (!hasChefRole(p)) return false;
  // eingerichtet von jemandem ohne Chef-Rolle, weitergegeben (der Chef steht darüber) oder Verwalter hat die
  // Chef-Rolle verloren (bleibt Verwalter, Rückmeldung 21.11.)
  return steward.via === "setup" || steward.via === "handover" || stewardLostRole(s);
}

/**
 * Verwalter hat die Chef-Rolle verloren, mit der er übernommen hat (er bleibt Verwalter – anzeigen und anderen Chefs
 * „übernehmen“ anbieten). Nur, wo es sich prüfen lässt: Team-Besitzer über gelesene Teammitglieder (bzw. die eigenen
 * Rollen), Globaler Admin nur für sich selbst (`wids` gibt es nur fürs eigene Konto).
 */
export function stewardLostRole(s: State): boolean {
  const steward = s.setup?.steward;
  if (!steward?.role || stewardGone(s)) return false;
  const p = s.people.find((x) => samePerson(x, steward));
  if (!p) return false;
  const self = p.id === s.me;
  if (steward.role === "team-owner") return (self || !!s.graph?.teamRolesAt) && !!p.msRoles && !hasMsRole(p, "team-owner");
  return self && !!p.msRoles && !hasMsRole(p, "global-admin");
}

/** Darf Mitverwalter benennen bzw. entfernen: Verwalter und Chef-Rolle mit Änderungsrecht (nicht Mitverwalter selbst) */
export function canEditStewards(s: State, p: Person | undefined = s.people.find((x) => x.id === s.me)): boolean {
  const steward = s.setup?.steward;
  if (!steward || !p || !canManageCompany(p, s)) return false;
  return samePerson(p, steward) || hasChefRole(p);
}

/** Mitverwalter benennen bzw. entfernen (Protokoll in einrichtung.json) */
export function setCoSteward(s: State, personId: ID, on: boolean, now = new Date()): boolean {
  if (!canEditStewards(s)) return false;
  const setup = ensureSetup(s);
  const p = s.people.find((x) => x.id === personId);
  if (!p || (setup.steward && samePerson(p, setup.steward))) return false;
  const has = isCoSteward(s, p);
  if (has === on) return false;
  const whom = setupPersonOf(s, personId);
  setup.coStewards = on ? [...(setup.coStewards ?? []), whom] : (setup.coStewards ?? []).filter((x) => !samePerson(p, x));
  if (!setup.coStewards.length) delete setup.coStewards;
  setup.history = [...(setup.history ?? []), { at: now.toISOString(), action: on ? "co-added" : "co-removed", by: setupPersonOf(s), whom }];
  return true;
}

/** Verwaltung weitergeben (nur der Verwalter selbst): die andere Person ist ab jetzt Verwalter */
export function handOver(s: State, personId: ID, now = new Date()): boolean {
  const setup = s.setup;
  const me = s.people.find((x) => x.id === s.me);
  const p = s.people.find((x) => x.id === personId);
  if (!setup?.steward || !me || !p || !samePerson(me, setup.steward) || samePerson(p, setup.steward)) return false;
  const at = now.toISOString();
  const from = setupPersonOf(s);
  const to = setupPersonOf(s, personId);
  setup.steward = { ...to, since: at, via: "handover" };
  setup.coStewards = (setup.coStewards ?? []).filter((x) => !samePerson(p, x));
  if (!setup.coStewards.length) delete setup.coStewards;
  setup.history = [...(setup.history ?? []), { at, action: "handover", by: from, from, whom: to }];
  return true;
}

/** „Einrichtung übernehmen“: ab jetzt Verwalter gemäß Rolle; alles Eingerichtete bleibt, Protokoll in einrichtung.json */
export function takeOver(s: State, now = new Date()): boolean {
  if (!canTakeOver(s)) return false;
  const setup = ensureSetup(s);
  const me = setupPersonOf(s);
  const at = now.toISOString();
  const from = setup.steward ? { id: setup.steward.id, name: setup.steward.name, email: setup.steward.email } : undefined;
  const user = s.people.find((x) => x.id === s.me);
  const role = hasMsRole(user, "team-owner") ? ("team-owner" as const) : hasMsRole(user, "global-admin") ? ("global-admin" as const) : undefined;
  setup.steward = { ...me, since: at, via: "takeover", ...(role ? { role } : {}) };
  setup.history = [...(setup.history ?? []), { at, action: "takeover", by: me, ...(from ? { from } : {}) }];
  return true;
}

/** Wer ändern darf, als Text („Jonas“ bzw. „Team-Besitzer“) – für „festgelegt von … · ändern kann: …“ */
export function stewardName(s: State): string | undefined {
  return s.setup?.steward?.name || s.setup?.origin?.name;
}

// ---------------------------------------------------------------- Hauptablage und Team

/**
 * Bestätigten Ordner als Hauptablage übernehmen (Ablage-Baustein): fester Ort (Drive-/Item-ID), Ursprung der
 * Einrichtung, Team aus der Bibliothek (falls erkannt). Bestehende Projektordner bleiben, wo sie sind.
 */
export function chooseAnchor(s: State, loc: StorageLocation, team?: { id: string; name: string } | null, now = new Date()) {
  setProjectsStorage(s, loc);
  rememberChoice(s, loc);
  stampOrigin(s, now);
  const setup = ensureSetup(s);
  // Team aus der Ablage erkannt – nur, solange niemand selbst gewählt hat
  if (team && setup.teamSource !== "chosen" && setup.teamSource !== "none") setTeam(s, team, "storage");
}

// ---------------------------------------------------------------- Gemerkte Einrichtung (alle Geräte einer Person)

/** Hauptablage als Ort `<driveId>/<itemId>` (ohne feste IDs: unbekannt) */
export const anchorOfStorage = (loc: StorageLocation | undefined) => (loc?.driveId && loc.itemId ? `${loc.driveId}/${loc.itemId}` : undefined);

/**
 * Hauptablage bewusst gewählt (Firmenordner wählen, Beitreten, Wiederherstellen): als gemerkte Einrichtung festhalten,
 * jetzt datiert – sie gilt dann vor dem älteren Stand der anderen Geräte (`newerJoined`). Die Kennung trägt der nächste
 * Abgleich nach (graph/setup-remember.ts).
 */
export function rememberChoice(s: State, loc: StorageLocation) {
  const anchor = anchorOfStorage(loc);
  if (!anchor || !s.people.some((p) => p.id === s.me)) return;
  updatePersonalSetup(s, { joinedSetup: { anchor, at: new Date().toISOString() } });
}

/** Der neuere zweier gemerkter Stände (dieses Gerät bzw. `einstellungen.json`) */
export function newerJoined<T extends { at: string }>(a: T | undefined, b: T | undefined): T | undefined {
  if (!a || !b) return a ?? b;
  return a.at >= b.at ? a : b;
}

/** Gemeinsames Team festlegen (nach ID; Name nur zur Anzeige) bzw. bewusst ohne Team */
export function setTeam(s: State, team: { id: string; name: string } | null, source: "storage" | "chosen" | "none" = team ? "chosen" : "none", now = new Date()) {
  const setup = ensureSetup(s);
  // Zeitpunkt der Festlegung: ein „Ohne Team“ mit Zeitpunkt ist bewusst gewählt (`noTeamChosen`)
  setup.teamAt = now.toISOString();
  if (team) {
    setup.teamId = team.id;
    s.company.teamName = team.name;
    // Chat-Ansicht und Abgleich sofort auf das neue Firmenteam (die Einrichtung liegt in der Hauptablage, nicht im Team)
    if (s.graph) s.graph = { ...s.graph, docs: { ...(s.graph.docs ?? {}), team: { id: team.id, extra: { source } } } };
  } else {
    delete setup.teamId;
    // auch das zuletzt gelesene Team vergessen: sonst nähme der Abgleich es weiter für Pläne und Kanäle
    if (s.graph?.docs?.team) {
      const { team: _t, ...docs } = s.graph.docs;
      void _t;
      s.graph = { ...s.graph, docs };
    }
  }
  setup.teamSource = team ? source : "none";
}

/**
 * Firmenteam (gemeinsames Team für Projektkanäle, Planner, Mitglieder) – Graph-ID, fehlt im Demo-Modus. Die eine
 * Lesestelle (interne Notiz wahrheitsquellen #12): das Team der Einrichtung gilt vor dem, das dieses Gerät beim
 * Abgleich gefunden hat; „bewusst ohne Team“ gilt auch dann, wenn das Gerät eins fände.
 */
export function companyTeamId(s: Pick<State, "setup" | "graph">): string | undefined {
  const setup = companySetup(s as State);
  if (noTeamChosen(s)) return undefined;
  return setup.teamId ?? s.graph?.docs?.team?.id;
}

/**
 * Gilt „Ohne Team“ auf diesem Gerät? Bewusst gewählt (mit Zeitpunkt, ab 0.1.22) immer. Ein „none“ ohne Zeitpunkt
 * stammt von ≤ 0.1.21: dort galt es nur in der Anzeige, Abgleich und Pläne nahmen das Team, das das Gerät kannte. Dieses
 * bisher genutzte Team gilt weiter (Rückmeldung 24.11.2026: „3 Aufträge warten auf ein Firmenteam“ trotz Team);
 * das Verwalter-Gerät schreibt es einmal in die Einrichtung (graph/setup-roster.ts `rosterWrite`).
 */
export function noTeamChosen(s: Pick<State, "setup" | "graph">): boolean {
  const setup = companySetup(s as State);
  if (setup.teamSource !== "none") return false;
  return !!setup.teamAt || !s.graph?.docs?.team?.id;
}

/** Einrichtung sagt „ohne Team“ ohne Zeitpunkt (≤ 0.1.21), das Gerät nutzt aber ein Team: dieses gilt weiter */
export function legacyNoTeam(s: Pick<State, "setup" | "graph">): boolean {
  return companySetup(s as State).teamSource === "none" && !noTeamChosen(s);
}

/** Team zur Anzeige: Name, Herkunft („erkannt aus der Hauptablage“ / „selbst gewählt“ / „ohne Team“) */
export function teamOf(s: State): { id?: string; name: string; source: "storage" | "setup" | "name" | "chosen" | "none" | "unknown" } {
  const setup = companySetup(s);
  if (noTeamChosen(s)) return { name: "", source: "none" };
  const id = companyTeamId(s);
  const name = s.graph?.joinedTeams?.find((x) => x.id === id)?.name ?? s.company.teamName;
  // Herkunft: in der Einrichtung festgelegt, sonst wie der Abgleich das Team gefunden hat (graph/pull.ts pickTeam)
  const found = !setup.teamId ? (s.graph?.docs?.team?.extra?.source as "storage" | "setup" | "name" | "chosen" | undefined) : undefined;
  const own = setup.teamSource === "none" ? undefined : setup.teamSource;
  return { id, name, source: own ?? found ?? (id ? "storage" : "unknown") };
}

// ---------------------------------------------------------------- Beitreten und Warten

/** Persönliches schon einrichten, obwohl noch keine Firmen-Einrichtung gefunden ist (Banner, sobald es eine gibt) */
export function startWaiting(s: State, now = new Date()) {
  updatePersonalSetup(s, { waitingSince: personalSetupOf(s).waitingSince ?? now.toISOString() });
}

export function stopWaiting(s: State) {
  const cur = personalSetupOf(s);
  if (!cur.waitingSince) return;
  const { waitingSince, ...rest } = cur;
  void waitingSince;
  s.personalSetup ??= {};
  s.personalSetup[s.me] = rest;
}

/**
 * Wartet diese Person auf die Firmen-Einrichtung – und ist sie inzwischen da? Auch wer den ersten Start ohne gefundene
 * Einrichtung übersprungen bzw. nur Persönliches abgeschlossen hat (Rückmeldung 23.11.: beim Chef muss ein Hinweis
 * erscheinen, dass die Einrichtung übernommen werden kann), sobald jemand anderes eingerichtet hat.
 */
export function joinReady(s: State): { company: string; by?: string; at?: string } | null {
  const setup = s.setup;
  const waiting = !!personalSetupOf(s).waitingSince;
  if (!waiting && !missedSetup(s)) return null;
  if (!setup?.origin && !s.graph?.docs?.setup) return null;
  return { company: s.company.name, by: setup?.origin?.name, at: setup?.origin?.at };
}

/** Erster Start beendet, als es noch keine Einrichtung gab – jetzt hat jemand anderes eingerichtet (nicht beigetreten) */
function missedSetup(s: State): boolean {
  const fr = firstRunOf(s);
  if (!fr || !(fr.doneAt || fr.skippedAt) || fr.path === "member" || fr.path === "local" || fr.path === "demo") return false;
  const origin = s.setup?.origin;
  const me = s.people.find((x) => x.id === s.me);
  return !!origin && !!s.graph?.docs?.setup && !samePerson(me, origin);
}

/**
 * Kollege hat berg:work noch nicht mit der Firmen-Einrichtung verbunden (keine Beitrittsmarke): nur, wenn die Marken
 * gelesen wurden, die Person ein Microsoft-365-Konto hat und ich die Einrichtung verwalte (Kollegenliste)
 */
export function notJoined(s: State, p: Person): boolean {
  const ids = s.graph?.joined?.ids;
  if (!ids || p.id === s.me || !p.graph?.id || !canManageCompany(s.people.find((x) => x.id === s.me), s)) return false;
  return !ids.includes(p.graph.id);
}

/** Banner „Florian hat berg:work für euch eingerichtet – Einrichtung übernehmen“ (Chef-Rolle; Verwalter weg: `gone`) */
export function takeoverOffer(s: State): { by: string; at?: string; gone?: boolean; lostRole?: boolean } | null {
  if (!canTakeOver(s)) return null;
  const gone = stewardGone(s);
  const lostRole = !gone && stewardLostRole(s);
  // bewusst weitergegeben: kein Banner (übernehmen bleibt in Einstellungen › Team möglich)
  if (s.setup?.steward?.via === "handover" && !gone && !lostRole) return null;
  return { by: stewardName(s) ?? "", at: s.setup?.origin?.at, ...(gone ? { gone: true } : {}), ...(lostRole ? { lostRole: true } : {}) };
}

// ---------------------------------------------------------------- Firmenpostfach

export function companyMailboxOf(s: State): CompanyMailboxSetup | undefined {
  return companySetup(s).companyMailbox;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const isMailAddress = (x: string) => EMAIL.test(x.trim());

/**
 * Firmenpostfach festlegen: `mailbox` legt es (falls neu) an und macht es zum Firmenpostfach (der Abgleich liest es),
 * `list` merkt nur die Adresse (Verteiler/Gruppe: Mails kommen in den eigenen Postfächern an), `none` = keines.
 * false bei ungültiger Adresse oder dem eigenen Postfach.
 */
export function setCompanyMailbox(s: State, choice: CompanyMailboxSetup, now = new Date()): boolean {
  const setup = ensureSetup(s);
  if (choice.kind === "none") {
    setup.companyMailbox = { kind: "none", checkedAt: now.toISOString() };
    s.company.sharedMailboxId = "";
    return true;
  }
  const address = (choice.address ?? "").trim().toLowerCase();
  if (!isMailAddress(address)) return false;
  const own = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me);
  if (own && own.address.toLowerCase() === address) return false;
  setup.companyMailbox = { ...choice, address, checkedAt: choice.checkedAt ?? now.toISOString() };
  if (choice.kind === "mailbox") {
    let box = s.mailboxes.find((m) => m.address.toLowerCase() === address);
    if (box?.kind === "personal") return false;
    if (!box) {
      box = { id: `mb-shared-${address}`, kind: "shared", name: address, address };
      s.mailboxes.push(box);
    }
    s.company.sharedMailboxId = box.id;
  } else s.company.sharedMailboxId = "";
  return true;
}

/**
 * Vorschläge nur aus echten Daten, jeweils mit Herkunft: schon gelesene Firmenpostfächer und Sammeladressen der
 * eigenen Firma, an die Mails ankamen (z. B. info@ als Empfänger), die zu keiner Person gehören.
 */
export function mailboxSuggestions(s: State, limit = 4): { address: string; source: "known" | "mails"; count: number }[] {
  const out = new Map<string, { address: string; source: "known" | "mails"; count: number }>();
  for (const m of s.mailboxes) if (m.kind === "shared") out.set(m.address.toLowerCase(), { address: m.address.toLowerCase(), source: "known", count: 0 });
  const domain = (s.company.domain || s.people.find((p) => p.id === s.me)?.email.split("@")[1] || "").toLowerCase();
  if (domain) {
    const people = new Set(s.people.map((p) => p.email.toLowerCase()));
    const counts = new Map<string, number>();
    for (const m of s.mails) {
      if (m.direction !== "in") continue;
      for (const a of [...m.to, ...m.cc]) {
        const addr = a.email?.toLowerCase();
        if (!addr || !addr.endsWith(`@${domain}`) || people.has(addr)) continue;
        counts.set(addr, (counts.get(addr) ?? 0) + 1);
      }
    }
    for (const [address, count] of [...counts].sort((a, b) => b[1] - a[1])) if (!out.has(address)) out.set(address, { address, source: "mails", count });
  }
  return [...out.values()].slice(0, limit);
}

/**
 * Eigene Probe des Firmenpostfachs merken (jede Person prüft für sich; Rollen sagen darüber nichts). Liegt in der
 * gemeinsamen Prüfstelle (domain/ms-pruefung.ts, nur auf diesem Gerät) und läuft als Fehlschlag ab.
 */
export function setMailboxProbe(s: State, address: string, state: MailboxProbe, now = new Date()) {
  const at = now.toISOString();
  setMsPruefung(s, msId("postfach", address), state === "ok" ? { ok: true, at, status: 200 } : state === "error" ? { ok: false, at, status: 0, temp: true } : { ok: false, at, status: state === "forbidden" ? 403 : 404 });
}

/** Stand der eigenen Postfach-Probe (aus der Prüfstelle); undefined = nie geprüft */
export function mailboxProbeOf(s: State, address: string | undefined): MailboxProbe | undefined {
  const r = address ? msPruefung(s, msId("postfach", address)) : undefined;
  if (!r) return undefined;
  if (r.ok) return "ok";
  if (r.temp) return "error";
  return r.status === 404 || r.status === 400 ? "notFound" : "forbidden";
}

// ---------------------------------------------------------------- Dieser PC

const slashes = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");

/**
 * Wo liegt die Hauptablage auf diesem Gerät? Synchronisierte Bibliothek mit gleicher Adresse → lokaler Ordner + Pfad.
 * Netzlaufwerk: der gewählte Pfad selbst. null = hier nicht synchronisiert.
 */
export function localPathOn(storage: StorageLocation, roots: SyncedRoot[], windows: boolean): string | null {
  if (storage.kind === "network") return [storage.url.replace(/[\\/]+$/, ""), ...storage.path.split("/").filter(Boolean)].join(storage.url.includes("\\") ? "\\" : "/");
  const sepFor = (path: string) => (windows || path.includes("\\") ? "\\" : "/");
  // Unterordner-Sync und Verknüpfungen (`scope`, domain/sync-scope.ts): der engste Eintrag, der den Ort enthält
  const scoped = roots.filter((r) => r.url && r.kind === (storage.kind === "onedrive" ? "onedrive" : "sharepoint"));
  const viaScope = scoped.length ? localPathIn(scoped.map((r) => ({ url: r.url!, localPath: slashes(r.path).split("/").join(sepFor(r.path)), scope: r.scope })), storage, sepFor(scoped[0]!.path)) : null;
  if (viaScope) return viaScope;
  const root = storage.kind === "onedrive" ? roots.find((r) => r.kind === "onedrive" && !r.url) : undefined;
  if (!root) return null;
  const sep = sepFor(root.path);
  return [slashes(root.path).split("/").join(sep), ...storage.path.split("/").filter(Boolean)].join(sep);
}

// ---------------------------------------------------------------- Ordner der Hauptablage = Projekte

/**
 * Projekt-ID eines von Hand übernommenen Ordners (Beispieldaten/älterer Stand mit „Ordnern ohne Projekt“): aus der
 * Kandidaten-ID – übernehmen zwei Geräte denselben Ordner, entsteht dasselbe Projekt.
 */
export const adoptedProjectId = (candidateId: ID) => `p-${candidateId}`;

/**
 * Restliche „Ordner ohne Projekt“ übernehmen (Beispieldaten, ältere Stände; im echten Betrieb macht das der Abgleich
 * selbst, domain/folder-projects.ts `adoptMainFolder`): Bezeichnung = Ordnername 1:1, Nummer leer, ohne Microsoft-365-
 * Objekte je Ordner. Liefert die neuen Projekt-IDs.
 */
export function adoptFolders(s: State, picks: { candidateId: ID; templateId?: ID | null }[], now = new Date()): ID[] {
  const out: ID[] = [];
  for (const pick of picks) {
    const c = s.folderCandidates?.find((x) => x.id === pick.candidateId);
    if (!c || s.projects.some((p) => p.id === adoptedProjectId(c.id))) continue;
    out.push(instantiate(s, { id: adoptedProjectId(c.id), templateId: pick.templateId ?? null, name: c.name, number: "", ownerId: s.me, fromFolderId: c.id, now, links: { outlook: "none", sharedMailbox: false, channel: false, notes: "none" } }));
  }
  return out;
}

/**
 * „Kein Projekt“ für einen automatisch übernommenen Ordner, in dem noch nichts passiert ist: Projekt aus der App
 * nehmen (der Ordner bleibt), Ordner als ausgeblendet merken – der Abgleich übernimmt ihn dann nicht wieder.
 * false, wenn im Projekt schon gearbeitet wurde (dann archivieren statt ausblenden).
 */
export function excludeFolderProject(s: State, projectId: ID, now = new Date()): boolean {
  const p = s.projects.find((x) => x.id === projectId);
  if (!p || !folderOnlyAsleep(s, p)) return false;
  const root = s.fileRoots.find((r) => r.id === projectRootId(projectId));
  const storage = root?.storage ?? childStorage(companySetup(s).projectsStorage, p.name);
  s.folderCandidates = [...(s.folderCandidates ?? []).filter((c) => c.name !== p.name), { id: `fc-${projectId}`, name: p.name, storage, modifiedAt: p.lastActivity || now.toISOString(), modifiedBy: s.me, folders: [], files: [], ignored: true }];
  s.projects = s.projects.filter((x) => x.id !== projectId);
  s.fileRoots = s.fileRoots.filter((r) => r.id !== projectRootId(projectId));
  s.files = s.files.filter((f) => f.rootId !== projectRootId(projectId));
  return true;
}

// ---------------------------------------------------------------- Zweite Einrichtung (domain/setup-join.ts)

/** Banner „zweite Einrichtung“: nur, wenn nicht schon „Eigene behalten“ gewählt und nicht die eigene */
export function rivalOffer(s: State): NonNullable<NonNullable<State["graph"]>["rivalSetup"]> | null {
  const r = s.graph?.rivalSetup;
  if (!r) return null;
  if (r.at && s.setup?.origin?.at === r.at) return null;
  if (r.at && s.personalSetup?.[s.me]?.keptSetups?.includes(r.at)) return null;
  return r;
}

/** „Eigene behalten“: diese zweite Einrichtung nicht mehr melden (folgt dem Konto) */
export function keepOwnSetup(s: State) {
  const r = s.graph?.rivalSetup;
  if (!r?.at) return;
  updatePersonalSetup(s, { keptSetups: [...new Set([...(personalSetupOf(s).keptSetups ?? []), r.at])] });
}
