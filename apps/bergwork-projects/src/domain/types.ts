// Bergwork Projects – fachliches Datenmodell (V2).
// Alles ist über stabile IDs verknüpft; Namen und Pfade sind nur Anzeige.
// Zeiten sind ISO-Strings (UTC), Tage `YYYY-MM-DD` (lokal).

import type { AblagenDoc } from "./ablagen";
import type { GeraeteBericht } from "./geraete-bericht";

import type { AutomationDef, AutomationHalt, AutomationOverride, AutomationRun, OwnApproval } from "./automations";
import type { InflightRun, MailCursor, QueuedEvent } from "./automation-backlog";
import type { RichSignature } from "./signature";

export type ID = string;
export type ISO = string;

export type Scope = "personal" | "company";

export type TabId =
  | "projects"
  | "files"
  | "mail"
  | "tasks"
  | "chat"
  | "calendar"
  | "contacts"
  | "notes"
  | "people"
  | "templates"
  | "insights";

export interface Person {
  id: ID;
  name: string;
  initials: string;
  email: string;
  title: string;
  phone?: string;
  /** Rollen aus Microsoft 365 (Entra-Adminrollen, Team-Besitz, Postfachrechte) – gelesen, nicht in Bergwork gepflegt */
  msRoles?: MsRole[];
  /** Farbe des Outlook-Kalenders dieser Person (Startwert der Kalenderfarbe; fehlt = Outlook „automatisch“/unbekannt) */
  calendarColor?: TaskColor;
  /** Objekt in Microsoft 365 (fehlt im Demo-Modus und vor der ersten Übertragung) */
  graph?: GraphRef;
}

export interface Company {
  id: ID;
  name: string;
  domain: string;
  /** Allgemeines Firmenpostfach (Mailbox-ID). */
  sharedMailboxId: ID;
  /** Das eine gemeinsame Teams-Team, in dem jedes Projekt einen Kanal hat. */
  teamName: string;
  /** Firmenadresse aus Microsoft 365 (`/organization`); daraus das Bundesland für Feiertage (`domain/holidays.ts`) */
  address?: CompanyAddress;
  /** Organisationsname aus Microsoft 365 (`/organization` displayName, nur auf dem Gerät; domain/company-name.ts) */
  orgName?: string;
  /** `name` stammt aus Microsoft 365 (nicht vom Verwalter gesetzt): steht so nicht in einrichtung.json */
  nameSource?: "microsoft";
}

export interface CompanyAddress {
  street?: string;
  postalCode?: string;
  city?: string;
  /** Bundesland, wie in Microsoft 365 eingetragen („Baden-Württemberg“, „BW“) */
  state?: string;
  /** Länderkürzel (`countryLetterCode`, z. B. „DE“) */
  country?: string;
}

// ---------------------------------------------------------------- Projekte, Variablen, Rollen

export type VariableType = "text" | "number" | "date" | "money" | "address" | "boolean";

export interface Variable {
  /** Stabiler Schlüssel für `f{variablen.<key>}`. */
  key: string;
  label: string;
  type: VariableType;
  value: string;
  required?: boolean;
}

/** Wer eine Rolle ausfüllt: externer Kontakt (Kunde, Partner …) oder Mitarbeiter (interne Rolle) */
export type RoleKind = "contact" | "person";

export interface Role {
  /** Stabiler Schlüssel für `f{roles.<key>.name}`. */
  key: string;
  label: string;
  required?: boolean;
  /** fehlt = Kontaktrolle */
  kind?: RoleKind;
  /** Gebundene Kontakte (normalerweise genau einer). */
  contactIds: ID[];
  /** Interne Rolle: gebundene Mitarbeiter */
  personIds?: ID[];
}

/**
 * Zwischenebene der Hauptablage (z. B. ein Jahresordner zwischen Hauptablage und Projektordnern): nur eine Gruppe in der
 * Projektleiste, kein Projekt. Name = Ordnername, ID aus der Ordner-ID (Microsoft 365) bzw. dem Pfad (lokal).
 */
export interface ProjectGroup {
  id: ID;
  name: string;
  /** übergeordnete Gruppe (null = direkt in der Hauptablage) */
  parentId: ID | null;
  /** Reihenfolge wie im Ordner (nach Name, natürlich sortiert) */
  order: number;
  /** Ort des Ordners (Hauptablage › … › Gruppe) */
  storage: StorageLocation;
  /** Microsoft 365: Ordner-ID und Bibliothek */
  graph?: GraphRef;
  /** Projekt-Überordner (fehlt = Firmen-Hauptablage) */
  baseId?: ID;
}

/** Projekt von Hand erledigt bzw. zurückgenommen: wann, von wem (Personen-ID, Entra-ID, Name zur Anzeige) */
export interface ProjectDone {
  on: boolean;
  at: ISO;
  by: ID;
  aad?: string;
  byName?: string;
}

export interface Project {
  id: ID;
  /** Projektnummer – optional ("" = keine), geht in keinen Namen ein */
  number: string;
  /** Bezeichnung = Name des Projektordners (1:1, beide Richtungen; `domain/naming.ts`) */
  name: string;
  /** lucide-Iconname (siehe ui/ProjectIcon). */
  icon: string;
  /** Farbe des Projektsymbols (Notion-Palette). Fehlt sie, wählt die UI eine feste Farbe aus der ID. */
  iconColor?: TaskColor;
  /**
   * Selbst gewähltes Emoji (OpenMoji-Name, ui/emoji.tsx). Fehlt es, zeigt das Projekt das Emoji seiner Art (`icon`) als
   * Vorschlag. Optional und additiv in projekt.json (ab 0.1.20 bleiben unbekannte Felder; 0.1.19 verliert es, dann
   * kommt das Typ-Emoji zurück – Leitstand Projects 19.12.2026).
   */
  emoji?: string;
  createdAt: ISO;
  ownerId: ID;
  memberIds: ID[];
  templateId?: ID;
  templateVersion?: number;
  archived: boolean;
  variables: Variable[];
  roles: Role[];
  /** Persönliche Kontakte am Projekt (`.bergwork/projekt-team.json` `contacts`), damit das Team sie sieht */
  contactCards?: Record<ID, ContactCard>;
  /** Wer welches Feld zuletzt ausdrücklich gesetzt hat (`.bergwork/projekt-team.json` `stamps`, z. B. Projektleitung) */
  stamps?: Record<string, FieldStamp>;
  /**
   * Widersprüche je Feld und Person (`.bergwork/projekt-team.json` `conflicts`): Werte, die gleichzeitig gesetzt wurden und nicht gelten (es gilt
   * der frühere), oder die ein älterer App-Stand ohne Stempel überschrieben hat. Sichtbar, bis jemand neu wählt.
   */
  conflicts?: Record<string, Record<string, FieldConflict>>;
  /**
   * Von Hand als erledigt angehakt (`.bergwork/projekt-team.json` `done`, fürs ganze Team; domain/project-done.ts). Die
   * automatische Gruppe bleibt darunter unverändert; `on: false` = zurückgenommen (der spätere Zeitpunkt gilt).
   */
  manualDone?: ProjectDone;
  /** Verbundener Outlook-Ordner (MailFolder-ID im persönlichen Postfach des Anlegers und im Firmenpostfach). */
  outlookFolderIds: ID[];
  teamsChannelId: ID;
  notebookId: ID;
  lastActivity: ISO;
  /** OneNote: Abschnitt im Team-Notizbuch statt eigenem Notizbuch (`notebookId` = Team-Notizbuch) */
  noteSectionId?: ID;
  /** Wohin Mailanhänge gespeichert werden; fehlt = Unternehmensstandard */
  attachmentRule?: AttachmentRule;
  /** Automationen nur dieses Projekts (domain/automations.ts) */
  automations?: AutomationDef[];
  /** Abweichungen dieses Projekts für geerbte Automationen (Unternehmen, Vorlage; Schlüssel = Automation) */
  automationOverrides?: Record<ID, AutomationOverride>;
  /** Kontaktvorschläge aus Mails dieses Projekts; fehlt = Unternehmensstandard */
  contactSuggestions?: boolean;
  /** Bei der Anlage gewählte Verknüpfungen (Outlook-Ordner, Kanal, OneNote) */
  links?: ProjectLinkOptions;
  /** Budget/Angebot (Stunden, Betrag, Positionen) – optional, fehlt = Vorgabe der Vorlage bzw. keins */
  budget?: ProjectBudget;
  /** Kostenstelle (Auswertung/Export); fehlt = Kostenstelle des Budgets bzw. keine */
  costCenter?: string;
  /**
   * Automatisch aus einem Unterordner der Hauptablage übernommen (Bezeichnung = Ordnername). Solange darin nichts
   * passiert, legt Bergwork in Microsoft 365 nichts an (kein Plan, keine projekt.json) – erst bei der ersten eigenen
   * Änderung am Projekt (graph/ops.ts).
   */
  folderOnly?: boolean;
  /**
   * Ordner in der gelesenen Ablage verschwunden (im Explorer gelöscht oder hinaus verschoben, domain/folder-projects.ts
   * `folderVanished`): seitdem archiviert; kommt der Ordner zurück, ist das Projekt wieder da. Nur in diesem Zustand,
   * nie in projekt.json (0.1.19 im Team).
   */
  vanishedAt?: ISO;
  /** Hinweis „Ordner gelöscht“ für dieses Projekt geschlossen */
  vanishSeen?: boolean;
  /**
   * Ordner in Microsoft 365 nachweislich gelöscht (#357: Leseanfrage auf seine ID → 404, graph/projektordner-pruefen.ts
   * bzw. graph/exec.ts `projektordnerGeloescht`): Projekt bleibt aktiv mit Lage „in Microsoft 365 gelöscht“. Nur im
   * Gerätezustand, nie in projekt.json.
   */
  ordnerGeloeschtAt?: ISO;
  /**
   * Feste Kennung des lokal/im Netz gelesenen Projektordners (Rust `list_local_dirs` → `fsops::dir_id`): wird der
   * Ordner im Explorer umbenannt oder verschoben, bleibt das Projekt dasselbe. Nur im Gerätezustand, nie in projekt.json
   */
  localDirId?: string;
  /**
   * Gruppe in der Projektleiste = Ordner, in dem der Projektordner liegt, wenn die Projekte Ebenen tiefer liegen
   * (`setup.projectDepth`, `domain/project-depth.ts`). Folgt dem Ordner (Verschieben im Explorer ↔ in der App);
   * steht nicht in projekt.json.
   */
  groupId?: ID;
  /** Projekt-Überordner, aus dem das Projekt stammt (fehlt = Firmen-Hauptablage; sonst persönlicher Überordner) */
  baseId?: ID;
  /** Objekt in Microsoft 365 (fehlt im Demo-Modus und vor der ersten Übertragung) */
  graph?: GraphRef;
}

// ---------------------------------------------------------------- Aufgaben

/**
 * Grundart eines Status – fester, kleiner Satz (wie Jira-Statuskategorien, Linear-Workflow-Typen). Trägt die
 * Grundbedeutung, die Planner-/To-Do-Abbildung und die Spalten projektübergreifender Boards.
 */
export type StatusKind = "open" | "active" | "waiting" | "done" | "canceled";

/** Einzeln überschreibbare Bedeutung eines Status; fehlt = Standard der Grundart (domain/status.ts) */
export type StatusFlag = "countsDone" | "countsTotal" | "actionable" | "parksProject" | "reminders" | "stopsTimer" | "review";

/** Ein Status eines Ablaufs (Unternehmen → Vorlage → Projekt kopiert). Name, Symbol, Farbe sind frei. */
export interface StatusDef {
  name: string;
  /** lucide-Name (Status- oder Projektsymbol); fehlt = Symbol der Grundart */
  icon?: string;
  /** Notion-Farbe; fehlt = Farbe der Grundart */
  color?: TaskColor;
  kind: StatusKind;
  /** zählt im Fortschritt als erledigt, setzt completedAt */
  countsDone?: boolean;
  /** zählt im Fortschritt überhaupt mit */
  countsTotal?: boolean;
  /** hier ist etwas zu tun: Offen-Zahl, Persönlich-Filter, Zeitleiste, Meine Aufgaben */
  actionable?: boolean;
  /** Projekt rückt in die Gruppe „Wartet“, wenn alles Offene so ist */
  parksProject?: boolean;
  /** Fälligkeit/Erinnerung aktiv, „überfällig“ wird angezeigt */
  reminders?: boolean;
  /** Wechsel in diesen Status beendet laufende Tätigkeiten an der Aufgabe; fehlt = wenn nicht handlungsfähig, erledigt oder nicht mitzählend */
  stopsTimer?: boolean;
  /** Prüfstatus: wer nicht freigeben darf (`CompanySetup.approval`), kann Aufgaben nur hierher „zur Freigabe“ geben */
  review?: boolean;
  /** Startstatus (neue Aufgaben, Wiedereröffnen, Vorlagenstart) – genau einer je Ablauf */
  isDefault?: boolean;
}

/** Bucket = Status einer Aufgabe (Planner-Begriff). Bedeutung liegt in `kind` und den Eigenschaften, nie im Namen. */
export interface Bucket extends StatusDef {
  id: ID;
  projectId: ID;
  order: number;
  /** Grundart nur geraten (fremder Planner-Bucket ohne Eintrag in projekt.json) – einmal bestätigen */
  unconfirmed?: boolean;
  /** Objekt in Microsoft 365 (fehlt im Demo-Modus und vor der ersten Übertragung) */
  graph?: GraphRef;
}

/** Notion-artige Farbpalette für Aufgaben. */
export type TaskColor =
  | "default"
  | "grey"
  | "brown"
  | "orange"
  | "yellow"
  | "green"
  | "blue"
  | "purple"
  | "pink"
  | "red";

export interface ChecklistItem {
  id: ID;
  text: string;
  done: boolean;
}

export interface Task {
  id: ID;
  projectId: ID;
  bucketId: ID;
  title: string;
  notes: string;
  assigneeIds: ID[];
  /** Externe Zuständige (Kontakt-IDs): wo die Aufgabe gerade außer Haus bearbeitet wird („fiktiver Mitarbeiter“) */
  externalIds?: ID[];
  /** Wer sie angelegt hat: Planner `createdBy` (auf allen Geräten gleich), beim eigenen Anlegen sofort gesetzt */
  createdBy?: ID;
  due?: string;
  color: TaskColor;
  order: number;
  checklist: ChecklistItem[];
  createdAt: ISO;
  completedAt?: ISO;
  /** Gelöschte Aufgaben bleiben als Tombstone für Zeitbuchungen erhalten. */
  deleted?: boolean;
  /** Verlauf (neueste zuletzt) */
  history?: TaskHistoryEntry[];
  /** Planner-Priorität; fehlt = Mittel */
  priority?: "urgent" | "important" | "medium" | "low";
  /** Erinnerung (die Benachrichtigung kommt von To Do/Outlook) */
  reminder?: ISO;
  /** Wiederholung: beim Abhaken entsteht die nächste Aufgabe mit neuer Fälligkeit */
  repeat?: "daily" | "weekdays" | "weekly" | "monthly" | "yearly";
  /** Tag im Monat einer monatlichen/jährlichen Wiederholung („am 31.“ – im Februar der 28., danach wieder der 31.) */
  repeatDay?: number;
  comments?: TaskComment[];
  /** Anlagen: Dateien aus der Ablage oder Links */
  attachments?: TaskAttachment[];
  /** Objekt in Microsoft 365 (fehlt im Demo-Modus und vor der ersten Übertragung) */
  graph?: GraphRef;
}

