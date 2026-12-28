// Sync-Einträge des OneDrive-Clients auf diesem Gerät zuordnen (domain/sync-scope.ts): welcher Ordner der Bibliothek liegt
// in welchem lokalen Ordner. Jedes Gerät löst selbst auf – aus der Registry, den Ordnern auf der Platte und den Orten,
// die es in Microsoft 365 sicher gibt (Hauptablage, Unternehmensablage, gelesene Projektordner). Geteilte Dateien
// (`.bergwork/*.json`) tragen nie lokale Pfade; die Zuordnung steht im Gerät (`Device.syncs`, persönlich, je Gerät).
//
// Findet das Gerät die Hauptablage lokal nicht, zeigt der Dateien-Reiter sie direkt aus Microsoft 365 (wie ohne Sync,
// graph/boot.ts `onlineRoots`), und ein Hinweis bietet „Synchronisieren“ (OneDrive-Client) und „Ordner selbst wählen“
// (je Gerät gemerkt, `manual`). Nachgeladen vom Dateiabgleich, nicht im Startpfad.

import type { Device, State, StorageLocation } from "../domain/types";
import type { DiskOp, ScanEntry, SyncRoot } from "./types";
import { describeScopes, misplacedCandidates, normScopeUrl, probesKey, resolveScopes, type Misplaced, type ScopeProbe } from "../domain/sync-scope";
import { COMPANY_ROOT } from "../domain/files";
import { oneDriveSyncUrl } from "../domain/workspace";
import { storageLocalPath } from "./localfs";
import { appLog } from "./applog";
import { behoben, melde } from "./hinweise";
import { t } from "../i18n";
import "../i18n/hinweise";

/** Höchstens so viele Projektordner als Belege (je Beleg wenige Plattenabfragen) */
const MAX_PROJECT_PROBES = 60;

const usable = (st: StorageLocation | undefined): st is StorageLocation => !!st && st.kind !== "network" && !!st.url;

/** Orte, die es in Microsoft 365 sicher gibt: Hauptablage (fest gewählt), Unternehmensablage, gelesene Projektordner */
export function probesOf(s: State): ScopeProbe[] {
  const out: ScopeProbe[] = [];
  const add = (st: StorageLocation | undefined) => usable(st) && out.push({ url: st.url, path: st.path, library: st.library });
  const main = s.setup?.projectsStorage;
  // nie die geratene Standard-Bibliothek: nur eine bestätigte Hauptablage (Item-ID) bzw. eine abgeschlossene Einrichtung
  if (main && (main.itemId || s.setup?.completedAt)) add(main);
  const company = s.fileRoots.find((r) => r.id === COMPANY_ROOT);
  if (company?.graph) add(company.storage);
  const archived = new Set(s.projects.filter((p) => p.archived).map((p) => p.id));
  const projects = s.fileRoots.filter((r) => r.kind === "project" && r.graph && usable(r.storage)).sort((a, b) => Number(archived.has(a.projectId ?? "")) - Number(archived.has(b.projectId ?? "")));
  for (const r of projects.slice(0, MAX_PROJECT_PROBES)) add(r.storage);
  return out;
}

let cache: { key: string; roots: SyncRoot[] } | null = null;
/** zuletzt protokollierte Zuordnung (gleiche Zeile nicht bei jedem erneuten Prüfen) */
let zuletztGemeldet = "";

/** Für Tests */
export function resetScopeCache() {
  cache = null;
  zuletztGemeldet = "";
  reported = null;
}

/**
 * Sync-Einträge mit ihrem Ordner in der Bibliothek (`scope`). `dirStates`: Plattenabfrage (Rust
 * `files_sync_dir_states`); ohne sie (ältere Hülle) entscheidet nur der Ordnername.
 */
