// Je Abgleich (graph/sync.ts): `.bergwork/personen.json` lesen, den eigenen Geräte-Eintrag auffrischen (Fassung,
// Hauptablage synchronisiert, zuletzt gesehen – nur bei Änderung bzw. alle 6 h) und Anfragen „ins Firmenteam
// aufnehmen“ von selbst als erledigt markieren, sobald die Person im Team ist (bei ihr selbst und beim Besitzer).
// Dazu die Aktionen hinter den Knöpfen (features/voraussetzungen): Aufnahme anfragen, Aufnehmen, Zum Besitzer machen.
// Was nicht geht (keine Rechte an der Hauptablage, kein Netz), bleibt still beim letzten Stand – der Knopf funktioniert
// trotzdem (Teams-Nachricht bzw. Teams-Link).

import type { State } from "../domain/types";
import { myAad, setOwnDevice, deviceStale, openRequest, type OwnDevice, type PersonenDoc } from "../domain/personen";
import { canFixTeam, companyTeam, inCompanyTeam, teamMembers } from "../domain/voraussetzungen";
import type { GraphTransport, KeyValueStore } from "./types";
import { addTeamMember, chatTo, makeTeamOwner, readPersonen, writePersonen } from "./personen";
import { appLog, kurz } from "../platform/applog";

export interface PersonenHost {
  t: GraphTransport;
  getState(): State;
  apply(fn: (d: State) => void): void;
  now(): number;
}

const DEVICE_KEY = "personen.device";