export interface TaskComment {
  id: ID;
  by: ID;
  at: ISO;
  text: string;
}

export interface TaskAttachment {
  id: ID;
  name: string;
  fileId?: ID;
  url?: string;
  /** Angeheftete Mail (Konversation) – öffnet die Mail statt einer Datei */
  conversationId?: ID;
  /** die gemeinte Nachricht der Konversation (Message-ID, auf allen Geräten gleich), z. B. die eigene Antwort */
  messageId?: string;
  /**
   * Nur auf diesem Gerät (nie in projekt.json): steht in Planner bzw. To Do (gesehen oder selbst übertragen). Fehlt
   * sie dort später, wurde der Anhang dort entfernt (graph/task-attachments.ts).
   */
  inM365?: true;
  /** Nur auf diesem Gerät: Adresse des Verweises in Planner (`references`), so wie Planner sie führt */
  ref?: string;
  /** Nur auf diesem Gerät: Anhang bzw. Link der To-Do-Aufgabe (`attachments` bzw. `linkedResources`) */
  todo?: { id: string; kind: "file" | "link"; size?: number; mime?: string };
  /** Nur auf diesem Gerät: Quelle einer noch nicht übertragenen Kopie aus To Do */
  todoSource?: { listId: string; taskId: string; id: string; mime?: string };
  /** Nur auf diesem Gerät: SHA-256 eines eingefügten Bilds (#300) – dasselbe Bild noch einmal ergibt keine zweite Datei */
  sha?: string;
  /** Nur auf diesem Gerät: Inhalt im Gerätespeicher, To-Do-Anhang ohne Datei der Ablage (#300, To Do ohne Projektablage) */
  blob?: string;
  /** Nur auf diesem Gerät: Übertragung nach Planner/To Do gescheitert – steht am Anhang, mit „Erneut versuchen“ */
  error?: {
    at: ISO;
    text: string;
    /** wartet nur (Datei noch nicht oben): wird von selbst erneut versucht */
    wait?: true;
    /** Art (Ausweg): Freigabe für Kollegen fehlt, Planner-Grenze, Datei weg, nicht in Microsoft 365, abgelehnt */
    code?: "share" | "max" | "gone" | "cloud" | "failed";
    /** HTTP-Status (wer es beheben kann) */
    status?: number;
  };
}

export interface TaskHistoryEntry {
  at: ISO;
  by: ID;
  text: string;
  /** Bucketwechsel: Herkunft (zum Wiederöffnen) */
  fromBucketId?: ID;
}

// ---------------------------------------------------------------- Dateien

/** Eine Ablage-Wurzel: Projektordner, persönlicher OneDrive-Ordner oder Unternehmensablage. */
export interface FileRoot {
  id: ID;
  kind: "project" | "personal" | "company";
  projectId?: ID;
  ownerId?: ID;
  label: string;
  /** Ort, wie ihn der Nutzer gewählt hat (OneDrive/SharePoint/lokal). Leer = noch nicht eingerichtet. */
  location?: string;
  /** Der Ordner in Microsoft 365 (mobil wird direkt hier gearbeitet). `location` ist die Anzeige davon. */
  storage?: StorageLocation;
  /** Je Gerät einmal gewählter lokaler Ordner; sonst wird er aus der OneDrive-Synchronisierung abgeleitet */
  localPaths?: Record<ID, string>;
  /** Unternehmensablage ohne eigenen Ort: `storage` ist die Bibliothek der Hauptablage (domain/company-storage.ts) */
  storageFrom?: "main";
  /**
   * Rückgriff je Gerät: ist `storage` dort nicht synchronisiert, gilt der lokale Ordner dieses Orts (die Hauptablage,
   * wenn nur sie bzw. ein Unterordner der Bibliothek synchronisiert ist; domain/company-storage.ts)
   */
  storageFallback?: StorageLocation;
  /** „In Suche aufnehmen“: ausdrücklich aufgenommene bzw. ausgenommene Ordner, Pfade relativ zur Ablage (domain/search-scope.ts) */
  search?: { include?: string[]; exclude?: string[] };
  /** Zusätzlicher Ordner unter „Meine Dateien“ (Downloads, Desktop … oder beliebig), Reihenfolge per Rechtsklick */
  extra?: {
    order: number;
    preset: "downloads" | "desktop" | "documents" | "pictures" | "custom";
    /** Ort aus der Systemabfrage erkannt (Downloads: Windows Known Folder, XDG, macOS), nicht selbst gewählt */
    auto?: true;
  };
  /** Weiterer Ordner eines Projekts (NAS, CAD-Daten …) neben dem Projektordner; Reihenfolge im Dateien-Reiter; `at` = hier verknüpft */
  linked?: { order: number; at?: ISO };
  /**
   * Unternehmensablage bzw. weiterer Projektordner: gilt fürs Team (`.bergwork/ablagen.json`, domain/ablagen.ts) oder
   * bewusst nur auf diesem Gerät; fehlt = noch nicht entschieden (ältere Stände)
   */
  team?: "shared" | "local";
  /** Laufwerk unter „Dieser PC“ bzw. angehefteter Ordner darauf (domain/drives.ts) */
  drive?: DriveRef;
  /** Objekt in Microsoft 365 (fehlt im Demo-Modus und vor der ersten Übertragung) */
  graph?: GraphRef;
}

/** Datenträger einer Wurzel: wiedererkannt an der Kennung, nicht am Laufwerksbuchstaben */
export interface DriveRef {
  /** Seriennummer/UUID (src-tauri/src/drives.rs) */
  volume: string;
  /** Bezeichnung zuletzt gesehen (leer = keine) */
  name: string;
  letter?: string;
  kind: "fixed" | "removable" | "network" | "optical";
  system?: true;
  /** Ordner auf dem Laufwerk („/“ getrennt); fehlt = ganzes Laufwerk */
  sub?: string;
  /** Angeheftet: bleibt mit „Nicht eingesteckt“, wenn der Datenträger fehlt */
  pinned?: true;
  /** In die Suche aufgenommen (Index, Inhalte, Texterkennung); sonst nur beim Öffnen gelesen */
  search?: true;
  /** Zuletzt eingesteckt gesehen */
  lastSeen?: ISO;
  /** Nicht angeheftet: Gerät, an dem er steckt */
  deviceId?: ID;
  /**
   * #406: angehefteter Ordner, der vor dem Fix womöglich über ein `subst`-Laufwerk verwechselt wurde (Buchstabe des
   * subst-Laufwerks). Solange gesetzt, gilt der Ort als nicht verbunden, bis geprüft ist, wo der Ordner wirklich liegt.
   */
  substUnklar?: string;
  /** #406: Bestand geprüft – nie wieder als verwechselt verdächtigen */
  substGeprueft?: true;
  /**
   * #406: angehefteter Ort auf einem fest eingebauten Laufwerk, dessen Buchstabe gewechselt hat – bisheriger Pfad je
   * Gerät. Solange gesetzt, ist der Ort auf diesem Gerät nicht verbunden (subst-Laufwerk per Anmeldeskript erst später da).
   */
  gemerkt?: Record<ID, string>;
  /** #406: neuer Ort des angehefteten Ordners je Gerät, verbunden erst, wenn es ihn dort gibt */
  pruefen?: Record<ID, string>;
  /**
   * #406: auf diesem Gerät seit dem Fix geklärt (einmal richtig verbunden bzw. neu angelegt) – folgt einem neuen Buchstaben
   * sofort (externe USB-Platten meldet Windows als fest eingebaut). Ohne Eintrag: Bestand, erst nachsehen.
   */
  geklaert?: Record<ID, true>;
}

export type FileContent =
  | { type: "text"; text: string }
  /** Vorschau wird von der App gezeichnet (Plan, Foto, Tabelle …). */
  | { type: "generated"; preview: "plan" | "photo" | "sheet" | "doc" | "pdf" | "cad" | "points"; seed: number; title?: string }
  /** Hochgeladene Datei, Inhalt in IndexedDB unter `key`. */
  | { type: "blob"; key: string };

export interface FileNode {
  id: ID;
  rootId: ID;
  parentId: ID | null;
  name: string;
  kind: "folder" | "file";
  mime?: string;
  size?: number;
  createdAt: ISO;
  modifiedAt: ISO;
  modifiedBy: ID;
  content?: FileContent;
  /** Herkunft aus einer Mail (Ablage nach der Anhangsregel, z. B. im Eingangsordner). */
  sourceMailId?: ID;
  /** Die Mail selbst als .eml (Original-MIME aus Outlook), kein Anhang – Inhalt lädt der Abgleich nach */
  mailCopy?: boolean;
  /** Papierkorb */
  trashedAt?: ISO;
  favorite?: boolean;
  /** Freigabelinks (nur innerhalb des Unternehmens) */
  shares?: ShareLink[];
  /** Kopie einer Datei, deren Inhalt hier nie geladen war: Bytes kommen beim Anlegen aus dem Original in Microsoft 365 */
  kopieVon?: { driveId: string; itemId: string; /** Fassung beim Kopieren */ cTag?: string; etag?: string };
  /** Von hier aus in Microsoft 365 gelöscht (Objekt: `graph`). Zurückholen geht nur dort (graph/exec-dateien.ts `zurueckgeholt`) */
  onlineGeloescht?: ISO;
  /** Frühere Versionen (älteste zuerst; die aktuelle ist die Datei selbst) */
  versions?: FileVersion[];
  /** Objekt in Microsoft 365 (fehlt im Demo-Modus und vor der ersten Übertragung) */
  graph?: GraphRef;
  /** Desktop, Sync-Ordner: nur online (Platzhalter, Inhalt nicht auf dem Gerät) bzw. immer auf diesem Gerät */
  cloud?: "online" | "pinned";
  /** Desktop: versteckt bzw. Systemdatei laut Dateisystem (Windows-Attribute) – zählt nie als offener Download */
  hidden?: true;
  /**
   * Ordner eines neuen Projekts mit Ablage in Microsoft 365 (Vorlagen-/Unternehmensordner, domain/templates.ts
   * `instantiate`). Synchronisiert der OneDrive-Client dieses Geräts die Ablage, legt ihn die Platte an (lokal zuerst,
   * OneDrive lädt hoch); sonst legt ihn der Abgleich in Microsoft 365 an (graph/exec.ts `file.create`). Immer nur eine
   * Seite – sonst entstünde derselbe Ordner zweimal (Rückmeldung 26.11.2026, interne Notiz vorlage-ordner-cloud).
   * Fällt weg, sobald der Ordner auf der Platte steht.
   */
  viaCloud?: true;
  /**
   * Entsteht zuerst in Microsoft 365, nie zuerst auf der Platte (#308: Bild bzw. Datei für eine Aufgabe): der Abgleich
   * lädt sie direkt über Graph in die Bibliothek – auch wenn der OneDrive-Client dieses Geräts die Ablage synchronisiert –,
   * damit der Planner-/To-Do-Verweis sofort ihre Adresse hat. Die Platte bekommt sie vom OneDrive-Client; fällt weg,
   * sobald sie dort steht (platform/localfs `mergeScan`).
   */
  cloudFirst?: true;
  /**
   * Lokal nicht sicher (#334: Ordner der Ablage fehlt, Sync-Eintrag gehört nicht zur Bibliothek): in Microsoft 365
   * abgelegt statt auf der Platte (platform/filesync.ts `onlineAblegen`). Mit `cloudFirst`; Ordner legt der Abgleich über
   * den Pfad im Ordner der Ablage an (graph/exec-dateien.ts `createFolderByPath`).
   */
  onlineAbgelegt?: true;
  /**
   * Nur auf diesem Gerät: wie oft ein Mailanhang ohne Beleg (weder auf der Platte noch Graph-ID) erneut online abgelegt
   * wurde (#339, platform/filesync.ts `anhaengeNachholen`); jede Erhöhung stößt den Upload neu an (graph/ops.ts)
   */
  nachgeholt?: number;
  /**
   * Upload in Microsoft 365 endgültig gescheitert (403, alle Namen belegt …) auf einem Gerät, das die Ablage
   * synchronisiert (#308): die Datei kommt doch auf die Platte (Eingangsordner), der OneDrive-Client lädt sie hoch.
   */
  cloudFailed?: true;
  /** Nur auf diesem Gerät: wie oft nach `cloudFailed` nachgesehen wurde, ob OneDrive sie hochgeladen hat (Obergrenze) */
  cloudLooks?: number;
  /** Nur auf diesem Gerät: wie oft die uploadUrl einer angelegten Upload-Sitzung nicht erreichbar war (FUND 127) */
  cloudChunkFails?: number;
}

/**
 * Eintrag einer lokalen Ablage, der beim Einlesen auf der Platte fehlte (#333, Fehlerkatalog #328 Lücke 3): OneDrive leert
 * Ordner kurz (Neusynchronisation, Zurücksetzen, Platzhalter) und bringt sie dann wieder. Bis 0.1.77 bekam alles danach
 * eine neue ID – Anhänge an Aufgaben (`fileId`) zeigten ins Leere. Kommt am selben Pfad wieder ein Eintrag derselben Art,
 * übernimmt er Knoten und ID. Fällt nach `MISSING_KEEP_MS` weg bzw. sobald Microsoft 365 die Graph-ID als gelöscht meldet.
 */
export interface MissingFile {
  node: FileNode;
  /** Pfad in der Ablage („/“-getrennt) */
  rel: string;
  /** seit wann nicht auf der Platte */
  since: ISO;
}

export interface ShareLink {
  id: ID;
  /** Personen im Unternehmen oder nur bestimmte Personen */
  scope: "org" | "people";
  peopleIds?: ID[];
  edit: boolean;
  createdAt: ISO;
  createdBy: ID;
}

export interface FileVersion {
  id: ID;
  at: ISO;
  by: ID;
  size: number;
  content?: FileContent;
}

// ---------------------------------------------------------------- Mail

export interface Mailbox {
  id: ID;
  kind: "personal" | "shared";
  ownerId?: ID;
  name: string;
  address: string;
  /** Outlook-Hauptkategorien des Postfachs (`/outlook/masterCategories`); verwaltet wird in Outlook */
  categories?: OutlookCategory[];
  /** Arbeitszeiten aus Outlook (`mailboxSettings.workingHours`, nur eigenes Postfach lesbar); fehlt = unbekannt */
  workingHours?: WorkingHours;
  /** Objekt in Microsoft 365 (fehlt im Demo-Modus und vor der ersten Übertragung) */
  graph?: GraphRef;
}

/** Arbeitszeiten (Outlook-Einstellung oder persönliche Einrichtung) */
export interface WorkingHours {
  /** Arbeitstage (0 = Sonntag … 6 = Samstag) */
  days: number[];
  /** Beginn/Ende „HH:MM“ (Ortszeit) */
  start: string;
  end: string;
}

/** Outlook-Farbvoreinstellung einer Kategorie (`none`, `preset0` … `preset24`) */
export type OutlookPreset = "none" | `preset${number}`;

export interface OutlookCategory {
  displayName: string;
  color: OutlookPreset;
}

export type MailFolderKind = "inbox" | "sent" | "drafts" | "archive" | "trash" | "projects" | "project" | "custom";

export interface MailFolder {
  id: ID;
  mailboxId: ID;
  parentId: ID | null;
  name: string;
  kind: MailFolderKind;
  /** Outlook-Projektordner: bidirektional an ein Projekt gebunden. */
  projectId?: ID;
  /** Objekt in Microsoft 365 (fehlt im Demo-Modus und vor der ersten Übertragung) */
  graph?: GraphRef;
}