export async function scopeRoots(raw: SyncRoot[], s: State, dirStates?: (paths: string[]) => Promise<number[]>): Promise<SyncRoot[]> {
  const probes = probesOf(s);
  const key = `${JSON.stringify(raw)}\n${probesKey(probes)}`;
  if (cache?.key === key) return cache.roots;
  const entries = raw.map((r) => ({ url: r.url, path: r.path }));
  const scopes = await resolveScopes(entries, probes, dirStates ?? (async (paths) => paths.map(() => 0)));
  const roots = raw.map((r, i) => (scopes[i] === undefined ? r : { ...r, scope: scopes[i] }));
  // i18n-ignore (Protokoll, ohne Pfade und Namen)
  const zeile = `Zuordnung je Gerät: ${describeScopes(scopes.filter((_, i) => !!raw[i]!.url))}, ${probes.length} Belege`;
  if (zeile !== zuletztGemeldet) appLog("info", "ablage", zeile);
  zuletztGemeldet = zeile;
  // nicht zu belegen (neu eingehängt, OneDrive füllt den Ordner erst, #355): nicht merken – das nächste Lesen prüft die
  // Platte erneut. Bis dahin blieb der Eintrag bis zum Neustart ungenutzt.
  cache = scopes.some((x, i) => x === null && !!raw[i]!.url) ? null : { key, roots };
  return roots;
}

/** Dieses Gerät im Zustand */
const deviceOf = (s: State, deviceId: string): Device | undefined => s.devices?.find((d) => d.id === deviceId);

/**
 * Lage der Hauptablage auf diesem Gerät, wenn sie hier keinen lokalen Ordner hat (#368): `nichtSync` = OneDrive führt
 * ihre Bibliothek hier nicht (nie bzw. nicht mehr synchronisiert), `nichtGefunden` = OneDrive führt die Bibliothek, der
 * Ordner der Hauptablage lässt sich aber keinem Eintrag zuordnen (z. B. nur ein anderer Ordner synchronisiert).
 */
export type HauptLage = "nichtSync" | "nichtGefunden";

export function mainFolderLage(s: State, deviceId: string): HauptLage | null {
  const main = s.setup?.projectsStorage;
  const device = deviceOf(s, deviceId);
  const chosen = !!(main && (main.itemId || s.setup?.completedAt));
  if (!chosen || !usable(main) || !device || storageLocalPath(main, device)) return null;
  const url = normScopeUrl(main.url);
  const listed = device.syncs.some((x) => {
    if (x.manual || !x.url) return false;
    const u = normScopeUrl(x.url);
    return u === url || u.startsWith(`${url}/`) || url.startsWith(`${u}/`);
  });
  return listed ? "nichtGefunden" : "nichtSync";
}

/**
 * Hinweis „Hauptablage auf diesem PC nicht synchronisiert“ bzw. „… nicht gefunden“ melden oder zurücknehmen. Eine
 * Ursache, ein Hinweis (#368): die Voraussetzung `selfNotSynced` (domain/voraussetzungen.ts) meldet dieselbe Lage nicht
 * noch einmal. Schlüssel `ablage:lokal`, Lage = Ort der Hauptablage + `HauptLage`; ausgeblendet bleibt er aus, bis sich
 * die Lage ändert. Auswege: „Synchronisieren“ (öffnet den OneDrive-Client mit der Hauptablage) und „Ordner selbst
 * wählen“ (`choose`, je Gerät gemerkt); vorn steht, was in dieser Lage hilft.
 */
let reported: string | null = null;

