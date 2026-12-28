// „Fehlerbericht erstellen“ für alle drei berg:work-Apps und ihre Agenten-Schnittstellen (rein, ohne React und DOM):
// Version, Commit, Plattform, Einstellungen und die letzten Protokollzeilen als fertiger Issue-Text, dazu der Link auf
// das Issue-Formular des öffentlichen Repos (.github/ISSUE_TEMPLATE/bug.yml, Felder per Adresse vorausgefüllt).
// Es wird nichts gesendet: Die App zeigt den Text und öffnet den Link im Browser, der Mensch schickt ab.
//
// Privat bleibt privat: Mailadressen, Tokens und lange Schlüssel werden ersetzt, Pfade und Dateinamen gekürzt
// (`redactText`). Projects schwärzt mit seinem eigenen Weg (src-tauri/src/diagzip.rs), bevor es hier ankommt.
//
// Das Repo steht an EINER Stelle: repo.json.

import repo from "./repo.json" with { type: "json" };

export type AgentProduct = "Projects" | "PDF" | "Image";
export type ReportLocale = "de" | "en";

/** owner/name des öffentlichen Repos */
export const REPOSITORY: string = repo.repository;
export const repoUrl = (): string => `${repo.host}/${repo.repository}`;
export const issuesUrl = (): string => `${repoUrl()}/issues`;

export const PRODUCT_NAME: Record<AgentProduct, string> = { Projects: "berg:work Projects", PDF: "berg:work PDF", Image: "berg:work Image" };

// MARK: Schwärzen