export interface Address {
  name: string;
  email: string;
}

export interface Attachment {
  id: ID;
  name: string;
  mime: string;
  size: number;
  content?: FileContent;
  /** Im Text eingebettet (Outlook `isInline`, z. B. Logo der Signatur): keine Büroklammer, nicht in die Ablage */
  inline?: boolean;
  /** Eingebettetes Bild: Kennung, über die das HTML es verweist (`<img src="cid:…">`, Graph `contentId`) */
  contentId?: string;
  /** Objekt in Microsoft 365 (fehlt im Demo-Modus und vor der ersten Übertragung) */
  graph?: GraphRef;
  /**
   * Datei aus einer Ablage in OneDrive/SharePoint (Projektordner): Teams verlinkt dieses driveItem, statt eine Kopie
   * hochzuladen. `content` ist dann nur der Rückfall, falls die Datei dort nicht mehr erreichbar ist.
   */
  source?: { driveId: string; itemId: string; webUrl?: string };
}

export interface MailMessage {
  id: ID;
  mailboxId: ID;
  folderId: ID;
  conversationId: ID;
  direction: "in" | "out";
  from: Address;
  /** undefined: noch nicht gelesen, []: Antwort an den Absender */
  replyTo?: Address[];
  to: Address[];
  cc: Address[];
  /** Blindkopie (nur bei ausgehenden Nachrichten bekannt) */
  bcc?: Address[];
  subject: string;
  /** Klartext, Absätze durch Leerzeilen. */
  body: string;
  /**
   * Eigener Teil als HTML (in berg:work geschriebene Mails, #177): Formatierung, Links, eingebettete Bilder als `cid:`
   * (Anhänge mit `inline` + `contentId`). `body` ist dann der Klartext dazu (samt zitiertem Verlauf).
   */
  html?: string;
  /** Antwort/Weiterleitung mit dem Verlauf von `inReplyTo` darunter (in Microsoft 365 aus createReply/createForward) */
  quoted?: boolean;
  date: ISO;
  read: boolean;
  /** Bewusst als bearbeitet abgehakt (zählt sonst als offene Arbeit). */
  done: boolean;
  flagged: boolean;
  /** Fälligkeit der Kennzeichnung (Outlook „Zur Nachverfolgung“), Tag `YYYY-MM-DD` */
  flagDue?: string;
  /** Outlook-Kategorien (Anzeigename wie in Outlook, siehe `Mailbox.categories`) */
  categories?: string[];
  attachments: Attachment[];
  isDraft?: boolean;
  /** Entwurf aus einer Projektvorlage (f{}-Quelltext bleibt erhalten). */
  templateSource?: {
    subject: string;
    body: string;
    /** Empfänger, getrennt durch Komma oder Semikolon (Adressen oder Platzhalter) */
    to?: string;
    /**
     * Zuletzt eingesetzte Werte je Platzhalter (Betreff/Text in Reihenfolge) und aus Platzhaltern stammende
     * Empfänger – Grundlage fürs Neu-Einsetzen ohne Handarbeit zu überschreiben. Fehlt bei älteren Entwürfen.
     */
    filled?: { subject: string[]; body: string[]; to: string[] };
  };
  /** Antwort auf / Weiterleitung von */
  inReplyTo?: ID;
  /**
   * Zählregel (Schritt 5): Wahl des Menschen, ob diese Nachricht ein eigener offener Punkt ist („own“) oder zur
   * Konversation gehört („merged“). Fehlt = automatisch (`isOwnItem`). In Outlook als Bergwork-Eigenschaft gespeichert.
   */
  item?: "own" | "merged";
  /**
   * Senden in Microsoft 365 gescheitert: Mail liegt wieder als Entwurf vor (Text für die Oberfläche). `unklar`: ein Versuch
   * dieser Mail endete ohne klare Antwort (verloren, Zeitüberschreitung, 5xx, 429) – Exchange kann sie angenommen haben
   */
  sendError?: { at: ISO; text: string; unklar?: boolean; /** „Nicht sicher, ob gesendet“: nichts gefunden, nicht erneut gesendet */ unsicher?: boolean; /** in Outlook geändert: erst ansehen, kein „Erneut senden“ ohne Öffnen */ pruefen?: true };
  /** „Trotzdem senden“ (mit Rückfrage) nach „Nicht sicher, ob gesendet“: eine Suche, dann senden mit derselben Message-ID */
  sendTrotzdem?: boolean;
  /**
   * Absender eines gespeicherten Entwurfs gewechselt: die bisherigen Entwürfe. Einmal gelöscht, sobald die Mail im
   * neuen Postfach liegt (graph/exec-mail.ts `raeumeAlte`); ohne `entwurf` nie (mehr), dann steht er für sich
   */
  alteEntwuerfe?: { mailboxId: ID; graph: GraphRef }[];
  /**
   * `POST …/send` dieser Mail wurde abgesetzt (vor dem Aufruf gesetzt und gespeichert): endet die App danach, ist der
   * Ausgang unklar; ohne Merker (Absturz beim Entwurf/Anhang-Hochladen) sendet der Abgleich nach dem Neustart normal weiter
   */
  sendAbgesetzt?: ISO;
  /**
   * Ausgang eines Sendeversuchs unklar (Antwort verloren, Zeitüberschreitung, 5xx, 429): vor jedem weiteren Senden sucht
   * der Abgleich die gesendete Kopie (berg:work-ID, Message-ID) bis etwa 2 min nach `seit`; `versuche` = Suchen bisher,
   * `messageId` = Message-ID des ersten Versuchs (erneut gesendet wird mit derselben). Oberfläche: „Wird geprüft …“
   */
  sendUnklar?: { seit: ISO; versuche: number; messageId?: string };
  /**
   * Erneut gesendet nach „Nicht gesendet“ (Zeit des gescheiterten Versuchs): vor dem Senden prüft der Abgleich, ob die Mail
   * schon in „Gesendete Elemente“ liegt – Exchange kann sie angenommen haben, obwohl ein Fehler zurückkam (kein Doppelversand)
   */
  sendRetry?: ISO;
  /**
   * Nicht in den Projektordner verschoben, weil er sich in diesem Postfach nicht anlegen ließ: Mail bleibt im Posteingang
   * (in Outlook für alle auffindbar), Zuordnung bleibt; `folder` = Name des gewünschten Ordners, `text` = Grund
   */
  moveBlocked?: { at: ISO; folder: string; text: string };
  /** Anhänge bereits nach der Anhangsregel abgelegt (Ordner-ID) – Idempotenz. */
  archivedFolderId?: ID;
  /**
   * Von vor dem Abgleichsfenster auf Abruf geladen (#409, graph/older.ts): nur zum Lesen – der Abgleich verschiebt, teilt,
   * trägt nichts dafür ein und legt nichts ab. Entfällt, sobald man die Unterhaltung selbst zuordnet oder teilt.
   */
  aufAbruf?: true;
  /** Zuordnung kam aus den Projektdaten (Zuordnung eines Kollegen, `.bergwork/mails.json`): Anhänge hat er abgelegt */
  linkedBy?: ID;
  /** Weitere Projekte, denen andere dieselbe Mail zugeordnet haben (Widerspruch, sichtbar statt still entschieden) */
  projectConflict?: { projectId: ID; by: ID; byName?: string; at: ISO }[];
  /** Zuordnung nicht in die Projektdaten geschrieben (z. B. keine Schreibrechte): gilt nur im eigenen Postfach */
  /** `local`: Projekt ohne Ort in Microsoft 365 – nachtragen, sobald er bekannt ist (kein Warten wie bei fehlenden Rechten) */
  linkError?: { projectId: ID; text: string; at: ISO; local?: true };
  /** RFC-5322-Message-ID (Graph `internetMessageId`) – Antwort-Header und Wiedererkennen geteilter Kopien */
  internetMessageId?: string;
  /** Kette der Vorgänger (Header `References`), älteste zuerst */
  references?: string[];
  /**
   * Antwort-Kopfzeilen einzeln gelesen (#371b, graph/kopf-nachlesen.ts): Das Delta dieses Ordners liefert sie nicht
   * (Microsoft lehnt $expand ab). Gesetzt = gelesen, auch ohne Treffer – nicht noch einmal fragen
   */
  kopfGelesen?: true;
  /** Kopie im Projektordner (`.bergwork/mails/`), für das Projektteam geteilt – siehe domain/mail-share.ts */
  shared?: SharedMailInfo;
  /** Objekt in Microsoft 365 (fehlt im Demo-Modus und vor der ersten Übertragung) */
  graph?: GraphRef;
}

/** Herkunft einer geteilten Projektmail (Kopie als .eml im Projektordner) */
export interface SharedMailInfo {
  projectId: ID;
  /** wer zugeordnet (geteilt) hat */
  by: ID;
  at: ISO;
  /** Nachricht im Postfach des Zuordners (nur dort bekannt) */
  sourceMailId?: ID;
  /** Dateiname im Projektordner unter `.bergwork/mails/` */
  file?: string;
}

/** Zuordnung einer ganzen Konversation zu einem Projekt (gilt für alle künftigen Antworten). */
export type ConversationBindings = Record<ID, ID>;

/** Protokoll der simulierten Outlook-Synchronisation (beide Richtungen). */
export interface SyncEvent {
  id: ID;
  at: ISO;
  direction: "to-outlook" | "from-outlook" | "to-teams" | "from-teams" | "provision";
  text: string;
}

// ---------------------------------------------------------------- Chat (Teams)

export interface ChatChannel {
  id: ID;
  kind: "channel" | "chat";
  /** Kanal: Projekt; persönlicher Chat: Teilnehmer. */
  projectId?: ID;
  name: string;
  memberIds: ID[];
  /** Objekt in Microsoft 365 (fehlt im Demo-Modus und vor der ersten Übertragung) */
  graph?: GraphRef;
  /**
   * Gruppenchat nicht angelegt (#261): der erste Versuch endete unklar, und ob es ihn schon gibt, ließ sich wiederholt
   * nicht prüfen. „Erneut versuchen“ sucht zuerst und legt erst an, wenn er nicht da ist
   */
  createError?: { at: ISO; text: string };
}

export interface ChatMessage {
  id: ID;
  channelId: ID;
  authorId: ID;
  text: string;
  at: ISO;
  /** Antwort in einem Thread */
  parentId?: ID;
  reactions: { emoji: string; userIds: ID[] }[];
  edited?: boolean;
  /** Gelöscht (Teams zeigt einen Platzhalter, Thread-Antworten bleiben) */
  deleted?: boolean;
  attachments?: Attachment[];
  /** Angeheftet (oben im Chat/Kanal) */
  pinned?: { by: ID; at: ISO };
  /** Zitierte Nachricht („Antworten“ im Chat) */
  replyTo?: ID;
  /** Weitergeleitet: ursprünglicher Absender (Text und Anhänge stehen in der Nachricht selbst) */
  forwardedFrom?: { authorId: ID; at: ISO; channelId: ID };
  /** Karten wie in Teams: Link-Vorschau, Karten von Apps (Adaptive/Hero/Connector als lesbarer Text), Besprechung */
  cards?: ChatCard[];
  /** Systemhinweis aus Teams (Besprechung gestartet/beendet) statt einer geschriebenen Nachricht */
  system?: "callStarted" | "callEnded";
  /** Eigene Nachricht nicht (vollständig) in Teams angekommen: Grund, „Erneut senden“ an der Nachricht */
  sendError?: { at: ISO; text: string };
  /** Objekt in Microsoft 365 (fehlt im Demo-Modus und vor der ersten Übertragung) */
  graph?: GraphRef;
}

/** Karte in einer Chat-Nachricht (aus Teams gelesen) */
export interface ChatCard {
  kind: "link" | "card" | "meeting";
  title?: string;
  text?: string;
  /** Ziel beim Anklicken (Link, Besprechung beitreten) */
  url?: string;
  /** Knöpfe der Karte (nur „Link öffnen“-Aktionen) */
  actions?: { title: string; url: string }[];
}

// ---------------------------------------------------------------- Kalender und Zeit

/** Belegte Zeit eines Kollegen aus Frei/Gebucht (Outlook „Anzeigen als“), kein Termin: Beginn/Ende in ms */
export interface FreeBusyItem {
  start: number;
  end: number;
  showAs: "busy" | "tentative" | "oof" | "elsewhere";
  /** nur bei Freigabe „Titel und Orte“ */
  subject?: string;
  location?: string;
}

export interface CalendarEvent {
  id: ID;
  /** Kalender = Person */
  ownerId: ID;
  title: string;
  start: ISO;
  end: ISO;
  allDay?: boolean;
  location?: string;
  online?: boolean;
  attendeeIds: ID[];
  external?: Address[];
  projectId?: ID;
  description?: string;
  response?: "accepted" | "tentative" | "declined" | "none";
  /** Serientermin; Vorkommen haben die IDs `<id>@<YYYY-MM-DD>` (siehe domain/calendar-series) */
  recurrence?: Recurrence;
  /** Aus einer Serie gelöstes, einzeln geändertes Vorkommen */
  seriesId?: ID;
  /** Erinnerung in Minuten vor Beginn (die Benachrichtigung kommt von Outlook) */
  reminderMin?: number;
  /** Anzeigen als (Frei/Mit Vorbehalt/Gebucht/Abwesend/An anderem Ort) */
  showAs?: "free" | "tentative" | "busy" | "oof" | "elsewhere";
  /** Outlook-Kategorien des Termins (Namen der Hauptkategorien) */
  categories?: string[];
  /** Gebuchter Besprechungsraum (Raumpostfach) */
  room?: string;
  /** Aus Outlook: bin ich Organisator? `false` = Gast – Zeit und Teilnehmer ändert nur der Organisator */
  isOrganizer?: boolean;
  /** Organisator aus Outlook (bekommt eine Antwort-Mail, wenn ich als Gast zu-/absage; domain/aussen.ts) */
  organizer?: Address;
  /** Ressourcen-Teilnehmer aus Outlook (Raum-/Gerätepostfächer) – beim Schreiben erhalten, sonst sagt Outlook sie ab */
  resources?: Address[];
  /** Antwort je Teilnehmer aus Outlook (Mailadresse klein geschrieben): Zusage, Vorbehalt, Absage, noch keine */
  responses?: Record<string, AttendeeResponse>;
  /** Optionale Teilnehmer (Mailadressen klein geschrieben); fehlt = alle erforderlich */
  optional?: string[];
  /** Teilnehmer ohne Mailadresse (z. B. Kontakt „Auto“): am Termin sichtbar, bekommen keine Einladung */
  extraAttendees?: ExtraAttendee[];
  /** Teams-Besprechung: Link zum Beitreten (Outlook `onlineMeeting.joinUrl`) */
  joinUrl?: string;
  /** Kalender einer Kollegin/eines Kollegen nur lesend freigegeben (Outlook `canEdit` = false) */
  readOnly?: boolean;
  /** Abgehakt (zählt nicht mehr offen, auch wenn er noch bevorsteht) – Zeitpunkt; bei Serien gilt `doneDays` */
  doneAt?: ISO;
  /** Serie: abgehakte Vorkommen, Tag (`YYYY-MM-DD`) → Zeitpunkt – Abhaken gilt nur für dieses Vorkommen (wie Outlook) */
  doneDays?: Record<string, ISO>;
  /** Aus dieser Mail-Konversation angelegt („Mail → Termin“) – Verknüpfung in beide Richtungen sichtbar */
  fromConversation?: ID;
  /**
   * Schlüssel der Besprechung über alle Kopien (Organisator, Teilnehmer, freigegebene Kalender): Outlook `iCalUId`;
   * einzeln geändertes Vorkommen einer Serie `<iCalUId der Serie>@<Tag des ursprünglichen Beginns>`
   * (domain/event-links.ts)
   */
  linkKey?: string;
  /** Projekt laut Markierung an dieser Kopie in Outlook (erweiterte Eigenschaft, wie bis 0.1.19 allein) */
  ownProject?: ID;
  /** Outlook „Privat“: Titel und Zeit gehen nicht in die gemeinsamen Projektdaten */
  private?: boolean;
  /**
   * Nur aus den gemeinsamen Projektdaten (keine eigene Kopie, Kalender nicht freigegeben): Titel und Zeit, wie ein
   * Termin im Teams-Kanalkalender; nur im Projektkalender, nie nach Outlook geschrieben
   */
  linked?: boolean;
  /** Weitere Projekte, denen andere denselben Termin zugeordnet haben (Widerspruch, sichtbar statt still entschieden) */
  projectConflict?: { projectId: ID; by: ID; byName?: string; at: ISO }[];
  /** Zuordnung nicht in die Projektdaten geschrieben (z. B. keine Schreibrechte): gilt nur in der eigenen Kopie */
  /** `local`: Projekt ohne Ort in Microsoft 365 – nachtragen, sobald er bekannt ist (kein Warten wie bei fehlenden Rechten) */
  linkError?: { projectId: ID; text: string; at: ISO; local?: true };
  /**
   * Lokaler Entwurf (wie in Outlook vor „Speichern“/„Senden“): geht erst nach Microsoft 365, wenn der Nutzer
   * ausdrücklich speichert bzw. die Einladung sendet (domain/aussen.ts, Rückmeldung 24.11.2026)
   */
  draft?: boolean;
  /** Vorschläge für Teilnehmer (z. B. Absender, An und CC der Mail bei „Termin aus Mail“) – nie automatisch eingeladen */
  suggestedAttendees?: Address[];
  /** Objekt in Microsoft 365 (fehlt im Demo-Modus und vor der ersten Übertragung) */
  graph?: GraphRef;
}