export function reportMainFolder(s: State, deviceId: string, ways: { open: (url: string) => unknown; choose: () => unknown }): boolean {
  const main = s.setup?.projectsStorage;
  const art = mainFolderLage(s, deviceId);
  if (!art || !usable(main)) {
    if (reported) behoben("ablage:lokal");
    reported = null;
    return false;
  }
  // gleiche Lage schon gemeldet: nicht bei jeder Neuzuordnung wieder (zählt sonst hoch und füllt das Protokoll)
  const lage = `${normScopeUrl(main.url)}|${main.path}|${art}`;
  if (reported === lage) return true;
  reported = lage;
  const sync = { label: t("hw.mainLocal.sync"), run: () => ways.open(oneDriveSyncUrl(main)) };
  const choose = { label: t("hw.mainLocal.choose"), run: ways.choose };
  melde({
    key: "ablage:lokal",
    lage,
    bereich: "dateien",
    // i18n-ignore (Schwere, kein Text)
    schwere: "warnung",
    was: t(art === "nichtSync" ? "hw.mainLocal.notSynced" : "hw.mainLocal.missing"),
    warum: t("hw.mainLocal.why"),
    wer: "du",
    aktionen: [
      ...(art === "nichtSync" ? [sync, choose] : [choose, sync]),
      // Ansicht „Ablagen“ auf der Hauptablage (#335)
      { id: "ablagen", arg: "main" },
    ],
  });
  return true;
}

/** Titel des Ordner-Dialogs zu „Ordner selbst wählen“ */
export const chooseTitle = () => t("hw.mainLocal.choose");

/**
 * „Ordner selbst wählen“: der gewählte lokale Ordner ist auf diesem Gerät die Hauptablage (Eintrag `manual` mit dem Ort
 * der Hauptablage; bleibt beim Neu-Erkennen). `path` null = eigene Wahl zurücknehmen.
 */
export function chooseMainFolder(s: State, deviceId: string, path: string | null): boolean {
  const main = s.setup?.projectsStorage;
  const device = deviceOf(s, deviceId);
  if (!usable(main) || !device) return false;
  const scope = main.path.split("/").filter(Boolean).join("/");
  const before = JSON.stringify(device.syncs);
  device.syncs = device.syncs.filter((x) => !(x.manual && x.url === main.url && (x.scope ?? "") === scope));
  if (path?.trim()) device.syncs.push({ url: main.url, localPath: path.trim(), ...(scope ? { scope } : {}), manual: true });
  return JSON.stringify(device.syncs) !== before;
}

/**
 * Projektordner, die 0.1.20/0.1.21 an der falschen Stelle anlegten (domain/sync-scope.ts `misplacedCandidates`), und in
 * denen etwas liegt: als Hinweis mit Herkunft anbieten – „Im Explorer zeigen“ und „Verschieben“. Nie still verschieben,
 * nie löschen; der leere falsche Ordner bleibt stehen.
 */
export async function findMisplaced(roots: SyncRoot[], s: State, dirStates?: (paths: string[]) => Promise<number[]>): Promise<Misplaced[]> {
  if (!dirStates) return [];
  const candidates = misplacedCandidates(roots.map((r) => ({ url: r.url, path: r.path, scope: r.scope })), probesOf(s));
  if (!candidates.length) return [];
  const states = await dirStates(candidates.map((c) => c.wrong)).catch(() => candidates.map(() => 0));
  return candidates.filter((_, i) => states[i] === 2);
}

let reportedMisplaced = "";

export function reportMisplaced(list: Misplaced[], ways: { reveal: (path: string) => unknown; move: (list: Misplaced[]) => unknown }) {
  const key = list.map((m) => m.wrong).sort().join("\n");
  if (!list.length) {
    if (reportedMisplaced) behoben("ablage:falsch");
    reportedMisplaced = "";
    return;
  }
  if (key === reportedMisplaced) return;
  reportedMisplaced = key;
  // i18n-ignore (Protokoll, ohne Pfade)
  appLog("warn", "ablage", `${list.length} Projektordner an falscher Stelle (bis 0.1.21 angelegt), angeboten`);
  melde({
    key: "ablage:falsch",
    bereich: "dateien",
    // i18n-ignore (Schwere, kein Text)
    schwere: "warnung",
    was: t("hw.misplaced.found", { count: list.length }),
    warum: t("hw.misplaced.why", { path: list[0]!.wrong }),
    wer: "du",
    aktionen: [
      { label: t("hw.misplaced.show"), run: () => ways.reveal(list[0]!.wrong) },
      { label: t("hw.misplaced.move"), run: () => ways.move(list) },
    ],
  });
}

