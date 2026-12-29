// Projekt = Ordner. Ablageorte in Microsoft 365, lokale Sync-Ordner je Gerät, Regel für Mailanhänge,
// Verknüpfungen (Outlook-Ordner, Kanal, OneNote) und Ordner der Projektablage, die noch kein Projekt sind.

import { projectTitle } from "./selectors";
import type {
  AttachmentRule,
  CompanySetup,
  Device,
  FileNode,
  FileRoot,
  FolderCandidate,
  FolderRole,
  ID,
  MailMessage,
  ProjectLinkOptions,
  State,
  StorageLocation,
  TemplateFolder,
} from "./types";
import { uid } from "./id";
import { dayKey } from "./dates";
import { tenantOf } from "./m365";
import { nameFor, sanitizeName } from "./naming";
import { withModules } from "./modules";
import { addStartPage } from "./notes-start";
import { currentLang, documentsLibrary, incomingFolder, outgoingFolder, projectSectionName, projectsFolder, t as tr } from "../i18n";
import { sectionPending } from "./indexes";
import { localPathIn } from "./sync-scope";

// ---------------------------------------------------------------- Standards

// Platzhalter in Anhangsregel und Ordnermuster: angezeigt und neu angelegt in Nutzersprache, erkannt in beiden
// Sprachen (gespeicherte Regeln bleiben gültig, wenn jemand die Sprache wechselt).
// i18n-ignore-start – Platzhalternamen sind gespeicherte Daten, nicht Anzeige
const TOKEN_NAMES = {
  date: ["Datum", "Date"],
  year: ["Jahr", "Year"],
  month: ["Monat", "Month"],
  sender: ["Absender", "Sender"],
  subject: ["Betreff", "Subject"],
  // Ordnerrolle als erster Pfadteil der Anhangsregel: „im Eingangsordner des Projekts“
  incoming: ["Eingang", "Incoming"],
  outgoing: ["Ausgang", "Outgoing"],
} as const;
// i18n-ignore-end
type TokenKey = keyof typeof TOKEN_NAMES;
const tokenKeyOf = new Map<string, TokenKey>(Object.entries(TOKEN_NAMES).flatMap(([k, names]) => names.map((n) => [n, k as TokenKey])));
/** Namen einer Ordnerrolle als Platzhalter in beiden Sprachen (`eingang`, `incoming`), klein */
export const roleTokenNames = (role: "incoming" | "outgoing"): string[] => TOKEN_NAMES[role].map((n) => n.toLowerCase());
/** `{Datum}` bzw. `{Date}` */
export const token = (key: TokenKey) => `{${TOKEN_NAMES[key][currentLang() === "en" ? 1 : 0]}}`;

/** Platzhalter `{…}` eines Musters (Anhangsregel, Ordnermuster) in die Schreibweise einer Sprache; Rest bleibt */
export const tokensIn = (text: string, lang: "de" | "en") =>
  text.replace(/\{([^{}]+)\}/g, (whole, name: string) => {
    const key = tokenKeyOf.get(name);
    return key ? `{${TOKEN_NAMES[key][lang === "en" ? 1 : 0]}}` : whole;
  });

/** Eingangsordner als Muster (`*Eingang*`): trifft ihn mit jeder Nummer davor (Rückmeldung 23.11.2026) */
export const incomingPattern = () => `*${incomingFolder()}*`;
/** Ausgangsordner als Muster (`*Ausgang*`) */
export const outgoingPattern = () => `*${outgoingFolder()}*`;

/**
 * Muster des Eingangs- bzw. Ausgangsordners (Unternehmenseinstellung „Eingangsordner“, Vorgabe `*Eingang*`): wohin
 * Dateien, Anhänge und Downloads beim Ablegen auf ein Projekt kommen und wofür `{Eingang}`/`{Ausgang}` in der
 * Anhangsregel steht. `/` trennt Unterordner, `*` steht für beliebige Zeichen.
 */
export function rolePattern(s: State, role: FolderRole): string {
  if (role === "outgoing") return outgoingPattern();
  return normalizeRulePath(companySetup(s).inboxPattern ?? "") || incomingPattern();
}

/**
 * Muster, nach denen ein vorhandener Eingangs- bzw. Ausgangsordner gesucht wird: das eingestellte Muster, ohne
 * Einstellung die Vorgabe in beiden Sprachen (`*Eingang*`, `*Incoming*`), Nutzersprache zuerst
 */
export function rolePatterns(s: State, role: FolderRole): string[] {
  const own = role === "incoming" ? normalizeRulePath(companySetup(s).inboxPattern ?? "") : "";
  if (own) return [own];
  const first = rolePattern(s, role);
  return [first, ...roleTokenNames(role).map((n) => `*${n}*`).filter((p) => p !== first.toLowerCase())];
}

