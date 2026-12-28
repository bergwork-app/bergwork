// Lizenztexte der mitgelieferten Fremdbibliotheken (Konto › Über berg:work Projects › Lizenzen).
//
//   node scripts/licenses.mjs           erzeugt public/third-party-licenses.json (braucht node_modules und cargo)
//   node scripts/licenses.mjs --check   prüft ohne cargo, ob die Datei zu package-lock.json und Cargo.lock passt
//                                       (läuft in `npm run build` und `build:desktop`; schlägt fehl, wenn sich eine
//                                       Abhängigkeit geändert hat → einmal ohne --check ausführen und einchecken)
//
// npm: alle Pakete aus package-lock.json, die nicht nur zur Entwicklung gehören (`dev`/`devOptional`), also was im
// Frontend landet. cargo: die normalen Abhängigkeiten (ohne dev/build) der Desktop-App für Linux und Windows aus
// `cargo metadata`. Texte: die Lizenzdateien des Pakets (LICENSE*, COPYING*, NOTICE*, …); fehlen sie, der Text
// derselben SPDX-Lizenz aus einem anderen Paket bzw. bei MIT der Standardtext mit den Autoren. MPL-Pakete nennen ihre
// Quelle (Abschnitt 3.2 MPL-2.0). Gleiche Texte stehen nur einmal in der Datei.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OUT = path.join(app, "public", "third-party-licenses.json");
const PLATFORMS = ["x86_64-unknown-linux-gnu", "x86_64-pc-windows-msvc"];
const OWN_CRATE = "bergwork-projects";
/** Eigene Crates des Monorepos (crates/*, z. B. bergwork-agent-connect): Teil von berg:work, Lizenz der App selbst */
const isOwn = (name) => name === OWN_CRATE || name.startsWith("bergwork-");

// ---------------------------------------------------------------- Fingerabdruck der Abhängigkeiten (ohne cargo)

/** npm-Pakete, die ausgeliefert werden: Name@Version aus package-lock.json */
export function npmShipped(lock) {
  const out = new Map();
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    if (!key || entry.dev || entry.devOptional || entry.link || !key.includes("node_modules/")) continue;
    const name = entry.name ?? key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
    out.set(`${name}@${entry.version}`, { name, version: entry.version, key, license: entry.license });
  }
  return out;
}

/** Alle Pakete aus Cargo.lock außer der App selbst (deren Version zählt beim Release hoch) */
export function cargoLocked(text) {
  return [...text.matchAll(/\[\[package\]\]\nname = "([^"]+)"\nversion = "([^"]+)"/g)].filter((m) => !isOwn(m[1])).map((m) => `${m[1]}@${m[2]}`).sort();
}

export function fingerprint(lock, cargoLock) {
  const hash = createHash("sha256");
  hash.update([...npmShipped(lock).keys()].sort().join("\n"));
  hash.update("\n--\n");
  hash.update(cargoLocked(cargoLock).join("\n"));
  return hash.digest("hex").slice(0, 16);
}

const readInputs = () => [JSON.parse(readFileSync(path.join(app, "package-lock.json"), "utf8")), readFileSync(path.join(app, "src-tauri", "Cargo.lock"), "utf8")];

// ---------------------------------------------------------------- Lizenzdateien

const LICENSE_FILE = /^(licen[cs]e|copying|notice|copyright|unlicense|authors?)([-._].*)?$/i;
const isText = (f) => !/\.(rs|js|ts|json|toml|html?|png|svg)$/i.test(f);

function licenseFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => LICENSE_FILE.test(f) && isText(f) && !/^authors?/i.test(f))
    .filter((f) => statSync(path.join(dir, f)).isFile())
    .sort()
    .map((f) => ({ file: f, text: readFileSync(path.join(dir, f), "utf8").replace(/\r\n/g, "\n").trim() }))
    .filter((x) => x.text.length > 0);
}

/** SPDX-Kennung, die eine einzelne Datei vermutlich trägt (für den Ersatz bei Paketen ohne eigene Datei) */
function spdxOfFile(file, text) {
  const f = file.toLowerCase();
  if (/apache/.test(f) || /Apache License\s+Version 2\.0/i.test(text.slice(0, 400))) return "Apache-2.0";
  if (/mit/.test(f) || /^(The )?MIT License/i.test(text) || /Permission is hereby granted, free of charge/.test(text)) return "MIT";
  if (/Mozilla Public License,? (Version|v\.) ?2\.0/i.test(text.slice(0, 300))) return "MPL-2.0";
  if (/UNICODE LICENSE V3/i.test(text.slice(0, 300))) return "Unicode-3.0";
  if (/Boost Software License/i.test(text.slice(0, 300))) return "BSL-1.0";
  if (/ISC License/i.test(text.slice(0, 200))) return "ISC";
  if (/zlib License|This software is provided 'as-is'/i.test(text.slice(0, 600))) return "Zlib";
  return null;
}