const MAIL = /[A-Za-z0-9._%+-]+(?:@|%40)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const TOKEN = /\b(?:bwp|ghp|gho|github_pat|sk|xox[abp])_[A-Za-z0-9_-]{8,}/g;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const LONG = /[A-Za-z0-9\-_.~+/=%]{40,}/g;
// Pfade wie im Protokoll-ZIP von Projects (diagzip.rs): Windows (C:\…, \\server\…) bis Zeilenende, Anführungszeichen,
// Klammer oder „: “ (Ordner mit Leerzeichen); Unix-Heimat und Wurzelordner, ~/…, file:// bis Leerraum.
const WIN_PATH = /(?:file:\/\/\/?)?(?:[A-Za-z]:[\\/]|\\\\[^\\\s]+\\)(?:(?!: )[^\n"“”„«»()<>|])*/g;
const PATH = /(?:file:\/\/)?(?:~[\\/]|\/(?:home|Users|root|mnt|media|data|var|tmp|private|Volumes|run|srv|opt)\/)[^\s"'“”„«»()<>]*/g;
// Namen in Anführungszeichen: typografische immer (Protokolle schreiben Dateinamen so), ASCII-Anführungszeichen nur,
// wenn es wie ein Dateiname aussieht (Endung) – sonst würden JSON-Schlüssel und Werte wie "file" verstümmelt.
const QUOTED = /([„“«])([^„“"«»\n]{1,200})([“”»])|(["'])([^"'\n]{1,200}\.[A-Za-z0-9]{1,5})(["'])/g;

/** Dateiname gekürzt: Anfang, Länge und Endung („Bauantrag_Mueller.pdf“ → „Bau…(17).pdf“) */
export function shortName(name: string): string {
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && name.length - dot <= 6 ? name.slice(dot) : "";
  const stem = ext ? name.slice(0, dot) : name;
  if (stem.length <= 3) return `${stem}${ext}`;
  return `${stem.slice(0, 3)}…(${stem.length})${ext}`;
}

/** Pfad → nur der gekürzte letzte Teil */
function shortPath(path: string): string {
  const parts = path.replace(/^file:\/\//, "").split(/[\\/]+/).filter(Boolean);
  const last = parts.at(-1) ?? "";
  return `[path …/${shortName(last)}]`;
}

/** Text ohne private Daten: Mails, Tokens, lange Schlüssel, Pfade, Namen in Anführungszeichen */
export function redactText(text: string): string {
  return text
    .replace(BEARER, "$1 [token]")
    .replace(TOKEN, "[token]")
    .replace(MAIL, "[mail]")
    .replace(WIN_PATH, (path) => shortPath(path.replace(/[\s.,;:]+$/, "")) + (/\s+$/.exec(path)?.[0] ?? ""))
    .replace(PATH, (path) => shortPath(path))
    .replace(LONG, (word) => (word.startsWith("[") ? word : "[…]"))
    .replace(QUOTED, (all, o1?: string, i1?: string, c1?: string, o2?: string, i2?: string, c2?: string) => {
      const [open, inner, close] = o1 ? [o1, i1!, c1!] : [o2!, i2!, c2!];
      return /\p{L}/u.test(inner) && !inner.startsWith("[") && !inner.includes("…(") ? `${open}${shortName(inner)}${close}` : all;
    });
}

/** Einstellungen ohne Geheimnisse: Schlüssel mit token/password/secret/key fallen weg, Texte werden geschwärzt */
export function redactSettings(value: unknown, depth = 0): unknown {
  if (depth > 6) return "…";
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => redactSettings(item, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (/token|passw|secret|credential|cookie|apikey|api_key|private/i.test(key)) continue;
      out[key] = redactSettings(item, depth + 1);
    }
    return out;
  }
  return value;
}

// MARK: Bericht

export interface BugReportInput {
  product: AgentProduct;
  version?: string | undefined;
  /** Commit-SHA des Builds (Vite-Konstante aus buildInfo.mjs, sonst leer) */
  commit?: string | undefined;
  /** „Windows 11“, „Linux“, „Android“, „Web, macOS“ … */
  platform?: string | undefined;
  /** desktop | web | android | cli | mcp */
  surface?: string | undefined;
  locale?: string | undefined;
  /** Was ist passiert (vom Menschen oder Agenten) */
  summary?: string | undefined;
  /** Schritte zum Nachstellen */
  steps?: string | undefined;
  /** Einstellungen ohne Inhalte */
  settings?: Record<string, unknown> | undefined;
  /** Letzte Protokollzeilen (werden hier noch einmal geschwärzt) */
  logs?: readonly string[] | undefined;
  /** Versatz der Ortszeit in Minuten östlich von UTC (`-new Date().getTimezoneOffset()`): Die Protokollzeiten stehen in
   *  UTC, der Kopf des Protokollblocks nennt dann die Ortszeit (#374, „Uhrzeit um eine Stunde verschoben“) */
  utcOffsetMin?: number | undefined;
  /** Weiteres ohne Inhalte, z. B. Zustandsübersicht (Anzahlen) */
  extra?: Record<string, unknown> | undefined;
}

export interface BugReport {
  title: string;
  /** Markdown für das Issue (vollständig) */
  body: string;
  /** Link auf das Issue-Formular, Felder vorausgefüllt (Protokoll gekürzt, damit die Adresse unter 8000 Zeichen bleibt) */
  issueUrl: string;
  /** Link auf die Issue-Liste (vorher suchen, ob es das schon gibt) */
  searchUrl: string;
  /** Ob die Adresse den Text gekürzt trägt (dann vollständigen Text einfügen) */
  truncated: boolean;
}

const MAX_URL = 7800;
const MAX_LOG_LINES = 60;

/** `UTC+1`, `UTC+5:30`, `UTC-3` (wie diagzip.rs) */
export function utcOffsetLabel(minutes: number): string {
  const a = Math.abs(Math.round(minutes));
  const sign = minutes < 0 ? "-" : "+";
  return `UTC${sign}${Math.floor(a / 60)}${a % 60 ? `:${String(a % 60).padStart(2, "0")}` : ""}`;
}

function logTimes(r: BugReportInput): string {
  const m = r.utcOffsetMin;
  return typeof m === "number" && Number.isFinite(m) && Math.abs(m) <= 14 * 60 ? `; times in UTC, local time = ${utcOffsetLabel(m)}` : "";
}

function environmentLines(r: BugReportInput): string[] {
  return [
    `- Product: ${PRODUCT_NAME[r.product]} ${r.version || "?"}${r.commit ? ` (commit ${r.commit})` : ""}`,
    `- Platform: ${r.platform || "?"}${r.surface ? `, ${r.surface}` : ""}`,
    ...(r.locale ? [`- Language: ${r.locale}`] : []),
  ];
}

function detailsBlock(r: BugReportInput, logLines: number, withExtra = true): string {
  const parts = [...environmentLines(r)];
  if (r.settings && Object.keys(r.settings).length) parts.push("", "Settings:", "```json", JSON.stringify(redactSettings(r.settings), null, 1), "```");
  if (withExtra && r.extra && Object.keys(r.extra).length) parts.push("", "State (counts only):", "```json", JSON.stringify(redactSettings(r.extra), null, 1), "```");
  const logs = (r.logs ?? []).slice(-Math.min(logLines, MAX_LOG_LINES)).map(redactText);
  if (logs.length) parts.push("", `Log (last ${logs.length} lines, redacted${logTimes(r)}):`, "```text", ...logs, "```");
  return parts.join("\n");
}

export function bugReport(r: BugReportInput): BugReport {
  const summary = redactText((r.summary ?? "").trim());
  const steps = redactText((r.steps ?? "").trim());
  // Titel: erste Zeile, höchstens 80 Zeichen, an einer Wortgrenze gekürzt
  const line = summary.split("\n")[0] ?? "";
  const firstLine = line.length <= 80 ? line : `${line.slice(0, 80).replace(/\s+\S*$/, "")}…`;
  const title = `[${r.product}] ${firstLine || "Bug"}`;
  const details = detailsBlock(r, MAX_LOG_LINES);
  const body = [
    "### What happened",
    summary || "_Describe what you did, what you expected and what happened instead._",
    "",
    "### Steps to reproduce",
    steps || "1. \n2. \n3. ",
    "",
    "### Environment and diagnostics",
    details,
    "",
    "_Created by „Create bug report“ in the app. It contains no mails, file contents or passwords; paths and file names are shortened._",
  ].join("\n");

  const base = `${issuesUrl()}/new`;
  const url = (lines: number, withExtra: boolean) => {
    const q = new URLSearchParams({ template: repo.bugTemplate, title, product: PRODUCT_NAME[r.product], version: `${r.version || "?"}${r.commit ? ` (${r.commit})` : ""}`, what: summary, steps, environment: detailsBlock(r, lines, withExtra) });
    return `${base}?${q.toString()}`;
  };
  // Erst die Zustandsübersicht, dann Protokollzeilen weglassen, bis die Adresse passt; der Text behält alles
  const wanted = Math.min(MAX_LOG_LINES, r.logs?.length ?? 0);
  let lines = wanted;
  let withExtra = !!r.extra && Object.keys(r.extra).length > 0;
  let issueUrl = url(lines, withExtra);
  if (issueUrl.length > MAX_URL && withExtra) issueUrl = url(lines, (withExtra = false));
  while (issueUrl.length > MAX_URL && lines > 0) {
    lines = Math.max(0, lines - 10);
    issueUrl = url(lines, false);
  }
  if (issueUrl.length > MAX_URL) issueUrl = `${base}?${new URLSearchParams({ template: repo.bugTemplate, title, product: PRODUCT_NAME[r.product] }).toString()}`;
  const truncated = lines < wanted || (!withExtra && !!r.extra && Object.keys(r.extra).length > 0) || !issueUrl.includes("environment=");
  return { title, body, issueUrl, searchUrl: `${issuesUrl()}?q=${encodeURIComponent(`is:issue ${firstLine}`)}`, truncated };
}

/** Plattform aus dem User-Agent (Fenster der App); `native` = Desktop-/Handy-App statt Browser */
export function platformFrom(userAgent: string, native: boolean): string {
  const os = /Android/.test(userAgent) ? "Android" : /Windows/.test(userAgent) ? "Windows" : /Mac OS X|Macintosh/.test(userAgent) ? "macOS" : /Linux/.test(userAgent) ? "Linux" : "";
  return native ? os || "?" : os ? `Web, ${os}` : "Web";
}

/**
 * Letzte Einträge des Ereignisprotokolls der Editoren (packages/web-kit/src/debug-log.js, Ringpuffer in
 * `globalThis.__fernworkDebugLog`): Zeit, Stufe, Ereignis und nur Zahlen und Wahrheitswerte der Daten – Texte (Namen,
 * Meldungen mit Pfaden) fallen weg.
 */
export function editorLogLines(limit = 60): string[] {
  const log = (globalThis as { __fernworkDebugLog?: { entries?: { t: number; level: string; event: string; data?: unknown }[] } }).__fernworkDebugLog;
  const entries = log?.entries ?? [];
  return entries.slice(-limit).map((entry) => {
    const data = entry.data && typeof entry.data === "object" && !Array.isArray(entry.data)
      ? Object.entries(entry.data as Record<string, unknown>).filter(([, v]) => typeof v === "number" || typeof v === "boolean").slice(0, 8).map(([k, v]) => `${k}=${String(v)}`).join(" ")
      : "";
    return `${new Date(entry.t).toISOString().slice(11, 23)} ${entry.level} ${entry.event}${data ? ` ${data}` : ""}`;
  });
}

// MARK: Texte des Dialogs

export const REPORT_TEXT = {
  de: {
    menu: "Fehlerbericht erstellen…",
    title: "Fehlerbericht",
    what: "Was ist passiert?",
    whatPlaceholder: "Was hast du gemacht, was hast du erwartet, was kam stattdessen?",
    contents: "Das steht drin",
    open: "Auf GitHub melden",
    copy: "Text kopieren",
    copied: "Kopiert",
    copyFailed: "Bitte von Hand kopieren",
    truncated: "Der Link trägt nur einen Teil – der ganze Text liegt beim Melden in der Zwischenablage, bitte ins Issue einfügen.",
    private: "Ohne Mails, Dateiinhalte und Passwörter; Pfade und Dateinamen gekürzt.",
    close: "Schließen",
  },
  en: {
    menu: "Create bug report…",
    title: "Bug report",
    what: "What happened?",
    whatPlaceholder: "What did you do, what did you expect, what happened instead?",
    contents: "What it contains",
    open: "Report on GitHub",
    copy: "Copy text",
    copied: "Copied",
    copyFailed: "Please copy by hand",
    truncated: "The link carries only part of it – the full text is copied when you report, please paste it into the issue.",
    private: "No mails, file contents or passwords; paths and file names shortened.",
    close: "Close",
  },
} as const;
