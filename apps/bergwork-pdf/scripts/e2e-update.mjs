// Ende-zu-Ende-Probe des Updates aus der App (docs/bergwork/RELEASE.md, „Start-Tests“): echte Pakete, echter Updater, lokaler
// Update-Server. Die Seite wird nicht über WebDriver gesteuert (am PC fehlt WebKitWebDriver), sondern wie ein Mensch:
// eigenes Xvfb, Bildschirmfoto, Texterkennung (tesseract) findet „Update bereit – neu starten“ und „Jetzt neu
// starten“, xdotool klickt. Geprüft wird von außen: Anfragen am Server, AppImage-Datei, Datenordner, Prozesse, Fenster.
//
// Schritte (am PC; Bauen unter `heavy --exclusive`):
//
//   # 1. Zwei Versionen mit einem Schlüssel bauen (Test: Wegwerf-Schlüssel außerhalb des Repos; der öffentliche
//   #    Schlüssel kommt nur über --config in den Bau, tauri.conf.json bleibt unverändert)
//   node scripts/e2e-update.mjs build 0.1.9-probe --key <schlüssel> --out <ordner außerhalb des Repos>
//   node scripts/e2e-update.mjs build 0.2.0-probe --key <schlüssel> --out <ordner>
//
//   # 2. Linux: alte AppImage → Update finden, „Jetzt neu starten“, neue Version mit „Neu in …“
//   node scripts/e2e-update.mjs linux <ordner>/0.1.9-probe/bergwork-pdf_0.1.9-probe_amd64.AppImage <ordner>/0.2.0-probe
//
//   # 3. Gegenproben: falsch signiert (mit anderem Schlüssel), Paket nach dem Signieren verändert, Platzhalter-Schlüssel
//   node scripts/e2e-update.mjs linux <alte AppImage> <neuer Ordner> --case bad-signature --other-key <anderer schlüssel>
//   node scripts/e2e-update.mjs linux <alte AppImage> <neuer Ordner> --case tampered
//   node scripts/e2e-update.mjs linux <AppImage mit Platzhalter (scripts/probe.mjs)> --case no-key
//
//   # 4. Windows unter wine: alte Version still installieren, neue wie der Updater (/P /UPDATE /R) darüber
//   node scripts/e2e-update.mjs windows <alter Ordner>/…_x64-setup.exe <neuer Ordner> --pubkey <schlüssel>.pub
//
// Mit dem echten Schlüssel (nach Florians Entscheidung A2) baut `scripts/release.mjs … --keep-files --out <tmp>` die
// Pakete; `linux`/`windows` nehmen auch dessen Ordner (latest.json mit den echten Adressen, die Probe biegt sie auf den
// lokalen Server um). `build` ist nur für Testversionen (Suffix, z. B. 0.2.0-probe) und schreibt nie ins Repo.
//
// Umgebung: E2E_OUT (Bericht und Bildschirmfotos, Standard <tmp>/bergwork-pdf-e2e/<fall>), E2E_UPDATE_PORT (47971),
// E2E_KEEP=1 (Temp-Ordner mit Paketkopien stehen lassen). Braucht Xvfb, xdotool, ffmpeg, tesseract (deu), openssl;
// für Windows wine, für `build` die Bau-Umgebung wie scripts/release.mjs (cargo-xwin, makensis für Windows).

import { spawn, spawnSync } from "node:child_process";
import { createHash, createPublicKey, verify as verifySig } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { manifest, packageNames } from "../../../packages/desktop-release/lib.mjs";
import { pdfProduct } from "./release.mjs";

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repo = path.resolve(app, "../..");
const product = pdfProduct();
const STEM = product.stem;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const home = (p) => p && p.replace(/^~(?=$|[\\/])/, os.homedir());

class ProbeError extends Error {}
const fail = (message) => {
  throw new ProbeError(message);
};

function parse(argv, valued) {
  const positional = [];
  const named = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (valued.includes(a)) named[a.slice(2)] = argv[++i];
    else if (a.startsWith("--")) fail(`Unbekannte Option ${a}`);
    else positional.push(a);
  }
  return { positional, named };
}

// ---------------------------------------------------------------- Signaturen (minisign wie tauri-plugin-updater)

/** Prüft eine Tauri-Signatur (`.sig`, Base64 des minisign-Texts) gegen einen öffentlichen Schlüssel (Base64 der `.pub`) */
export function verifySignature(data, signatureB64, pubkeyB64) {
  const lines = (b64) => Buffer.from(b64.trim(), "base64").toString("utf8").split(/\r?\n/).filter(Boolean);
  const pub = Buffer.from(lines(pubkeyB64)[1], "base64");
  const [, sigLine, trusted, globalLine] = lines(signatureB64);
  const sig = Buffer.from(sigLine, "base64");
  if (pub.length !== 42 || sig.length !== 74) return false;
  if (!pub.subarray(2, 10).equals(sig.subarray(2, 10))) return false; // anderer Schlüssel (Key-ID)
  const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: pub.subarray(10).toString("base64url") }, format: "jwk" });
  const algo = sig.subarray(0, 2).toString("latin1");
  const message = algo === "ED" ? createHash("blake2b512").update(data).digest() : data;
  if (!verifySig(null, message, key, sig.subarray(10))) return false;
  const comment = trusted.replace(/^trusted comment: /, "");
  return verifySig(null, Buffer.concat([sig.subarray(10), Buffer.from(comment)]), key, Buffer.from(globalLine, "base64"));
}

function tauriCli() {
  const cli = path.join(repo, "node_modules/@tauri-apps/cli/tauri.js");
  if (!fs.existsSync(cli)) fail(`Tauri-CLI fehlt: ${cli} (npm ci in der Wurzel)`);
  return cli;
}