const mitText = (who) => `MIT License

Copyright (c) ${who}

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

const bsd3Text = (who) => `BSD 3-Clause License

Copyright (c) ${who}

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`;

const repoUrl = (r) => (typeof r === "string" ? r : r?.url ?? "").replace(/^git\+/, "").replace(/\.git$/, "").replace(/^git:\/\//, "https://") || undefined;

// ---------------------------------------------------------------- Sammeln

function npmPackages(lock) {
  const out = [];
  for (const { name, version, key, license } of npmShipped(lock).values()) {
    // eigener Lockfile, die Pakete können aber auch weiter oben (Workspace des Monorepos) liegen
    const candidates = [path.join(app, key), path.join(app, "..", "..", key), path.join(app, "..", "..", "node_modules", name)];
    const dir = candidates.find((d) => existsSync(path.join(d, "package.json")) && JSON.parse(readFileSync(path.join(d, "package.json"), "utf8")).version === version);
    if (!dir) throw new Error(`npm: ${name}@${version} nicht in node_modules gefunden – erst npm ci`);
    const pkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
    const author = typeof pkg.author === "string" ? pkg.author : pkg.author?.name;
    out.push({ source: "npm", name, version, license: pkg.license ?? license ?? "UNKNOWN", repository: repoUrl(pkg.repository) ?? pkg.homepage, authors: author, files: licenseFiles(dir) });
  }
  return out;
}

/**
 * Mitgeliefert ohne npm/cargo: die Schrift der Wortmarke aus Schliff (`@bergwork/schliff/fonts.css`, in main.tsx
 * eingebunden). OFL-1.1 verlangt Hinweis und Lizenztext bei jeder Weitergabe.
 */
export const VENDORED = [
  { name: "League Spartan", version: "2.002", license: "OFL-1.1", repository: "https://github.com/theleagueof/league-spartan", authors: "The League Spartan Project Authors", file: "packages/ui-bergwork/schliff/fonts/LeagueSpartan-OFL.txt" },
];

/**
 * npm-Pakete ohne eigene Lizenzdatei, deren Lizenz kein Standardtext abdeckt: der Hinweis liegt hier. OpenMoji
 * (CC BY-SA 4.0) verlangt Namensnennung und den Verweis auf die Lizenz (Studie 8, Projekt-Emoji).
 */
export const NOTICE_FILES = {
  "@iconify-json/openmoji": "apps/bergwork-projects/scripts/licenses/openmoji.txt",
};

function vendoredPackages() {
  return VENDORED.map(({ file, ...v }) => ({ source: "file", ...v, files: [{ file: path.basename(file), text: readFileSync(path.join(app, "..", "..", file), "utf8").trim() }] }));
}

function cargoPackages() {
  const args = ["metadata", "--format-version", "1", "--locked", "--manifest-path", path.join(app, "src-tauri", "Cargo.toml"), ...PLATFORMS.flatMap((p) => ["--filter-platform", p])];
  const r = spawnSync(process.env.CARGO ?? "cargo", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`cargo metadata: ${r.stderr || r.error}`);
  const meta = JSON.parse(r.stdout);
  const byId = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  // nur normale Abhängigkeiten (kind null), ausgehend von der App
  const seen = new Set();
  const walk = (id) => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const dep of nodes.get(id)?.deps ?? []) if (dep.dep_kinds.some((k) => k.kind === null)) walk(dep.pkg);
  };
  walk(meta.resolve.root);
  seen.delete(meta.resolve.root);
  return [...seen].filter((id) => !isOwn(byId.get(id).name)).map((id) => {
    const p = byId.get(id);
    const dir = path.dirname(p.manifest_path);
    const files = licenseFiles(dir);
    if (!files.length && p.license_file && existsSync(path.join(dir, p.license_file))) files.push({ file: p.license_file, text: readFileSync(path.join(dir, p.license_file), "utf8").trim() });
    return { source: "cargo", name: p.name, version: p.version, license: p.license ?? (p.license_file ? "SEE LICENSE FILE" : "UNKNOWN"), repository: p.repository ?? p.homepage ?? `https://crates.io/crates/${p.name}`, authors: p.authors?.join(", "), files };
  });
}