export type AttendeeResponse = "accepted" | "tentative" | "declined" | "none";

/** Teilnehmer ohne Einladung: Kontakt (falls bekannt) und angezeigter Name */
export interface ExtraAttendee {
  contactId?: ID;
  name: string;
}

export interface Recurrence {
  freq: "daily" | "weekdays" | "weekly" | "monthly" | "yearly";
  /** alle n Tage/Wochen/Monate/Jahre */
  interval: number;
  /** letzter Tag (inklusive), `YYYY-MM-DD` */
  until?: string;
  /** einzeln gelöschte oder gelöste Vorkommen (Tage) */
  exceptions?: string[];
  /** wöchentlich an mehreren Tagen (0 = Sonntag … 6 = Samstag), z. B. Mo + Mi aus Outlook; fehlt = Wochentag des Beginns */
  days?: number[];
  /** monatlich/jährlich relativ: n-ter Wochentag (1–4, −1 = letzter), z. B. „jeden 1. Montag“ */
  nth?: { index: number; weekday: number };
  /** Muster aus Outlook, das Bergwork nicht abbilden kann: nur anzeigen, nie zurückschreiben */
  foreign?: boolean;
}

/** Zusammenhängendes Arbeitszeitsegment (Einstempeln bis Pause/Ausstempeln). */
export interface WorkInterval {
  id: ID;
  userId: ID;
  start: ISO;
  end?: ISO;
  /** Wie das Segment endete: Pause (heute geht es weiter) oder Ausstempeln */
  closedBy?: "pause" | "out";
  /** Termin im Outlook-Zeitkalender (Zwei-Wege-Abgleich, siehe docs/ZEITEN-ANALYTICS.md) */
  graph?: GraphRef;
}

/** Tätigkeitssegment an Projekt/Aufgabe, liegt immer innerhalb eines Arbeitssegments. */
export interface ActivityInterval {
  id: ID;
  userId: ID;
  workIntervalId: ID;
  /** Leer = noch nicht zugeordnet (z. B. in Outlook im Zeitkalender angelegt) */
  projectId: ID;
  taskId?: ID;
  start: ISO;
  end?: ISO;
  /** Eigener Titel (in Outlook umbenannt bzw. Betreff eines dort angelegten Termins); Zuordnung bleibt */
  title?: string;
  /** Tätigkeitsart/Leistungsposition (`BillingSetup.serviceTypes`) */
  serviceTypeId?: ID;
  /** Abrechenbar; fehlt = Vorgabe der Leistung bzw. des Projekts */
  billable?: boolean;
  /** Abrechnungsstatus; fehlt = offen */
  billing?: SegmentBilling;
  /** Wie entstanden: Stempeluhr, nachgetragen, aus Outlook übernommen */
  source?: "timer" | "manual" | "outlook" | "event";
  /**
   * Nur abgeleitet (`source: "event"`, domain/termin-zeit.ts): Zeit aus diesem Projekttermin bzw. Vorkommen – nie in
   * `State.activities`, nie gespeichert
   */
  eventId?: ID;
  /** Termin im Outlook-Zeitkalender (Zwei-Wege-Abgleich, siehe docs/ZEITEN-ANALYTICS.md) */
  graph?: GraphRef;
  /**
   * Segment eines Kollegen aus dessen Stundendatei im Projektordner (`.bergwork/zeiten/<Entra-ID>.json`, Graph-ID der
   * Datei; graph/hours-share.ts): nur lesen – nie bearbeiten, nie zurückschreiben, nie in die eigene zeiten.json
   */
  sharedFile?: string;
}

// ---------------------------------------------------------------- Abrechnungsgrundlage, Kalkulation (alles optional)

/** Tätigkeitsart bzw. Leistungsposition, z. B. „Beratung“, „Planung“, „Fahrt“ */
export interface ServiceType {
  id: ID;
  name: string;
  /** Kurzzeichen/Artikelnummer der Rechnungssoftware */
  code?: string;
  /** Standard für Segmente dieser Leistung */
  billable: boolean;
  costCenter?: string;
  archived?: boolean;
}

/**
 * Stundensatz, gültig ab einem Tag. Der passendste gültige Satz gewinnt (je mehr Merkmale passen, desto
 * spezifischer: Projekt > Person > Leistung > Rolle); bei Gleichstand der jüngere `validFrom`.
 */
export interface Rate {
  id: ID;
  /** Verkauf (Rechnung) oder interne Kosten (Kalkulation) */
  kind: "sell" | "cost";
  /** Euro je Stunde */
  amount: number;
  /** `YYYY-MM-DD` */
  validFrom: string;
  projectId?: ID;
  personId?: ID;
  /** Rolle/Position, wie sie bei der Person steht (`Person.title`) */
  role?: string;
  serviceTypeId?: ID;
}

export interface BudgetPosition {
  id: ID;
  name: string;
  serviceTypeId?: ID;
  hours?: number;
  amount?: number;
}

/** Budget bzw. Angebot eines Projekts (oder Vorgabe einer Vorlage) */
export interface ProjectBudget {
  hours?: number;
  amount?: number;
  positions?: BudgetPosition[];
  /** Projekt grundsätzlich abrechenbar (fehlt = ja) */
  billable?: boolean;
  costCenter?: string;
}

export interface SegmentBilling {
  status: "open" | "billed";
  /** Rechnungsnummer aus der externen Rechnungssoftware */
  invoice?: string;
  at?: ISO;
  by?: ID;
}

/** Unternehmensweite Abrechnungsgrundlage (Teil der Einrichtung) */
export interface BillingSetup {
  serviceTypes: ServiceType[];
  rates: Rate[];
  costCenters: string[];
  /** Standard für Segmente ohne Leistung */
  defaultBillable: boolean;
}

/**
 * Wer sieht Zeiten anderer (BetrVG § 87 Abs. 1 Nr. 6, DSGVO): Standard nur die eigenen.
 * `projects` = Projektsummen aller (ohne Personen), `people` = zusätzlich je Person (Auslastung).
 */
export interface InsightsPolicy {
  others: "off" | "projects" | "people";
  /** Wer die Auswertungen anderer sehen darf (Projektleitung sieht ihre Projekte, wenn `others` ≠ off) */
  viewers: RightPolicy;
  viewerIds: ID[];
  /** Wann und von wem ausdrücklich erlaubt (Nachweis, z. B. Betriebsvereinbarung) */
  allowedAt?: ISO;
  allowedBy?: ID;
  /** Vermerk, z. B. „Betriebsvereinbarung vom …“ */
  basis?: string;
  /**
   * Stunden je Projekt teilen (Rückmeldung 26.11.2026; domain/insights.ts `projectHoursShared`, `canShowProjectHours`):
   * fehlt bzw. `off` = nicht teilen (Standard seit 0.1.39, nichts wird in den Projektordner geschrieben), `leads` =
   * geteilt, einblenden dürfen Unternehmensverwaltung und Projektleitung, `all` = jedes Mitglied in seinen Projekten
   */
  projectHours?: "off" | "leads" | "all";
  /**
   * Zuletzt ausdrücklich von „leads“/„all“ auf „Nicht teilen“ gestellt (#218): danach löscht jedes Gerät einmal seine
   * eigene Stundendatei in den Projektordnern (graph/hours-share.ts `hoursOffOps`). Fehlt = nie löschen.
   */
  projectHoursOffAt?: ISO;
}

/** Hinweis aus dem Abgleich mit Outlook (z. B. dort gelöschtes Segment – wiederherstellbar) */
export interface TimeNotice {
  id: ID;
  at: ISO;
  kind: "deleted" | "conflict" | "created";
  text: string;
  /** gelöschtes Segment (zum Wiederherstellen) */
  activity?: ActivityInterval;
  work?: WorkInterval;
  /** betroffenes Segment */
  ref?: ID;
  seen?: boolean;
}

export interface TimerMemory {
  /** Ziel, das nach Pause per Play fortgesetzt wird. */
  projectId: ID;
  taskId?: ID;
}

// ---------------------------------------------------------------- Kontakte

export interface Contact {
  id: ID;
  name: string;
  organization?: string;
  jobTitle?: string;
  emails: string[];
  phones: string[];
  address?: string;
  notes?: string;
  /** suggested = automatisch aus eingehender Mail angelegt, noch nicht bestätigt */
  status: "confirmed" | "suggested";
  /** persönlich (ownerId) oder Unternehmenskontakt (ohne ownerId) */
  ownerId?: ID;
  projectIds: ID[];
  source: "manual" | "mail" | "directory";
  createdAt: ISO;
  /** Objekt in Microsoft 365 (fehlt im Demo-Modus und vor der ersten Übertragung) */
  graph?: GraphRef;
  /**
   * Nur aus den Projektdaten (projekt.json `contacts`): persönlicher Kontakt eines Kollegen, den er dem Projekt gegeben
   * hat – fürs Team lesbar, nie nach Outlook geschrieben
   */
  fromProject?: ID;
}

export interface FieldStamp {
  value: unknown;
  by: ID;
  byName?: string;
  at: ISO;
}

export interface FieldConflict extends FieldStamp {
  /** von einem älteren App-Stand überschrieben (kein gleichzeitiges Setzen, der Wert galt schon) */
  overwritten?: true;
}

/** Kontaktkarte in projekt.json (persönliche Kontakte des Projekts, für Mitglieder ohne Zugriff auf das Postfach) */
export type ContactCard = Pick<Contact, "name" | "organization" | "jobTitle" | "emails" | "phones" | "address">;

// ---------------------------------------------------------------- Notes (OneNote)

export type BlockType =
  | "p"
  | "h1"
  | "h2"
  | "h3"
  | "todo"
  | "bullet"
  | "number"
  | "toggle"
  | "callout"
  | "quote"
  | "divider"
  | "code"
  | "image"
  /** OneNote-Inhalte (#290): Tabelle, eingebettete Datei, Freihand, frei gesetzter Textblock */
  | "table"
  | "file"
  | "ink"
  | "box";

/** Textstück mit Auszeichnung (OneNote-Seite): fett, kursiv, Farben, Größe, Link */
export interface TextRun {
  text: string;
  b?: boolean;
  i?: boolean;
  u?: boolean;
  s?: boolean;
  sup?: boolean;
  sub?: boolean;
  /** Schriftfarbe (#rrggbb) */
  color?: string;
  /** Hervorhebung (#rrggbb) */
  bg?: string;
  /** Schriftgröße in pt */
  size?: number;
  href?: string;
}

/** Bild einer OneNote-Seite: Adresse der Ressource in Graph (lädt nur mit Anmeldung), Größe wie in OneNote (px) */
export interface NoteImage {
  src: string;
  /** volle Auflösung (`data-fullres-src`) */
  full?: string;
  mime?: string;
  w?: number;
  h?: number;
}

/** Eingebettete Datei einer OneNote-Seite (`<object data-attachment>`) */
export interface NoteFile {
  name: string;
  src: string;
  mime?: string;
}

export interface NoteCell {
  blocks: Block[];
  /** Zellfarbe (#rrggbb) */
  bg?: string;
  colspan?: number;
  rowspan?: number;
}

export interface NoteTable {
  rows: NoteCell[][];
  /** Rahmenlinien sichtbar (OneNote: „Rahmen ausblenden“ = false) */
  borders: boolean;
  /** Spaltenbreiten in px (aus OneNote), fehlt = gleichmäßig */
  widths?: number[];
}

/** Freihand: Striche als SVG-Pfade in px; `strokes` leer = nicht lesbar (Platzhalter) */
export interface NoteInk {
  w: number;
  h: number;
  strokes: { d: string; color?: string; width?: number }[];
}

export interface Block {
  id: ID;
  type: BlockType;
  text: string;
  checked?: boolean;
  open?: boolean;
  children?: Block[];
  /** image: generierte Vorschau */
  image?: FileContent;
  /** Text mit Auszeichnung (fehlt = schlichter `text`) */
  runs?: TextRun[];
  /** OneNote-Kennzeichnungen außer Aufgabe (`important`, `question`, …) */
  tags?: string[];
  /** Listenzeichen eines nummerierten Eintrags („3.“, „b.“, „iv.“); fehlt = mitzählen */
  num?: string;
  /** Einrückung in Stufen (OneNote: Abstand links) */
  indent?: number;
  align?: "center" | "right";
  img?: NoteImage;
  file?: NoteFile;
  table?: NoteTable;
  ink?: NoteInk;
  /** box: Lage auf der OneNote-Seite in px (frei gesetzte Textblöcke und Bilder) */
  pos?: { x: number; y: number; w?: number };
}

export interface Notebook {
  id: ID;
  name: string;
  scope: "personal" | "company" | "project";
  ownerId?: ID;
  projectId?: ID;
  /** Objekt in Microsoft 365 (fehlt im Demo-Modus und vor der ersten Übertragung) */
  graph?: GraphRef;
}

export interface NoteSection {
  id: ID;
  notebookId: ID;
  name: string;
  order: number;
  /** Objekt in Microsoft 365 (fehlt im Demo-Modus und vor der ersten Übertragung) */
  graph?: GraphRef;
}

export interface NotePage {
  id: ID;
  sectionId: ID;
  title: string;
  icon?: string;
  blocks: Block[];
  createdAt: ISO;
  updatedAt: ISO;
  updatedBy: ID;
  order: number;
  /** Objekt in Microsoft 365 (fehlt im Demo-Modus und vor der ersten Übertragung) */
  graph?: GraphRef;
}

// ---------------------------------------------------------------- Vorlagen