function readKey(keyPath) {
  const file = path.resolve(home(keyPath ?? ""));
  if (!keyPath || !fs.existsSync(file)) fail(`Schlüssel fehlt: ${keyPath ?? "(--key)"}`);
  if ((fs.statSync(file).mode & 0o077) !== 0) fail(`${file} ist für andere lesbar – chmod 600`);
  if (!path.relative(repo, file).startsWith("..")) fail("Der Schlüssel liegt im Repo – er gehört nach außerhalb.");
  const pubFile = `${file}.pub`;
  if (!fs.existsSync(pubFile)) fail(`Öffentlicher Schlüssel fehlt: ${pubFile}`);
  const passwordFile = `${file}.password`;
  return {
    file,
    pubkey: fs.readFileSync(pubFile, "utf8").trim(),
    env: { TAURI_SIGNING_PRIVATE_KEY: fs.readFileSync(file, "utf8").trim(), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: fs.existsSync(passwordFile) ? fs.readFileSync(passwordFile, "utf8").trim() : "" },
  };
}

/** Datei mit einem (anderen) Schlüssel signieren: Base64-Signatur wie in latest.json. Nichts vom Schlüssel geht in Ausgaben. */
function signWith(keyPath, file) {
  const key = readKey(keyPath);
  const r = spawnSync(process.execPath, [tauriCli(), "signer", "sign", file], { env: { ...process.env, ...key.env }, stdio: "ignore" });
  if (r.status !== 0 || !fs.existsSync(`${file}.sig`)) fail("Signieren mit dem anderen Schlüssel fehlgeschlagen");
  return fs.readFileSync(`${file}.sig`, "utf8").trim();
}

// ---------------------------------------------------------------- build: Testversion mit Schlüssel aus Datei

function build(argv) {
  const { positional, named } = parse(argv, ["--key", "--out", "--targets", "--frontend-dist"]);
  const [version] = positional;
  if (!version || !/^\d+\.\d+\.\d+-[0-9A-Za-z.-]+$/.test(version)) fail("Version mit Suffix angeben, z. B. 0.2.0-probe (Testpakete sehen nie wie ein Release aus).");
  if (!named.out) fail("--out <ordner außerhalb des Repos> fehlt");
  const out = path.resolve(home(named.out));
  if (!path.relative(repo, out).startsWith("..")) fail("--out liegt im Repo – Testpakete gehören nach außerhalb.");
  const key = readKey(named.key);
  const targets = (named.targets ?? "linux,windows").split(",").filter(Boolean);
  const run = (cmd, args, opts) => {
    console.log(`$ ${path.basename(cmd)} ${args.map((a) => (a.length > 80 ? `${a.slice(0, 77)}…` : a)).join(" ")}`);
    const r = spawnSync(cmd, args, { stdio: "inherit", ...opts });
    if (r.status !== 0) fail(`${path.basename(cmd)} endete mit ${r.status ?? r.signal}`);
  };

  // Nur über --config: Version, öffentlicher Schlüssel, eine Adresse, die nirgends hinführt (die Probe setzt
  // BERGWORK_PDF_UPDATE_URL). tauri.conf.json im Repo bleibt, wie sie ist.
  const config = {
    version,
    build: { beforeBuildCommand: "", ...(named["frontend-dist"] ? { frontendDist: path.resolve(app, named["frontend-dist"]) } : {}) },
    bundle: { createUpdaterArtifacts: true },
    plugins: { updater: { pubkey: key.pubkey, endpoints: ["https://127.0.0.1:9/pdf-e2e/{{channel}}/latest.json"] } },
  };
  const env = { ...process.env, ...key.env };
  if (!named["frontend-dist"]) run(product.frontend.cmd, product.frontend.args, { cwd: app });
  const targetDir = process.env.CARGO_TARGET_DIR ? path.resolve(process.env.CARGO_TARGET_DIR) : product.targetDir;
  const outDir = path.join(out, version);
  fs.mkdirSync(outDir, { recursive: true });
  const names = packageNames(STEM, version);
  const platforms = {};
  const collect = (bundleDir, suffix, name, platformKey) => {
    const hits = fs.existsSync(bundleDir) ? fs.readdirSync(bundleDir).filter((f) => f.endsWith(suffix) && f.includes(`_${version}_`)) : [];
    if (!hits.length) fail(`Kein *${suffix} für ${version} in ${bundleDir}`);
    const file = path.join(bundleDir, hits.sort((a, b) => fs.statSync(path.join(bundleDir, b)).mtimeMs - fs.statSync(path.join(bundleDir, a)).mtimeMs)[0]);
    if (!fs.existsSync(`${file}.sig`)) fail(`Signatur fehlt: ${file}.sig`);
    const signature = fs.readFileSync(`${file}.sig`, "utf8").trim();
    fs.copyFileSync(file, path.join(outDir, name));
    fs.writeFileSync(path.join(outDir, `${name}.sig`), signature);
    if (!verifySignature(fs.readFileSync(path.join(outDir, name)), signature, key.pubkey)) fail(`Signatur von ${name} passt nicht zum öffentlichen Schlüssel`);
    platforms[platformKey] = { url: `https://127.0.0.1/pdf-e2e/${encodeURIComponent(name)}`, signature };
    console.log(`  → ${path.join(outDir, name)} (${(fs.statSync(file).size / 1e6).toFixed(1)} MB, Signatur geprüft)`);
  };
  if (targets.includes("linux")) {
    const call = product.tauri("linux", ["--bundles", "appimage", "--config", JSON.stringify(config)]);
    run(call.cmd, call.args, { cwd: app, env });
    collect(path.join(targetDir, "release", "bundle", "appimage"), ".AppImage", names.appimage, "linux-x86_64");
  }
  if (targets.includes("windows")) {
    const call = product.tauri("windows", ["--runner", "cargo-xwin", "--target", "x86_64-pc-windows-msvc", "--bundles", "nsis", "--config", JSON.stringify({ ...config, bundle: { ...config.bundle, targets: ["nsis"] } })]);
    run(call.cmd, call.args, { cwd: app, env });
    collect(path.join(targetDir, "x86_64-pc-windows-msvc", "release", "bundle", "nsis"), "-setup.exe", names.nsis, "windows-x86_64");
  }
  const notes = {
    de: `Testversion ${version} für die Update-Probe.\n- Nur zum Testen, wird nie veröffentlicht.`,
    en: `Test version ${version} for the update probe.\n- For testing only, never published.`,
  };
  const latestPath = path.join(outDir, "latest.json");
  const previous = fs.existsSync(latestPath) ? JSON.parse(fs.readFileSync(latestPath, "utf8")) : null;
  fs.writeFileSync(latestPath, `${JSON.stringify(manifest({ version, notes, date: new Date(), platforms, previous }), null, 2)}\n`);
  console.log(`\n✓ ${version} mit ${path.basename(key.file)} signiert in ${outDir}/ (nur zum Testen, nicht veröffentlichen)`);
}