/** `*Eingang*` bzw. `*Incoming*` vorn (Vorgabe der Anhangsregel) steht wie `{Eingang}` für den Eingangsordner */
export function withInboxToken(path: string): string {
  const segments = normalizeRulePath(path).split("/");
  const head = segments[0]?.toLowerCase() ?? "";
  return roleTokenNames("incoming").some((n) => head === `*${n}*`) ? [token("incoming"), ...segments.slice(1)].join("/") : path;
}
export const defaultRule = (): AttachmentRule => ({ enabled: true, path: `${incomingPattern()}/${token("date")} - ${token("sender")}`, skipInlineImages: true });
export const DEFAULT_LINKS: ProjectLinkOptions = { outlook: "owner", sharedMailbox: true, channel: true, notes: "notebook" };

export const ruleTokens = (): { token: string; label: string }[] => [
  { token: token("incoming"), label: tr("folderRoles.incomingFolder") },
  { token: token("date"), label: tr("setup.dateExample", { example: "2026-11-11" }) },
  { token: token("year"), label: tr("common.year") },
  { token: token("month"), label: tr("setup.monthExample", { example: "11" }) },
  { token: token("sender"), label: tr("common.sender") },
  { token: token("subject"), label: tr("common.subject") },
];

/** Einrichtung des Unternehmens (Standardwerte, solange noch nichts gespeichert ist) */
export function companySetup(s: State): CompanySetup {
  return s.setup ?? defaultSetup(s);
}

/** Aus der Firmendomain geratener Mandant der Beispieldaten (`contoso.onmicrosoft.com`) – nie im echten Betrieb zeigen */
const guessedTenant = (s: State) => `${tenantOf(s)}.onmicrosoft.com`;

/**
 * Mandant zum Anzeigen (#373): mit Microsoft-Konto nur, was echt ist – ein von der IT eingetragener Mandant bzw. die
 * Mandanten-ID des Kontos, nie der aus der Domain geratene Beispielname („contoso.onmicrosoft.com“ im Büro, 21.12.2026).
 * Beispieldaten: der Mandant der Beispielfirma. Lokal ohne Microsoft: nichts.
 */
export function tenantLabel(s: State): string {
  const set = s.setup?.tenant?.trim() ?? "";
  if (s.graph?.account) return set && set.toLowerCase() !== guessedTenant(s).toLowerCase() && !/^contoso\b/i.test(set) ? set : s.graph.account.tenantId || "";
  if (s.graph) return "";
  return set || guessedTenant(s);
}

export function defaultSetup(s: State): CompanySetup {
  return {
    // mit Microsoft-Konto nichts raten (#373); Beispieldaten behalten ihren Beispielmandanten
    tenant: s.graph?.account ? "" : guessedTenant(s),
    projectsStorage: sharePointLibrary(s, projectsFolder()),
    createProjects: "members",
    createProjectsIds: [],
    editTemplates: "owners",
    editTemplatesIds: [],
    attachmentRule: defaultRule(),
    links: { ...DEFAULT_LINKS },
    // Projektmails teilen: für neue Büros aus, bis extern geteilte Projektordner erkannt werden
    // (interne Notiz project-mails-external-shares); bestehende Einrichtungen ohne Feld bleiben an
    shareProjectMails: false,
  };
}

const compact = (name: string) => name.replace(/[^A-Za-z0-9]/g, "");

/** Standard-Dokumentbibliothek einer SharePoint-Site (deutsch: „Dokumente“, URL „Freigegebene Dokumente“) */
export function sharePointLibrary(s: State, site: string, library = documentsLibrary()): StorageLocation {
  const urlName = library === documentsLibrary() ? "Freigegebene Dokumente" : library;  // i18n-ignore – Name der SharePoint-Bibliothek in Microsoft 365
  return { kind: "sharepoint", site, library, path: "", url: `https://${tenantOf(s)}.sharepoint.com/sites/${compact(site)}/${encodeURIComponent(urlName)}` };
}

/** Web-Adresse eines Ordners */
export function storageUrl(loc: StorageLocation): string {
  if (loc.kind === "network") return loc.url;
  return loc.path ? `${loc.url}/${loc.path.split("/").map(encodeURIComponent).join("/")}` : loc.url;
}

/** OneDrive-Client: Bibliothek synchronisieren (öffnet den Sync-Client auf dem Desktop) */
export function oneDriveSyncUrl(loc: StorageLocation): string {
  const q = new URLSearchParams({ webUrl: loc.url, listTitle: loc.library, folderName: loc.path.split("/").pop() ?? "" });
  return `odopen://sync/?${q.toString()}`;
}

// ---------------------------------------------------------------- Ablageorte

const KIND_LABEL: Record<StorageLocation["kind"], string> = { sharepoint: "SharePoint", onedrive: "OneDrive", get network() { return tr("setup.networkDrive"); } };

/** Anzeige wie in `FileRoot.location`: „SharePoint – Firma › Projekte › Projektordner“ */
export function storageLabel(loc: StorageLocation): string {
  return [`${KIND_LABEL[loc.kind]} – ${loc.site}`, loc.library, ...loc.path.split("/").filter(Boolean)].join(" › ");
}

