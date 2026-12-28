// Teams lesen: das gemeinsame Team (Firmenteam) mit Herkunft und die Kanäle ALLER Teams des Kontos (wie Teams:
// „Teams und Kanäle“). Rückmeldung 20.11.2026 (Teams-Kanäle werden nicht erkannt): nichts über den Firmennamen raten –
// das Firmenteam kommt aus einer gespeicherten Wahl (ID), der Einrichtungsdatei in seiner Ablage oder der Hauptablage;
// sonst bleibt es offen und die Oberfläche bietet die Wahl an (ABLAUF.md Grundsatz 7).

import type { StorageLocation } from "../domain/types";
import type { Capabilities } from "./capabilities";
import type { GraphTransport } from "./types";
import type { GChatMessage } from "./pull";
import { batchGet } from "./util";
import { setSyncDetail } from "./progress";
import { appLog, logInfo } from "../platform/applog";

/** Woher das Firmenteam stammt (Anzeige „erkannt aus …“) */
export type TeamSource = "chosen" | "setup" | "storage" | "name";

export interface JoinedTeam {
  id: string;
  displayName: string;
  webUrl?: string;
  /** Adresse der Standardbibliothek (aus teamDrives) */
  driveUrl?: string;
  /** Drive- und Wurzel-ID der Standardbibliothek (Wahl der Hauptablage) */
  driveId?: string;
  rootId?: string;
}

const norm = (url: string) => decodeURIComponent(url).replace(/\/$/, "").toLowerCase();

/**
 * Team, dessen Standardbibliothek die Hauptablage enthält (Adresse der Ablage beginnt mit der Bibliotheksadresse).
 * Liegt die Ablage auf einer anderen Site (z. B. eigene Site „Projekte“), gibt es keine Ableitung.
 */
export function teamOfStorage(storage: StorageLocation | undefined, teams: JoinedTeam[]): JoinedTeam | undefined {
  if (!storage?.url || storage.kind !== "sharepoint") return undefined;
  const at = norm(storage.url);
  const hits = teams.filter((x) => x.driveUrl && (at === norm(x.driveUrl) || at.startsWith(`${norm(x.driveUrl)}/`)));
  return hits.length === 1 ? hits[0] : undefined;
}

/** Kanal eines Teams, wie ihn der Abgleich liefert */
export interface ChannelPull {
  id: string;
  displayName: string;
  description?: string;
  membershipType?: string;
  webUrl?: string;
  teamId: string;
  /** Standardkanal des Teams („Allgemein“/„General“) */
  primary?: boolean;
  messages?: GChatMessage[];
}


/** Höchstens so viele Teams lesen (je Team zwei Anfragen im $batch, Nachrichten je Kanal) */
export const TEAM_LIMIT = 20;

/**
 * Kanäle aller Teams des Kontos (Standard-, private und geteilte Kanäle, soweit Graph sie dem Konto zeigt) samt
 * Standardkanal; Nachrichten nur mit Admin-Freigabe ChannelMessage.Read.All. `teams` = gelesene Teams (nur deren
 * Kanäle dürfen beim Übernehmen als „verschwunden“ gelten).
 */
export async function pullChannels(t: GraphTransport, joined: JoinedTeam[], caps: Capabilities, limited: string[], temporary: (id: string) => string, messages = true): Promise<{ channels: ChannelPull[]; teams: string[] }> {
  const list = joined.slice(0, TEAM_LIMIT);
  if (!list.length) return { channels: [], teams: [] };
  const res = await batchGet<{ value?: ChannelPull[]; id?: string }>(t, list.flatMap((x) => [`/teams/${x.id}/channels`, `/teams/${x.id}/primaryChannel?$select=id`]));
  const channels: ChannelPull[] = [];
  const teams: string[] = [];
  list.forEach((team, i) => {
    const got = res[2 * i]?.value;
    if (!got) return;
    teams.push(team.id);
    const primary = res[2 * i + 1]?.id;
    for (const c of got) channels.push({ id: c.id, displayName: c.displayName, description: c.description, membershipType: c.membershipType, webUrl: c.webUrl, teamId: team.id, primary: c.id === primary || undefined });
  });
  // i18n-ignore (Protokoll, nicht für Nutzer)
  logInfo("abgleich", `Teams: ${joined.length} des Kontos, ${teams.length} gelesen, ${channels.length} Kanäle`);
  // Nachrichten diesmal nicht (nur alle paar Minuten, graph/sync.ts `teamsFullMs`): bekannte bleiben, wie sie sind
  if (!messages) return { channels, teams };
  if (!caps.channelMessages) {
    limited.push("channelMessages");
    return { channels, teams };
  }
  if (!channels.length) return { channels, teams };
  // erste Anfrage einzeln: fehlt die Freigabe (403), gar nicht erst alle Kanäle fragen
  const first = channels[0]!;
  const one = await t.request<{ value: GChatMessage[] }>({ method: "GET", path: `/teams/${first.teamId}/channels/${first.id}/messages?$top=50&$expand=replies` });
  if (one.status === 401 || one.status === 403) {
    limited.push("channelMessages");
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "abgleich", `Kanalnachrichten: HTTP ${one.status} – Freigabe ChannelMessage.Read.All fehlt?`);
    return { channels, teams };
  }
  if (one.status >= 200 && one.status < 300) first.messages = one.body.value;
  else limited.push(temporary(first.id));
  const rest = channels.slice(1);
  setSyncDetail(1, channels.length);
  const msgs = await batchGet<{ value: GChatMessage[] }>(t, rest.map((c) => `/teams/${c.teamId}/channels/${c.id}/messages?$top=50&$expand=replies`), undefined, undefined, undefined, (n) => setSyncDetail(1 + n, channels.length));
  rest.forEach((c, i) => {
    if (msgs[i]) c.messages = msgs[i]!.value;
    else limited.push(temporary(c.id));
  });
  return { channels, teams };
}