// ---------------------------------------------------------------- Gemeinsam: Display, Bildschirm, Texterkennung

function need(...tools) {
  for (const t of tools) if (spawnSync("which", [t]).status !== 0) fail(`${t} fehlt`);
}

async function startXvfb(width = 1600, height = 1000) {
  let n = 91;
  while (fs.existsSync(`/tmp/.X11-unix/X${n}`) || fs.existsSync(`/tmp/.X${n}-lock`)) n++;
  const display = `:${n}`;
  const proc = spawn("Xvfb", [display, "-screen", "0", `${width}x${height}x24`, "-nolisten", "tcp"], { stdio: "ignore" });
  for (let i = 0; i < 50 && !fs.existsSync(`/tmp/.X11-unix/X${n}`); i++) await sleep(100);
  return { display, proc, width, height };
}

class Screen {
  constructor(xvfb, out, report) {
    Object.assign(this, { xvfb, out, report });
    this.env = { ...process.env, DISPLAY: xvfb.display };
    delete this.env.WAYLAND_DISPLAY;
  }

  /** Bildschirm als PNG; mit `name` bleibt es als Bildschirmfoto im Bericht */
  grab(name) {
    const file = path.join(this.out, `${name ?? ".grab"}.png`);
    const r = spawnSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "x11grab", "-draw_mouse", "0", "-video_size", `${this.xvfb.width}x${this.xvfb.height}`, "-i", this.xvfb.display, "-frames:v", "1", file]);
    if (r.status !== 0) fail(`Bildschirmfoto: ${r.stderr}`);
    if (name) {
      this.report.screenshots.push(file);
      console.log(`  Bildschirmfoto ${file}`);
    }
    return file;
  }

  /**
   * Wörter mit Lage (Bildschirm-Pixel). `region` `{ x, y, w, h }` (z. B. nur die Titelleiste) liest dreifach
   * vergrößert, sonst doppelt; grau, invertiert (helle Schrift auf dunkel) und wie es ist.
   */
  words(png, region) {
    const all = [];
    const scale = region ? 3 : 2;
    const crop = region ? `crop=${region.w}:${region.h}:${region.x}:${region.y},` : "";
    // Seitensegmentierung 11 (verstreuter Text) für die Titelleiste, 3 (Absätze) für Dialogknöpfe
    for (const [i, [extra, psm]] of [[",negate", "11"], ["", "3"], [",negate", "3"]].entries()) {
      const big = path.join(this.out, `.ocr-${i}.png`);
      spawnSync("ffmpeg", ["-loglevel", "error", "-y", "-i", png, "-vf", `${crop}scale=iw*${scale}:ih*${scale}:flags=lanczos,format=gray${extra}`, big]);
      const r = spawnSync("tesseract", [big, "stdout", "-l", "deu+eng", "--psm", psm, "tsv"], { encoding: "utf8", env: { ...process.env, OMP_THREAD_LIMIT: "1" }, timeout: 60000 });
      for (const line of (r.stdout ?? "").split("\n").slice(1)) {
        const c = line.split("\t");
        if (c.length < 12 || c[0] !== "5" || !c[11].trim()) continue;
        all.push({ pass: i, block: c[2], par: c[3], line: c[4], x: +c[6] / scale + (region?.x ?? 0), y: +c[7] / scale + (region?.y ?? 0), w: +c[8] / scale, h: +c[9] / scale, text: c[11].trim() });
      }
    }
    return all;
  }

  /**
   * Mitte einer Wortfolge (`["Jetzt", "neu", "starten"]`) in `words()`, sonst null. Verglichen wird je erkannter Zeile
   * ohne Leerzeichen und Satzzeichen (die Texterkennung schreibt kleine Schrift gern zusammen: „Neuin“).
   */
  find(words, tokens) {
    const norm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    const wanted = tokens.map(norm).join("");
    const lines = new Map();
    for (const w of words) {
      const key = `${w.pass}/${w.block}/${w.par}/${w.line}`;
      if (!lines.has(key)) lines.set(key, []);
      lines.get(key).push(w);
    }
    for (const line of lines.values()) {
      let text = "";
      const owner = [];
      for (const w of line) {
        const n = norm(w.text);
        text += n;
        for (let i = 0; i < n.length; i++) owner.push(w);
      }
      const at = text.indexOf(wanted);
      if (at < 0) continue;
      const run = [...new Set(owner.slice(at, at + wanted.length))];
      const x0 = Math.min(...run.map((w) => w.x));
      const x1 = Math.max(...run.map((w) => w.x + w.w));
      const y0 = Math.min(...run.map((w) => w.y));
      const y1 = Math.max(...run.map((w) => w.y + w.h));
      return { x: Math.round((x0 + x1) / 2), y: Math.round((y0 + y1) / 2), text: line.map((w) => w.text).join(" ") };
    }
    return null;
  }

  /** `alternatives`: Wortfolgen (Deutsch, Englisch – je nach Sprache der Oberfläche) */
  async waitText(what, alternatives, timeout, options = {}) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const png = this.grab();
      const words = this.words(png, options.region);
      const hit = alternatives.map((tokens) => this.find(words, tokens)).find(Boolean);
      if (hit) return { ...hit, png };
      await sleep(1000);
    }
    fail(`Zeitüberschreitung: ${what} nicht auf dem Bildschirm`);
  }

  keep(png, name) {
    const file = path.join(this.out, `${name}.png`);
    fs.copyFileSync(png, file);
    this.report.screenshots.push(file);
    console.log(`  Bildschirmfoto ${file}`);
  }

  click({ x, y }) {
    spawnSync("xdotool", ["mousemove", String(x), String(y), "click", "1"], { env: this.env });
    // Maus wegnehmen (Tooltips)
    spawnSync("xdotool", ["mousemove", "5", String(this.xvfb.height - 5)], { env: this.env });
  }

  windows(name = "berg:work PDF") {
    const r = spawnSync("xdotool", ["search", "--onlyvisible", "--name", name], { env: this.env, encoding: "utf8" });
    return (r.stdout ?? "").split("\n").filter(Boolean).map((id) => spawnSync("xdotool", ["getwindowname", id], { env: this.env, encoding: "utf8" }).stdout.trim());
  }
}

