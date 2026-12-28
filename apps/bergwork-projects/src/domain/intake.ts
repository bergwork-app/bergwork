// Eingang (Kern-Paket A, Rückmeldung 12.11.: beim eigenen Namen nur offene Punkte zählen, die keine Aufgabe sind: erst
// Mails einsortieren, bis dort keine Zahl mehr steht). Grundprinzip: jede
// Sache wird genau einmal gezählt, dort wo der nächste Schritt passiert – links das Unsortierte, rechts/unten die
// Projekte mit ihrer Arbeit.
//
// - Zahl am eigenen Namen: eigene, keinem Projekt zugeordnete und nicht abgehakte Mails + Dateien in eigenen Ordnern
//   „Einzusortieren“ + offene Downloads (domain/downloads.ts, Rückmeldung 21.11.).
//   Bisheriges Verhalten (Summe aller eigenen offenen Sachen) als Opt-in der Person (`PersonalSetup.areaCount`).
// - Zahl am Unternehmen: unsortierte Mails im Firmenpostfach (wenn sichtbar) + Dateien in Ordnern der
//   Unternehmensablage „Einzusortieren“ (z. B. Scan-Eingang).
// Keine Zeiten, Termine, Chats oder Absender (bewusst, Entscheidung 12.11.).

import type { FileNode, FileRoot, ID, MailMessage, State } from "./types";
import { mailIndex, memoOn } from "./indexes";
import { hasRight } from "./onboarding";
import { rawItems } from "./draft";
import { visibleCompanyMailbox } from "./mailbox-access";
import { digestKey, fromDigest } from "./digest";
import { openMailItems } from "./selectors";
import { companyInboxAddress, toCompanyAddress } from "./company-inbox";
import { openDownloadsCount } from "./downloads";
import { ensurePersonalSetup } from "./personal-setup";

/** Zahl am eigenen Namen: Eingang (Standard) oder alles Offene */
export const areaCountMode = (s: State, userId: ID = s.me): "intake" | "all" => s.personalSetup?.[userId]?.areaCount ?? "intake";

const memoRoot = new WeakMap<object, unknown>();
// je Schlüsselfolge ein eigener Speicher (memoOn verschachtelt je Teil; verschiedene Längen dürfen sich nicht treffen)
const memoNodes = new WeakMap<object, unknown>();
const memoFiles = new WeakMap<object, unknown>();

/**
 * Offene unsortierte Konversationen eines Postfachs: im Posteingang, keinem (vorhandenen) Projekt zugeordnet und nicht
 * abgehakt (Ziel 0: zuordnen, abhaken, archivieren oder löschen). Abgehakt = jede eingegangene Nachricht der
 * Konversation im Posteingang ist erledigt (Outlook-Kennzeichnung „Erledigt“, bleibt so über den Abgleich).
 * Rückmeldung 20.11.: eine abgehakte Mail ändert die Zahl der offenen im eigenen Postfach nicht – bis dahin zählte hier jede unsortierte Konversation, auch abgehakte.
 */
export function unsortedMailCount(s: State, mailboxId: ID): number {
  // Start: Mails noch nicht geparst – gespeicherter Auszug (domain/digest.ts)
  const early = fromDigest<number>(s, digestKey.unsorted(mailboxId));
  if (early !== undefined) return early;
  return unsortedMailItems(s, mailboxId).size;
}

/** Offene unsortierte Mail-Punkte eines Postfachs (Quelle von `unsortedMailCount`, Karte an der Zahl #275) */
export function unsortedMailItems(s: State, mailboxId: ID): Map<string, MailMessage[]> {
  const make = () => {
    const folder = `${mailboxId}:inbox`;
    const ix = mailIndex(s);
    const list = ix ? (ix.byFolder.get(folder) ?? []) : rawItems(s.mails).filter((m) => m.folderId === folder);
    const projects = new Set(rawItems(s.projects).map((p) => p.id));
    const unsorted = list.filter((m) => {
      if (m.mailboxId !== mailboxId || m.isDraft) return false;
      const p = s.conversations[m.conversationId];
      return !(p && projects.has(p));
    });
    // dieselbe Zählung wie überall (domain/selectors.ts openMailItems): abgehakte und eigene Absender nie offen,
    // Konversation = ein Punkt, Weiterleitung mit neuem Auftrag = eigener Punkt
    return openMailItems(s, unsorted);
  };
  return memoOn(memoRoot, [s.mails, s.conversations, s.projects, s.people, s.mailboxes, s.setup, s.personalSetup], `mail|${mailboxId}`, make) ?? make();
}