/**
 * Unterordner eines Ablageorts. Die feste Item-ID gehört zum Elternordner und wird nicht vererbt (sonst löste
 * `resolveStorage` jeden Projektordner zur Hauptablage auf: online die ganze Hauptablage statt des Projekts, neue
 * Ordner unter Gruppen in der Hauptablage); die Bibliothek (Drive-ID) bleibt dieselbe, Brotkrumen wachsen mit.
 */
export function childStorage(parent: StorageLocation, name: string): StorageLocation {
  const { itemId: _itemId, crumbs, ...rest } = parent;
  void _itemId;
  const child = safeName(name);
  return { ...rest, path: [parent.path, child].filter(Boolean).join("/"), ...(crumbs?.length ? { crumbs: [...crumbs, child] } : {}) };
}

/** Ordnername eines Projekts = seine Bezeichnung (nur Zeichen, die Ordnernamen nicht erlauben, fallen weg) */
export function projectFolderName(name: string): string {
  return sanitizeName("folder", name) || tr("common.newProject");
}

/** Ordner eines neuen Projekts in der Hauptablage: heißt wie die Bezeichnung */
export function defaultProjectStorage(s: State, name: string): StorageLocation {
  return childStorage(companySetup(s).projectsStorage, projectFolderName(name));
}

/** Persönlicher OneDrive-Ordner eines Mitarbeiters */
export function oneDriveStorage(s: State, userId: ID): StorageLocation {
  const p = s.people.find((x) => x.id === userId);
  const account = (p?.email ?? userId).replace(/[@.]/g, "_");
  return { kind: "onedrive", site: p?.name ?? "", library: documentsLibrary(), path: "", url: `https://${tenantOf(s)}-my.sharepoint.com/personal/${account}/Documents` };
}

/** Ablageort einer Wurzel setzen; `location` (Anzeige) wird mitgeführt */
export function setRootStorage(s: State, rootId: ID, storage: StorageLocation) {
  const root = s.fileRoots.find((r) => r.id === rootId);
  if (root) setStorageOf(root, storage);
}

/** Wie `setRootStorage`, für eine schon gefundene Wurzel */
export function setStorageOf(root: FileRoot, storage: StorageLocation) {
  root.storage = storage;
  root.location = storageLabel(storage);
}

/** Liegt `inner` in der Bibliothek/im Ordner `outer`? */
export function isInside(inner: StorageLocation, outer: StorageLocation): boolean {
  if (inner.url !== outer.url) return false;
  return !outer.path || inner.path === outer.path || inner.path.startsWith(`${outer.path}/`);
}

// ---------------------------------------------------------------- Geräte und lokale Sync-Ordner

export function devicesOf(s: State, userId: ID = s.me): Device[] {
  return (s.devices ?? []).filter((d) => d.userId === userId);
}

export const isMobileDevice = (d: Pick<Device, "platform">) => d.platform === "ios" || d.platform === "android";

/** Das Gerät, auf dem Bergwork gerade läuft (Desktop oder Handy des angemeldeten Benutzers) */
export function currentDevice(s: State, mobile: boolean): Device | undefined {
  const mine = devicesOf(s).sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
  return mine.find((d) => isMobileDevice(d) === mobile) ?? mine[0];
}

const sep = (d: Device) => (d.platform === "windows" ? "\\" : "/");

/** Vorschlag, wohin der OneDrive-Client eine Bibliothek synchronisiert */
export function defaultSyncPath(s: State, device: Device, loc: StorageLocation): string {
  const p = s.people.find((x) => x.id === device.userId);
  const user = (p?.email.split("@")[0] ?? "benutzer").replace(/[^a-z0-9.]/gi, "");
  const folder = loc.kind === "onedrive" ? `OneDrive - ${s.company.name}` : `${loc.site} - ${loc.library}`;
  if (device.platform === "windows") return loc.kind === "onedrive" ? `C:\\Users\\${user}\\${folder}` : `C:\\Users\\${user}\\${s.company.name}\\${folder}`;
  return loc.kind === "onedrive" ? `/Users/${user}/Library/CloudStorage/${folder}` : `/Users/${user}/Library/CloudStorage/OneDrive-${compact(s.company.name)}/${folder}`;
}

/** Bibliotheks-Adressen vergleichen (OneDrive-Client und Graph schreiben %20/Leerzeichen und den Schluss-„/“ verschieden) */
export function sameUrl(a: string, b: string): boolean {
  const norm = (u: string) => {
    try {
      u = decodeURI(u);
    } catch {
      /* unverändert */
    }
    return u.replace(/\/+$/, "").toLowerCase();
  };
  return norm(a) === norm(b);
}

export type SyncState = "synced" | "missing" | "online";

/** Desktop: ist die Bibliothek lokal synchronisiert? Mobil: immer online. */
export function syncState(device: Device | undefined, loc: StorageLocation | undefined): SyncState {
  if (!device || !loc || isMobileDevice(device) || loc.kind === "network") return "online";
  // synchronisiert = ein Eintrag bildet diesen Ort ab (ganze Bibliothek, Unterordner oder Verknüpfung, domain/sync-scope.ts)
  return localPathIn(device.syncs, loc, "/") !== null ? "synced" : "missing";
}

