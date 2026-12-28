// Team-Protokoll: Bausteine, mit denen sich ein Fehler im Team aus `app.log` zweier Personen erklären lässt (Rückmeldung
// 23.11.2026: mehr protokollieren, wenn das Protokoll zur Ursache nicht reicht, interne Notiz team-protokoll).
//
// Regeln für jede Zeile (wie die Lösch-Zeilen aus 0.1.19): nur Bereich, Grund, Anzahlen, Dauer, Status und gekürzte
// Kennungen – nie Namen, Betreffe, Dateinamen, Pfade oder Inhalte. Kennungen (Graph-IDs, lokale IDs, ETags) werden
// mit `kurz` zu `#a1b2c3` gehasht: auf jedem Gerät gleich, so lassen sich die Zeilen von Florian und Martin
// nebeneinanderlegen (`scripts/log-vergleich.mjs`), ohne dass die ID selbst im Protokoll steht.
// Fremde Texte (Fehlermeldungen des Servers, Gründe aus Übersetzungen) gehen vorher durch `anonym`.

// i18n-ignore-start (ganze Datei: Protokolltexte, nicht für Nutzer)
import { appLog, kurz, scrub } from "./applog";
import { keyOfText } from "../i18n";

type Level = "info" | "warn" | "error";

// Kürzen liegt in applog.ts (Startpfad, auch für Aufrufer außerhalb des Abgleichs); hier weitergegeben
export { etagKurz, etagWechsel, kurz } from "./applog";

const QUOTES: [string, string][] = [
  ["„", "“"],
  ["“", "”"],
  ['"', '"'],
  ["»", "«"],
  ["«", "»"],
  ["‚", "‘"],
];
const KEEP_SEGMENT = /^(\.bergwork|mails|[a-z]+\.json|content)$/;

const decode = (seg: string) => {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
};

/**
 * Fremden Text (Fehlermeldung, übersetzter Grund) protokollfähig machen: Namen in Anführungszeichen → `„#hash“`,
 * Pfade in Graph-Adressen (`root:/Projekte/Müller/…`) je Ebene gehasht, `/users/<adresse>` → `/users/…`, Mailadressen
 * und lange Token weg. Zahlen, Statuscodes und Fehlercodes bleiben.
 */