// ---------------------------------------------------------------- Ordner „Einzusortieren“
//
// Verweis über den Pfad relativ zur Ablage (Wahrheitsquellen-Plan Schritt 3, Karte #21): `path:company:/Scan-Eingang`,
// `path:personal:/…`, Downloads/Desktop … über ihre Vorlage (`path:downloads:/…`). Bis 0.1.20 stand hier die ID des
// Datei-Knotens – am Desktop erzeugt jedes Gerät sie selbst, also zählte ein markierter Ordner nur auf dem Gerät, das ihn
// markiert hatte. Gespeichert im selben Schlüssel `intakeFolders` (Liste von Zeichenketten: 0.1.19/0.1.20 überlesen
// `path:`-Einträge still und schreiben sie unverändert zurück). Alte IDs gelten weiter, solange sie hier einen Ordner
// treffen; `migrateIntakeRefs` schreibt sie auf dem Gerät, das sie auflöst, in Pfade um.
// Gezählt wird am Desktop über den Datei-Index (platform/intake-index.ts), damit ein nie geöffneter Ordner zählt; ohne
// Index (Web, Handy) aus dem Zustand.

const PATH_REF = /^path:([a-z]+):\/(.*)$/;
const COMPANY_ROOT_ID = "root:company";
/** Vorlagen unter „Meine Dateien“, die jedes Gerät gleich kennt (eigene Ordner und Laufwerke sind Gerätesache) */
const PRESETS = new Set(["downloads", "desktop", "documents", "pictures"]);

const segments = (rel: string) => rel.split(/[\\/]/).filter(Boolean);
const sameName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;

/** Ablage zu einem Verweis-Bereich (`company`, `personal`, Vorlage) */
function scopeRoot(s: State, scope: string, userId: ID = s.me): FileRoot | undefined {
  if (scope === "company") return s.fileRoots.find((r) => r.id === COMPANY_ROOT_ID) ?? s.fileRoots.find((r) => r.kind === "company");
  if (scope === "personal") return s.fileRoots.find((r) => r.id === `root:personal:${userId}`) ?? s.fileRoots.find((r) => r.kind === "personal" && r.ownerId === userId && !r.extra && !r.drive);
  return PRESETS.has(scope) ? s.fileRoots.find((r) => r.extra?.preset === scope && r.ownerId === userId) : undefined;
}

/** Bereich einer Ablage für den Verweis; null = nur über die Knoten-ID (eigener Ordner, Laufwerk) */
function rootScope(s: State, root: FileRoot): string | null {
  if (root.kind === "company") return "company";
  if (root.kind !== "personal" || root.ownerId !== s.me || root.drive) return null;
  if (!root.extra) return "personal";
  return PRESETS.has(root.extra.preset) ? root.extra.preset : null;
}

/** Pfad eines Knotens relativ zu seiner Ablage („/“-getrennt) */
function relOfNode(s: State, node: FileNode): string {
  const files = rawItems(s.files);
  const names = [node.name];
  for (let p = node.parentId, guard = 0; p && guard < 64; guard += 1) {
    const parent = files.find((f) => f.id === p);
    if (!parent) break;
    names.unshift(parent.name);
    p = parent.parentId;
  }
  return names.join("/");
}

/** Ebene eines Ordners: eigene Ablage (persönlich) oder gemeinsame (Unternehmen); Projektordner sind schon sortiert */
export function intakeLevel(s: State, folder: Pick<FileNode, "rootId">): "personal" | "company" | null {
  const root = s.fileRoots.find((r) => r.id === folder.rootId);
  if (!root) return null;
  if (root.kind === "personal") return root.ownerId === s.me ? "personal" : null;
  return root.kind === "company" ? "company" : null;
}

/**
 * Darf diesen Ordner als „Einzusortieren“ markieren: eigene Ordner immer, Firmenordner wer Vorlagen ändern darf
 * (Rückmeldung 21.11.2026) – das landet in einrichtung.json.
 */
export function canMarkIntake(s: State, folder: Pick<FileNode, "rootId">): boolean {
  const level = intakeLevel(s, folder);
  return level === "personal" || (level === "company" && hasRight(s, "editTemplates"));
}

/** Verweis für einen Ordner: `path:<Bereich>:/<Pfad>`; null, wenn die Ablage keinen geräteunabhängigen Bereich hat */
export function intakeRef(s: State, folder: FileNode): string | null {
  const root = s.fileRoots.find((r) => r.id === folder.rootId);
  const scope = root && rootScope(s, root);
  return scope ? `path:${scope}:/${relOfNode(s, folder)}` : null;
}

