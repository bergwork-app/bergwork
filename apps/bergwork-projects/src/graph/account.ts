// Konto-Identität und was am Konto hängt (Prüfung An-/Abmeldung 20.11.2026): Ein Konto ist Mandant + Objekt-ID (die
// Adresse kann sich ändern, Befund 6). Beiseitegelegte Änderungen liegen je Konto im KeyValueStore mit einem Verzeichnis
// (`queue:parked`), damit sie demselben Konto später wieder angeboten oder beim Löschen mit entfernt werden (Befund 5).
// Verzeichnisrollen aus dem `wids`-Claim (Befund 8) und Bereiche zu Berechtigungen für Hinweise (Befund 2).

import type { MsRole } from "../domain/types";
import type { KeyValueStore } from "./types";
import { t } from "../i18n";
import "../i18n/anmeldung";

export interface AccountId {
  email: string;
  tenantId: string;
  userId?: string;
}

/** Schlüssel eines Kontos: Mandant + Objekt-ID; Stände ohne Objekt-ID (bis 0.1.11) über die Adresse */
export function accountKey(a: AccountId): string {
  return (a.userId ? `${a.tenantId}:${a.userId}` : `mail:${a.email}`).toLowerCase();
}

/** Dasselbe Konto (Objekt-ID + Mandant; ohne Objekt-ID die Adresse) */
export function sameAccount(a: AccountId, b: AccountId): boolean {
  if (a.userId && b.userId) return a.userId.toLowerCase() === b.userId.toLowerCase() && a.tenantId.toLowerCase() === b.tenantId.toLowerCase();
  return a.email.toLowerCase() === b.email.toLowerCase();
}

// ---------------------------------------------------------------- Beiseitegelegtes

export interface ParkedEntry {
  /** KeyValueStore-Schlüssel der Operationen */
  key: string;
  account: string;
  email: string;
  count: number;
  at: string;
}

const INDEX = "queue:parked";

export async function parkedIndex(kv: KeyValueStore): Promise<ParkedEntry[]> {
  return (await kv.get<ParkedEntry[]>(INDEX)) ?? [];
}

export async function parkEntries(kv: KeyValueStore, entries: ParkedEntry[]) {
  await kv.set(INDEX, [...(await parkedIndex(kv)), ...entries]);
}

/** Beiseitegelegtes dieses Kontos (Objekt-ID; ältere Einträge über die Adresse) */
export async function parkedFor(kv: KeyValueStore, a: AccountId): Promise<ParkedEntry[]> {
  const key = accountKey(a);
  const mail = accountKey({ email: a.email, tenantId: a.tenantId });
  return (await parkedIndex(kv)).filter((p) => p.account === key || p.account === mail);
}

export async function removeParked(kv: KeyValueStore, entries: ParkedEntry[]) {
  if (!entries.length) return;
  const gone = new Set(entries.map((e) => e.key));
  for (const k of gone) await kv.set(k, null);
  await kv.set(INDEX, (await parkedIndex(kv)).filter((p) => !gone.has(p.key)));
}

// ---------------------------------------------------------------- Verzeichnisrollen (wids)

/**
 * Vorlagen-IDs der Entra-Rollen, die berg:work kennt (feste IDs, in jedem Mandanten gleich)
 * https://learn.microsoft.com/en-us/entra/identity/role-based-access-control/permissions-reference
 */
export const DIRECTORY_ROLES: Record<string, MsRole> = {
  "62e90394-69f5-4237-9190-012177145e10": "global-admin",
  "e8611ab8-c189-46e8-94e1-60213ab1f814": "privileged-role-admin",
  "9b895d92-2cd3-44c7-9d02-a6ac2d5ea5c3": "app-admin",
  "29232cdf-9323-42fd-ade2-1d097af3e4de": "exchange-admin",
  "f28a1f50-f6e7-4571-818b-6a12f2af6b6c": "sharepoint-admin",
  "69091246-20e8-4a56-aa4d-066075b2a7a8": "teams-admin",
};

export const DIRECTORY_ROLE_SET = new Set<MsRole>(Object.values(DIRECTORY_ROLES));

/** Rollen aus `wids`; undefined = Claim fehlt (App-Manifest gibt ihn nicht aus) – dann nichts ändern */
export function rolesFromWids(wids: string[] | undefined): MsRole[] | undefined {
  if (!wids) return undefined;
  return [...new Set(wids.map((w) => DIRECTORY_ROLES[w.toLowerCase()]).filter((r): r is MsRole => !!r))];
}

// ---------------------------------------------------------------- Bereiche zu Berechtigungen

/** Bereiche (Alltagssprache) zu zurückgenommenen Berechtigungen, ohne Doppelte */
/** Bereiche des Abgleichs (pull.ts `guard`), die Microsoft 365 verweigern kann, als Wort für die Person */
const LIMITED_AREA: Record<string, () => string> = {
  mail: () => t("anm.area.mail"),
  sharedMailbox: () => t("anm.area.sharedMailbox"),
  calendar: () => t("anm.area.calendar"),
  contacts: () => t("anm.area.contacts"),
  sharedContacts: () => t("anm.area.contacts"),
  planner: () => t("anm.area.tasks"),
  todo: () => t("anm.area.tasks"),
  onenote: () => t("anm.area.notes"),
  projectsDrive: () => t("anm.area.files"),
  setup: () => t("anm.area.files"),
};

/** Dauerhaft verweigerte Bereiche (ohne vorübergehende Störungen) als Wörter, sortiert und ohne Doppelte */
export function limitedAreas(limited: string[]): string[] {
  const keys = limited.map((x) => (x.startsWith("files:") || x.startsWith("projectFolder:") ? "projectsDrive" : x)).filter((x) => LIMITED_AREA[x]);
  return [...new Set(keys.map((x) => LIMITED_AREA[x]!()))].sort();
}

export function areasOf(scopes: string[]): string[] {
  const area = (s: string) => {
    const x = s.toLowerCase();
    if (x.startsWith("mail")) return t("anm.area.mail");
    if (x.startsWith("calendars")) return t("anm.area.calendar");
    if (x.startsWith("contacts")) return t("anm.area.contacts");
    if (x.startsWith("tasks")) return t("anm.area.tasks");
    if (x.startsWith("notes")) return t("anm.area.notes");
    if (x.startsWith("files") || x.startsWith("sites")) return t("anm.area.files");
    if (/^(team|channel|chat)/.test(x)) return t("anm.area.teams");
    return t("anm.area.other");
  };
  return [...new Set(scopes.map(area))];
}