/** Eingangs- bzw. Ausgangsordner (`{Eingang}`/`{Ausgang}` in der Anhangsregel); gefunden über das Muster des Unternehmens */
export type FolderRole = "incoming" | "outgoing";

export interface TemplateFolder {
  name: string;
  children: TemplateFolder[];
}

export interface TemplateTask {
  title: string;
  /** Index in `buckets` */
  bucket: number;
  color: TaskColor;
  notes: string;
  /**
   * Zuweisung über eine Rolle: `lead` = Projektleitung, sonst Schlüssel einer Vorlagenrolle (interne Rolle →
   * Mitarbeiter, Kontaktrolle → externe Zuständige); leer = niemand. Älter: `projektleitung` = `lead`.
   */
  assigneeRole?: string;
  /** Unterpunkte (Checkliste der Aufgabe, f{}-Platzhalter erlaubt) */
  checklist?: string[];
}

export interface TemplateMailDraft {
  /** f{}-Quelltext: Adressen oder Platzhalter, getrennt durch Komma oder Semikolon */
  to: string;
  subject: string;
  body: string;
}

export interface ProjectTemplate {
  id: ID;
  name: string;
  description: string;
  icon: string;
  /** Farbe des Symbols (neue Projekte übernehmen sie) */
  iconColor?: TaskColor;
  version: number;
  createdAt: ISO;
  createdBy: ID;
  sourceProjectId?: ID;
  active: boolean;
  folders: TemplateFolder[];
  /** Ablauf neuer Projekte (Reihenfolge = Spalten); Vorlagenaufgaben verweisen per Index */
  buckets: StatusDef[];
  tasks: TemplateTask[];
  /** Variablenschema; `value` ist der Vorlagenstandard */
  variables: Variable[];
  roles: { key: string; label: string; required?: boolean; kind?: RoleKind }[];
  mailDrafts: TemplateMailDraft[];
  /** Nummernschema neuer Projekte; fehlt = Unternehmensstandard, "" = keine Nummer */
  numberScheme?: string;
  /** Vorgabe für Mailanhänge; fehlt = Unternehmensstandard */
  attachmentRule?: AttachmentRule;
  /** Vorgabe für Outlook-Ordner, Kanal und OneNote; fehlt = Unternehmensstandard */
  links?: ProjectLinkOptions;
  /** OneNote-Startseite neuer Projekte; fehlt = Standardseite (Eckdaten aus den Variablen), null = keine */
  notesPage?: TemplateNotePage | null;
  /** Vorgabe für Budget/Positionen neuer Projekte (Auswertung nutzt sie, solange das Projekt keins hat) */
  budget?: ProjectBudget;
  /** Ordner mit Dokumentvorlagen (DOCX) für Projekte dieser Vorlage, Pfad in der Unternehmensablage – zusätzlich zum Vorlagenordner des Unternehmens */
  docFolder?: string;
  /** Automationen jedes Projekts dieser Vorlage (live geerbt, auch bestehende Projekte; domain/automations.ts) */
  automations?: AutomationDef[];
  /** Abweichungen dieser Vorlage für Unternehmens-Automationen (Schlüssel = Automation) */
  automationOverrides?: Record<ID, AutomationOverride>;
}

// ---------------------------------------------------------------- Ablage, Geräte, Einrichtung

/** Ein Ordner in Microsoft 365. Ein Projekt ist primär so ein Ordner; alles andere hängt daran. */
export interface StorageLocation {
  kind: "sharepoint" | "onedrive" | "network";
  /** SharePoint-Site bzw. OneDrive-Besitzer (Netzlaufwerk: Server) */
  site: string;
  /** Dokumentbibliothek (Netzlaufwerk: Freigabe) */
  library: string;
  /** Ordnerpfad in der Bibliothek, „/“-getrennt; leer = Bibliothek selbst */
  path: string;
  /** Web-Adresse der Bibliothek (ohne `path`) */
  url: string;
  /**
   * Fester Ort in Microsoft 365 (Einrichtung › Ablage-Baustein, `graph/ablage.ts`): Drive- und Item-ID des gewählten
   * Ordners. Gewinnt beim Auflösen vor Adresse/Pfad (bleibt beim Umbenennen gleich); fehlt bei Netzlaufwerk/Demo.
   */
  driveId?: string;
  itemId?: string;
  /** Anzeige „Seite › Bibliothek › Extern › Projekte“ (so wie bestätigt) */
  crumbs?: string[];
  /** Liegt im OneDrive einer anderen Person (Freigabe-Hinweis), Name der Person */
  sharedBy?: string;
}

/** Gerät eines Mitarbeiters. Desktop arbeitet im lokal synchronisierten Ordner, mobil direkt online. */
export interface Device {
  id: ID;
  userId: ID;
  name: string;
  platform: "windows" | "mac" | "linux" | "ios" | "android";
  /**
   * Vom OneDrive-Client synchronisierte Ordner (Bibliotheks-URL → lokaler Ordner). `scope`: welchen Ordner der Bibliothek
   * der lokale Ordner abbildet („“ bzw. fehlt = die Bibliothek selbst, „Extern/Projekte“ = Unterordner-Sync oder
   * Verknüpfung, null = nicht zu belegen, wird nicht verwendet; domain/sync-scope.ts). `manual`: auf diesem Gerät selbst
   * gewählt („Ordner selbst wählen“), bleibt beim Neu-Erkennen.
   */
  syncs: { url: string; localPath: string; scope?: string | null; manual?: true }[];
  lastSeen: ISO;
}

export type MsRole =
  | "global-admin"
  | "privileged-role-admin"
  | "app-admin"
  | "exchange-admin"
  | "sharepoint-admin"
  | "teams-admin"
  | "team-owner"
  | "team-member"
  | "shared-mailbox-full-access"
  | "shared-mailbox-send-as";

/** Wohin Anhänge eingehender Projektmails automatisch gespeichert werden */
export interface AttachmentRule {
  enabled: boolean;
  /** Pfad im Projektordner, Platzhalter {Datum} {Jahr} {Monat} {Absender} {Betreff} */
  path: string;
  /** Kleine Bilder (Logos aus Signaturen) nicht speichern */
  skipInlineImages: boolean;
  /** Ordner je Mail auch ohne Anhänge anlegen (nur bei Pfad mit eigenem Ordner je Mail); fehlt = ja */
  emptyFolders?: boolean;
}

/** Was beim Projekt neben dem Ordner angelegt wird */
export interface ProjectLinkOptions {
  /** Outlook-Projektordner im persönlichen Postfach: nur Projektleitung, ganzes Projektteam oder niemand */
  outlook: "owner" | "team" | "none";
  /** Outlook-Projektordner im Firmenpostfach */
  sharedMailbox: boolean;
  /** Kanal im gemeinsamen Team */
  channel: boolean;
  /** OneNote: eigenes Notizbuch, Abschnitt im Team-Notizbuch oder nichts */
  notes: "notebook" | "section" | "none";
}

/**
 * Was nach der Projekt-Bezeichnung heißt (`domain/naming.ts`): Projektordner, Projekttitel in Bergwork,
 * Outlook-Projektordner, Teams-Kanal, eigenes OneNote-Notizbuch, Abschnitt im Team-Notizbuch
 */
export type NamingTarget = "folder" | "title" | "outlook" | "channel" | "notebook" | "section";

/** Abschaltbare Programme: Aufgaben (Planner/To Do), Chat (Teams), Notes (OneNote), Stempeluhr, Auswertung */
export type ModuleId = "tasks" | "chat" | "notes" | "time" | "insights";

/** OneNote-Startseite neuer Projekte (Zeilen: „# “ Überschrift, „- “ Aufzählung, sonst Absatz; f{}-Platzhalter) */
export interface TemplateNotePage {
  title: string;
  text: string;
}

/** Wer darf: alle Mitglieder des gemeinsamen Teams, nur Team-Besitzer oder ausgewählte Personen */
export type RightPolicy = "members" | "owners" | "selected";

/** Mitarbeiter laut Einrichtung (`.bergwork/mitarbeiter.json`): Entra-ID, Name, Adresse, Rolle im gemeinsamen Team */
export interface SetupMember {
  /** Entra-ID; leer = nur über die Adresse bekannt (Quelle „colleagues“) */
  aad: string;
  name: string;
  email: string;
  role: "owner" | "member";
}

/** Einmalige Einrichtung des Unternehmens (Admin/Chef), jederzeit änderbar */
export interface CompanySetup {
  completedAt?: ISO;
  completedBy?: ID;
  /** Microsoft-365-Mandant, z. B. contoso.onmicrosoft.com */
  tenant: string;
  consentAt?: ISO;
  consentBy?: ID;
  /** Hauptablage: darin liegt je Projekt ein Ordner */
  projectsStorage: StorageLocation;
  /**
   * Projektnummer: Muster mit {JJ}/{YY}, {JJJJ}/{YYYY}, {NNN} (Zähler, Stellen = Anzahl N) und freiem Text, z. B.
   * `{JJ}-{NNN}` oder `NL-{JJJJ}-{NNN}`; "" oder fehlt = keine Nummer (Nummern sind optional, Rückmeldung 20.11.2026)
   */
  numberScheme?: string;
  /**
   * Projekte liegen so viele Ebenen unter der Hauptablage (0/fehlt = direkt darin, höchstens 3); die Ordner darüber
   * sind nur Gruppen in der Projektleiste (Rückmeldung 20.11.2026). Für alle gleich (einrichtung.json).
   */
  projectDepth?: number;
  /** Ordnerstruktur für Projekte ohne Vorlage (mit Ordnerrollen); fehlt = Eingang + Ausgang in Nutzersprache */
  folders?: TemplateFolder[];
  /** Abschaltbares Standardverhalten (später Standardregeln der Regel-Engine, `domain/behavior.ts`) */
  behavior?: BehaviorSettings;
  /** Notizbuch des gemeinsamen Teams (für Projekt-Abschnitte) */
  teamNotebookId?: ID;
  createProjects: RightPolicy;
  createProjectsIds: ID[];
  editTemplates: RightPolicy;
  editTemplatesIds: ID[];
  attachmentRule: AttachmentRule;
  links: ProjectLinkOptions;
  /** Leistungen, Stundensätze, Kostenstellen (optional) */
  billing?: BillingSetup;
  /** Auswertung der Zeiten anderer – fehlt = nur eigene */
  insights?: InsightsPolicy;
  /** Standardablauf für Projekte ohne Vorlage – fehlt = eingebauter Standard (domain/status.ts) */
  workflow?: StatusDef[];
  /** Namen der Grundarten (Spalten projektübergreifender Boards, Gruppen der Projektleiste) – fehlt = Standardname */
  kindLabels?: Partial<Record<StatusKind, string>>;
  /** Genutzte Programme (Module) – fehlt je Modul = Vorschlag aus der Lizenz (`graph.available`), sonst an */
  modules?: Partial<Record<ModuleId, boolean>>;
  /** Kontaktvorschläge aus Projektmails – fehlt = an, keine Ausnahmen (`domain/mail.ts`) */
  contactSuggestions?: ContactSuggestions;
  /** Landesprofil: Pausenregel; fehlt = Deutschland (`domain/regional.ts`) */
  region?: RegionSetup;
  /**
   * Gesetzliche Feiertage (Soll 0): Bundesland selbst gewählt oder „none“; fehlt = erkannt aus der Firmenadresse.
   * `halfDays`: 24. und 31.12. zählen als halbe Arbeitstage (`domain/holidays.ts`)
   */
  holidays?: { region?: HolidayRegion | "none"; halfDays?: boolean };
  /** Währung (ISO 4217) für Beträge, Stundensätze, Export – fehlt = EUR */
  currency?: string;
  /** Abwesenheit: ganztägige Termine mit „Abwesend“ oder einer dieser Outlook-Kategorien – fehlt = nur „Abwesend“ */
  absenceCategories?: string[];
  /** Zugeordnete Mails als Kopie im Projektordner mit dem Projektteam teilen – neue Büros `false`, fehlt = an (Einrichtungen von vor 0.1.18, `domain/mail-share.ts`) */
  shareProjectMails?: boolean;
  /** Nicht zugewiesene Aufgaben zählen für diese interne Rolle (`lead` = Projektleitung) – fehlt = niemanden */
  unassignedTasksFor?: string;
  /**
   * Ordner der Unternehmensablage, deren Dateien als „Einzusortieren“ zählen (Zahl am Unternehmen): `path:company:/…`
   * relativ zur Ablage; ältere Einträge sind Knoten-IDs eines Geräts (domain/intake.ts)
   */
  intakeFolders?: string[];
  /** Eingangsordner der Projekte als Muster (`*` = beliebig, `/` = Unterordner) – fehlt = `*Eingang*` (domain/files-drop.ts) */
  inboxPattern?: string;
  /** Wer welches Firmenpostfach in Bergwork sieht (Postfach-ID → Regel); fehlt = alle mit Zugriff in Exchange */
  mailboxAccess?: Record<ID, MailboxAccess>;
  /** Wer Aufgaben aus einem Prüfstatus auf erledigt setzen darf – fehlt = alle (niemand eingeschränkt) */
  approval?: ApprovalPolicy;
  /** Ordner mit Dokumentvorlagen (DOCX mit f{}-Platzhaltern) für „Neu aus Vorlage …“, Pfad in der Unternehmensablage („/“-getrennt) */
  docTemplatesFolder?: string;
  /** Variablenschlüssel (Datum), der in der Projekttabelle als Termin gilt – fehlt = erste Datums-Eigenschaft */
  deadlineVariable?: string;
  /** Angewendete Unternehmensvorlagen (Nachweis, ergänzend anwendbar) */
  presets?: { id: string; name: string; at: ISO; by: ID }[];
  /** Wer die Einrichtung angelegt hat (Anzeige „eingerichtet von … am …“, `domain/einrichtung.ts`) */
  origin?: SetupPerson & { at: ISO };
  /**
   * Verwalter der Einrichtung, solange niemand mit Chef-Rolle übernommen hat (Rückmeldung 20.11.: von Mitarbeiter
   * übernehmen). Nach der Übernahme (`via: "takeover"`) gelten die Microsoft-Rollen (Team-Besitzer, Globaler Admin).
   */
  steward?: SetupPerson & {
    since: ISO;
    /** eingerichtet, übernommen (Chef-Rolle) bzw. vom bisherigen Verwalter weitergegeben */
    via: "setup" | "takeover" | "handover";
    /** Chef-Rolle bei der Übernahme (Rollenverlust anzeigen, Rückmeldung 21.11.: Verwalter bleibt Verwalter) */
    role?: "team-owner" | "global-admin";
  };
  /** Mitverwalter (vom Chef bzw. Verwalter benannt, Rückmeldung 21.11.): dürfen die Firmen-Einstellungen ändern */
  coStewards?: SetupPerson[];
  /** Protokoll: angelegt, übernommen, weitergegeben, Mitverwalter (neueste zuletzt) */
  history?: { at: ISO; action: "created" | "takeover" | "handover" | "co-added" | "co-removed"; by: SetupPerson; from?: SetupPerson; whom?: SetupPerson }[];
  /** Gemeinsames Team (Graph-ID) – aus der Bibliothek der Hauptablage abgeleitet oder gewählt */
  teamId?: string;
  /** Herkunft des Teams: aus der Ablage erkannt, selbst gewählt, bewusst ohne Team */
  teamSource?: "storage" | "chosen" | "none";
  /**
   * Wann das Team (bzw. „Ohne Team“) festgelegt wurde (ab 0.1.22). Ein „none“ ohne Zeitpunkt stammt von ≤ 0.1.21: es
   * galt dort nur in der Anzeige, Abgleich und Pläne nahmen das Team des Geräts – das gilt weiter (domain/einrichtung.ts
   * `noTeamChosen`, Rückmeldung 24.11.2026)
   */
  teamAt?: ISO;
  /** Firmenpostfach-Schritt: geprüfte Adresse und gewählte Art (Postfach, Verteiler, keines) */
  companyMailbox?: CompanyMailboxSetup;
  /** Automationen des Unternehmens (Code + Auslöser, `domain/automations.ts`); laufen nur in freigegebener Fassung */
  automations?: AutomationDef[];
}