/** Bibliothek auf dem Gerät synchronisieren (simuliert den OneDrive-Client) */
export function syncLibrary(s: State, deviceId: ID, loc: StorageLocation, localPath?: string) {
  const device = (s.devices ?? []).find((d) => d.id === deviceId);
  if (!device || isMobileDevice(device)) return;
  const path = (localPath ?? defaultSyncPath(s, device, loc)).trim();
  // Ordner eines Orts in der Bibliothek (Pfad leer = ganze Bibliothek): ersetzt nur einen Eintrag für genau diesen Ort
  const scope = loc.path.split("/").filter(Boolean).join("/");
  const existing = device.syncs.find((x) => sameUrl(x.url, loc.url) && (x.scope ?? "") === scope);
  if (existing) existing.localPath = path;
  else device.syncs.push({ url: loc.url, localPath: path, ...(scope ? { scope } : {}) });
}

export function stopSync(s: State, deviceId: ID, url: string) {
  const device = (s.devices ?? []).find((d) => d.id === deviceId);
  if (device) device.syncs = device.syncs.filter((x) => x.url !== url);
}

/**
 * Lokaler Ordner einer Ablage-Wurzel auf einem Gerät: einmal gewählt (`chosen`) oder automatisch
 * aus der synchronisierten Bibliothek abgeleitet (`sync`). Mobil oder nicht synchronisiert: null.
 */
export function localPathOf(s: State, rootId: ID, deviceId: ID): { path: string; source: "chosen" | "sync" } | null {
  const root = s.fileRoots.find((r) => r.id === rootId);
  const device = (s.devices ?? []).find((d) => d.id === deviceId);
  if (!root || !device || isMobileDevice(device)) return null;
  const chosen = root.localPaths?.[deviceId];
  if (chosen) return { path: chosen, source: "chosen" };
  if (!root.storage) return null;
  const path = root.storage.kind === "network" ? null : localPathIn(device.syncs, root.storage, sep(device));
  return path ? { path, source: "sync" } : null;
}

/** Lokalen Ordner einmal festlegen (null = wieder automatisch) */
export function chooseLocalPath(s: State, rootId: ID, deviceId: ID, path: string | null) {
  const root = s.fileRoots.find((r) => r.id === rootId);
  if (!root) return;
  const next = { ...(root.localPaths ?? {}) };
  if (path && path.trim()) next[deviceId] = path.trim();
  else delete next[deviceId];
  root.localPaths = Object.keys(next).length ? next : undefined;
}

// ---------------------------------------------------------------- Regel für Mailanhänge

/** Mitgelieferte Automation „Mailanhänge ablegen“ (Etappe 7; ersetzt die Anhang-Regel als Einstellung) */
export const ATTACHMENTS_AUTOMATION = "bergwork.mail-attachments";

/** Ist die Regel schon umgezogen? Dann gilt die Automation (mit Abweichungen in Vorlage/Projekt). */
export const attachmentsAutomation = (s: State) => s.setup?.automations?.find((d) => d.id === ATTACHMENTS_AUTOMATION || d.manifest.id === ATTACHMENTS_AUTOMATION);

/**
 * Legt die alte Anhang-Regel noch ab? Nein, sobald die Automation im Unternehmen liegt oder ich sie selbst (persönlich)
 * habe – sonst legten Regel und Automation doppelt ab (Rückmeldung 23.11.2026: persönliche „Mailanhänge ablegen“ neben
 * der nicht übernommenen Regel; deren Einstellstellen gibt es nicht mehr).
 */
export const legacyFilingOff = (s: State) => !!attachmentsAutomation(s) || !!s.personalSetup?.[s.me]?.automations?.some((d) => d.manifest.id === ATTACHMENTS_AUTOMATION);

export function ruleOf(s: State, projectId: ID | undefined): AttachmentRule {
  const p = s.projects.find((x) => x.id === projectId);
  const auto = attachmentsAutomation(s);
  if (auto) {
    const t = p?.templateId ? s.templates.find((x) => x.id === p.templateId) : undefined;
    return automationRule(auto, [t?.automationOverrides?.[auto.id], p?.automationOverrides?.[auto.id]]);
  }
  return p?.attachmentRule ?? companySetup(s).attachmentRule ?? defaultRule();
}

export type Layer = { enabled?: boolean; values?: Record<string, string | number | boolean> } | undefined;

/** Regel aus der Automation: Unternehmen → Vorlage → Projekt (wie domain/automations.ts `effectiveEntry`, hier ohne den Automations-Teil im Startpfad) */
export function automationRule(auto: NonNullable<ReturnType<typeof attachmentsAutomation>>, layers: Layer[]): AttachmentRule {
  const set = layers.filter((o): o is NonNullable<Layer> => !!o);
  const v: Record<string, unknown> = Object.assign(Object.fromEntries(Object.entries(auto.manifest.settings ?? {}).map(([k, x]) => [k, x.default])), auto.values, ...set.map((o) => o.values));
  return {
    enabled: !!auto.approved && set.reduce<boolean>((on, o) => o.enabled ?? on, auto.enabled),
    path: normalizeRulePath(String(v.path || defaultRule().path)),
    skipInlineImages: v.skipInlineImages !== false,
    ...(v.emptyFolders === undefined ? {} : { emptyFolders: !!v.emptyFolders }),
  };
}