/** Ziel eines Eintrags auf diesem Gerät: Ablage, Pfad darin und – falls im Zustand – der Ordner-Knoten */
export interface IntakeTarget {
  rootId: ID;
  rel: string;
  folderId?: ID;
}

/** Eintrag auflösen (Pfad-Verweis oder alte Knoten-ID); null = trifft hier keinen Ordner */
export function resolveIntake(s: State, entry: string): IntakeTarget | null {
  const m = PATH_REF.exec(entry);
  const files = rawItems(s.files);
  if (!m) {
    const node = files.find((f) => f.id === entry && f.kind === "folder" && !f.trashedAt);
    return node ? { rootId: node.rootId, rel: relOfNode(s, node), folderId: node.id } : null;
  }
  const root = scopeRoot(s, m[1]!);
  const parts = segments(m[2]!);
  if (!root || !parts.length) return null;
  let parent: ID | null = null;
  for (const part of parts) {
    const next: FileNode | undefined = files.find((f) => f.rootId === root.id && f.parentId === parent && f.kind === "folder" && !f.trashedAt && sameName(f.name, part));
    if (!next) return { rootId: root.id, rel: parts.join("/") };
    parent = next.id;
  }
  return { rootId: root.id, rel: parts.join("/"), ...(parent ? { folderId: parent } : {}) };
}

/** Einträge einer Ebene, wie gespeichert (Pfad-Verweise und alte Knoten-IDs) */
export function intakeFolderIds(s: State, level: "personal" | "company", userId: ID = s.me): string[] {
  return (level === "personal" ? s.personalSetup?.[userId]?.intakeFolders : s.setup?.intakeFolders) ?? [];
}

/** Ordner-Knoten, die hier als „Einzusortieren“ gelten (für Kennzeichen im Dateibaum) */
function intakeNodeSet(s: State): Set<ID> {
  const make = () => {
    const out = new Set<ID>();
    for (const e of [...intakeFolderIds(s, "personal"), ...intakeFolderIds(s, "company")]) {
      const t = resolveIntake(s, e);
      if (t?.folderId) out.add(t.folderId);
    }
    return out;
  };
  return memoOn(memoNodes, [s.files, s.fileRoots, s.setup, s.personalSetup], "nodes", make) ?? make();
}

export function isIntakeFolder(s: State, folderId: ID): boolean {
  if (!intakeFolderIds(s, "personal").length && !intakeFolderIds(s, "company").length) return false;
  return intakeNodeSet(s).has(folderId);
}

/** Ordner als „Einzusortieren“ markieren (Rechtsklick in Dateien); Ebene aus der Ablage des Ordners */
export function setIntakeFolder(s: State, folderId: ID, on: boolean) {
  const folder = rawItems(s.files).find((f) => f.id === folderId && f.kind === "folder");
  const level = folder && intakeLevel(s, folder);
  if (!folder || !level) return;
  const ref = intakeRef(s, folder) ?? folderId;
  // derselbe Ordner unter anderer Schreibweise (alte ID, Pfad mit anderer Groß-/Kleinschreibung) fällt mit weg
  const list = intakeFolderIds(s, level).filter((x) => x !== folderId && x !== ref && resolveIntake(s, x)?.folderId !== folderId);
  if (on) list.push(ref);
  if (level === "company") {
    if (!s.setup || !hasRight(s, "editTemplates")) return;
    if (list.length) s.setup.intakeFolders = list;
    else delete s.setup.intakeFolders;
    return;
  }
  const own = s.personalSetup?.[s.me];
  if (!own) {
    if (!on) return;
    ensurePersonalSetup(s).intakeFolders = list;
    return;
  }
  if (list.length) own.intakeFolders = list;
  else delete own.intakeFolders;
}

/**
 * Alte Knoten-IDs einer Ebene in Pfad-Verweise umschreiben, soweit dieses Gerät sie auflöst; unauflösbare bleiben
 * stehen (ein anderes Gerät kann sie noch umschreiben). Liefert die neue Liste bzw. null ohne Änderung. Nur ergänzen und
 * umschreiben, nie einen Eintrag ohne Ersatz entfernen.
 */
export function migratedIntakeRefs(s: State, level: "personal" | "company"): string[] | null {
  const list = intakeFolderIds(s, level);
  let changed = false;
  const out: string[] = [];
  for (const e of list) {
    let next = e;
    if (!PATH_REF.test(e)) {
      const node = rawItems(s.files).find((f) => f.id === e && f.kind === "folder" && !f.trashedAt);
      const ref = node && intakeLevel(s, node) === level ? intakeRef(s, node) : null;
      if (ref) next = ref;
    }
    if (next !== e) changed = true;
    if (out.includes(next)) {
      changed = true;
      continue;
    }
    out.push(next);
  }
  return changed ? out : null;
}

