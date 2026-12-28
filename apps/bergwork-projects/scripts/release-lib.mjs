// Reine Hilfsfunktionen für scripts/release.mjs (getestet in scripts/release.test.mjs).

import os from "node:os";

/** Nächste Version: `patch` | `minor` | `major` | `current` | `x.y.z` */
export function nextVersion(current, bump = "patch") {
  if (/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(bump)) return bump;
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(current);
  if (!m) throw new Error(`Version nicht lesbar: ${current}`);
  const [major, minor, patch] = m.slice(1).map(Number);
  if (bump === "current") return current;
  if (bump === "patch") return `${major}.${minor}.${patch + 1}`;
  if (bump === "minor") return `${major}.${minor + 1}.0`;
  if (bump === "major") return `${major + 1}.0.0`;
  throw new Error(`Unbekannte Versionsangabe: ${bump} (patch, minor, major, current oder x.y.z)`);
}

/** Sortierfunktion für Versionen `x.y.z` (Vorabversionen vor der Endversion) */
export function compareVersions(a, b) {
  const parse = (v) => {
    const [core, pre] = v.split("-", 2);
    return { parts: core.split(".").map(Number), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if ((x.parts[i] ?? 0) !== (y.parts[i] ?? 0)) return (x.parts[i] ?? 0) - (y.parts[i] ?? 0);
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre.localeCompare(y.pre, "en", { numeric: true });
}

/**
 * Versionshinweise aus CHANGELOG.md: Abschnitt `## <version> …` mit `### Deutsch` und `### English`.
 * Liefert `null`, wenn es den Abschnitt nicht gibt; fehlt eine Sprache, gilt die andere.
 */
export function changelogNotes(markdown, version) {
  const lines = markdown.split(/\r?\n/);
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const start = lines.findIndex((l) => new RegExp(`^##\\s+v?${escaped}(\\s|$)`).test(l));
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  if (end < 0) end = lines.length;
  const parts = { de: [], en: [], none: [] };
  let lang = "none";
  for (const line of lines.slice(start + 1, end)) {
    const head = /^###\s+(.*)$/.exec(line);
    if (head) {
      lang = /^(deutsch|german|de)\b/i.test(head[1]) ? "de" : /^(english|englisch|en)\b/i.test(head[1]) ? "en" : "none";
      continue;
    }
    parts[lang].push(line);
  }
  // Fortsetzungszeilen einer Aufzählung an den Punkt hängen
  const tidy = (list) => {
    const out = [];
    for (const raw of list) {
      const line = raw.trimEnd();
      if (!line.trim()) continue;
      if (/^\s+\S/.test(line) && out.length && /^[-*] /.test(out[out.length - 1])) out[out.length - 1] += ` ${line.trim()}`;
      else out.push(line.trim());
    }
    return out.join("\n");
  };
  const de = tidy(parts.de) || tidy(parts.none);
  const en = tidy(parts.en) || de;
  return { de: de || en, en };
}

/** `{name}`-Platzhalter ersetzen */
export function fill(template, values) {
  return template.replace(/\{(\w+)\}/g, (all, key) => (key in values ? String(values[key]) : all));
}

/**
 * Update-Manifest (`latest.json`) für tauri-plugin-updater. `platforms`: z. B.
 * `{ "linux-x86_64": { url, signature }, "windows-x86_64": { … } }`; zusätzlich die Schlüssel mit Pakettyp
 * (`linux-x86_64-appimage`, `windows-x86_64-nsis`), die der Updater zuerst sucht.
 */
export function manifest({ version, notes, date, platforms, previous, stateVersions }) {
  const all = { ...(previous?.version === version ? previous.platforms : {}) };
  for (const [key, entry] of Object.entries(platforms)) {
    all[key] = entry;
    const kind = key.startsWith("linux-") ? "appimage" : key.startsWith("windows-") ? "nsis" : null;
    if (kind) all[`${key}-${kind}`] = entry;
  }
  return { version, notes: notes.de, notesI18n: notes, pub_date: date.toISOString(), ...(stateVersions ? { stateVersions } : {}), platforms: all };
}

/** Datenstände, die eine Version liest (`STATE_VERSIONS` in src/platform/persist.ts) – für den Rückweg */
export function stateVersionsOf(persistSource) {
  const m = /export const STATE_VERSIONS[^=]*=\s*\[([\d,\s]+)\]/.exec(persistSource);
  if (!m) throw new Error("STATE_VERSIONS nicht gefunden (src/platform/persist.ts)");
  return m[1].split(",").map((x) => Number(x.trim())).filter(Number.isFinite);
}

/** Kanäle der Desktop-App: `stable` für alle, `test` für Florians Büro (docs/RELEASE.md, „Kanäle“) */
export const CHANNELS = ["stable", "test"];

/**
 * Manifest für einen Kanal: Paket-URLs zeigen auf `<updateBaseUrl>/<kanal>/<version>/`. So wandern dieselben signierten
 * Pakete von `test` nach `stable`, ohne neu zu bauen (die minisign-Signatur gilt dem Inhalt, nicht der Adresse).
 */
export function forChannel(latest, { updateBaseUrl, channel, version }) {
  const escaped = updateBaseUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^${escaped}/[^/]+/${version.replace(/\./g, "\\.")}/(.+)$`);
  const platforms = {};
  for (const [key, entry] of Object.entries(latest.platforms ?? {})) {
    const m = re.exec(entry.url);
    if (!m) throw new Error(`${key}: ${entry.url} liegt nicht unter ${updateBaseUrl}/<kanal>/${version}/`);
    platforms[key] = { ...entry, url: `${updateBaseUrl}/${channel}/${version}/${m[1]}` };
  }
  return { ...latest, platforms };
}

/**
 * Neues `previous.json` beim Veröffentlichen: das bisher ausgelieferte Manifest, wenn es eine ältere Version nennt.
 * Gleiche Version (erneut hochgeladen) oder neuere (Update gestoppt): `null` = vorhandenes `previous.json` bleibt.
 */
export function nextPrevious(served, version) {
  return served?.version && compareVersions(served.version, version) < 0 ? served : null;
}

/** Versionen, die beim Aufräumen bleiben: die neuesten `keep`, die gerade veröffentlichte und die Rückweg-Version */
export function retainedVersions(stored, keep, ...always) {
  return new Set([...[...stored].sort(compareVersions).slice(-keep), ...always.filter(Boolean)]);
}

/**
 * Quellpfade im Programm ohne Nutzernamen: rustc schreibt sonst den vollen Pfad jeder Kiste hinein (bis 0.1.103 über 1000-mal, für
 * Fehlermeldungen). Ein fester Ersatz für den ganzen Benutzerordner statt je Bauordner: Andere Angaben hießen jedes Mal alles neu bauen.
 */
export const neutralPaths = (flags = process.env.RUSTFLAGS, home = os.homedir()) => [flags, `--remap-path-prefix=${home}=/bau`].filter(Boolean).join(" ");