/** Regel eines Projekts setzen; null = Unternehmensstandard verwenden */
export function setAttachmentRule(s: State, projectId: ID, rule: AttachmentRule | null) {
  const p = s.projects.find((x) => x.id === projectId);
  if (!p) return;
  if (rule) p.attachmentRule = { ...rule, path: normalizeRulePath(rule.path) };
  else delete p.attachmentRule;
}

const TOKEN = /\{([^{}]*)\}/g;
const RULE_KEYS = new Set<TokenKey>(["date", "year", "month", "sender", "subject"]);
const ROLE_KEYS: Partial<Record<TokenKey, FolderRole>> = { incoming: "incoming", outgoing: "outgoing" };

export function normalizeRulePath(path: string): string {
  return (
    path
      .split(/[\\/]+/)
      .map((x) => x.trim())
      // `.`/`..` und Laufwerke (`C:`) nie: der Ablageort bleibt im Projekt (#354)
      .filter((x) => x && x !== "." && x !== ".." && !/^[a-z]:$/i.test(x))
      .join("/")
  );
}

/**
 * Fehler im Pfad – nur „leer“. Ein `{…}`, das kein Platzhalter ist, ist kein Fehler: es wird als Ordnername ohne
 * Klammern verwendet (`ruleLiterals`, Rückmeldung 23.11.2026: den fehlenden Ordner anlegen statt einen Fehler zu zeigen).
 */
export function ruleProblems(path: string): string[] {
  return normalizeRulePath(path) ? [] : [tr("setup.pathMissing")];
}

/** `{…}` im Pfad, die kein Platzhalter sind (bzw. eine Ordnerrolle nicht ganz vorn): werden zum Ordnernamen ohne Klammern */
export function ruleLiterals(path: string): string[] {
  const out = new Set<string>();
  normalizeRulePath(path)
    .split("/")
    .forEach((seg, i) => {
      for (const m of seg.matchAll(TOKEN)) {
        const key = tokenKeyOf.get(m[1]!);
        // Ordnerrolle nur als ganzer erster Pfadteil
        if (key && ROLE_KEYS[key] && i === 0 && seg === m[0]) continue;
        if (!key || !RULE_KEYS.has(key)) out.add(m[0]);
      }
    });
  return [...out];
}

/** Je Mail ein eigener Ordner, wenn der letzte Pfadteil einen Platzhalter enthält */
export function isPerMailPath(path: string): boolean {
  const last = normalizeRulePath(withRuleRole(path, null)).split("/").pop() ?? "";
  return [...last.matchAll(TOKEN)].some((m) => RULE_KEYS.has(tokenKeyOf.get(m[1]!)!));
}

function cleanSubject(subject: string) {
  return subject.replace(/^((re|aw|wg|fw|fwd)\s*:\s*)+/i, "").slice(0, 60).trim();
}

/** Ordnerrolle am Anfang des Regelpfads (`{Eingang}/…`), sonst null (Pfad ab Projektwurzel) */
export function ruleRole(path: string): FolderRole | null {
  const first = normalizeRulePath(path).split("/")[0] ?? "";
  const m = first.match(/^\{([^{}]*)\}$/);
  return (m && ROLE_KEYS[tokenKeyOf.get(m[1]!)!]) || null;
}

/** Regelpfad mit anderer (oder ohne) Ordnerrolle am Anfang */
export function withRuleRole(path: string, role: FolderRole | null): string {
  const segments = normalizeRulePath(path).split("/").filter(Boolean);
  if (ruleRole(path)) segments.shift();
  return [...(role ? [token(role)] : []), ...segments].join("/");
}

/**
 * Pfad der Regel für eine Mail auflösen (Ordnernamen, bereits dateisystemsicher). Eine Ordnerrolle am Anfang
 * gehört nicht dazu (`ruleRole`) – der Pfad beginnt dann im Ordner dieser Rolle.
 */
export function resolveRulePath(path: string, mail: Pick<MailMessage, "date" | "from" | "subject">): string[] {
  const day = dayKey(mail.date);
  const values: Partial<Record<TokenKey, string>> = {
    date: day,
    year: day.slice(0, 4),
    month: day.slice(5, 7),
    sender: mail.from.name || mail.from.email,
    subject: cleanSubject(mail.subject) || tr("setup.noSubject"),
  };
  return normalizeRulePath(withRuleRole(path, null))
    .split("/")
    .map((seg) =>
      seg
        // kein Platzhalter: Name ohne Klammern; `*` aus Absender/Betreff ist kein Suchmuster
        .replace(TOKEN, (_whole, key: string) => values[tokenKeyOf.get(key)!]?.replace(/\*/g, " ") ?? key)
        // `*` bleibt für die Suche nach einem vorhandenen Ordner (domain/mail.ts `attachmentFolder`)
        .split("*")
        .map(safeName)
        .join("*"),
    )
    .filter((seg) => seg.replace(/\*/g, ""));
}