/** „Update bereit – neu starten“ in der Titelleiste (Deutsch oder Englisch) */
const READY = [["Update", "bereit"], ["Update", "ready"]];
/** Streifen mit der Titelleiste (die App öffnet mittig, 1440 × 900 auf 1600 × 1000) */
const TITLE_BAR = { x: 0, y: 0, w: 1600, h: 160 };
/** Mitte des Fensters, wo die Dialoge stehen */
const DIALOG = { x: 400, y: 250, w: 800, h: 500 };
/** Info-Knopf („Über“) rechts in der Titelleiste und sein Menü (Fenster 1440 × 900 mittig; das Menü öffnet je nach Breite nach links oder rechts) */
const ABOUT_BUTTON = { x: 1321, y: 71 };
const MENU = { x: 1040, y: 90, w: 500, h: 130 };

async function waitFor(what, fn, timeout = 30000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await sleep(500);
  }
  fail(`Zeitüberschreitung: ${what}${last instanceof Error ? ` (${last.message})` : ""}`);
}

// ---------------------------------------------------------------- HTTPS-Update-Server mit eigener Test-CA

function certificates(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const ssl = (...a) => {
    const r = spawnSync("openssl", a, { cwd: dir, encoding: "utf8" });
    if (r.status !== 0) fail(`openssl ${a[0]}: ${r.stderr}`);
  };
  ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "2", "-subj", "/CN=bergwork-pdf-e2e-ca", "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign,cRLSign");
  ssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", "server.key", "-out", "server.csr", "-subj", "/CN=127.0.0.1");
  fs.writeFileSync(path.join(dir, "ext.cnf"), "subjectAltName=IP:127.0.0.1,DNS:localhost\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\nkeyUsage=digitalSignature,keyEncipherment\n");
  ssl("x509", "-req", "-in", "server.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", "server.pem", "-days", "2", "-extfile", "ext.cnf");
  // Systemzertifikate + Test-CA (der Updater nutzt rustls, liest SSL_CERT_FILE)
  const system = ["/etc/ssl/certs/ca-certificates.crt", "/etc/ssl/cert.pem"].find((f) => fs.existsSync(f));
  const bundle = path.join(dir, "bundle.pem");
  fs.writeFileSync(bundle, `${system ? fs.readFileSync(system, "utf8") : ""}\n${fs.readFileSync(path.join(dir, "ca.pem"), "utf8")}`);
  return { key: fs.readFileSync(path.join(dir, "server.key")), cert: fs.readFileSync(path.join(dir, "server.pem")), bundle };
}

/** `files`: Name → Pfad; `latest`: Manifest (Adressen werden auf diesen Server gesetzt) oder null (404) */
function serveUpdates(tls, port, latest, files, report) {
  const base = `https://127.0.0.1:${port}`;
  const local = latest && {
    ...latest,
    platforms: Object.fromEntries(Object.entries(latest.platforms).map(([k, v]) => [k, { ...v, url: `${base}/${encodeURIComponent(path.basename(decodeURIComponent(new URL(v.url).pathname)))}` }])),
  };
  const server = https.createServer({ key: tls.key, cert: tls.cert }, (req, res) => {
    const name = decodeURIComponent(new URL(req.url, base).pathname.slice(1));
    const entry = { at: Date.now(), request: `${req.method} /${name}`, status: 0, sent: 0 };
    report.requests.push(entry);
    if (name === "latest.json" && local) {
      entry.status = 200;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(local));
      return;
    }
    const file = files[name];
    if (!file) {
      entry.status = 404;
      res.writeHead(404).end();
      return;
    }
    entry.status = 200;
    const size = fs.statSync(file).size;
    res.writeHead(200, { "content-type": "application/octet-stream", "content-length": size });
    const stream = fs.createReadStream(file);
    stream.on("data", (chunk) => {
      entry.sent += chunk.length;
    });
    res.on("finish", () => {
      entry.done = entry.sent === size;
    });
    stream.pipe(res);
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, url: `${base}/latest.json` })));
}