/** Person in der Einrichtung (Graph-ID/lokale ID + Name + Adresse – lesbar auch für Kollegen ohne Personenliste) */
export interface SetupPerson {
  id: ID;
  name: string;
  email: string;
  /** Entra-Objekt-ID (Konto noch da? – übersteht Umbenennen der Adresse) */
  aad?: string;
}

/** Ergebnis einer Postfach-Probe (`GET /users/{adresse}/mailFolders/inbox`) */
export type MailboxProbe = "ok" | "forbidden" | "notFound" | "error";

export interface CompanyMailboxSetup {
  /** mailbox = freigegebenes Postfach (wird gelesen), list = Verteiler/Gruppe (kommt in den eigenen Postfächern an), none = kein Firmenpostfach */
  kind: "mailbox" | "list" | "none";
  address?: string;
  /** Probe der einrichtenden Person (Anzeige; jede Person prüft für sich selbst) */
  probe?: MailboxProbe;
  checkedAt?: ISO;
  /** Herkunft des Vorschlags (z. B. „in 12 Mails an dich“) – nur Anzeige */
  source?: string;
}

/**
 * Freigabe: `members` = alle dürfen abhaken, `lead` = Projektleitung, `owners` = Team-Besitzer,
 * `selected` = ausgewählte Personen (`ids` zählen auch bei `lead`/`owners` zusätzlich). Globale Admins dürfen immer.
 */
export interface ApprovalPolicy {
  who: "members" | "lead" | "owners" | "selected";
  ids: ID[];
}

/** Sichtbarkeit eines Firmenpostfachs in Bergwork (der Zugriff selbst ist eine Exchange-Berechtigung) */
export interface MailboxAccess {
  policy: "all" | "selected";
  personIds: ID[];
}

export interface ContactSuggestions {
  enabled: boolean;
  /** Absender dieser Domains (und ihrer Subdomains) werden nie vorgeschlagen, z. B. Newsletter-Versender */
  excludeDomains: string[];
}

/** Land der Pausenregel; „custom“ = eigene Schwellen, „none“ = keine Prüfung */
export type RegionCode = "DE" | "AT" | "CH" | "none" | "custom";

/** Bundesland (ISO 3166-2 ohne „DE-“) für gesetzliche Feiertage */
export type HolidayRegion = "BW" | "BY" | "BE" | "BB" | "HB" | "HH" | "HE" | "MV" | "NI" | "NW" | "RP" | "SL" | "SN" | "ST" | "SH" | "TH";

/** Mindestpause: ab mehr als `afterHours` Arbeit am Tag mindestens `minutes` Pause */
export interface BreakRule {
  afterHours: number;
  minutes: number;
}

export interface RegionSetup {
  country: RegionCode;
  /** nur bei `custom` */
  breaks?: BreakRule[];
}

/** Persönliche Einrichtung je Mitarbeiter */
/**
 * Persönlicher Projekt-Überordner (Rückmeldung 20.11.2026: jede Person darf eigene übergeordnete Projektordner haben): gleiche Regeln wie die Firmen-Hauptablage (jeder Unterordner = Projekt, Ebenen darüber = Gruppen), aber nur
 * für diese Person (einstellungen.json). Entfernen löst ihn nur aus der App, die Ordner bleiben.
 */
export interface PersonalProjectFolder {
  id: ID;
  /** Name der Gruppe in der Projektleiste (Vorgabe: Ordnername) */
  name: string;
  storage: StorageLocation;
  /** Projekte liegen so viele Ebenen tiefer (0/fehlt = direkt darin) */
  depth?: number;
}

export interface PersonalSetup {
  completedAt?: ISO;
  /** Eigene Projekt-Überordner zusätzlich zur Firmen-Hauptablage (`domain/project-bases.ts`) */
  projectFolders?: PersonalProjectFolder[];
  /**
   * Beginn mit berg:work (erster Abgleich mit Microsoft 365, auf allen Geräten gleich). Mails davor gelten auf Wunsch
   * als erledigt (`PRE_START_MAILS_SETTLED`). Fehlt = `completedAt`.
   */
  since?: ISO;
  /**
   * Beginn mit berg:work von Hand (Meine Einstellungen › Mail, Rückmeldung 24.11.2026: Ableitungen sichtbar und wählbar);
   * schlägt `since`/`completedAt`, fehlt = automatisch. domain/selectors.ts `bergworkStartOf`
   */
  startOverride?: ISO;
  oneDriveConfirmed: boolean;
  /** Einbezogene Postfächer (eigenes immer) */
  mailboxIds: ID[];
  /** Einbezogene Kalender (Personen-IDs; eigener immer) */
  calendarIds: ID[];
  /** Selbst gewählte Kalenderfarbe je Person (vor Outlook-Farbe und fester Zuordnung, domain/calendar-colors.ts) */
  personColors?: Record<ID, TaskColor>;
  /**
   * Stempeluhr – Spiegel für App-Stände bis 0.1.19, ab 0.1.20 nicht mehr gelesen: bis 0.1.19 legten Downloads, Ablage,
   * Mail-Teilen, Automationen u. a. eine fehlende Einrichtung still mit `false` an (Rückmeldung 23.11.2026: unten fehlt
   * die Leiste). Es gilt `timeClock`.
   */
  timeTracking?: boolean;
  /** Stempeluhr bewusst an- bzw. ausgeschaltet (fehlt = an, Standard); `domain/onboarding.ts` `setTimeTracking` */
  timeClock?: { on: boolean; at: ISO };
  /** Sollzeit je Woche in Stunden (fehlt = aus den Outlook-Arbeitszeiten, sonst 40) */
  weekHours?: number;
  /** Arbeitstage (0 = Sonntag … 6 = Samstag; fehlt = aus Outlook, sonst Mo–Fr) */
  workDays?: number[];
  /** Zeitsegmente als Termine im eigenen Outlook-Kalender „Bergwork Zeiten“ (fehlt = an) */
  timeCalendar?: boolean;
  /** Auch Arbeitszeit (nicht nur Tätigkeiten) als Termine (fehlt = aus) */
  timeCalendarWork?: boolean;
  /** Persönliche Abweichung vom Standardverhalten des Unternehmens */
  behavior?: BehaviorSettings;
  /** Ausgeblendete Reiter (in allen Bereichen) */
  hiddenTabs?: TabId[];
  /** Zahl am eigenen Namen: Eingang (Unsortiertes, Standard) oder alles Offene (früheres Verhalten) */
  areaCount?: "intake" | "all";
  /** Ab wann Termine zur Offen-Zahl zählen: an ihrem Tag (fehlt, Standard), ab dem Vortag, sofort (bis 0.1.16) */
  eventCount?: "day" | "eve" | "now";
  /** Eigene Ordner, deren Dateien als „Einzusortieren“ zählen: `path:personal:/…`, `path:downloads:/…` (domain/intake.ts) */
  intakeFolders?: string[];
  /**
   * Downloads als offene Punkte (domain/downloads.ts): Zeitraum (fehlt = seit Einrichtung), Erledigt-Merker je Datei
   * (Name klein → Zeitpunkt) und Zählbeginn, falls kein Beginn mit berg:work bekannt ist.
   */
  downloads?: { count?: "all" | "off" | "since"; done?: Record<string, ISO>; from?: ISO };
  /** Ausgeblendete Outlook-Ordner (Mail-Ordnerleiste, z. B. RSS-Feeds); stehen am Ende unter „Ausgeblendete Ordner“ */
  hiddenMailFolders?: ID[];
  /**
   * Konversationen, die trotz „älter als …“ bzw. „vor dem Beginn mit berg:work“ als offen zählen (Ausweg „Trotzdem
   * zählen“ am Hinweis „zählt nicht“, domain/selectors.ts `settledWhy`); der Erledigt-Haken schlägt die Wahl
   */
  countMails?: ID[];
  /**
   * Eigene Einrichtungen, gesichert vor dem Beitreten zu einer anderen (domain/setup-join.ts): Datei im eigenen
   * OneDrive-App-Ordner, wiederherstellbar; neueste zuletzt
   */
  setupBackups?: { path: string; company: string; at: ISO }[];
  /** Zweite Einrichtungen (Ursprung `at`), bei denen ich „Eigene behalten“ gewählt habe: kein Banner mehr */
  keptSetups?: ISO[];
  /**
   * Ordner, die ich nicht mehr als Projekt führe (domain/release-project.ts): `id:<Bibliothek>/<Ordner-ID>` bzw.
   * `at:<Art>|<Adresse>|<Pfad>` (klein). Der Abgleich nimmt sie nicht wieder auf; für Kollegen ändert sich nichts.
   */
  releasedFolders?: string[];
  /** Angeheftete Projekte in ihrer Reihenfolge (domain/pins.ts): oben in der Projektleiste, auch ohne eigene Arbeit */
  pinnedProjects?: ID[];
  /**
   * Datei-Favoriten (Schnellzugriff) übers Konto: `<ablage>|<pfad>` mit der Ablage `project:<id>`, `company` oder
   * `personal` und dem Pfad relativ zu ihr (domain/file-favorites.ts). Favoriten auf Laufwerken, in Downloads und
   * anderen Ordnern nur dieses Geräts bleiben am Gerät (`FileNode.favorite`).
   */
  fileFavorites?: string[];
  /**
   * Mail-Filter „Ohne Antwort“ (domain/no-reply.ts): Tage, bis eine eigene Mail an Externe als unbeantwortet gilt
   * (fehlt = 3), und Erledigt-Merker je Mail (Message-ID → Zeitpunkt)
   */
  noReply?: { days?: number; done?: Record<string, ISO> };
  /** Zugeordnete Konversationen, die nur für mich bleiben (nicht mit dem Projektteam geteilt) */
  privateMail?: ID[];
  /**
   * In der App selbst zugeordnete Konversationen (ab 0.1.65, domain/mail-share.ts `isOwnAssigned`): nur aus diesen
   * teilt das Konto Firmenpostfach-Mails mit dem Projektteam
   */
  assignedMail?: ID[];
  /** Erster Start, Rundgang und Kontext-Tipps (domain/firstrun.ts); fehlt = nie über das Onboarding gestartet */
  firstRun?: FirstRun;
  /**
   * Eigene Mail-Signatur je Postfach als Klartext (domain/signature.ts); fehlt = Vorschlag aus Name, Position, Firma.
   * Bleibt Text, damit ältere App-Stände (bis 0.1.41, gleiches Konto auf anderen Geräten) sie weiter lesen können.
   */
  signatures?: Record<ID, string>;
  /**
   * Dieselbe Signatur mit Links und Bildern (HTML mit cid, Bilder Base64, #158). Gilt nur, solange ihr `text` gleich
   * `signatures[id]` ist – ändert ein älterer Stand den Text, gilt dessen Text (domain/signature-draft.ts).
   */
  signaturesRich?: Record<ID, RichSignature>;
  /** Systembenachrichtigungen bei neuen Dingen aus Microsoft 365 (domain/notify.ts); fehlt = aus */
  notify?: {
    mail?: boolean;
    tasks?: boolean;
    shared?: boolean;
    /** neue Chatnachricht (#250; fehlt = an) */
    chat?: boolean;
    /** Benachrichtigung eines Kollegen (#174/#250; fehlt = an) */
    notices?: boolean;
    /** Nur Handy-App: Termin-Erinnerungen selbst melden (am Desktop erinnert Outlook) */
    events?: boolean;
    /** Nur Handy-App: morgens um 8 eine Meldung mit den heute fälligen Aufgaben */
    due?: boolean;
  };
  /** „Persönliches schon einrichten“ ohne gefundene Firmen-Einrichtung: wartet seit … (Banner, sobald eingerichtet) */
  waitingSince?: ISO;
  /**
   * Die Firmen-Einrichtung, mit der diese Person verbunden ist (beigetreten, gewählt bzw. selbst eingerichtet): Ort der
   * Hauptablage (`<driveId>/<itemId>`), Kennung (Ursprung) und seit wann. Jedes Gerät der Person sucht zuerst hier – ein
   * neues Gerät bzw. eines, das noch die Bibliothek einer früheren eigenen Einrichtung synchronisiert, landet nie still
   * in der alten (graph/pull.ts, graph/setup-remember.ts). Liegt in `einstellungen.json` als `setup.joinedSetup`
   */
  joinedSetup?: JoinedSetup;
  /** Persönliche Automationen (`domain/automations.ts`) */
  automations?: AutomationDef[];
  /**
   * Eigene Freigaben geteilter Automationen je ID (B1, 22.11.2026): nur hier – im eigenen OneDrive-App-Ordner – gilt eine
   * Freigabe; der Verweis in einrichtung.json/projekt.json allein lässt nichts mit meinem Konto laufen
   */
  automationApprovals?: Record<ID, OwnApproval>;
}

/** Fortschritt des Onboardings je Person (Wiederaufnahme nach Neustart, auf allen Geräten gleich) */
export interface FirstRun {
  /** Pfad: Unternehmen einrichten, einem Unternehmen beitreten, lokal ohne Microsoft, Beispieldaten ansehen */
  path: "owner" | "member" | "local" | "demo";
  /** Aktueller Schritt (Schlüssel aus `firstRunSteps`) */
  step: string;
  /** Übersprungene Schritte */
  skipped?: string[];
  /** Gewählte Unternehmensvorlage (Chef-Pfad) */
  presetId?: string;
  startedAt: ISO;
  doneAt?: ISO;
  /** Ganz übersprungen („Später einrichten“) */
  skippedAt?: ISO;
  /** Rundgang: zuletzt offenes Kapitel, gesehene Kapitel, fertig/übersprungen */
  tour?: { chapter?: string; seen: string[]; doneAt?: ISO; skippedAt?: ISO };
  /** Kontext-Tipps: gesehene Tipps, ganz aus */
  tips?: { seen: string[]; off?: boolean };
  /** Adresse der IT (Anleitung „Vollen Umfang freischalten“) */
  itAddress?: string;
  /** Wann die Anleitung für die IT zuletzt erzeugt wurde */
  guideAt?: ISO;
  /** Letzte Prüfung der Berechtigungen */
  checkedAt?: ISO;
}

/** Einstellung je Standardregel (stabile ID wie `std.task-from-mail.complete-mail`); fehlt = Ebene darüber */
/** `enabled` fehlt = wie Unternehmen; `months` = Frist (nur „alte Mails als erledigt“, Rückmeldung 20.11.: der Zeitraum von einem Jahr muss änderbar sein) */
export type BehaviorSettings = Partial<Record<string, { enabled?: boolean; months?: number }>>;

/** Ordner in der Projektablage, der noch kein Projekt ist (Ergebnis der Ablage-Durchsicht) */
export interface FolderCandidate {
  id: ID;
  name: string;
  storage: StorageLocation;
  modifiedAt: ISO;
  modifiedBy: ID;
  folders: TemplateFolder[];
  files: { path: string; name: string; mime: string; size: number }[];
  /** „Kein Projekt“ gewählt – nicht mehr vorschlagen */
  ignored?: boolean;
}

