// Welchen Ordner einer Bibliothek bildet ein Sync-Eintrag des OneDrive-Clients ab? (Rückmeldung 24.11.2026: „zeigt den
// Ordner samt Dateien, eine Stufe tiefer leer“)
//
// Die Registry (`SyncEngines\Providers\OneDrive`, src-tauri/src/onedrive.rs) nennt je Eintrag `UrlNamespace` und
// `MountPoint`. Bei einem synchronisierten **Unterordner** und bei einer **Verknüpfung in „Eigene Dateien“** ist
// `UrlNamespace` trotzdem die Bibliothekswurzel, nur `MountPoint` ist der Unterordner („…\KVG - Projekte“,
// „OneDrive - Firma\Projekte“). Bis 0.1.20 galt jeder Eintrag als ganze Bibliothek: die Hauptablage landete noch im
// richtigen Ordner, jeder Projektordner darunter aber auf `MountPoint\Extern\Projekte\…` – leer bzw. gar nicht da. Zwei
// Einträge derselben Bibliothek (ganze Bibliothek + Verknüpfung) überschrieben sich außerdem gegenseitig.
//
// Hier wird je Eintrag der Unterordner („Bereich“, `scope`) bestimmt, den sein lokaler Ordner abbildet – nie über den
// Namen allein, sondern über Ordner, die es in Microsoft 365 sicher gibt (Hauptablage, Projektordner): liegt
// `MountPoint\<Rest>` auf der Platte, ist der Bereich der Teil davor. Nur wenn nichts davon lokal liegt, zählt der Name
// des Ordners (OneDrive benennt ihn „<Site> - <Ordner>“, „<Ordner>“ oder „<Ordner> - <Site>“). Lässt sich nichts
// belegen, bleibt der Eintrag ungenutzt (`null`): lieber online zeigen und fragen als falsch zuordnen.
// Rein (Plattenzugriff über `dirStates`), damit alle Varianten ohne Windows testbar sind.

/** Ordner in Microsoft 365, den es sicher gibt: Bibliotheks-Adresse und Pfad darin */
export interface ScopeProbe {
  url: string;
  path: string;
  /** Anzeigename der Bibliothek („Dokumente“), für den Namensvergleich der Bibliothekswurzel */
  library?: string;
}

/** Eintrag des OneDrive-Clients */
export interface SyncEntryIn {
  url?: string;
  path: string;
}

/**
 * Bereich je Eintrag (relativ zu dessen Adresse, „/“-getrennt): "" = der Ordner ist die Adresse selbst,
 * "Extern/Projekte" = der Ordner ist dieser Unterordner, null = nicht zu belegen (nicht verwenden),
 * undefined = nichts zu prüfen (kein Ordner dieser Bibliothek bekannt: wie bisher als Adresse selbst).
 */
export type Scope = string | null | undefined;

const nfc = (s: string) => s.normalize("NFC");

function decode(u: string): string {
  try {
    return decodeURI(u).replace(/%20/g, " ");
  } catch {
    return u;
  }
}

/** Adresse zum Vergleichen: dekodiert, ohne „/“ am Ende, klein, NFC */
export const normScopeUrl = (u: string) => nfc(decode(u)).replace(/\/+$/, "").toLowerCase();

const segs = (p: string) => p.split("/").map((x) => x.trim()).filter(Boolean);
const same = (a: string, b: string) => nfc(a).toLowerCase() === nfc(b).toLowerCase();

/** Letzter Teil eines lokalen Pfads */
const baseName = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? p;

/**
 * Heißt der lokale Ordner nach `name`? („Projekte“, „Firma - Projekte“, „Projekte - Firma“). Eine Nummer am Ende
 * („Firma - Dokumente (2)“: neu eingehängt, der alte Ordner stand noch, #355) zählt nicht.
 */
export function namedAfter(localName: string, name: string): boolean {
  if (!name) return false;
  if (same(localName, name)) return true;
  const ohneNummer = localName.replace(/\s*\(\d+\)\s*$/, "");
  if (ohneNummer !== localName) return namedAfter(ohneNummer, name);
  return localName.split(" - ").some((part) => same(part.trim(), name));
}

const sepOf = (path: string) => (path.includes("\\") || /^[A-Za-z]:/.test(path) ? "\\" : "/");
const join = (base: string, parts: string[]) => {
  const sep = sepOf(base);
  const b = base.replace(/[\\/]+$/, "");
  return parts.length ? [b, ...parts].join(sep) : b;
};

interface Probe {
  /** Pfad unterhalb der Eintrags-Adresse */
  rest: string[];
  library?: string;
}