const slash = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");

/**
 * Was „Verschieben“ tut: jeder Eintrag direkt im falschen Ordner wandert in den richtigen; gibt es dort schon einen mit
 * gleichem Namen, bleibt er liegen (nie überschreiben, nichts löschen). `from`/`to`: eingelesene Einträge (relativ zu
 * `base`, eine Ebene), null = nicht lesbar.
 */
export function planMisplacedMoves(list: (Misplaced & { base: string; from: ScanEntry[] | null; to: ScanEntry[] | null })[], sep: string): { ops: DiskOp[]; kept: number } {
  const ops: DiskOp[] = [];
  let kept = 0;
  for (const m of list) {
    if (!m.from) continue;
    const relWrong = slash(m.wrong).slice(slash(m.base).length + 1).toLowerCase();
    const taken = new Set((m.to ?? []).map((e) => slash(e.rel).split("/").pop()!.toLowerCase()));
    for (const e of m.from) {
      const rel = slash(e.rel);
      const name = rel.split("/").pop()!;
      // nur direkte Einträge des falschen Ordners
      if (!name || rel.slice(0, rel.length - name.length - 1).toLowerCase() !== relWrong) continue;
      if (taken.has(name.toLowerCase())) {
        kept += 1;
        continue;
      }
      ops.push({ op: "move", from: [m.wrong.replace(/[\\/]+$/, ""), name].join(sep), to: [m.right.replace(/[\\/]+$/, ""), name].join(sep) });
    }
  }
  return { ops, kept };
}

/** Ergebnis von „Verschieben“ als kurzer Text */
export const movedText = (moved: number, kept: number) => [moved ? t("hw.misplaced.moved", { count: moved }) : "", kept ? t("hw.misplaced.kept", { count: kept }) : ""].filter(Boolean).join(" · ");

// ---------------------------------------------------------------- Sync-Einträge im Takt (#333, Fehlerkatalog #328 Lücke 7)

/** Stand der Sync-Einträge fürs Protokoll: Schlüssel je Eintrag, Kurzbeschreibung ohne Pfade, Adressen und Namen */
export interface SyncEntriesStand {
  keys: string[];
  /** Adresse der Hauptablage wie in `keys` (normalisiert); fehlt = keine */
  mainUrl?: string;
  main: "Sync" | "Verknüpfung" | "nicht eingetragen" | "ohne Hauptablage";
  text: string;
}

const lowerPath = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").normalize("NFC").toLowerCase();
const mailOf = (s: State) => s.people.find((p) => p.id === s.me)?.email?.toLowerCase();
const tenantOf = (url: string) => {
  try {
    return new URL(url).host.split(".")[0]!.replace(/-my$/, "").toLowerCase();
  } catch {
    return "";
  }
};

/**
 * Was der OneDrive-Client gerade führt, verglichen mit dem Konto (Registry `SyncEngines\Providers\OneDrive` und
 * `OneDrive\Accounts`, src-tauri/src/onedrive.rs): Bibliotheken, davon Verknüpfungen in „Eigene Dateien“ (Ordner liegt im
 * OneDrive-Ordner eines Kontos), Konten und ob eines nicht das angemeldete ist, Bibliotheken eines anderen Mandanten, und
 * wie die Hauptablage eingetragen ist (als Sync, nur als Verknüpfung, gar nicht).
 */