/** Pakete ohne eigene Lizenzdatei: Text derselben Lizenz aus dem Bestand, bei MIT der Standardtext mit den Autoren */
function fillMissing(packages) {
  const pool = new Map();
  for (const p of packages) for (const f of p.files) {
    const id = spdxOfFile(f.file, f.text);
    if (id && id !== "MIT" && !pool.has(id)) pool.set(id, f.text);
  }
  const missing = [];
  for (const p of packages) {
    if (!p.files.length && NOTICE_FILES[p.name]) p.files.push({ file: path.basename(NOTICE_FILES[p.name]), text: readFileSync(path.join(app, "..", "..", NOTICE_FILES[p.name]), "utf8").trim() });
    if (p.files.length) continue;
    const ids = p.license.split(/\s+(?:OR|AND|WITH)\s+|[()/]/).map((s) => s.trim()).filter(Boolean);
    for (const id of ids) {
      const who = p.authors || `${p.name} contributors`;
      if (id === "MIT") p.files.push({ file: "MIT (standard text)", text: mitText(who) });
      else if (id === "BSD-3-Clause") p.files.push({ file: "BSD-3-Clause (standard text)", text: bsd3Text(who) });
      else if (pool.has(id)) p.files.push({ file: `${id} (standard text)`, text: pool.get(id) });
    }
    if (!p.files.length) missing.push(`${p.source}:${p.name}@${p.version} (${p.license})`);
  }
  return missing;
}

export function build(packages, fp) {
  const texts = [];
  const index = new Map();
  const ref = (text) => {
    if (!index.has(text)) {
      index.set(text, texts.length);
      texts.push(text);
    }
    return index.get(text);
  };
  const rows = packages
    .sort((a, b) => a.name.localeCompare(b.name, "en") || a.source.localeCompare(b.source) || a.version.localeCompare(b.version, "en", { numeric: true }))
    .map((p) => {
      const row = { n: p.name, v: p.version, l: p.license, s: p.source, t: p.files.map((f) => ref(f.text)) };
      if (p.repository) row.r = p.repository;
      // MPL-2.0 §3.2: Quelle der ausgelieferten Fassung nennen
      if (/MPL/.test(p.license)) row.src = p.source === "cargo" ? `https://crates.io/crates/${p.name}/${p.version}` : `https://www.npmjs.com/package/${p.name}/v/${p.version}`;
      return row;
    });
  return { fingerprint: fp, packages: rows, texts };
}

// ---------------------------------------------------------------- Ablauf

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const [lock, cargoLock] = readInputs();
  const fp = fingerprint(lock, cargoLock);
  if (process.argv.includes("--check")) {
    const current = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : null;
    if (current?.fingerprint !== fp) {
      console.error(`✗ public/third-party-licenses.json passt nicht zu package-lock.json/Cargo.lock (${current?.fingerprint ?? "fehlt"} ≠ ${fp}).\n  Abhängigkeiten geändert? Einmal \`node scripts/licenses.mjs\` ausführen und die Datei einchecken.`);
      process.exit(1);
    }
    if (!current.packages.length || current.packages.some((p) => !p.t.length)) {
      console.error("✗ third-party-licenses.json: Paket ohne Lizenztext.");
      process.exit(1);
    }
    console.log(`✓ Lizenzen: ${current.packages.length} Pakete, ${current.texts.length} Texte`);
  } else {
    const packages = [...npmPackages(lock), ...cargoPackages(), ...vendoredPackages()];
    const missing = fillMissing(packages);
    if (missing.length) {
      console.error(`✗ Ohne Lizenztext:\n  ${missing.join("\n  ")}`);
      process.exit(1);
    }
    const data = build(packages, fp);
    writeFileSync(OUT, `${JSON.stringify(data)}\n`);
    const kb = Math.round(statSync(OUT).size / 1024);
    const by = (s) => data.packages.filter((p) => p.s === s).length;
    console.log(`✓ ${path.relative(app, OUT)}: ${by("npm")} npm + ${by("cargo")} cargo + ${by("file")} Dateien, ${data.texts.length} Texte, ${kb} kB`);
  }
}