/** Ordner dieser Proben, die unterhalb der Eintrags-Adresse liegen */
function probesFor(entryUrl: string, probes: ScopeProbe[]): Probe[] {
  const e = normScopeUrl(entryUrl);
  const out: Probe[] = [];
  const seen = new Set<string>();
  for (const p of probes) {
    const full = [normScopeUrl(p.url), ...segs(p.path).map((x) => nfc(x).toLowerCase())].join("/");
    if (full !== e && !full.startsWith(`${e}/`)) continue;
    // Pfad in Originalschreibweise (lokale Namen sind auf Windows ohne Groß-/Kleinschreibung, auf dem Mac nicht)
    const lib = normScopeUrl(p.url);
    const extra = e.length > lib.length ? segs(e.slice(lib.length)).length : 0;
    const rest = segs(p.path).slice(extra);
    const key = rest.join("/").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ rest, library: p.library });
  }
  return out;
}

/**
 * Bereich jedes Eintrags bestimmen. `dirStates` prüft viele Pfade auf einmal (Desktop: ein Aufruf an Rust) und liefert
 * je Pfad 0 = fehlt, 1 = leerer Ordner, 2 = Ordner mit Inhalt. Leere zählen schwächer: bis 0.1.20 legte die falsche
 * Zuordnung Projektordner leer unter `MountPoint\<voller Pfad>` an – die dürfen die echte Zuordnung nicht überstimmen.
 * Liefert die Bereiche in der Reihenfolge der Einträge.
 */
export async function resolveScopes(entries: SyncEntryIn[], probes: ScopeProbe[], dirStates: (paths: string[]) => Promise<number[]>): Promise<Scope[]> {
  // je Eintrag: Kandidaten „Bereich k Ebenen tief“ mit dem Pfad, der dafür auf der Platte liegen muss
  const plans = entries.map((entry) => {
    if (!entry.url) return { entry, probes: [] as Probe[], checks: [] as { scope: string; path: string }[] };
    const mine = probesFor(entry.url, probes);
    const checks: { scope: string; path: string }[] = [];
    for (const p of mine) for (let k = 0; k < p.rest.length; k += 1) checks.push({ scope: p.rest.slice(0, k).join("/"), path: join(entry.path, p.rest.slice(k)) });
    return { entry, probes: mine, checks };
  });
  const all = [...new Set(plans.flatMap((p) => p.checks.map((c) => c.path)))];
  const found = all.length ? await dirStates(all).catch(() => all.map(() => 0)) : [];
  const weight = new Map(all.map((p, i) => [p, Number(found[i]) || 0] as const));
  return plans.map(({ entry, probes: mine, checks }): Scope => {
    if (!entry.url || !mine.length) return undefined;
    const local = baseName(entry.path);
    // 1) belegt: MountPoint\<Rest> liegt auf der Platte – der Bereich mit den meisten Belegen (Ordner mit Inhalt doppelt);
    //    bei Gleichstand der, nach dem der Ordner heißt, sonst der flachste (ganze Bibliothek vor Unterordner)
    const support = new Map<string, number>();
    for (const c of checks) {
      const w = weight.get(c.path) ?? 0;
      if (w > 0) support.set(c.scope.toLowerCase(), (support.get(c.scope.toLowerCase()) ?? 0) + w);
    }
    if (support.size) {
      const original = new Map(checks.map((c) => [c.scope.toLowerCase(), c.scope] as const));
      const ranked = [...support].sort(([a, na], [b, nb]) => {
        if (nb !== na) return nb - na;
        const an = a ? namedAfter(local, segs(original.get(a)!).at(-1)!) : false;
        const bn = b ? namedAfter(local, segs(original.get(b)!).at(-1)!) : false;
        if (an !== bn) return an ? -1 : 1;
        return segs(a).length - segs(b).length;
      });
      return original.get(ranked[0]![0])!;
    }
    // 2) nichts davon liegt lokal: der Ordner ist selbst einer der bekannten Ordner, erkennbar am Namen
    for (const p of [...mine].sort((a, b) => b.rest.length - a.rest.length)) {
      for (let k = p.rest.length; k >= 1; k -= 1) if (namedAfter(local, p.rest[k - 1]!)) return p.rest.slice(0, k).join("/");
    }
    // 3) heißt wie die Bibliothek („Firma - Dokumente“): die ganze Bibliothek, deren Unterordner nur (noch) fehlen
    if (mine.some((p) => p.library && namedAfter(local, p.library))) return "";
    return null;
  });
}

/** Sync-Eintrag eines Geräts (Device.syncs) */
export interface DeviceSync {
  url: string;
  localPath: string;
  scope?: string | null;
  manual?: true;
}