/**
 * Beispiel für die Vorschau im Formular; `{Eingang}` zeigt den Ordner der Struktur (Vorlage bzw. Unternehmen), der
 * zum Muster passt, sonst den Namen, unter dem er angelegt würde
 */
export function ruleExample(path0: string, folders: TemplateFolder[] = [], pattern = incomingPattern()): string {
  const path = withInboxToken(path0);
  const role = ruleRole(path);
  const base: string[] = [];
  let list = folders;
  for (const seg of role ? (role === "outgoing" ? outgoingPattern() : pattern).split("/") : []) {
    const re = new RegExp(`^${seg.split("*").map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "i");
    const hit = list.find((f) => re.test(f.name));
    base.push(hit?.name ?? (seg.replace(/\*+/g, "").replace(/^[\s_.-]+|[\s_.-]+$/g, "") || seg));
    list = hit?.children ?? [];
  }
  // i18n-ignore – Beispiel in der Oberfläche, kein Datenname
  return [...base, ...resolveRulePath(path, { date: new Date().toISOString(), from: { name: tr("setup.exampleSender"), email: "kim@example.com" }, subject: tr("setup.exampleSubject") })].join(" › ");
}

/** Logos aus Signaturen u. ä.: im Text eingebettete Bilder (Outlook `isInline`), sonst kleine Bilder */
export function isInlineImage(a: { mime: string; size: number; inline?: boolean }) {
  return (!!a.inline && (a.mime.startsWith("image/") || !a.mime)) || (a.mime.startsWith("image/") && a.size < 30_000);
}

export function safeName(name: string) {
  return name.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------- Verknüpfungen

/** Vorgabe für Outlook-Ordner, Kanal und OneNote: Vorlage vor Unternehmensstandard; nicht genutzte Programme aus */
export function linksFor(s: State, templateId: ID | null | undefined): ProjectLinkOptions {
  const t = s.templates.find((x) => x.id === templateId);
  return withModules(s, { ...DEFAULT_LINKS, ...companySetup(s).links, ...t?.links });
}

export function ruleFor(s: State, templateId: ID | null | undefined): AttachmentRule {
  const t = s.templates.find((x) => x.id === templateId);
  return { ...(t?.attachmentRule ?? companySetup(s).attachmentRule ?? defaultRule()) };
}

/** Personen, deren Postfach einen Outlook-Projektordner bekommt */
export function outlookPeople(links: ProjectLinkOptions, ownerId: ID, memberIds: ID[]): ID[] {
  if (links.outlook === "none") return [];
  if (links.outlook === "owner") return ownerId ? [ownerId] : [];
  return Array.from(new Set([ownerId, ...memberIds])).filter(Boolean);
}

/**
 * Outlook-Ordner „Projekte“ eines Postfachs (legt ihn bei Bedarf an, Mail #9): Projektordner gehören darunter – ohne
 * ihn landeten sie auf oberster Ebene und erschienen in berg:work nicht. Der Abgleich übernimmt einen vorhandenen
 * gleichnamigen Ordner (409 → bestehenden verwenden).
 */
export function ensureProjectsParent(s: State, mailboxId: ID): ID {
  const found = s.mailFolders.find((f) => f.mailboxId === mailboxId && f.kind === "projects");
  if (found) return found.id;
  const id = `${mailboxId}:projects`;
  s.mailFolders.push({ id, mailboxId, parentId: null, name: projectsFolder(), kind: "projects" });
  return id;
}

/** Outlook-Projektordner in einem Postfach anlegen oder entfernen (Mails darin wandern ins Archiv) */
export function setOutlookFolder(s: State, projectId: ID, mailboxId: ID, on: boolean) {
  const p = s.projects.find((x) => x.id === projectId);
  if (!p) return;
  const id = `${mailboxId}:p:${projectId}`;
  const exists = s.mailFolders.some((f) => f.id === id);
  if (on && !exists) {
    const parent = ensureProjectsParent(s, mailboxId);
    s.mailFolders.push({ id, mailboxId, parentId: parent, name: nameFor(s, "outlook", p), kind: "project", projectId });
    if (!p.outlookFolderIds.includes(id)) p.outlookFolderIds.push(id);
    log(s, "to-outlook", tr("setup.outlookFolderCreatedIn", { project: projectTitle(p, s), mailboxName: mailboxName(s, mailboxId) }));
  }
  if (!on && exists) {
    for (const m of s.mails) if (m.folderId === id) m.folderId = `${mailboxId}:archive`;
    s.mailFolders = s.mailFolders.filter((f) => f.id !== id);
    p.outlookFolderIds = p.outlookFolderIds.filter((x) => x !== id);
    log(s, "to-outlook", tr("setup.outlookFolderRemovedFrom", { project: projectTitle(p, s), mailboxName: mailboxName(s, mailboxId) }));
  }
}

const mailboxName = (s: State, id: ID) => s.mailboxes.find((m) => m.id === id)?.address ?? id;

/**
 * Projekt ohne Ordner nachträglich verknüpfen: neuer Ordner in der Hauptablage (Muster der Einrichtung) oder ein
 * vorhandener Ordner der Ablage-Durchsicht (`candidateId`, Inhalt wird übernommen). Liefert die Wurzel-ID.
 */
export function linkProjectFolder(s: State, projectId: ID, candidateId?: ID, byId: ID = s.me): ID | undefined {
  const p = s.projects.find((x) => x.id === projectId);
  if (!p) return undefined;
  const rootId = `root:${projectId}`;
  if (s.fileRoots.some((r) => r.id === rootId)) return rootId;
  const candidate = s.folderCandidates?.find((c) => c.id === candidateId);
  s.fileRoots.push({ id: rootId, kind: "project", projectId, label: p.name });
  setRootStorage(s, rootId, candidate?.storage ?? defaultProjectStorage(s, p.name));
  if (candidate) {
    importCandidateFiles(s, candidate, rootId, byId);
    s.folderCandidates = s.folderCandidates!.filter((c) => c.id !== candidate.id);
  }
  log(s, "provision", tr("setup.folder", { project: projectTitle(p, s), value: candidate ? tr("setup.linked") : tr("setup.created") }));
  return rootId;
}

/** Kanal im gemeinsamen Team anlegen (falls noch keiner) */
export function createProjectChannel(s: State, projectId: ID): ID | undefined {
  const p = s.projects.find((x) => x.id === projectId);
  if (!p) return undefined;
  const existing = s.channels.find((c) => c.id === p.teamsChannelId || (c.kind === "channel" && c.projectId === projectId));
  if (existing) return existing.id;
  const id = uid("ch");
  s.channels.push({ id, kind: "channel", projectId, name: nameFor(s, "channel", p), memberIds: [...p.memberIds] });
  p.teamsChannelId = id;
  p.links = { ...(p.links ?? DEFAULT_LINKS), channel: true };
  log(s, "to-teams", tr("setup.channelCreatedIn", { name: p.name, teamName: s.company.teamName }));
  return id;
}

/** OneNote für das Projekt anlegen: eigenes Notizbuch oder Abschnitt im Team-Notizbuch */
export function createProjectNotes(s: State, projectId: ID, mode: "notebook" | "section", byId: ID = s.me): ID | undefined {
  const p = s.projects.find((x) => x.id === projectId);
  if (!p) return undefined;
  if (p.notebookId && s.notebooks.some((n) => n.id === p.notebookId)) return p.notebookId;
  const now = new Date().toISOString();
  const team = s.notebooks.find((n) => n.id === companySetup(s).teamNotebookId);
  let sectionId: ID;
  if (mode === "section" && team) {
    sectionId = uid("sec");
    const order = Math.max(-1, ...s.sections.filter((x) => x.notebookId === team.id).map((x) => x.order)) + 1;
    s.sections.push({ id: sectionId, notebookId: team.id, name: nameFor(s, "section", p), order });
    p.notebookId = team.id;
    p.noteSectionId = sectionId;
  } else {
    const notebookId = uid("nb");
    s.notebooks.push({ id: notebookId, name: nameFor(s, "notebook", p), scope: "project", projectId });
    sectionId = uid("sec");
    s.sections.push({ id: sectionId, notebookId, name: projectSectionName(), order: 0 });
    p.notebookId = notebookId;
    delete p.noteSectionId;
  }
  addStartPage(s, p, sectionId, byId, now);
  p.links = { ...(p.links ?? DEFAULT_LINKS), notes: team && mode === "section" ? "section" : "notebook" };
  return p.notebookId;
}

/** Abschnitte, die zu einem Projekt gehören (eigenes Notizbuch: alle; Team-Notizbuch: nur der Projektabschnitt) */
export function projectSectionIds(s: State, projectId: ID): ID[] {
  const p = s.projects.find((x) => x.id === projectId);
  if (!p) return [];
  if (p.noteSectionId) return [p.noteSectionId];
  return s.sections.filter((x) => x.notebookId === p.notebookId).map((x) => x.id);
}

function log(s: State, direction: State["sync"][number]["direction"], text: string) {
  s.sync.push({ id: uid("sync"), at: new Date().toISOString(), direction, text });
  if (s.sync.length > 200) s.sync.splice(0, s.sync.length - 200);
}

// ---------------------------------------------------------------- Vorhandene Ordner → Projekt

const flatNames = (folders: TemplateFolder[]): string[] => folders.flatMap((f) => [f.name.toLowerCase(), ...flatNames(f.children)]);

/**
 * Vorlage, deren Ordnerstruktur am besten passt: deckt die meisten vorhandenen Ordner ab, bei Gleichstand die
 * schlankere. Nur ein Vorschlag – die Oberfläche zeigt ihn als „passt zu …“ und wendet ihn nie still an.
 */
export function suggestTemplate(s: State, folders: TemplateFolder[]): { templateId: ID; score: number } | null {
  const have = new Set(flatNames(folders));
  if (!have.size) return null;
  let best: { templateId: ID; score: number; fit: number } | null = null;
  for (const t of s.templates.filter((x) => x.active)) {
    const want = new Set(flatNames(t.folders));
    if (!want.size) continue;
    const hits = [...have].filter((n) => want.has(n)).length;
    const score = hits / have.size;
    const fit = hits / want.size;
    if (hits && (!best || score > best.score || (score === best.score && fit > best.fit))) best = { templateId: t.id, score, fit };
  }
  return best && { templateId: best.templateId, score: best.score };
}

export interface DetectedFolder {
  candidate: FolderCandidate;
  /** Bezeichnung = Ordnername, 1:1 (nichts wird zerlegt; Nummer & Co. trägt man bei Bedarf nach) */
  name: string;
  /** Vorschlag nach der Ordnerstruktur (`suggestTemplate`) – nur anzeigen, nie still anwenden */
  suggestedTemplateId: ID | null;
}

/** Ordner der Projektablage, die noch kein Projekt sind (neueste zuerst) */
export function detectFolders(s: State, options: { includeIgnored?: boolean } = {}): DetectedFolder[] {
  const linked = new Set(s.fileRoots.filter((r) => r.storage).map((r) => `${r.storage!.url}|${r.storage!.path}`));
  return (s.folderCandidates ?? [])
    .filter((c) => (options.includeIgnored || !c.ignored) && !linked.has(`${c.storage.url}|${c.storage.path}`))
    .map((candidate) => ({ candidate, name: candidate.name, suggestedTemplateId: suggestTemplate(s, candidate.folders)?.templateId ?? null }))
    .sort((a, b) => b.candidate.modifiedAt.localeCompare(a.candidate.modifiedAt));
}

/** „Kein Projekt“ – Ordner nicht mehr vorschlagen (oder wieder vorschlagen) */
export function ignoreFolder(s: State, candidateId: ID, ignored = true) {
  const c = s.folderCandidates?.find((x) => x.id === candidateId);
  if (c) c.ignored = ignored || undefined;
}

/** Struktur eines Ordners in die Ablage-Wurzel übernehmen (Ordner + Dateien) */
export function importCandidateFiles(s: State, candidate: FolderCandidate, rootId: ID, byId: ID) {
  const at = candidate.modifiedAt;
  const ensure = (path: string): ID | null => {
    let parent: ID | null = null;
    for (const name of path.split("/").filter(Boolean)) {
      let node = s.files.find((x) => x.rootId === rootId && x.parentId === parent && x.kind === "folder" && x.name === name);
      if (!node) {
        node = { id: uid("f"), rootId, parentId: parent, name, kind: "folder", createdAt: at, modifiedAt: at, modifiedBy: candidate.modifiedBy };
        s.files.push(node);
      }
      parent = node.id;
    }
    return parent;
  };
  const walk = (folders: TemplateFolder[], prefix: string) => {
    for (const f of folders) {
      const path = prefix ? `${prefix}/${f.name}` : f.name;
      ensure(path);
      walk(f.children, path);
    }
  };
  walk(candidate.folders, "");
  for (const f of candidate.files) {
    s.files.push({
      id: uid("f"),
      rootId,
      parentId: ensure(f.path),
      name: f.name,
      kind: "file",
      mime: f.mime,
      size: f.size,
      createdAt: at,
      modifiedAt: at,
      modifiedBy: candidate.modifiedBy ?? byId,
      content: { type: "generated", preview: previewFor(f.mime, f.name), seed: f.size % 997, title: f.name.replace(/\.[^.]+$/, "") },
    });
  }
}

function previewFor(mime: string, name: string): "plan" | "photo" | "sheet" | "doc" | "pdf" | "cad" | "points" {
  if (mime.startsWith("image/")) return "photo";
  if (/\.(dwg|dxf)$/i.test(name)) return "cad";
  if (/sheet|excel|csv/.test(mime)) return "sheet";
  if (/plan/i.test(name)) return "plan";
  if (mime === "application/pdf") return "pdf";
  return "doc";
}

/** Ordnerbaum aus `TemplateFolder`s um fehlende Ordner ergänzen (vorhandene bleiben) */
export function mergeFolders(s: State, rootId: ID, folders: TemplateFolder[], byId: ID, now: string, resolveName: (n: string) => string = (n) => n) {
  // vorhandene Ordner dieser Ablage einmal nachschlagen (nicht je Ordner über alle Dateien)
  const key = (parentId: ID | null, name: string) => `${parentId ?? ""}/${name.toLowerCase()}`;
  const existing = new Map<string, FileNode>();
  for (const x of s.files) if (x.rootId === rootId && x.kind === "folder" && !x.trashedAt && !existing.has(key(x.parentId, x.name))) existing.set(key(x.parentId, x.name), x);
  const add = (list: TemplateFolder[], parentId: ID | null) => {
    for (const f of list) {
      const name = resolveName(f.name);
      let node = existing.get(key(parentId, name));
      if (!node) {
        node = { id: uid("f"), rootId, parentId, name, kind: "folder", createdAt: now, modifiedAt: now, modifiedBy: byId };
        s.files.push(node);
        existing.set(key(parentId, name), node);
      }
      add(f.children, node.id);
    }
  };
  add(folders, null);
}