export function syncEntriesStand(raw: SyncRoot[], s: State): SyncEntriesStand {
  const keys = raw.map((r) => `${r.url ? normScopeUrl(r.url) : ""}|${lowerPath(r.path)}|${r.email?.toLowerCase() ?? ""}`).sort();
  const own = raw.filter((r) => r.kind === "onedrive").map((r) => lowerPath(r.path));
  const shortcut = (r: SyncRoot) => own.some((o) => lowerPath(r.path).startsWith(`${o}/`));
  const libraries = raw.filter((r) => r.kind === "sharepoint" && r.url);
  const accounts = [...new Set(raw.map((r) => r.email?.toLowerCase()).filter((x): x is string => !!x))];
  const me = mailOf(s);
  const foreign = me ? accounts.filter((a) => a !== me).length : 0;
  const mainSt = s.setup?.projectsStorage;
  const mainUrl = usable(mainSt) ? normScopeUrl(mainSt.url) : null;
  const tenant = usable(mainSt) ? tenantOf(mainSt.url) : "";
  const otherTenant = tenant ? libraries.filter((r) => !!r.tenant && r.tenant.toLowerCase() !== tenant).length : 0;
  const forMain = mainUrl ? raw.filter((r) => r.url && normScopeUrl(r.url) === mainUrl) : [];
  // i18n-ignore (Protokoll)
  const main: SyncEntriesStand["main"] = !mainUrl ? "ohne Hauptablage" : forMain.some((r) => !shortcut(r)) ? "Sync" : forMain.length ? "Verknüpfung" : "nicht eingetragen";
  // i18n-ignore (Protokoll, ohne Pfade, Adressen und Namen)
  const text = `${raw.length} Einträge (${libraries.length} Bibliotheken, davon ${libraries.filter(shortcut).length} Verknüpfung; ${accounts.length} Konten, ${foreign} nicht das angemeldete; ${otherTenant} aus anderem Mandanten), Hauptablage: ${main}`;
  return { keys, main, text, ...(mainUrl ? { mainUrl } : {}) };
}

/**
 * Zeile, wenn sich die Sync-Einträge seit dem letzten Stand geändert haben (null = gleich): wie viele dazu bzw. weg und
 * der neue Stand. Warnung, wenn einer weg ist oder die Hauptablage nicht mehr als Sync eingetragen ist.
 */
export function syncEntriesChange(before: SyncEntriesStand, now: SyncEntriesStand): { level: "info" | "warn"; text: string } | null {
  // nur die Einträge selbst: wie die Hauptablage eingetragen ist, ändert sich auch mit der Einrichtung (Ablagewechsel)
  if (before.keys.join("\n") === now.keys.join("\n")) return null;
  const added = now.keys.filter((k) => !before.keys.includes(k)).length;
  const removed = before.keys.filter((k) => !now.keys.includes(k)).length;
  const worse = before.main === "Sync" && now.main !== "Sync";
  // umgehängt (#355): dieselbe Adresse, anderer lokaler Ordner (IT hat neu eingehängt, „(2)“, Verknüpfung statt Sync)
  const urlOf = (k: string) => k.slice(0, k.indexOf("|"));
  const weg = new Set(before.keys.filter((k) => !now.keys.includes(k)).map(urlOf).filter(Boolean));
  const umgehaengt = new Set(now.keys.filter((k) => !before.keys.includes(k)).map(urlOf).filter((u) => weg.has(u)));
  const haupt = !!before.mainUrl && umgehaengt.has(before.mainUrl);
  // i18n-ignore (Protokoll, ohne Pfade, Adressen und Namen)
  const um = umgehaengt.size ? `, ${umgehaengt.size} umgehängt (gleiche Adresse, anderer Ordner${haupt ? ", Hauptablage" : ""})` : "";
  // i18n-ignore (Protokoll, ohne Pfade, Adressen und Namen)
  return { level: removed || worse ? "warn" : "info", text: `Sync-Einträge geändert: +${added} −${removed}${um}${worse ? ` (Hauptablage nicht mehr als Sync eingetragen: ${now.main})` : ""}; jetzt ${now.text}` };
}
