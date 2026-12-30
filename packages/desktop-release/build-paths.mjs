// Pfade des Bau-Rechners gehören in kein Paket: rustc schreibt sonst den vollen Pfad jeder Kiste ins Programm (für Fehlermeldungen),
// samt Benutzername und Bauordner. Zwei Teile:
// - neutralPaths(): Compiler-Flags, die beide Ordner durch feste Namen ersetzen. Fehlerberichte bleiben lesbar, Datei und Zeile
//   stehen hinter `/bau/quelle/` (dieses Repo) oder `/bau/.cargo/registry/…` (fremde Kisten).
// - buildPathProblems(): durchsucht Oberfläche und fertige Pakete, ausgepackt (package-paths.py). Jeder Treffer hält Bau und Hochladen an.

import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Setzt Tauri selbst für Android; `RUSTFLAGS` aus der Umgebung verdrängt sie bei Cargo, also müssen sie mit hinein */
export const ANDROID_LINK_FLAGS = ["-Clink-arg=-landroid", "-Clink-arg=-llog", "-Clink-arg=-lOpenSLES"];

/**
 * `RUSTFLAGS` mit ersetzten Pfaden: Benutzerordner → `/bau`, `repo` → `/bau/quelle`. Bei mehreren Treffern gilt für rustc die letzte
 * Angabe, darum steht `repo` hinten. Andere Flags heißen für Cargo alles neu bauen: Releases darum immer im selben Ordner bauen.
 */
export function neutralPaths({ repo, flags = process.env.RUSTFLAGS, home = os.homedir(), link = [] }) {
  const remap = [[home, "/bau"], [repo, "/bau/quelle"]].map(([from, to]) => `--remap-path-prefix=${from}=${to}`);
  // RUSTFLAGS trennt an Leerzeichen, ein Pfad damit zerfiele in zwei Angaben
  const broken = [home, repo].find((p) => /\s/.test(p));
  if (broken) throw new Error(`Release nicht aus einem Ordner mit Leerzeichen bauen: ${broken}`);
  return [flags, ...link, ...remap].filter(Boolean).join(" ");
}

/**
 * Pfade des Bau-Rechners in `files` (Pakete oder Ordner) als Meldungen, leer = nichts gefunden. Ein nicht lesbares Paket ist auch
 * ein Problem. `roots`: Bauordner, nach denen zusätzlich gesucht wird.
 */
export function buildPathProblems(files, { roots = [], home = os.homedir(), python = process.platform === "win32" ? "python" : "python3" } = {}) {
  if (!files.length) return ["Pfadsuche: keine Datei angegeben"];
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "package-paths.py");
  const own = [home, ...roots].flatMap((p) => ["--own", p]);
  const r = spawnSync(python, ["-I", script, ...own, ...files], { encoding: "utf8", maxBuffer: 256e6, timeout: 600_000 });
  if (r.error || r.status !== 0) return [`Pfadsuche fehlgeschlagen: ${(r.error?.message ?? r.stderr ?? "").trim() || `Exit ${r.status ?? r.signal}`}`];
  const { findings } = JSON.parse(r.stdout);
  const shown = findings.slice(0, 10).map((f) => `${f.package}: ${f.file}: ${f.path} (${f.count}×)`);
  return findings.length > shown.length ? [...shown, `… und ${findings.length - shown.length} weitere`] : shown;
}
