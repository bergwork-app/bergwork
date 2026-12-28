// Die eine Liste der Microsoft-Graph-Rechte (Rückmeldung 20.12.2026: eine Zustimmung, danach geht alles; keine Rechte
// streichen, die die Bedienung verschlechtern). Ohne Texte und ohne Abhängigkeiten, damit der Abgleich (graph/sync.ts)
// sie im Startpfad nutzen kann; die Gruppen für Menschen stehen in domain/access.ts. Gegenstück in Rust:
// src-tauri/src/auth/oauth.rs `SCOPES_WORK`/`SCOPES_PERSONAL`/`LEGACY_SCOPES` (graph/scopes.test.ts hält beide gleich).
// Nur delegiert: berg:work kann nie mehr als die angemeldete Person.

/** Arbeitskonto: genau diese Rechte, einmal von der IT freigegeben */
export const WORK_SCOPES = [
  "User.Read",
  "Mail.ReadWrite",
  "Mail.Send",
  "MailboxSettings.Read",
  "Calendars.ReadWrite",
  "Contacts.ReadWrite",
  "Tasks.ReadWrite",
  "Files.ReadWrite.All",
  "Sites.Read.All",
  "Sites.Manage.All",
  "Mail.ReadWrite.Shared",
  "Mail.Send.Shared",
  "Calendars.ReadWrite.Shared",
  "Contacts.ReadWrite.Shared",
  "Team.ReadBasic.All",
  "Channel.ReadBasic.All",
  "Channel.Create",
  "Channel.Delete.All",
  "ChannelMessage.Read.All",
  "ChannelMessage.Send",
  "ChannelMessage.ReadWrite",
  "Chat.ReadWrite",
  "Notes.ReadWrite.All",
  "TeamMember.ReadWrite.All",
] as const;

/** Persönliches Microsoft-Konto (outlook.com): die Person stimmt selbst zu */
export const PERSONAL_SCOPES = ["User.Read", "Mail.ReadWrite", "Mail.Send", "MailboxSettings.Read", "Calendars.ReadWrite", "Contacts.ReadWrite", "Tasks.ReadWrite", "Notes.ReadWrite", "Files.ReadWrite.All"] as const;

/**
 * Früher angefragt, heute von einem Recht der Liste abgedeckt (TeamMember.Read.All von TeamMember.ReadWrite.All,
 * Notes.ReadWrite von Notes.ReadWrite.All). Bestehende Büros haben sie oft noch statt des stärkeren erteilt; sie zählen,
 * bis die IT den einen Link geöffnet hat.
 */
export const LEGACY_SCOPES = ["TeamMember.Read.All", "Notes.ReadWrite"] as const;

/**
 * Bis 0.1.92 nur still bzw. optional angefragt: Büros mit älterer Freigabe haben genau diese nicht. Fehlt nur davon
 * etwas, sind es neue Funktionen (nichts ging verloren) – so sagt es die Oberfläche (#373).
 */
export const NEW_IN_0193 = ["TeamMember.ReadWrite.All", "Channel.Delete.All", "Sites.Manage.All"] as const;
export const onlyNewMissing = (missing: readonly string[]) => missing.length > 0 && missing.every((x) => (NEW_IN_0193 as readonly string[]).includes(x));

/** Abgedecktes Recht → das stärkere aus der Liste */
const COVERED_BY: Record<string, string> = { "teammember.read.all": "teammember.readwrite.all", "notes.readwrite": "notes.readwrite.all" };

/**
 * Wirklich zurückgenommene Rechte zwischen zwei Ständen. Ersetzt die IT ein abgedecktes Recht durch das stärkere (der
 * eine Link nach einer älteren Freigabe: TeamMember.Read.All → TeamMember.ReadWrite.All), ist nichts verloren.
 */
export function revokedScopes(before: readonly string[], after: readonly string[]): string[] {
  const have = new Set(after.map((x) => x.toLowerCase()));
  return before.filter((x) => !have.has(x.toLowerCase()) && !have.has(COVERED_BY[x.toLowerCase()] ?? ""));
}