/** Zählquelle am Desktop: Dateien direkt in einem Ordner laut Index (undefined = Index kennt ihn nicht) */
export interface IntakeIndexSource {
  count(rootId: ID, rel: string): number | undefined;
  /** steigt bei jeder neuen Zahl (Teil des Merk-Schlüssels) */
  version(): number;
}

let indexSource: IntakeIndexSource | null = null;

/** Desktop: Zählung über den Datei-Index einhängen (platform/intake-index.ts); null = wieder aus dem Zustand */
export function setIntakeIndexSource(source: IntakeIndexSource | null) {
  indexSource = source;
}

/** Ziele aller Einträge (doppelte zusammengefasst) */
export function intakeTargets(s: State, entries: string[]): IntakeTarget[] {
  const seen = new Set<string>();
  const out: IntakeTarget[] = [];
  for (const e of entries) {
    const t = resolveIntake(s, e);
    if (!t) continue;
    const key = `${t.rootId}|${t.rel.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

/** Dateien direkt in den Ordnern „Einzusortieren“ (ohne Papierkorb, versteckte und Unterordner) */
export function intakeFileCount(s: State, entries: string[]): number {
  if (!entries.length) return 0;
  const make = () => {
    let n = 0;
    const files = rawItems(s.files);
    for (const t of intakeTargets(s, entries)) {
      const fromIndex = indexSource?.count(t.rootId, t.rel);
      if (fromIndex !== undefined) {
        n += fromIndex;
        continue;
      }
      if (!t.folderId) continue;
      for (const f of files) if (f.kind === "file" && !f.trashedAt && !f.hidden && f.parentId === t.folderId) n += 1;
    }
    return n;
  };
  return memoOn(memoFiles, [s.files, s.fileRoots], `files|${indexSource?.version() ?? 0}|${entries.join(",")}`, make) ?? make();
}

/** Zahl am Unternehmens-Eintrag */
export function companyIntakeCount(s: State): number {
  const box = visibleCompanyMailbox(s);
  return (box ? unsortedMailCount(s, box) : companyInboxCount(s)) + intakeFileCount(s, intakeFolderIds(s, "company"));
}

/**
 * Firmen-Eingang (Variante Weiterleitung/Verteiler, domain/company-inbox.ts): offene, keinem Projekt zugeordnete
 * Konversationen an die Firmenadresse im eigenen Posteingang – dieselbe Zählung wie überall (`openMailCount`).
 */
export function companyInboxCount(s: State): number {
  return companyInboxItems(s).size;
}

/** Offene Mail-Punkte des Firmen-Eingangs (Quelle von `companyInboxCount`) */
export function companyInboxItems(s: State): Map<string, MailMessage[]> {
  const address = companyInboxAddress(s);
  const box = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)?.id;
  if (!address || !box) return new Map();
  const make = () => {
    const folder = `${box}:inbox`;
    const ix = mailIndex(s);
    const list = ix ? (ix.byFolder.get(folder) ?? []) : rawItems(s.mails).filter((m) => m.folderId === folder);
    const projects = new Set(rawItems(s.projects).map((p) => p.id));
    return openMailItems(s, list.filter((m) => m.mailboxId === box && toCompanyAddress(m, address) && !(s.conversations[m.conversationId] && projects.has(s.conversations[m.conversationId]!))));
  };
  return memoOn(memoRoot, [s.mails, s.conversations, s.projects, s.people, s.mailboxes, s.setup, s.personalSetup], `company-inbox|${box}`, make) ?? make();
}

/**
 * Zahl am eigenen Namen im Standard „Eingang“. Variante Weiterleitung/Verteiler: Mails an info@ zählen nur EINMAL – im
 * Firmen-Eingang beim Unternehmen, nicht zusätzlich am eigenen Namen (Rückmeldung 20.11., Florian mag keine
 * Doppelzählung). Bei „gemeinsames Postfach“ liegen sie ohnehin nicht im eigenen Postfach.
 */
export function personalIntakeCount(s: State): number {
  const box = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)?.id;
  const mails = box ? Math.max(0, unsortedMailCount(s, box) - companyInboxCount(s)) : 0;
  return mails + intakeFileCount(s, intakeFolderIds(s, "personal")) + openDownloadsCount(s);
}