/** Zufällige, dauerhafte Kennung dieses Geräts (kein Name, keine Hardware-ID) */
export async function deviceKey(kv: KeyValueStore, preset?: string): Promise<string> {
  if (preset) return preset;
  const known = await kv.get<string>(DEVICE_KEY);
  if (known) return known;
  const id = `g-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
  await kv.set(DEVICE_KEY, id);
  return id;
}

function store(h: PersonenHost, doc: PersonenDoc | null | undefined, etag: string | undefined) {
  if (doc === undefined) return;
  const at = new Date(h.now()).toISOString();
  h.apply((d) => {
    d.graph = { pending: d.graph?.pending ?? 0, ...d.graph };
    if (doc === null) delete d.graph.personen;
    else d.graph.personen = { ...(etag ? { etag } : {}), at, people: doc.people };
  });
}

/** Hauptablage `<driveId>/<itemId>` der Einrichtung */
const anchorOf = (s: State) => {
  const st = s.setup?.projectsStorage;
  return st?.driveId && st.itemId ? `${st.driveId}/${st.itemId}` : undefined;
};

/**
 * Ein Durchgang nach dem Abruf. `anchor`: Hauptablage laut Abruf (sonst aus der Einrichtung). Gibt zurück, ob die
 * eigene Anfrage als erledigt markiert ist, ich aber noch nicht im Team bin (dann bald noch einmal abgleichen).
 */
export async function personenTick(h: PersonenHost, device: OwnDevice, anchor = anchorOf(h.getState())): Promise<{ doneButWaiting: boolean }> {
  const s0 = h.getState();
  const me = myAad(s0);
  if (!anchor?.includes("/") || !me) return { doneButWaiting: false };
  // dieses Gerät: Hauptablage synchronisiert? (eigene Voraussetzung „hier nicht synchronisiert“)
  if (s0.graph?.thisDevice?.synced !== device.synced)
    h.apply((d) => {
      d.graph = { pending: d.graph?.pending ?? 0, ...d.graph };
      if (device.synced === undefined) delete d.graph.thisDevice;
      else d.graph.thisDevice = { synced: device.synced };
    });
  const read = await readPersonen(h.t, anchor, s0.graph?.personen?.etag).catch(() => ({ denied: 0 }) as { denied: number; doc?: undefined; etag?: undefined });
  if ("denied" in read && read.denied !== undefined) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "datei", `personen.json nicht lesbar: HTTP ${read.denied} – letzter Stand bleibt`);
    // kein Zugriff auf die Hauptablage: sichtbar (Zugriff anfragen), solange es so bleibt
    if (read.denied === 403 && !h.getState().graph?.storageDenied) h.apply((d) => void (d.graph = { pending: d.graph?.pending ?? 0, ...d.graph, storageDenied: new Date(h.now()).toISOString() }));
    return { doneButWaiting: false };
  }
  if (h.getState().graph?.storageDenied) h.apply((d) => void (d.graph && delete d.graph.storageDenied));
  store(h, read.doc, read.etag);
  const at = () => new Date(h.now()).toISOString();
  const write = async (aad: string, fn: Parameters<typeof writePersonen>[3]) => {
    const res = await writePersonen(h.t, anchor, aad, fn).catch(() => ({ ok: false, status: 0 }) as Awaited<ReturnType<typeof writePersonen>>);
    if (res.ok && res.doc) store(h, res.doc, res.etag);
    return res.ok;
  };

  // eigener Geräte-Eintrag; dazu, an welche Pläne ich nicht komme (der Besitzer sieht es, „In Planner öffnen“)
  const s1 = h.getState();
  const mine = s1.graph?.personen?.people[me];
  const person = s1.people.find((p) => p.id === s1.me);
  const blocked = blockedPlans(s1);
  const blockedChanged = JSON.stringify(mine?.blocked?.plans ?? []) !== JSON.stringify(blocked);
  if (deviceStale(mine, device, h.now()) || blockedChanged)
    await write(me, (e) => {
      setOwnDevice(e, { name: person?.name, email: person?.email }, device, at());
      if (blocked.length) e.blocked = { plans: blocked, at: at() };
      else delete e.blocked;
    });

  // eigene Anfrage: im Team → erledigt; nur auf diesem Gerät (Datei war nicht schreibbar) → nachtragen
  const team = companyTeam(h.getState());
  const inTeam = inCompanyTeam(h.getState());
  const local = h.getState().graph?.teamRequest;
  const own = openRequest(h.getState().graph?.personen?.people[me], team.id);
  if (inTeam === true && (own || local)) {
    if (own) await write(me, (e) => void (e.request = { ...e.request!, done: { at: at(), by: me } }));
    h.apply((d) => void (d.graph && delete d.graph.teamRequest));
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "team", "im Firmenteam – eigene Anfrage erledigt");
  } else if (inTeam === false && local && team.id && !own && !h.getState().graph?.personen?.people[me]?.request?.done) {
    await write(me, (e) => void (e.request = { kind: "team", teamId: team.id!, ...(team.name ? { team: team.name } : {}), at: local.at }));
  }

  // als Besitzer/Verwalter: Anfragen von Kollegen, die inzwischen im Team sind, als erledigt markieren
  const s2 = h.getState();
  const members = teamMembers(s2);
  if (members && canFixTeam(s2))
    for (const [aad, entry] of Object.entries(s2.graph?.personen?.people ?? {})) {
      if (aad === me || !openRequest(entry, team.id) || !members.has(aad)) continue;
      await write(aad, (e) => void (e.request && !e.request.done && (e.request = { ...e.request, done: { at: at(), by: me } })));
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "team", `Anfrage von ${kurz(aad)} erledigt (inzwischen im Firmenteam)`);
    }
  const after = h.getState().graph?.personen?.people[me]?.request;
  return { doneButWaiting: !!after?.done && inCompanyTeam(h.getState()) === false };
}

/** Planner-Pläne von Firmenprojekten, die dieser Abgleich nicht lesen konnte (Plan-IDs, sortiert) */
function blockedPlans(s: State): string[] {
  const missing = new Set(s.graph?.tasksAccess?.read === "ok" ? (s.graph.tasksAccess.missingPlans ?? []) : []);
  return s.projects
    .filter((p) => missing.has(p.id) && p.graph?.extra?.planId)
    .map((p) => p.graph!.extra!.planId!)
    .sort();
}

// ---------------------------------------------------------------- Knöpfe

export interface TeamOwnerTarget {
  aad: string;
  name: string;
}

/** Wer die Aufnahme ins Firmenteam vornehmen kann: Besitzer laut Mitarbeiterliste, sonst der Verwalter */
export function teamOwnersFor(s: State): TeamOwnerTarget[] {
  const me = myAad(s);
  const roster = s.graph?.roster;
  const owners = roster?.source === "team" ? roster.members.filter((m) => m.role === "owner" && m.aad && m.aad !== me).map((m) => ({ aad: m.aad, name: m.name || m.email })) : [];
  if (owners.length) return owners;
  const st = s.setup?.steward ?? s.setup?.origin;
  const aad = st?.aad ?? s.people.find((p) => !!st?.email && p.email?.toLowerCase() === st.email.toLowerCase())?.graph?.id;
  return aad && aad !== me ? [{ aad, name: st?.name ?? "" }] : [];
}

/**
 * „Aufnahme anfragen“: Anfrage in personen.json (falls schreibbar) und je Besitzer eine Teams-Nachricht – einmal; ein
 * zweiter Klick schickt nichts doppelt. Gibt zurück, wie viele Besitzer benachrichtigt wurden (0 = keiner bekannt bzw.
 * Teams nicht erreichbar → der Knopf öffnet Teams).
 */
export async function requestTeam(h: PersonenHost, text: (ownerName: string) => string, chats: boolean): Promise<{ notified: number; owners: TeamOwnerTarget[] }> {
  const s = h.getState();
  const me = myAad(s);
  const team = companyTeam(s);
  if (!me || !team.id) return { notified: 0, owners: [] };
  const at = new Date(h.now()).toISOString();
  const already = s.graph?.teamRequest?.teamId === team.id && s.graph.teamRequest.notified;
  h.apply((d) => {
    const before = d.graph?.teamRequest;
    d.graph = { pending: d.graph?.pending ?? 0, ...d.graph, teamRequest: { teamId: team.id!, at: before && before.teamId === team.id ? before.at : at, notified: !!already } };
  });
  const owners = teamOwnersFor(s);
  const anchor = anchorOf(s);
  const prior = s.graph?.personen?.people[me]?.request;
  const sentTo = new Set(prior?.teamId === team.id && !prior.done ? (prior.notified?.to ?? []) : []);
  let notified = 0;
  if (chats && !already)
    for (const o of owners) {
      if (sentTo.has(o.aad)) continue;
      const res = await chatTo(h.t, me, o.aad, text(o.name)).catch(() => ({ ok: false, status: 0 }));
      if (res.ok) {
        sentTo.add(o.aad);
        notified += 1;
      }
    }
  if (notified || sentTo.size) h.apply((d) => void (d.graph?.teamRequest && (d.graph.teamRequest.notified = true)));
  if (anchor)
    await writePersonen(h.t, anchor, me, (e) => {
      const keep = e.request && e.request.teamId === team.id && !e.request.done ? e.request : undefined;
      e.request = { ...(keep ?? {}), kind: "team", teamId: team.id!, ...(team.name ? { team: team.name } : {}), at: keep?.at ?? at, ...(sentTo.size ? { notified: { to: [...sentTo], at } } : {}) };
    })
      .then((res) => res.ok && res.doc && store(h, res.doc, res.etag))
      .catch(() => undefined);
  return { notified: notified || (already ? owners.length : sentTo.size), owners };
}

/** „Aufnehmen“ per Graph (nur mit TeamMember.ReadWrite.All); danach die Anfrage als erledigt markieren */
export async function addToTeam(h: PersonenHost, aad: string): Promise<boolean> {
  const s = h.getState();
  const team = companyTeam(s);
  if (!team.id) return false;
  const res = await addTeamMember(h.t, team.id, aad).catch(() => ({ ok: false, status: 0 }));
  const anchor = anchorOf(s);
  const me = myAad(s);
  if (res.ok && anchor && me) {
    const at = new Date(h.now()).toISOString();
    await writePersonen(h.t, anchor, aad, (e) => void (e.request && !e.request.done && (e.request = { ...e.request, done: { at, by: me } }))).then((w) => w.ok && w.doc && store(h, w.doc, w.etag)).catch(() => undefined);
  }
  return res.ok;
}

/** „Zum Besitzer machen“ per Graph (nur mit TeamMember.ReadWrite.All) */
export async function promoteOwner(h: PersonenHost, aad: string): Promise<boolean> {
  const team = companyTeam(h.getState());
  if (!team.id) return false;
  return (await makeTeamOwner(h.t, team.id, aad).catch(() => ({ ok: false, status: 0 }))).ok;
}
