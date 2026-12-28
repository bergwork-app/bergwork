// pdfium für die Inhaltssuche (src-tauri/src/pdf.rs) holen: fester Stand von bblanchon/pdfium-binaries (BSD-3/Apache-2.0
// und die Lizenzen der Bestandteile, alle permissiv), Prüfsumme fest. Ergebnis in src-tauri/pdfium/<ziel>/ (nicht im Git):
// die Bibliothek und die Lizenztexte. scripts/release.mjs legt sie als Ressource ins Paket; `cargo test` findet sie über
// BERGWORK_PDFIUM. Aufruf: node scripts/fetch-pdfium.mjs [linux|windows|mac] → druckt den Ordner.

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PDFIUM_RELEASE = "chromium/8125";
const ASSETS = {
  linux: { file: "pdfium-linux-x64.tgz", sha256: "e1c3ce6e270cb5e0c20816b379ad9f2c1309972697c505f508de92bf5e7d6659", lib: "lib/libpdfium.so" },
  windows: { file: "pdfium-win-x64.tgz", sha256: "9a964261760cff52570aabf038ab346d3a5034dd8b30d0d5fe8861235d356b8b", lib: "bin/pdfium.dll" },
  mac: { file: "pdfium-mac-univ.tgz", sha256: "0cf06803b9a4acc489fc967a1b05990622ca1cf41fa027ff9cc89eeab9b19279", lib: "lib/libpdfium.dylib" },
};

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** Ordner mit Bibliothek und Lizenzen für `target`; lädt nur, wenn noch nicht da */
export async function fetchPdfium(target) {
  const asset = ASSETS[target];
  if (!asset) throw new Error(`unbekanntes Ziel ${target}`);
  const out = path.join(app, "src-tauri", "pdfium", target);
  const stamp = path.join(out, ".stand");
  if (existsSync(stamp) && readFileSync(stamp, "utf8").trim() === `${PDFIUM_RELEASE} ${asset.sha256}`) return out;
  const cache = path.join(os.homedir(), ".cache", "bergwork-projects", "pdfium", PDFIUM_RELEASE.replace("/", "-"));
  mkdirSync(cache, { recursive: true });
  const tgz = path.join(cache, asset.file);
  if (!existsSync(tgz) || sha256(readFileSync(tgz)) !== asset.sha256) {
    const url = `https://github.com/bblanchon/pdfium-binaries/releases/download/${encodeURIComponent(PDFIUM_RELEASE)}/${asset.file}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (sha256(bytes) !== asset.sha256) throw new Error(`${asset.file}: Prüfsumme stimmt nicht`);
    writeFileSync(tgz, bytes);
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const r = spawnSync("tar", ["xzf", tgz, "-C", out, asset.lib, "LICENSE", "licenses"], { stdio: "inherit" });
  if (r.status !== 0) throw new Error("tar fehlgeschlagen");
  // Bibliothek flach in den Ordner, Lizenzen daneben
  const lib = path.join(out, path.basename(asset.lib));
  writeFileSync(lib, readFileSync(path.join(out, asset.lib)));
  rmSync(path.join(out, path.dirname(asset.lib)), { recursive: true, force: true });
  writeFileSync(stamp, `${PDFIUM_RELEASE} ${asset.sha256}\n`);
  return out;
}

/** Tauri-Ressourcen für das Paket: Bibliothek neben das Programm, Lizenzen in einen Unterordner */
export function pdfiumResources(target) {
  const lib = path.basename(ASSETS[target].lib);
  return { [`pdfium/${target}/${lib}`]: lib, [`pdfium/${target}/LICENSE`]: "pdfium-licenses/LICENSE", [`pdfium/${target}/licenses/`]: "pdfium-licenses/" };
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2] ?? (process.platform === "win32" ? "windows" : process.platform === "darwin" ? "mac" : "linux");
  console.log(await fetchPdfium(target));
}