function writeReport(out, report) {
  fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, (k, v) => (k === "at" ? new Date(v).toISOString() : v), 2));
}

// ---------------------------------------------------------------- linux: AppImage alt → neu

/** Prozesse dieses Laufs (die App, ihre WebKit-Prozesse, die vom Updater neu gestartete App) über eine Umgebungsmarke */
function runProcesses(tag) {
  const pids = [];
  for (const pid of fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p))) {
    try {
      if (fs.readFileSync(`/proc/${pid}/environ`, "utf8").includes(`BERGWORK_PDF_E2E_RUN=${tag}\0`)) pids.push(Number(pid));
    } catch {
      /* beendet oder fremd */
    }
  }
  return pids;
}

function appPids(tag) {
  return runProcesses(tag).filter((pid) => {
    try {
      return fs.readFileSync(`/proc/${pid}/comm`, "utf8").trim().startsWith("bergwork-pdf") && !/\.AppImage( \(deleted\))?$/.test(fs.readlinkSync(`/proc/${pid}/exe`));
    } catch {
      return false;
    }
  });
}

async function linux(argv) {
  const { positional, named } = parse(argv, ["--case", "--other-key"]);
  const [oldImageArg, newDirArg] = positional;
  const kase = named.case ?? "update";
  if (!["update", "bad-signature", "tampered", "no-key"].includes(kase)) fail(`Unbekannter Fall ${kase}`);
  const oldImage = oldImageArg && path.resolve(oldImageArg);
  const newDir = newDirArg && path.resolve(newDirArg);
  if (!oldImage || !fs.existsSync(oldImage)) fail("Alte AppImage fehlt");
  if (kase !== "no-key" && (!newDir || !fs.existsSync(path.join(newDir, "latest.json")))) fail("Ordner mit latest.json der neuen Version fehlt");
  if (kase === "bad-signature" && !named["other-key"]) fail("--other-key <schlüssel> für bad-signature");
  need("Xvfb", "xdotool", "ffmpeg", "tesseract", "openssl");

  const out = path.resolve(process.env.E2E_OUT ?? path.join(os.tmpdir(), "bergwork-pdf-e2e", kase));
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bwpdf-e2e-"));
  const latest = newDir ? JSON.parse(fs.readFileSync(path.join(newDir, "latest.json"), "utf8")) : null;
  const report = { case: kase, oldImage, newDir, newVersion: latest?.version, steps: [], requests: [], screenshots: [], ok: false };
  const log = (msg) => {
    report.steps.push(msg);
    console.log(`• ${msg}`);
  };
  const installed = path.join(tmp, "Applications", `${STEM}.AppImage`);
  const userHome = path.join(tmp, "home");
  const dataDir = path.join(userHome, ".local/share", "app.bergwork.pdf");
  let xvfb;
  let server;
  let appProc;

  try {
    fs.mkdirSync(path.dirname(installed), { recursive: true });
    fs.mkdirSync(userHome, { recursive: true });
    fs.copyFileSync(oldImage, installed);
    fs.chmodSync(installed, 0o755);
    fs.copyFileSync(path.join(app, "scripts/fixtures/smoke.pdf"), path.join(userHome, "beispiel.pdf"));
    const installedSha = sha(installed);
    log(`Alte AppImage „installiert“ (ohne root): ${installed}`);

    // Was der Server ausliefert
    const files = {};
    let served = latest && JSON.parse(JSON.stringify(latest));
    const linuxKey = latest && (latest.platforms["linux-x86_64-appimage"] ? "linux-x86_64-appimage" : "linux-x86_64");
    const newName = latest && path.basename(decodeURIComponent(new URL(latest.platforms[linuxKey].url).pathname));
    if (latest) {
      files[newName] = path.join(newDir, newName);
      if (kase === "tampered") {
        // ein Byte hinter dem ELF-Kopf geändert, Signatur bleibt die des echten Pakets
        const copy = path.join(tmp, newName);
        fs.copyFileSync(files[newName], copy);
        const fd = fs.openSync(copy, "r+");
        const b = Buffer.alloc(1);
        fs.readSync(fd, b, 0, 1, 4096);
        b[0] ^= 0xff;
        fs.writeSync(fd, b, 0, 1, 4096);
        fs.closeSync(fd);
        files[newName] = copy;
        log(`Paket nach dem Signieren verändert (1 Byte), Signatur unverändert`);
      }
      if (kase === "bad-signature") {
        const copy = path.join(tmp, "anders", newName);
        fs.mkdirSync(path.dirname(copy));
        fs.copyFileSync(files[newName], copy);
        const signature = signWith(named["other-key"], copy);
        for (const k of Object.keys(served.platforms)) if (k.startsWith("linux-")) served.platforms[k].signature = signature;
        log(`Paket unverändert, Signatur mit anderem Schlüssel (${path.basename(named["other-key"])})`);
      }
    } else served = null;

    const tls = certificates(path.join(tmp, "tls"));
    const port = Number(process.env.E2E_UPDATE_PORT ?? 47971);
    ({ server } = await serveUpdates(tls, port, served, files, report));
    log(`Update-Server https://127.0.0.1:${port}/latest.json → ${latest ? latest.version : "(kein Manifest)"}`);

    xvfb = await startXvfb();
    const screen = new Screen(xvfb, out, report);
    const tag = path.basename(tmp);
    const env = {
      ...screen.env,
      HOME: userHome,
      XDG_CONFIG_HOME: path.join(userHome, ".config"),
      XDG_DATA_HOME: path.join(userHome, ".local/share"),
      XDG_CACHE_HOME: path.join(userHome, ".cache"),
      LANG: "de_DE.UTF-8",
      LANGUAGE: "de",
      BERGWORK_PDF_UPDATE_URL: `https://127.0.0.1:${port}/latest.json`,
      SSL_CERT_FILE: tls.bundle,
      BERGWORK_PDF_E2E_RUN: tag,
      NO_AT_BRIDGE: "1",
    };
    const appLog = fs.openSync(path.join(out, "app.log"), "a");
    appProc = spawn(installed, [path.join(userHome, "beispiel.pdf")], { env, cwd: userHome, stdio: ["ignore", appLog, appLog], detached: true });
    appProc.unref();
    const startedAt = Date.now();
    await waitFor("Fenster der alten Version", () => screen.windows().length > 0, 90000);
    log(`Fenster: ${screen.windows().join(" | ")}`);
    await sleep(4000);
    screen.grab("0-alte-version");
    const packageServed = () => report.requests.find((r) => r.request === `GET /${newName}` && r.done);

    if (kase === "no-key") {
      await sleep(Math.max(0, 45000 - (Date.now() - startedAt)));
      if (report.requests.length) fail(`Netzabfragen trotz Platzhalter-Schlüssel: ${report.requests.map((r) => r.request).join(", ")}`);
      if (!appPids(tag).length || !screen.windows().length) fail("App läuft nicht mehr");
      log("45 s nach dem Start (erste Prüfung wäre nach 20 s): keine einzige Anfrage am Update-Server, App läuft");
      screen.click(ABOUT_BUTTON);
      const why = await screen.waitText("„Updates sind noch nicht eingerichtet“", [["Updates", "sind", "noch", "nicht"], ["Updates", "are", "not", "set"]], 20000, { region: MENU });
      log(`Info-Menü: „${why.text}“ statt „Nach Updates suchen …“`);
      screen.keep(why.png, "1-ohne-schluessel-info-menue");
      report.ok = true;
      return report;
    }

    // 1. Die App fragt nach 20 s still, lädt das Paket und prüft die Signatur
    await waitFor("Abfrage latest.json", () => report.requests.some((r) => r.request === "GET /latest.json"), 60000);
    log(`latest.json abgefragt ${((report.requests[0].at - startedAt) / 1000).toFixed(0)} s nach dem Start`);
    await waitFor("Paket vollständig geladen", packageServed, 120000);
    log(`Paket ${newName} vollständig ausgeliefert (${(packageServed().sent / 1e6).toFixed(1)} MB)`);

    if (kase !== "update") {
      await sleep(12000);
      const png = screen.grab();
      const ready = READY.map((t) => screen.find(screen.words(png, TITLE_BAR), t)).find(Boolean);
      if (ready) fail(`Update trotz ${kase} als bereit gemeldet`);
      log("Nach der stillen Prüfung: kein „Update bereit“ in der Titelleiste");
      // Positiver Beleg: „Nach Updates suchen …“ von Hand – die App lädt erneut und sagt, warum nicht
      const before = report.requests.length;
      screen.click(ABOUT_BUTTON);
      const entry = await screen.waitText("„Nach Updates suchen …“", [["Nach", "Updates", "suchen"], ["Check", "for", "updates"]], 20000, { region: MENU });
      screen.click(entry);
      const error = await screen.waitText("Dialog „Update nicht möglich“", [["Update", "nicht"], ["Update", "not", "possible"]], 120000, { region: DIALOG });
      const reason = screen.words(error.png, DIALOG).filter((w) => w.pass === 0);
      const lines = [...new Set(reason.map((w) => `${w.block}/${w.par}/${w.line}`))].map((k) => reason.filter((w) => `${w.block}/${w.par}/${w.line}` === k).map((w) => w.text).join(" "));
      report.rejection = lines.filter((l) => /fehlgeschlagen|signatur|signature|verif/i.test(l));
      log(`Von Hand gesucht: Paket erneut geladen (${report.requests.slice(before).filter((r) => r.done).length}×), Dialog „Update nicht möglich“: ${report.rejection.join(" ") || "(Text nicht gelesen)"}`);
      screen.keep(error.png, `1-abgelehnt-${kase}`);
      if (!appPids(tag).length || !screen.windows().length) fail("App läuft nicht mehr");
      if (sha(installed) !== installedSha) fail("AppImage-Datei wurde verändert");
      if (fs.existsSync(path.join(dataDir, "update-notice.json")) || fs.existsSync(path.join(dataDir, "update-backups"))) fail("Update-Hinweis oder Sicherung angelegt");
      log("Update abgelehnt: AppImage unverändert, keine Sicherung, kein Hinweis, App läuft weiter");
      report.ok = true;
      return report;
    }

    // 2. Titelleiste „Update bereit – neu starten“ → Dialog → „Jetzt neu starten“
    const ready = await screen.waitText("„Update bereit“", READY, 60000, { region: TITLE_BAR });
    log(`Titelleiste: „${ready.text} …“ bei ${ready.x},${ready.y}`);
    screen.keep(ready.png, "1-update-bereit");
    screen.click(ready);
    const restart = await screen.waitText("„Jetzt neu starten“", [["Jetzt", "neu", "starten"], ["Restart", "now"]], 30000, { region: DIALOG });
    log("Dialog mit den Versionshinweisen offen");
    screen.keep(restart.png, "2-update-dialog");
    const oldPids = appPids(tag);
    const restartRequests = report.requests.length;
    screen.click(restart);
    log("„Jetzt neu starten“ geklickt (Beenden wie Strg+Q, Installieren beim Beenden)");

    // 3. Installiert, gesichert, neu gestartet
    const newSha = sha(files[newName]);
    await waitFor("AppImage ersetzt", () => sha(installed) === newSha, 90000);
    log("AppImage-Datei ist jetzt die neue Version (SHA-256 gleich dem Paket)");
    const backups = path.join(dataDir, "update-backups");
    const oldVersion = path.basename(oldImage).split("_")[1];
    const backup = await waitFor("Sicherung", () => fs.existsSync(backups) && fs.readdirSync(backups).find((d) => d.startsWith(`${oldVersion}-${latest.version}-`)), 30000);
    log(`Sicherung update-backups/${backup}: ${fs.readdirSync(path.join(backups, backup)).join(", ") || "(leer)"}`);
    await waitFor("neu gestartete App", () => appPids(tag).some((p) => !oldPids.includes(p)) && screen.windows().length > 0, 90000);
    await waitFor("Hinweis übernommen", () => !fs.existsSync(path.join(dataDir, "update-notice.json")), 60000);
    log(`Neue App läuft (pid ${appPids(tag).filter((p) => !oldPids.includes(p)).join(", ")}), Fenster: ${screen.windows().join(" | ")}`);
    if (oldPids.some((p) => appPids(tag).includes(p))) fail("Alter Programmprozess läuft noch");
    const notice = await screen.waitText(`„Neu in ${latest.version}“`, [["Neu", "in", latest.version], ["New", "in", latest.version]], 60000, { region: TITLE_BAR });
    log(`Titelleiste: „${notice.text}“`);
    // Das beim Beenden offene Dokument kommt in der neuen Version wieder (Fenstertitel „beispiel.pdf — …“)
    await waitFor("Dokument wieder offen", () => screen.windows().some((n) => n.includes("beispiel.pdf")), 60000);
    await sleep(3000);
    log(`Dokument wieder offen: ${screen.windows().join(" | ")}`);
    screen.grab("3-neu-in-version");
    screen.click(notice);
    const noticeDialog = await screen.waitText("Dialog „Aktualisiert auf …“", [["Aktualisiert", "auf"], ["Updated", "to"]], 30000, { region: DIALOG });
    screen.keep(noticeDialog.png, "4-hinweis-dialog");
    log("Hinweis-Dialog „Aktualisiert auf …“ mit den Versionshinweisen");

    // 4. Die neue Version fragt selbst wieder nach 20 s und findet nichts Neueres
    await waitFor("erneute Abfrage der neuen Version", () => report.requests.slice(restartRequests).some((r) => r.request === "GET /latest.json"), 60000);
    await sleep(8000);
    const downloads = report.requests.slice(restartRequests).filter((r) => r.request !== "GET /latest.json");
    if (downloads.length) fail(`Neue Version lädt noch einmal: ${downloads.map((r) => r.request).join(", ")}`);
    log("Neue Version fragt erneut, lädt nichts (aktuell)");
    report.ok = true;
    return report;
  } catch (error) {
    report.error = error instanceof ProbeError ? error.message : String(error?.stack ?? error);
    if (xvfb) new Screen(xvfb, out, report).grab("fehler");
    throw error;
  } finally {
    const tag = path.basename(tmp);
    for (const pid of runProcesses(tag)) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        /* weg */
      }
    }
    await sleep(1500);
    for (const pid of runProcesses(tag)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* weg */
      }
    }
    server?.close();
    xvfb?.proc.kill();
    for (const f of fs.readdirSync(out).filter((f) => f.startsWith(".ocr-") || f === ".grab.png")) fs.rmSync(path.join(out, f), { force: true });
    if (process.env.E2E_KEEP !== "1") {
      spawnSync("fusermount", ["-uz", path.join(tmp)], { stdio: "ignore" });
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    writeReport(out, report);
  }
}