export function anonym(text: string): string {
  let out = String(text ?? "");
  for (const [open, close] of QUOTES) {
    const rx = new RegExp(`${open}([^${close}\\n]{1,300})${close}`, "g");
    out = out.replace(rx, (all, inner: string) => (/\p{L}/u.test(inner) ? `${open}${kurz(inner.trim())}${close}` : all));
  }
  out = out.replace(/\/users\/[^/\s?:]+/g, "/users/…");
  // Graph-Pfadadressen: root:/A/B:/… bzw. approot:/A
  out = out.replace(/((?:root|approot):)(\/[^:?\s]*)/g, (_all, head: string, path: string) => {
    const segs = path.split("/").filter(Boolean);
    return `${head}/${segs.map((seg) => (KEEP_SEGMENT.test(seg) ? seg : kurz(decode(seg)))).join("/")}`;
  });
  // Windows-Pfade dürfen Leerzeichen enthalten („OneDrive - Firma“), enden vor „: “, „, “, „ (“, „ – “ oder Satzzeichen
  out = out.replace(/(?:(?<![\w.#:/])[A-Za-z]:[\\/]|\\\\)(?:(?!: |, | \(| – )[^;\n"'“”„»«)\]|])+/g, (p) => `[pfad ${kurz(p.trim())}]`);
  // Unix-Pfade enden am Leerraum
  out = out.replace(/\/(?:home|Users|mnt|media|root)\/[^\s"'“”„»«)\]|,;]+/g, (p) => `[pfad ${kurz(p)}]`);
  return scrub(out);
}

/** Wörter der Graph-Adressen, die stehen bleiben; alles andere in einem Pfad (IDs, Namen) wird gehasht */
const GRAPH_WORDS = new Set(
  "me users groups drive drives items root children content special approot sites lists permissions createUploadSession copy move send reply replyAll forward attachments planner plans tasks buckets details todo messages mailFolders events calendar calendars calendarView contacts contactFolders teams channels chats onenote notebooks sections pages invite members joinedTeams organization subscriptions delta .bergwork mails".split(" "),
);

/** Graph-Adresse ohne IDs und Namen: `/drives/#a1b2c3/items/#d4e5f6:/.bergwork/projekt.json` */
export function pfadMuster(path: string): string {
  return path
    .split("?")[0]!
    .split(/(\/|:)/)
    .map((seg) => (seg === "/" || seg === ":" || seg === "" || GRAPH_WORDS.has(seg) || /^[a-z]+\.json$/.test(seg) ? seg : kurz(decode(seg))))
    .join("");
}

/**
 * Grund eines Ergebnisses ohne Namen: übersetzter Text → sein Schlüssel (`sync.planIsStillBeingCreated`), Graph-Fehler
 * → `HTTP 412 <code> bei PUT /drives/#…`, technische Ausnahme → gekürzt; sonst nur ein Hash des Texts.
 */
export function grund(text: string | undefined | null): string {
  const first = String(text ?? "").split("\n")[0]!.trim();
  if (!first) return "";
  const key = keyOfText(first);
  const http = /(GET|POST|PUT|PATCH|DELETE) (\S+): (\d{3})(?: ([A-Za-z]\w*))?/.exec(first);
  const status = http ? `HTTP ${http[3]}${http[4] ? ` ${http[4]}` : ""} bei ${http[1]} ${pfadMuster(http[2]!.replace(/:$/, ""))}` : "";
  if (key) return status ? `${key} (${status})` : key;
  if (status) return status;
  if (/^(TypeError|RangeError|SyntaxError|AbortError|TimeoutError|NetworkError|Error|GraphError)\b|^(Failed to fetch|NetworkError|Load failed)/.test(first)) return anonym(first).slice(0, 200);
  return `Text ${kurz(first)} (${first.length} Zeichen)`;
}

/** Ort einer geteilten Datei aus ihrer Graph-Adresse: Ordner/Element gehasht, Team, Bibliothek oder App-Ordner */
export function dateiOrt(path: string): string {
  const item = /\/drives\/[^/]+\/items\/([^/:]+)/.exec(path);
  if (item) return kurz(item[1]);
  const group = /\/groups\/([^/]+)\/drive\/root/.exec(path);
  if (group) return `team ${kurz(group[1])}`;
  const lib = /\/drives\/([^/]+)\/root/.exec(path);
  if (lib) return `bibliothek ${kurz(lib[1])}`;
  if (/\/me\/drive\/(special\/approot|root:\/Apps\/)/.test(path)) return "app-ordner";
  return kurz(path);
}

/** Schlüssel einer geteilten Datei fürs Protokoll (Geräte-IDs gehasht, höchstens 30) */
export function schluessel(keys: string[]): string {
  if (!keys.length) return "–";
  const shown = keys.slice(0, 30).map((k) => (k.startsWith("device.") ? `device.${kurz(k.slice(7))}` : /^[\w.-]{1,40}$/.test(k) ? k : kurz(k)));
  return `${shown.join(",")}${keys.length > 30 ? ` (+${keys.length - 30})` : ""}`;
}

/** Zeile zu einer geteilten Datei (`[datei] projekt.json #a1b2c3 …`) */
export function dateiLog(level: Level, file: string, ort: string, msg: string): void {
  appLog(level, "datei", `${file} ${ort} ${msg}`);
}

/** Zeile ins Protokoll (Bereich in eckigen Klammern wie überall in app.log) */
export const teamLog = (level: Level, area: string, msg: string) => appLog(level, area, msg);

/**
 * Nutzeraktion abgelehnt oder still beendet: Aktion, Grund (Code + kurze Erklärung), beteiligte Kennungen gekürzt und
 * ob die Person eine Meldung gesehen hat. Ohne Meldung steht `ohne Meldung` dabei – Liste für die Fix-Zweige.
 */
export function abbruch(aktion: string, grund: string, opts: { ids?: Record<string, string | null | undefined>; meldung?: boolean; detail?: string } = {}): void {
  const ids = Object.entries(opts.ids ?? {})
    .map(([k, v]) => `${k} ${kurz(v)}`)
    .join(", ");
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "abbruch", `${aktion}: ${grund}${opts.detail ? ` (${anonym(opts.detail)})` : ""}${ids ? `; ${ids}` : ""}; ${opts.meldung ? "mit Meldung" : "ohne Meldung"}`);
}

/**
 * Lange Listen in wenige Zeilen: `kopf` + Einträge, je Zeile höchstens `perLine` Einträge (große Läufe: eine Zeile je
 * ~150 Dateien statt einer je Datei).
 */
export function listLines(level: Level, area: string, kopf: string, entries: string[], perLine = 150): void {
  if (!entries.length) return;
  // je Zeile höchstens `perLine` Einträge und ~3000 Zeichen (Zeilen über 4000 Zeichen kürzt das Protokoll)
  const chunks: string[][] = [[]];
  let size = 0;
  for (const e of entries) {
    const cur = chunks[chunks.length - 1]!;
    if (cur.length && (cur.length >= perLine || size + e.length + 1 > 3000)) {
      chunks.push([e]);
      size = e.length + 1;
    } else {
      cur.push(e);
      size += e.length + 1;
    }
  }
  chunks.forEach((chunk, i) => appLog(level, area, `${kopf}${chunks.length > 1 ? ` (${i + 1}/${chunks.length})` : ""}: ${chunk.join(" ")}`));
}

// ---------------------------------------------------------------- Übertragungen (Warteschlange) zusammengefasst

/**
 * Erledigte Übertragungen: je eine Zeile mit Art, gekürzter ID, Dauer und Wartezeit (Protokolle 23.11.: wann genau eine
 * Aufgabe in Planner stand, entschied, ob der nächste Abgleich sie kannte). Gedrosselt auf `DONE_LINES_PER_MIN` je
 * Minute; darüber werden sie gesammelt und alle paar Sekunden als eine Zeile geschrieben (große Läufe, Rotation).
 */
const DONE_LINES_PER_MIN = 60;
let doneWindow = 0;
let doneLines = 0;
const doneCounts = new Map<string, number>();
let doneTimer: ReturnType<typeof setTimeout> | undefined;
let doneMs = 0;

function flushDone() {
  doneTimer = undefined;
  if (!doneCounts.size) return;
  const total = [...doneCounts.values()].reduce((a, b) => a + b, 0);
  const kinds = [...doneCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k} ${n}`)
    .join(", ");
  doneCounts.clear();
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "schreiben", `${total} weitere Änderungen übertragen in ${doneMs} ms (${kinds}) – einzeln höchstens ${DONE_LINES_PER_MIN} je Minute`);
  doneMs = 0;
}

/** Ergebnis einer Übertragung aus der Warteschlange (graph/queue.ts) */
export function logOpResult(op: { kind: string; ref?: string; attempts?: number; waits?: number; unknown?: boolean; createdAt?: number }, result: { status: string; error?: string; text?: string; reason?: string; unknown?: boolean; gescheitert?: string }, ms: number): void {
  // erledigt, aber gescheitert (Senden: Mail mit Grund zurück in Entwürfe) – nie als „done“ (#319)
  if (result.status === "done" && result.gescheitert !== undefined) {
    appLog("warn", "schreiben", `${op.kind} ${kurz(op.ref)} → gescheitert nach ${ms} ms${op.attempts ? `, Versuch ${op.attempts + 1}` : ""}: ${grund(result.gescheitert)}`);
    return;
  }
  if (result.status === "done") {
    const now = Date.now();
    if (now - doneWindow >= 60_000) {
      doneWindow = now;
      doneLines = 0;
    }
    if (doneLines < DONE_LINES_PER_MIN) {
      doneLines += 1;
      const waited = op.createdAt && now - op.createdAt >= 0 ? `, eingereiht vor ${((now - op.createdAt) / 1000).toFixed(1)} s` : "";
      const tries = op.attempts ? `, Versuch ${op.attempts + 1}` : "";
      appLog("info", "schreiben", `${op.kind} ${kurz(op.ref)} → done nach ${ms} ms${tries}${waited}`);
      return;
    }
    doneCounts.set(op.kind, (doneCounts.get(op.kind) ?? 0) + 1);
    doneMs += ms;
    doneTimer ??= setTimeout(flushDone, 3000);
    return;
  }
  // Warten auf einen Behälter: nur beim ersten und dann jedem 20. Mal (sonst alle 0,5–60 s eine Zeile)
  if (result.status === "defer" && (op.waits ?? 0) % 20 !== 0) return;
  const why = grund(result.error ?? result.text ?? result.reason);
  const level: Level = result.status === "failed" || result.status === "conflict" || result.status === "denied" ? "warn" : "info";
  const tries = op.attempts ? `, Versuch ${op.attempts + (result.status === "retry" ? 1 : 0)}` : "";
  const waits = result.status === "defer" ? `, ${(op.waits ?? 0) + 1}. Mal` : "";
  const unknown = result.unknown || op.unknown ? ", Ausgang des letzten Versuchs unklar (vorher nachsehen, nicht doppelt anlegen)" : "";
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog(level, "schreiben", `${op.kind} ${kurz(op.ref)} → ${result.status} nach ${ms} ms${tries}${waits}${unknown}: ${why}`);
}

/** Gesammelte Zeilen sofort schreiben (Tests, Protokoll-ZIP) */
export function flushTeamLog(): void {
  clearTimeout(doneTimer);
  flushDone();
}
// i18n-ignore-end
