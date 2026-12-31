// The finished Mac package, installed and used like a person would (desktop-builds.yml, job mac-start).
//   MAC_TOOLS=<folder with mac-smoke and mac-ui> node scripts/ci/mac-accept.mjs <pdf|image|projects> <folder of the package>
// Pictures and element trees go to out/. Any step that fails ends with exit 1, after a last picture.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [kind, folder] = process.argv.slice(2);
const tools = process.env.MAC_TOOLS;
const out = path.resolve("out");
const names = { pdf: "bergwork PDF", image: "bergwork Image", projects: "bergwork Projects" };
const app = `/Applications/${names[kind]}.app`;
const program = `${app}/Contents/MacOS/bergwork-${kind}`;

function run(cmd, args, { ok = false, ...options } = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 300_000, maxBuffer: 64e6, ...options });
  if (!ok && r.status !== 0) throw new Error(`${path.basename(cmd)} ${args.join(" ").slice(0, 200)}: ${(r.stderr || r.stdout || String(r.error ?? r.signal)).trim().slice(-600)}`);
  return r.stdout?.trim() ?? "";
}
const done = [];
async function step(name, work) {
  const start = Date.now();
  const result = await work();
  done.push(name);
  console.log(`ok  ${name} (${((Date.now() - start) / 1000).toFixed(1)} s)`);
  return result;
}
let shots = 0;
const shot = (name) => run("/usr/sbin/screencapture", ["-x", path.join(out, `${kind}-${String(++shots).padStart(2, "0")}-${name}.png`)], { ok: true });

/** The running app: found by its program, so it does not matter who started it. */
const pids = () => run("/usr/bin/pgrep", ["-f", `^${program}`], { ok: true }).split("\n").filter(Boolean).map(Number);
async function until(what, test, seconds = 30) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await sleep(300);
  }
}
const ui = (...args) => run(path.join(tools, "mac-ui"), [String(pids()[0] ?? 0), ...args.map(String)]);
const tree = (name) => writeFileSync(path.join(out, `${kind}-${name}.txt`), ui("tree"));
const open = (...files) => run("/usr/bin/open", ["-a", app, ...files]);
const ended = (seconds = 20) => until("the app has ended", () => !pids().length, seconds);

async function install() {
  const dmg = path.join(folder, readdirSync(folder).find((name) => name.endsWith(".dmg")));
  mkdirSync("disk", { recursive: true });
  run("/usr/bin/hdiutil", ["attach", dmg, "-nobrowse", "-readonly", "-mountpoint", path.resolve("disk")]);
  if (!existsSync("disk/Applications")) throw new Error("The disk image has no link to the Applications folder");
  run("/usr/bin/ditto", [`disk/${names[kind]}.app`, app]);
  run("/usr/bin/hdiutil", ["detach", path.resolve("disk")]);
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
  const archs = run("/usr/bin/lipo", ["-archs", program]).split(" ").sort().join();
  if (archs !== "arm64,x86_64") throw new Error(`Built for ${archs}`);
}

const scenarios = {
  async pdf() {
    const file = path.resolve("letter.pdf");
    run("/usr/bin/swift", ["scripts/ci/mac-sample.swift", file]);
    const before = readFileSync(file);
    await step("open from Finder", async () => { open(file); await until("a window", () => pids().length && ui("windows")); ui("wait", "letter.pdf", 60); });
    await sleep(6000); shot("open"); tree("open");
    await step("print dialog", async () => { ui("key", "cmd+p"); await sleep(9000); shot("print"); tree("print"); ui("key", "esc"); await sleep(1500); });
    copyFileSync(file, path.join(out, "letter.pdf"));
    if (!before.equals(readFileSync(file))) throw new Error("The file changed although nothing was saved");
    await step("quit without changes", async () => { ui("key", "cmd+q"); await ended(); });
  },
  async image() {
    const file = path.resolve("picture.png");
    run("/usr/bin/sips", ["-z", "600", "800", "--out", file, "-s", "format", "png", `${app}/Contents/Resources/icon.icns`]);
    await step("open from Finder", async () => { open(file); await until("a window", () => pids().length && ui("windows")); ui("wait", "picture", 60); });
    await sleep(5000); shot("open"); tree("open");
    await step("quit without changes", async () => { ui("key", "cmd+q"); await ended(); });
  },
  async projects() {
    await step("first start", async () => { open(); await until("a window", () => pids().length && ui("windows"), 60); ui("wait", "Get started", 60); });
    shot("welcome"); tree("welcome");
    await step("quit", async () => { ui("key", "cmd+q"); await ended(); });
  },
};

try {
  mkdirSync(out, { recursive: true });
  await step("install from the disk image", install);
  await step("light, dark, Finder", () => { process.stdout.write(`${run(path.join(tools, "mac-smoke"), [app, kind], { timeout: 420_000 })}\n`); });
  await scenarios[kind]();
  console.log(`${kind}: ${done.length} steps, all good. Package ${statSync(path.join(folder, readdirSync(folder)[0])).size} bytes`);
} catch (error) {
  shot("failed");
  try { tree("failed"); } catch { /* not running any more */ }
  console.log(`::error::${kind}, after "${done.at(-1) ?? "nothing"}": ${error.message}`);
  process.exitCode = 1;
}