// ---------------------------------------------------------------- Microsoft Graph (Desktop/Mobil mit Microsoft-Konto)

/** Verknüpfung eines Eintrags mit seinem Objekt in Microsoft 365 (src/platform/graph-*) */
export interface GraphRef {
  /** Graph-ID (Outlook: unveränderliche ID) */
  id: string;
  /** ETag bzw. changeKey für bedingte Änderungen (If-Match) */
  etag?: string;
  /** Planner: ETag der Aufgabendetails (Notiz, Checkliste) */
  detailsEtag?: string;
  webUrl?: string;
  /** Desktop-App-Link (OneNote) */
  clientUrl?: string;
  /** Weitere IDs, z. B. Projekt: Ordner-Item, Planner-Plan; Postfach: Benutzer-ID */
  extra?: Record<string, string>;
  /** Microsoft 365 hatte eine neuere Fassung; die lokale Änderung wurde nicht übernommen */
  conflict?: { at: ISO; text: string };
  /**
   * Von diesem Gerät angelegt, von noch keinem Lesen bestätigt (Zeitpunkt der Anlage). Planner und To Do listen Neues
   * verzögert (eventual consistency): fehlt der Eintrag im Abgleich, gilt er erst nach einer Schonfrist als gelöscht
   * (graph/map.ts `UNCONFIRMED_GRACE_MS`). Das erste Lesen, das ihn liefert, baut die Angaben neu – die Marke fällt weg.
   */
  createdHere?: ISO;
  /** Mail-Entwurf: wie er zuletzt in Outlook stand (graph/entwurf.ts) */
  entwurf?: EntwurfStand;
}

/** Entwurf, wie die App ihn zuletzt in Outlook kannte (graph/entwurf.ts); Texte nur als Prüfsumme, Adressen klein geschrieben */
export interface EntwurfStand {
  box: ID;
  betreff: string;
  an: string[];
  cc: string[];
  bcc: string[];
  /** Text, wie Outlook ihn als Klartext liefert */
  text: string;
  /** eigener Text (`html` bzw. `body`), der dazu gehört; `klar`: Prüfsumme des aus Outlook übernommenen Klartexts */
  eigen: string;
  klar?: string;
  /** Text, wie zuletzt geschrieben (ohne App-Links, Klartext-Schalter); fehlt = aus Outlook übernommen */
  form?: string;
  /** `text` stammt nicht aus einem Lesen (Schreiben danach abgebrochen): dann zählt er beim Vergleich nicht */
  unterwegs?: true;
  /** Adresse hier → Hauptadresse, auf die Exchange sie umgeschrieben hat */
  alias?: Record<string, string>;
  anhaenge: { id: string; name: string; size: number; inline?: true; /** Schlüssel des lokalen Inhalts beim Hochladen */ inhalt?: string }[];
  fassung?: string;
  /** berg:work-ID steht am Entwurf (Wiederfinden nach verlorener Antwort) */
  kennung?: true;
  /** Text auf beiden Seiten geändert: Entwurf mit der eigenen Fassung */
  eigeneFassung?: ID;
}

/** Stand der Microsoft-365-Anbindung (nur mit Konto) */
export interface GraphSyncInfo {
  /** Übernahme nach einem Abbruch zwischen Zustand und Warteschlange vervollständigen. */
  wiederaufnahme?: { keys: string[]; ids: string[] };
  /**
   * Abgesetzte Aufrufe mit Wirkung bei anderen (#401), Auftragsschlüssel → wann: vor dem Aufruf auf die Platte, weg in
   * derselben Änderung wie das Ergebnis. Steht nach einem Neustart noch einer da, ist der Ausgang unklar – gleich, was
   * die Warteschlange sagt
   */
  aufrufe?: Record<string, ISO>;
  /** Outlook: Kennung des offenen Anlegeauftrags, auch wenn nach einem Absturz die Warteschlange fehlt (#417). */
  terminTransaktionen?: Record<string, string>;
  /** Konto, dem der Stand gehört – gebunden über Mandant + Objekt-ID (`userId`); die Adresse kann sich ändern */
  account?: { name: string; email: string; tenantId: string; userId?: string };
  /** persönliche Projekt-Überordner: wer sie außer mir noch sieht (Freigaben des Ordners, Namen/Adressen) */
  baseShares?: Record<ID, string[]>;
  lastSync?: ISO;
  /**
   * Erster Abgleich, in dem der persönliche Stand (einstellungen.json) gelesen werden konnte – Zeitpunkt für den Beginn
   * mit berg:work, wenn die Einrichtung erst danach beginnt (domain/beginn.ts, #412)
   */
  personalFirstRead?: ISO;
  /** noch nicht übertragene Änderungen */
  pending: number;
  /** „Stunden im Projekt“ ausgeschaltet (`InsightsPolicy.projectHoursOffAt`): für diesen Wechsel hat dieses Gerät seine Stundendateien schon entfernt (#218) */
  hoursOffDone?: ISO;
  /**
   * vergebliche Löschversuche je eigener Stundendatei (Graph-ID) für diesen Wechsel (#224, #226): `n` endgültig abgelehnt
   * (412/409, kein eTag, 400/403) bis HOURS_OFF_TRIES, `t` vorübergehend (423/429/5xx) bis HOURS_OFF_TRANSIENT mit
   * wachsender Pause (`next`, ms); danach bleibt die Datei liegen, die Einstellung zeigt es (#225)
   */
  hoursOffTries?: { at: ISO; files: Record<string, { n: number; t: number }>; next?: number };
  /** Projekte, deren Vorlagenordner in Microsoft 365 geprüft bzw. nachgeholt sind (graph/exec.ts `project.templateFolders`; nur dieses Gerät) */
  templateFolders?: ID[];
  /** Projekte, deren Ordner trotz Sync per Graph angelegt werden soll („In Microsoft 365 anlegen“: OneDrive lädt nicht hoch) */
  cloudFolders?: ID[];
  error?: string;
  /** Bergwork-Dateien in Microsoft 365 (Einrichtung/Vorlagen, Arbeitszeit): Schlüssel → Item */
  docs?: Record<string, GraphRef>;
  /** Was Konto und Lizenz hergeben (aus `graph/capabilities.ts`) – Vorschlag für die Module des Unternehmens */
  available?: Partial<Record<ModuleId, boolean>>;
  /** Teams, in denen das Konto Mitglied ist (`/me/joinedTeams`) – Auswahl des gemeinsamen Teams in der Einrichtung */
  joinedTeams?: { id: string; name: string; driveUrl?: string; driveName?: string; driveId?: string; rootId?: string }[];
  /** Gastkonto in diesem Mandanten (B2B, Anmeldename mit `#EXT#`): berg:work braucht ein Konto der Firma */
  guest?: boolean;
  /** Teams/Chats lesbar? (aus `graph/capabilities.ts` und dem letzten Abgleich) – Ursache leerer Chat-Ansichten */
  chatAccess?: { teams: boolean; chats: boolean; channelMessages: boolean; limited: string[] };
  /** Planner des Firmenteams beim letzten Abruf (graph/map.ts applyPlannerRead): Lücken in Aufgaben › Alle */
  tasksAccess?: { read: "ok" | "noTeam" | "notMember" | "denied" | "temporary"; team?: string; missingPlans?: ID[] };
  /** Kalender der Kollegen beim letzten Abruf: bearbeitbar, nur lesbar, nicht freigegeben (Person-ID → Zugriff) */
  calendarAccess?: Record<ID, "edit" | "read" | "denied">;
  /**
   * Frei/Gebucht der Kollegen, deren Kalender nur so freigegeben ist (`getSchedule`, #178): Person-ID → belegte Zeiten im
   * Zeitraum `from`–`to`. Nur Anzeige, nie Termine. Nur auf diesem Gerät, jeder Abgleich liest neu.
   */
  freeBusy?: { from: ISO; to: ISO; people: Record<ID, FreeBusyItem[]> };
  /**
   * Ergebnisse der Microsoft-Prüfungen (domain/ms-pruefung.ts): je Prüfkennung („kalender:adresse“, „postfach:adresse“,
   * „firmenteam“, „ablage“, „planner“, „zugriff“) ok, Zeitpunkt, Microsoft-Code. Nur auf diesem Gerät.
   */
  msChecks?: Record<string, import("./ms-pruefung").MsPruefung>;
  /** Ausstehendes wartet: keine Verbindung bzw. Anmeldung nötig (nichts wird verworfen) */
  paused?: "offline" | "auth";
  /** Hinweise zu Konto und Rollen (Rechte zurückgenommen, Rolle entfallen …), bis „Verstanden“ */
  notices?: AccountNotice[];
  /** Unterhaltungen, denen Exchange eine neue Kennung gab: alte → neue (domain/kennung-umzug.ts), die letzten 200 */
  umgezogen?: Record<ID, ID>;
  /** Zeitpunkt, an dem die Teammitglieder zuletzt vollständig gelesen wurden (wer fehlt, ist nicht mehr im Team) */
  teamRolesAt?: ISO;
  /** Konto des Verwalters existiert im Mandanten nicht mehr (Adresse bzw. ID, beim letzten Abgleich geprüft) */
  stewardDeleted?: string;
  /**
   * Weitere Planner-Pläne eines Projekts (gleicher Titel im Team, projekt.json zeigt auf einen anderen): 0.1.19 legte
   * auf zwei Geräten je einen an (bestand-martin, Fund 3). Je Projekt-ID; beim Abgleich neu ermittelt, `merging` =
   * „Doppelte Pläne zusammenführen“ bestätigt (der leere Plan wird danach gelöscht)
   */
  duplicatePlans?: Record<ID, DuplicatePlan[]>;
  /**
   * Wer ist mit der Firmen-Einrichtung verbunden? Entra-IDs aus den Beitrittsmarken in `.bergwork/verbunden/` der
   * Hauptablage (je Person eine Datei, schreibt nur die Person selbst); `at` = zuletzt vollständig gelesen
   */
  joined?: { ids: string[]; at: ISO };
  /**
   * Zweite berg:work-Einrichtung (anderer Ursprung) neben der eigenen: gefunden über einen fremden Wegweiser bzw. die
   * Suche in Teams/Bibliotheken (domain/setup-join.ts). Banner „Vergleichen“, nie still entschieden.
   */
  rivalSetup?: { anchor: string; company?: string; by?: string; at?: string; via?: "team" | "library" | "site" | "search"; place?: string };
  /** Vorschläge von Kollegen für die Firmen-Einstellungen (`.bergwork/vorschlaege/`), nur beim Verwalter gelesen */
  proposals?: SetupProposal[];
  /**
   * Mitarbeiterliste der Einrichtung (`.bergwork/mitarbeiter.json` der Hauptablage, graph/setup-roster.ts): die
   * Mitglieder des gemeinsamen Teams, wie ein verwaltendes Gerät sie gelesen hat. Wer sie selbst nicht lesen kann,
   * nimmt diese Liste – in derselben Einrichtung sehen alle dieselben Kollegen
   */
  roster?: SetupRoster & { etag?: string };
  /**
   * Wer berg:work in dieser Einrichtung nutzt, mit welcher Fassung, ob die Hauptablage dort synchronisiert ist und wer
   * die Aufnahme ins Firmenteam angefragt hat (`.bergwork/personen.json` der Hauptablage, domain/personen.ts) – zuletzt
   * gelesener Stand
   */
  personen?: { etag?: string; at: ISO; people: Record<string, PersonenEntry> };
  /** Aufträge, die auf eine äußere Voraussetzung warten (Warteschlange): Aufnahme ins Firmenteam bzw. Wahl eines Firmenteams */
  waits?: { member?: number; team?: number };
  /** eigene Anfrage „ins Firmenteam aufnehmen“ auf diesem Gerät (auch wenn `personen.json` nicht schreibbar war) */
  teamRequest?: { teamId: string; at: ISO; notified?: boolean };
  /** eigene Bitten per Teams (Zugriff auf die Hauptablage, Kalender, Firmenpostfach): `<art>:<an wen>` → gesendet am */
  requestsSent?: Record<string, ISO>;
  /** Bitten an mich (Teams-Nachricht, domain/anfragen-chat.ts), die ich erledigt habe: Nachricht → am */
  handledRequests?: Record<ID, ISO>;
  /** dieses Gerät: Hauptablage vom OneDrive-Client synchronisiert (fehlt = gibt es hier nicht bzw. unbekannt) */
  thisDevice?: { synced?: boolean };
  /** Hauptablage beim letzten Abgleich nicht lesbar (403): seit */
  storageDenied?: ISO;
  /** `.bergwork/ablagen.json` neben der Einrichtung, wie zuletzt gelesen bzw. geschrieben (domain/ablagen.ts); `doc` null = keine Datei */
  ablagen?: { etag?: string; doc: AblagenDoc | null };
  /**
   * Gelöschte Projekte laut `.bergwork/geloescht.json` der Hauptablage (domain/project-delete.ts, „Projekt löschen…“):
   * wer was wann gelöscht hat – Kollegen sehen es im Hinweis an der Projektliste. Zwischenspeicher der Teamdatei
   */
  deletions?: { etag?: string; entries: Record<ID, ProjectDeletion> };
  /**
   * Geräteberichte des Teams (#340, domain/geraete-bericht.ts, Speicher austauschbar: graph/geraete-speicher.ts): je
   * Gerätekennung der zuletzt gelesene Bericht; `selbst` = dieses Gerät
   */
  geraete?: { at: ISO; berichte: Record<string, GeraeteBericht>; selbst?: string };
}

/** Eintrag einer Person in `.bergwork/personen.json` (Schlüssel: Entra-ID); unbekannte Felder bleiben beim Schreiben */
export interface PersonenEntry {
  name?: string;
  email?: string;
  /** je Gerät (zufällige Kennung) selbst geschrieben */
  devices?: Record<string, PersonenDevice>;
  /** Aufnahme ins Firmenteam angefragt */
  request?: TeamRequest;
  /** was die Person nicht lesen kann (Planner-Pläne außerhalb des Firmenteams bzw. nicht freigegeben, Plan-IDs) */
  blocked?: { plans?: string[]; at: ISO };
}

export interface PersonenDevice {
  /** Gerätename (Anzeige) */
  name?: string;
  /** App-Fassung, z. B. „0.1.20“ */
  app?: string;
  /** Hauptablage ist auf diesem Gerät vom OneDrive-Client synchronisiert */
  synced?: boolean;
  /** kennt die Datenbibliothek „berg:work-Daten“ (#344, Kennzeichen für Phase 2) */
  daten?: boolean;
  /** zuletzt gesehen */
  seen: ISO;
}

export interface TeamRequest {
  kind: "team";
  teamId: string;
  team?: string;
  at: ISO;
  /** Teams-Nachricht an die Besitzer geschickt (Entra-IDs) */
  notified?: { to: string[]; at: ISO };
  /** erledigt: aufgenommen (vom Besitzer bzw. selbst erkannt) */
  done?: { at: ISO; by?: string };
}

/** Eintrag in `.bergwork/geloescht.json` (neue Datei ab 0.1.22; ältere Fassungen lesen und schreiben sie nicht) */
export interface ProjectDeletion {
  /** Projekt-ID (Schlüssel) */
  id: ID;
  name: string;
  number?: string;
  /** wer gelöscht hat (Personen-ID, Name und Adresse für Kollegen, die die ID nicht kennen) */
  by: { id?: ID; name: string; email?: string };
  at: ISO;
  /** Merkschlüssel des Projektordners (domain/release-project.ts `folderKeys`): Ordner-ID bzw. Ort */
  keys: string[];
  /** Ordner: in den Papierkorb, endgültig (kein Papierkorb) oder geblieben */
  folder: "trash" | "purged" | "kept";
  /** gelöschte Teile (`folder`, `data`, `plan`, `outlook`) */
  parts: string[];
}