/** Adresse, die der lokale Ordner eines Eintrags abbildet (null = nicht verwendbar) */
export function scopedUrl(sync: { url: string; scope?: string | null }): string | null {
  if (sync.scope === null) return null;
  const base = normScopeUrl(sync.url);
  return sync.scope ? [base, ...segs(sync.scope).map((x) => nfc(x).toLowerCase())].join("/") : base;
}

/**
 * Lokaler Ordner eines Orts (Bibliotheks-Adresse + Pfad) über die Sync-Einträge eines Geräts: der Eintrag, der ihn am
 * engsten enthält (selbst gewählte vor erkannten bei gleicher Tiefe). Groß-/Kleinschreibung, %-Kodierung und
 * Unicode-Form (ü als ein oder zwei Zeichen) sind egal; der Rest des Pfads bleibt in der Schreibweise der Ablage.
 */
export function localPathIn(syncs: readonly DeviceSync[], storage: { url: string; path: string }, sep: string): string | null {
  const parts = segs(storage.path);
  const full = [normScopeUrl(storage.url), ...parts.map((x) => nfc(x).toLowerCase())].join("/");
  let best: { sync: DeviceSync; at: string } | undefined;
  for (const sync of syncs) {
    const at = scopedUrl(sync);
    if (at === null || !sync.localPath) continue;
    if (full !== at && !full.startsWith(`${at}/`)) continue;
    if (!best || at.length > best.at.length || (at.length === best.at.length && sync.manual && !best.sync.manual)) best = { sync, at };
  }
  if (!best) return null;
  // so viele Teile der Ablage überspringen, wie die Adresse des Eintrags (ohne Bibliothek) tief ist
  const libDepth = segs(normScopeUrl(storage.url)).length;
  const skip = segs(best.at).length - libDepth;
  const rest = skip >= 0 ? parts.slice(skip) : parts;
  const base = best.sync.localPath.replace(/[\\/]+$/, "");
  if (!base) return sep + rest.join(sep);
  return rest.length ? [base, ...rest].join(sep) : base;
}

/** Schlüssel der Proben (neu auflösen, wenn sich die bekannten Ordner ändern) */
export const probesKey = (probes: ScopeProbe[]) =>
  probes
    .map((p) => `${normScopeUrl(p.url)}|${segs(p.path).join("/").toLowerCase()}`)
    .sort()
    .join("\n");

/** Kurzbeschreibung für das Protokoll – ohne Pfade und Namen */
export function describeScopes(scopes: Scope[]): string {
  const n = (f: (s: Scope) => boolean) => scopes.filter(f).length;
  return `${scopes.length} Sync-Ordner: ${n((s) => s === "")} ganze Bibliothek, ${n((s) => !!s)} Unterordner/Verknüpfung, ${n((s) => s === null)} unklar, ${n((s) => s === undefined)} ohne Vergleich`; // i18n-ignore (Protokoll)
}

/** Projektordner, den 0.1.20/0.1.21 an der falschen Stelle anlegte, und wohin er gehört */
export interface Misplaced {
  /** `MountPoint\<voller Pfad ab Bibliothek>` (so legten 0.1.20/0.1.21 an) */
  wrong: string;
  /** `MountPoint\<Pfad unterhalb des Bereichs>` (wo der Nutzer ihn im Explorer sieht) */
  right: string;
}

/**
 * Bis 0.1.21 galt jeder Sync-Eintrag als ganze Bibliothek. Bei einem Unterordner-Sync bzw. einer Verknüpfung landeten
 * Projektordner (samt allem, was darin abgelegt wurde) unter `MountPoint\Extern\Projekte\<Projekt>` statt unter
 * `MountPoint\<Projekt>` – OneDrive lud sie nach SharePoint an eine Stelle, die die Kollegen nicht synchronisieren.
 * Hier die Kandidaten je Eintrag mit belegtem Bereich (nicht leer); ob dort etwas liegt, prüft die Platte.
 */
export function misplacedCandidates(entries: (SyncEntryIn & { scope?: string | null })[], probes: ScopeProbe[]): Misplaced[] {
  const out: Misplaced[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry.url || !entry.scope) continue;
    const scope = segs(entry.scope);
    for (const p of probesFor(entry.url, probes)) {
      if (p.rest.length <= scope.length || !scope.every((x, i) => same(x, p.rest[i]!))) continue;
      const wrong = join(entry.path, p.rest);
      const right = join(entry.path, p.rest.slice(scope.length));
      if (seen.has(wrong.toLowerCase())) continue;
      seen.add(wrong.toLowerCase());
      out.push({ wrong, right });
    }
  }
  return out;
}