// ---------------------------------------------------------------- windows: NSIS unter wine wie der Updater

async function windows(argv) {
  const { positional, named } = parse(argv, ["--pubkey", "--other-pubkey"]);
  const [oldSetupArg, newDirArg] = positional;
  const oldSetup = oldSetupArg && path.resolve(oldSetupArg);
  const newDir = newDirArg && path.resolve(newDirArg);
  if (!oldSetup || !fs.existsSync(oldSetup)) fail("Altes Setup fehlt");
  if (!newDir || !fs.existsSync(path.join(newDir, "latest.json"))) fail("Ordner mit latest.json der neuen Version fehlt");
  need("wine", "Xvfb", "ffmpeg");
  const latest = JSON.parse(fs.readFileSync(path.join(newDir, "latest.json"), "utf8"));
  const entry = latest.platforms["windows-x86_64-nsis"] ?? latest.platforms["windows-x86_64"];
  if (!entry) fail("latest.json ohne Windows-Paket");
  const newSetup = path.join(newDir, path.basename(decodeURIComponent(new URL(entry.url).pathname)));
  const out = path.resolve(process.env.E2E_OUT ?? path.join(os.tmpdir(), "bergwork-pdf-e2e", "windows"));
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const report = { case: "windows", oldSetup, newSetup, newVersion: latest.version, steps: [], requests: [], screenshots: [], ok: false };
  const log = (msg) => {
    report.steps.push(msg);
    console.log(`• ${msg}`);
  };
  // Unter wine hält die NSIS-Vorlage ein „/p…“ im Pfad des Setups für den Schalter /P (Befund vom 19.11.2026)
  const tmp = fs.mkdtempSync("/tmp/bwe2e-");
  let xvfb;
  const wineEnv = () => ({ ...process.env, DISPLAY: xvfb.display, WINEPREFIX: path.join(tmp, "wine"), WINEDEBUG: "-all", WINEDLLOVERRIDES: "mscoree,mshtml=", LANG: "de_DE.UTF-8" });
  try {
    // Signatur wie die App sie prüft
    if (named.pubkey) {
      const pub = fs.readFileSync(home(named.pubkey), "utf8").trim();
      if (!verifySignature(fs.readFileSync(newSetup), entry.signature, pub)) fail("Signatur des neuen Setups passt nicht zum öffentlichen Schlüssel");
      log("Signatur des neuen Setups gegen den öffentlichen Schlüssel geprüft (minisign wie tauri-plugin-updater): gültig");
      if (named["other-pubkey"] && verifySignature(fs.readFileSync(newSetup), entry.signature, fs.readFileSync(home(named["other-pubkey"]), "utf8").trim())) fail("Signatur gilt auch für den anderen Schlüssel");
      if (named["other-pubkey"]) log("… gegen einen anderen Schlüssel: ungültig");
    }
    fs.copyFileSync(oldSetup, path.join(tmp, "alt.exe"));
    fs.copyFileSync(newSetup, path.join(tmp, "neu.exe"));
    xvfb = await startXvfb(1024, 768);
    const screen = new Screen(xvfb, out, report);
    const wine = (args, timeout = 300000) => spawnSync("wine", args, { env: wineEnv(), cwd: tmp, encoding: "utf8", timeout });
    spawnSync("wineboot", ["-i"], { env: wineEnv(), stdio: "ignore", timeout: 300000 });
    const local = () => {
      const users = path.join(tmp, "wine/drive_c/users");
      const user = fs.readdirSync(users).find((u) => fs.existsSync(path.join(users, u, "AppData/Local/bergwork PDF")));
      return user ? path.join(users, user, "AppData/Local/bergwork PDF") : null;
    };
    const version = () => {
      const r = wine(["reg", "query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\bergwork PDF", "/v", "DisplayVersion"], 60000);
      return /DisplayVersion\s+REG_SZ\s+(\S+)/.exec(r.stdout ?? "")?.[1] ?? null;
    };
    // Das Setup lädt WebView2, wenn die Registry keins kennt, und bricht ohne Netz still ab (Code 2). Unter wine gibt
    // es kein WebView2: ein Eintrag als Attrappe, damit Installation und Update laufen (die App selbst startet unter
    // wine darum nicht – das zeigt nur echtes Windows).
    wine(["reg", "add", "HKCU\\SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}", "/v", "pv", "/t", "REG_SZ", "/d", "130.0.0.0", "/f"], 60000);
    log("wine: WebView2 per Registry-Eintrag vorgetäuscht (Attrappe, kein Download)");
    const r1 = wine(["alt.exe", "/S"]);
    if (r1.status !== 0 || !local()) fail(`Stille Installation der alten Version fehlgeschlagen (${r1.status})`);
    const oldExe = sha(path.join(local(), "bergwork-pdf.exe"));
    const oldVersion = version();
    log(`Alte Version still installiert: ${path.relative(path.join(tmp, "wine/drive_c"), local())}, DisplayVersion ${oldVersion}`);

    // Wie der Updater (installMode passive): /P /UPDATE /R, ohne Fragen, mit Fortschritt
    const proc = spawn("wine", ["neu.exe", "/P", "/UPDATE", "/R"], { env: wineEnv(), cwd: tmp, stdio: "ignore" });
    await sleep(2500);
    screen.grab("1-update-passiv");
    const exit = await new Promise((resolve) => {
      const t = setTimeout(() => resolve("timeout"), 300000);
      proc.on("exit", (code) => {
        clearTimeout(t);
        resolve(code);
      });
    });
    if (exit !== 0) fail(`Setup /P /UPDATE endete mit ${exit}`);
    await sleep(3000);
    screen.grab("2-nach-update");
    const newVersion = version();
    const newExe = sha(path.join(local(), "bergwork-pdf.exe"));
    if (newVersion !== latest.version) fail(`DisplayVersion nach dem Update: ${newVersion}`);
    if (newExe === oldExe) fail("bergwork-pdf.exe unverändert");
    const startMenu = spawnSync("find", [path.join(tmp, "wine/drive_c"), "-iname", "bergwork PDF.lnk"], { encoding: "utf8" }).stdout.trim().split("\n").filter(Boolean);
    log(`Update über die bestehende Installation: gleicher Ordner, DisplayVersion ${oldVersion} → ${newVersion}, Programm ersetzt, Verknüpfungen ${startMenu.length}`);
    report.ok = true;
    return report;
  } finally {
    if (xvfb) spawnSync("wineserver", ["-k"], { env: wineEnv(), stdio: "ignore" });
    xvfb?.proc.kill();
    if (process.env.E2E_KEEP !== "1") fs.rmSync(tmp, { recursive: true, force: true });
    writeReport(out, report);
  }
}

// ---------------------------------------------------------------- Aufruf

const COMMANDS = { build, linux, windows };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2);
  if (!COMMANDS[command]) {
    console.error("Aufruf: node scripts/e2e-update.mjs build|linux|windows … (Kopf der Datei)");
    process.exit(2);
  }
  Promise.resolve()
    .then(() => COMMANDS[command](rest))
    .then((report) => {
      if (report) console.log(report.ok ? `✓ Update-Probe ${report.case} bestanden` : `✗ Update-Probe ${report.case} fehlgeschlagen`);
      process.exit(report && !report.ok ? 1 : 0);
    })
    .catch((error) => {
      console.error(error instanceof ProbeError ? `✗ ${error.message}` : error);
      process.exit(1);
    });
}