/** Gemerkte Firmen-Einrichtung einer Person (`PersonalSetup.joinedSetup`) */
export interface JoinedSetup {
  /** Hauptablage `<driveId>/<itemId>` */
  anchor: string;
  /** Kennung der Einrichtung: Zeitpunkt ihres Ursprungs (fehlt = noch nicht gelesen, nur gewählt) */
  originAt?: ISO;
  /** wer sie eingerichtet hat (Anzeige) */
  by?: string;
  /** gemerkt am – der neueste Stand gilt (gewählt auf diesem Gerät bzw. aus der Datei) */
  at: ISO;
}

/** Inhalt von `.bergwork/mitarbeiter.json` (neue Datei: 0.1.19 kennt und schreibt sie nicht) */
export interface SetupRoster {
  format: 1;
  /**
   * `team` = Mitglieder des gemeinsamen Teams (`teamId`); `colleagues` = die Einrichtung hat kein Team, die Liste ist
   * die Kollegenliste des Verwalter-Geräts (aus Chats, Terminen, Mails) – sonst sähe jedes Gerät seine eigene
   */
  source: "team" | "colleagues";
  teamId?: string;
  /** gelesen am */
  at: ISO;
  members: SetupMember[];
}

/** Vorschlag eines Kollegen beim Beitreten: seine abweichenden Werte für Firmen-Einstellungen */
export interface SetupProposal {
  /** Datei-Item in `.bergwork/vorschlaege/` */
  itemId: string;
  by: { id?: string; email?: string; name?: string };
  at: ISO;
  /** Schlüssel wie in domain/setup-join.ts (`setup.<feld>`, `company.<feld>`, `templates.<id>`) → vorgeschlagener Wert */
  values: Record<string, unknown>;
  /** Bezeichnungen für den Hinweis */
  labels: string[];
}

/** Hinweis an die Person: was sich an Konto/Rolle geändert hat (Texte i18n/anmeldung.ts) */
export interface AccountNotice {
  id: string;
  /**
   * `setup`: eigene Änderung an den Firmen-Einstellungen nicht (ganz) gespeichert; `takeover`: jemand hat die Einrichtung
   * übernommen, die man selbst verwaltet hat; `setupGone`: Hauptablage nicht mehr erreichbar (verschoben/gelöscht);
   * `limited`: Microsoft 365 verweigert einzelne Bereiche (403/404, z. B. kein Zugriff aufs Firmenpostfach);
   * `newer`: Datei von einer neueren App-Fassung, hier nur lesbar (domain/doc-format.ts); `localOnly`: Projektänderung
   * nur auf diesem Gerät gespeichert, der Projektordner ist in Microsoft 365 (noch) nicht erreichbar (graph/exec.ts);
   * `companyStorage`: selbst verbundene Unternehmensablage – für alle übernehmen? (domain/ablagen.ts); `consent`: die eine
   * Freigabe ist nur teilweise erteilt (fehlende Rechte in `items`, graph/sync.ts `noticeConsent`); `contact`: eigene Eingabe an
   * einem Kontakt, für die im Konflikt die Outlook-Fassung gilt (`detail`: die Werte, graph/exec.ts `merkeKontaktEingabe`);
   * `event`: Beschreibung einer Online-Besprechung zum Kopieren nach Outlook;
   * `eventHeld`: der ganze Termin blieb liegen;
   * `draft`: Entwurf hier und in Outlook geändert, die eigene Fassung ist ein zweiter Entwurf (graph/exec-entwurf.ts)
   */
  kind: "revoked" | "role" | "team" | "setup" | "takeover" | "setupGone" | "limited" | "newer" | "localOnly" | "companyStorage" | "consent" | "contact" | "event" | "eventHeld" | "draft";
  /** zurückgenommene Berechtigungen bzw. entfallene Rollen bzw. Teamname bzw. nicht gespeicherte Einstellungen */
  items: string[];
  at: ISO;
  /** `setup`: warum nicht gespeichert */
  reason?: "steward" | "takenOver" | "noWrite" | "clash";
  /** wer verwaltet bzw. übernommen hat (Name) */
  by?: string;
  /** „Anzeigen/Kopieren“: die nicht gespeicherten Werte als Text */
  detail?: string;
}

// ---------------------------------------------------------------- Gesamtzustand

export interface State {
  /** 3 = Statusmodell (Grundart + Eigenschaften statt fester Bucketklasse); 2 wird beim Laden migriert */
  version: 3;
  /** Angemeldeter Benutzer */
  me: ID;
  signedIn: boolean;
  company: Company;
  people: Person[];
  projects: Project[];
  buckets: Bucket[];
  tasks: Task[];
  fileRoots: FileRoot[];
  files: FileNode[];
  mailboxes: Mailbox[];
  mailFolders: MailFolder[];
  mails: MailMessage[];
  conversations: ConversationBindings;
  channels: ChatChannel[];
  chat: ChatMessage[];
  events: CalendarEvent[];
  work: WorkInterval[];
  activities: ActivityInterval[];
  timerMemory: TimerMemory | null;
  contacts: Contact[];
  notebooks: Notebook[];
  sections: NoteSection[];
  pages: NotePage[];
  templates: ProjectTemplate[];
  sync: SyncEvent[];
  /** Einrichtung (fehlt in älteren gespeicherten Ständen → Selektoren liefern Standardwerte) */
  setup?: CompanySetup;
  personalSetup?: Record<ID, PersonalSetup>;
  devices?: Device[];
  /** Desktop, nur dieses Gerät: Einträge lokaler Ablagen, die auf der Platte fehlen, mit ihrer ID (platform/localfs `mergeScan`) */
  filesMissing?: MissingFile[];
  /** Ordner in der Projektablage ohne Projekt */
  folderCandidates?: FolderCandidate[];
  /** Hinweis „Projekt gelöscht von …“ ausgeblendet (`<Projekt-ID>@<Zeitpunkt>`, domain/project-delete.ts); nur Gerät */
  deletionsSeen?: string[];
  /** Gruppen der Projektleiste: Ordner zwischen Hauptablage und Projektordnern (aus der echten Struktur gelesen) */
  projectGroups?: ProjectGroup[];
  /** Microsoft-365-Anbindung (fehlt im Demo-Modus) */
  graph?: GraphSyncInfo;
  /** Hinweise aus dem Zeitkalender-Abgleich (neueste zuletzt) */
  timeNotices?: TimeNotice[];
  /** Beispielmandant, aus dem die generierten Demo-Inhalte stammen (`src/demo/`); fehlt = Standard */
  demoFlavor?: DemoFlavor;
  /** Sprache, in der die Beispieldaten erzeugt wurden (generierte Vorschauen passen dazu); fehlt = Deutsch */
  demoLang?: "de" | "en";
  /** Läufe der Automationen auf diesem Gerät (neueste zuerst, höchstens 200) */
  automationRuns?: AutomationRun[];
  /** Auf diesem Gerät angehalten nach bleibendem Fehler, bis sich die Automation ändert (domain/automations.ts) */
  automationHalts?: Record<ID, AutomationHalt>;
  /** Nachhol-Cursor „Mail eingegangen“ je Automation und Postfach (domain/automation-backlog.ts) */
  automationCursors?: Record<string, MailCursor>;
  /** Noch auszuführende Ereignisse aus eigenen Änderungen (übersteht Absturz/Neustart) */
  automationQueue?: QueuedEvent[];
  /**
   * Dieser Stand ist älter als der zuletzt gespeicherte (Sicherung wiederhergestellt, Rückfall nach beschädigter Datei,
   * platform/persist.ts): seit wann er gilt (#402). Was Automationen vorher schon hinausgeschickt haben, weiß er nicht
   */
  wiederhergestellt?: ISO;
  /** Schlüssel erledigter Ereignisse (gegen Doppelte, die letzten 5 000) */
  automationDone?: string[];
  /**
   * Läufe für ein Ereignis, die begonnen, aber noch nicht als erledigt gespeichert sind (Lauf-ID vor dem Start sofort
   * gespeichert): bleibt nach einem Absturz stehen, der Neustart wiederholt den Lauf prüfend oder fragt nach
   * (features/automations/engine.ts `runDurable`)
   */
  automationInflight?: Record<string, InflightRun>;
  /**
   * Bis wann Projekte/Aufgaben anderer auf Ereignisse geprüft sind, je Automation (nur auf Geräten der freigebenden
   * Person, features/automations/engine.ts `scanShared`)
   */
  automationScan?: Record<ID, ISO>;
  /** Hintergrundbetrieb auf diesem Gerät (docs/AUTOMATIONEN.md §1e); `false` = von der Person ausgeschaltet, fehlt = an */
  automationBackground?: { keep?: boolean; autostart?: boolean };
  /** Terminzuordnungen je Projekt aus `.bergwork/termine.json` (domain/event-links.ts), zuletzt gelesener Stand */
  eventLinks?: Record<ID, EventLinkCache>;
  /**
   * Mail-Zuordnungen je Projekt aus `.bergwork/mails.json` (domain/mail-links.ts), Schlüssel = Message-ID; gleiche
   * Bauart und Regeln wie `eventLinks`
   */
  mailLinks?: Record<ID, EventLinkCache>;
  /** Konversation → Projekt, das zuletzt aus den Projektdaten übernommen wurde ("" = gelöst); schreibt nichts zurück */
  mailLinkApplied?: Record<ID, ID | "">;
  /**
   * Stundendateien je Projekt (`.bergwork/zeiten/<Entra-ID>.json`, graph/hours-share.ts): Graph-ID der Datei → Person
   * (Entra-ID) und zuletzt gelesener bzw. geschriebener ETag (spart Inhaltsabrufe)
   */
  projectHours?: Record<ID, Record<string, { aad: string; etag: string }>>;
  /**
   * „Benachrichtigen“ (#174, domain/notices.ts): eigene an Kollegen (ohne `file`) und an mich (`file` = Graph-ID der
   * Datei `.bergwork/hinweise/<Entra-ID des Absenders>.json` im Projektordner, graph/notice-share.ts)
   */
  notices?: Notice[];
  /** Hinweis-Dateien je Projekt: Graph-ID der Datei → Absender (Entra-ID), ETag, Ordner (spart Inhaltsabrufe; Puls) */
  noticeFiles?: Record<ID, Record<string, { aad: string; etag: string; dir?: string }>>;
}

/** Eine Benachrichtigung „schau dir das an“ von Person zu Person, immer an einem Objekt eines Projekts */
export interface Notice {
  /** zufällig, auf allen Geräten gleich (steht so in der Datei) */
  id: ID;
  from: ID;
  to: ID;
  projectId: ID;
  /** Art des Objekts (domain/object-link.ts `LinkKind`) */
  kind: "task" | "mail" | "event" | "file" | "note" | "chat" | "contact";
  /** lokale ID des Objekts – nur beim Absender (Verweis wird beim Schreiben gebildet) */
  item?: ID;
  /** Verweis mit Kennungen, die auf jedem Gerät gelten (domain/object-link.ts); beim Absender erst nach dem Schreiben */
  link?: Record<string, string>;
  /** Titel des Objekts beim Benachrichtigen (Anzeige, auch wenn es inzwischen gelöscht ist) */
  title: string;
  at: ISO;
  /** an mich: Datei, aus der sie stammt */
  file?: string;
}

/** Eine Zuordnung in `.bergwork/termine.json`, Schlüssel = `CalendarEvent.linkKey` */
export interface EventLinkEntry {
  /** wer zugeordnet bzw. gelöst hat */
  by: ID;
  byName?: string;
  at: ISO;
  /** gelöst (bleibt stehen, damit alte Markierungen in Outlook-Kopien die Zuordnung nicht zurückholen) */
  removed?: true;
  /** Mails: wer diese Nachricht zuerst zugeordnet hat (bleibt über Lösen und neu Zuordnen; legt die Anhänge ab) */
  firstBy?: ID;
  /**
   * Mails (ab 0.1.65): ausdrücklich in der App zugeordnet, und zwar das eigene persönliche Exemplar – bleibt auch bei
   * „nur für mich“-Sperre eines anderen ein Anspruch für persönliche Exemplare (domain/link-claim.ts isClaim, FUND 95)
   */
  personal?: true;
  /** Kalender, aus dem zugeordnet wurde; Titel/Zeit für Mitglieder ohne eigene Kopie (fehlen bei privaten Terminen) */
  owner?: ID;
  /** aus der Kopie des Organisators (bzw. eigener Termin ohne Teilnehmer) */
  organizer?: true;
  title?: string;
  start?: ISO;
  end?: ISO;
  allDay?: true;
  recurrence?: Recurrence;
}

export interface EventLinkCache {
  /** ETag und Item der Datei (fehlt: es gibt sie noch nicht) */
  etag?: string;
  itemId?: string;
  entries: Record<string, EventLinkEntry>;
  /** Stand gesichert gelesen (Datei gelesen oder sicher nicht vorhanden) – erst dann wird Fehlendes nachgetragen */
  known?: boolean;
  /** Datei verschwunden, obwohl es Zuordnungen gab (z. B. `.bergwork` gelöscht): aus dem bekannten Stand wiederherstellen */
  lost?: boolean;
  /**
   * `lastModifiedDateTime` (Server) der Fassung, deren Inhalt hier steht – nur gesetzt, wenn ein Abruf sie wirklich
   * gelesen bzw. per gleichem ETag bestätigt hat; ein gescheitertes Lesen reicht den alten Wert weiter (FUND 109)
   */
  readModified?: ISO;
  /**
   * Nur mails.json, ab 0.1.65: „nur für mich“ bei Firmenpostfach-Unterhaltungen (Schlüssel = Message-ID, `by` = wer es
   * gewählt hat). Eigener Bereich neben `mails`: 0.1.64 liest ihn nicht als Zuordnung und behält ihn beim Schreiben.
   * Ein gesperrter Schlüssel ist für kein Gerät eine Zuordnung, und niemand teilt ihn (FUND 91/92).
   */
  private?: Record<string, { by: ID; at: ISO; origin?: ID; originModified?: ISO }>;
  /**
   * Nur mails.json, ab 0.1.67 (#295): zurückgenommene Sperren (`by` = wer sie gewählt hatte; `origin` bei einer
   * verfallenen Kopie). Andere Geräte verwerfen ihre bekannte Sperre damit sofort, nicht erst nach `JUST_WRITTEN_MS`.
   */
  unlocked?: Record<string, { by: ID; at: ISO; origin?: ID }>;
}

/** Beispielmandanten: Standard (ohne `?seed=`), Werbeagentur (`?seed=agentur`), allgemeines Büro (`?seed=allgemein`) */
export type DemoFlavor = "standard" | "agentur" | "allgemein";

/** Zweiter Planner-Plan eines Projekts (`state.graph.duplicatePlans`) */
export interface DuplicatePlan {
  id: string;
  title: string;
  etag?: string;
  /** Buckets dieses Plans (Status wird über den Namen auf die Buckets des Projekts abgebildet) */
  buckets: { id: string; name: string }[];
  /** Aufgaben darin beim letzten Abgleich */
  tasks: number;
  /** Zusammenführen bestätigt: Aufgaben wandern in den Plan aus projekt.json, danach wird dieser Plan gelöscht */
  merging?: boolean;
}
