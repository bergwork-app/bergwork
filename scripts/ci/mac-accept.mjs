// The finished Mac package, installed and used like a person would (desktop-builds.yml, job mac-start).
//   MAC_TOOLS=<folder with mac-smoke and mac-ui> node scripts/ci/mac-accept.mjs <pdf|image|projects> <folder of the package>
// Pictures and element trees go to out/. Any step that fails ends with exit 1, after a last picture.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { acceptProjects } from "./mac-accept-projects.mjs";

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
/** Faults that do not stop the other steps; any of them fails the run at its end. */
const problems = [];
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
    let problem = "";
    // An app that is just starting refuses or knows nothing yet: only the last answer counts
    const value = await Promise.resolve().then(test).catch((error) => { problem = `: ${error.message}`; });
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out: ${what}${problem}`);
    await sleep(300);
  }
}
const uiOf = (pid, ...args) => run(path.join(tools, "mac-ui"), [String(pid), ...args.map(String)]);
const ui = (...args) => uiOf(pids()[0] ?? 0, ...args);
const tree = (name) => writeFileSync(path.join(out, `${kind}-${name}.txt`), ui("tree"));
const open = (...files) => run("/usr/bin/open", ["-a", app, ...files]);
const ended = (seconds = 20) => until("the app has ended", () => !pids().length, seconds);

/** Cmd+Q. A lost key press of the test machine and an app that does not answer look the same: a second try and the front app tell. */
let ignored = 0;
async function quit() {
  ui("key", "cmd+q");
  try { await ended(12); } catch {
    ignored += 1;
    shot("not-ended");
    console.log(`::warning::${kind}: Cmd+Q had no effect for 12 s, in front: ${run("/usr/bin/osascript", ["-e", 'tell application "System Events" to get name of first process whose frontmost is true'], { ok: true })}`);
    ui("key", "cmd+q"); await ended(15);
  }
}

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
    await step("rests when nobody touches it", idle);
    await step("window buttons in place", buttons);
    await step("print dialog", async () => { ui("key", "cmd+p"); await sleep(9000); shot("print"); tree("print"); ui("key", "esc"); await sleep(1500); });
    copyFileSync(file, path.join(out, "letter.pdf"));
    if (!before.equals(readFileSync(file))) throw new Error("The file changed although nothing was saved");
    await step("quit without changes", quit);

    const textOf = () => run("/usr/bin/swift", ["scripts/ci/mac-sample.swift", "--text", file]);
    const edit = async (word) => {
      open(file); await until("a window", () => pids().length && ui("windows")); ui("wait", "Delivered on Monday", 60); await sleep(4000);
      ui("click", "=Edit PDF"); await sleep(3000);
      ui("click", "Delivered on Monday", 1, 2); await sleep(1500);
      ui("key", "cmd+a"); ui("type", word); await sleep(800); shot("typing");
      ui("key", "esc"); await sleep(1500);
      ui("wait", "Unsaved changes", 20); buttons();
    };
    await step("change a text, Cmd+Q asks, Cancel keeps the app", async () => {
      await edit("Delivered on Friday");
      ui("key", "cmd+q"); ui("wait", "=Cancel", 20); shot("question"); tree("question");
      ui("click", "=Cancel"); await sleep(1500);
      if (!pids().length) throw new Error("The app ended although the user cancelled");
      if (!before.equals(readFileSync(file))) throw new Error("The file changed without saving");
    });
    await step("save with Cmd+S into the opened file", async () => {
      ui("key", "cmd+s"); await sleep(5000); shot("saved"); tree("saved");
      await until("the new text in the file", () => textOf().includes("Delivered on Friday"), 40);
      if (textOf().includes("Delivered on Monday\nTotal 240 euros\nSecond")) throw new Error("The old text is still on page 1");
      copyFileSync(file, path.join(out, "letter-saved.pdf"));
    });
    await step("quit after saving", quit);
  },
  async image() {
    const file = path.resolve("picture.png");
    run("/usr/bin/sips", ["-z", "600", "800", "--out", file, "-s", "format", "png", `${app}/Contents/Resources/icon.icns`]);
    await step("open from Finder", async () => { open(file); await until("a window", () => pids().length && ui("windows")); ui("wait", "picture", 60); });
    await sleep(5000); shot("open"); tree("open");
    await step("quit without changes", quit);

    const stroke = () => { ui("click", "Brush (B)"); ui("drag", 420, 500, 980, 640); };
    await step("paint, undo, paint, Cmd+Q asks, Cancel keeps the app", async () => {
      open(file); await until("a window", () => pids().length && ui("windows")); ui("wait", "picture", 60); await sleep(4000);
      stroke(); await sleep(1500); shot("painted"); ui("key", "cmd+z"); await sleep(1500); shot("undone"); stroke(); await sleep(1500);
      ui("key", "cmd+q"); ui("wait", "=Cancel", 20); shot("question"); tree("question");
      ui("click", "=Cancel"); await sleep(1500);
      if (!pids().length) throw new Error("The app ended although the user cancelled");
    });
    const project = `mac-accept-${process.pid}`;
    const saved = () => run("/usr/bin/find", [os.homedir(), "-maxdepth", "5", "-not", "-path", "*/Library/*", "-name", `${project}*`, "-size", "+0"], { ok: true }).split("\n").filter(Boolean)[0];
    await step("save a project through the dialog of the system", async () => {
      ui("key", "cmd+s"); await sleep(4000); shot("save-dialog");
      ui("key", "cmd+a"); ui("type", project); await sleep(500); ui("key", "enter");
      await until("the project file", saved, 40); await sleep(3000); shot("saved");
    });
    await step("quit after saving", quit);
    await step("open the project from Finder", async () => {
      for (let round = 0; round < 6; round += 1) {
        open(saved()); await until("a window", () => pids().length && ui("windows")); ui("wait", project, 60); await sleep(round ? 1500 : 4000);
        if (!round) shot("reopened");
        await quit();
      }
    });
  },
  async projects() {
    await step("first start", async () => { open(); await until("a window", () => pids().length && ui("windows"), 60); ui("wait", "Get started", 60); });
    shot("welcome"); tree("welcome");
    await step("quit", quit);
    await acceptProjects({ idle, buttons, program, out, step, shot, tree, ui, until, pids, ended, quit });
  },
};

/** The installed older version finds the one in the test channel, replaces itself and starts again. The app runs already. */
async function replaceItself() {
  const version = () => run("/usr/bin/plutil", ["-extract", "CFBundleShortVersionString", "raw", `${app}/Contents/Info.plist`]);
  const feed = await (await fetch(`https://updates.bergwork.app/mac/${kind}/test/latest.json`, { cache: "no-store" })).json();
  const before = version(), [old] = pids();
  if (before === feed.version) throw new Error(`Already ${before}: nothing to update to`);
  await step(`${before} downloads ${feed.version}`, async () => {
    await until("the notice", () => ui("wait", "Update ready", 0) || true, 300); shot("update-ready");
  });
  await step("restart into the new version", async () => {
    ui("click", "Update ready"); await until("the question", () => ui("wait", "=Restart now", 0) || true, 20); shot("update-question");
    ui("click", "=Restart now");
    await until("the new process", () => pids().length === 1 && pids()[0] !== old, 90);
    await until("its window", () => ui("windows"), 60);
    await sleep(8000); shot("updated"); tree("updated");
    if (version() !== feed.version) throw new Error(`Still ${version()}`);
    if (pids().length !== 1) throw new Error(`${pids().length} processes run`);
    run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
  });
}

async function update() {
  if (kind === "projects") return acceptProjects({ idle, buttons, program, out, step, shot, tree, ui, until, pids, ended, quit, update: replaceItself, run, uiOf });
  const data = path.join(os.homedir(), `Library/Application Support/app.bergwork.${kind}`);
  mkdirSync(data, { recursive: true });
  writeFileSync(path.join(data, "update.json"), JSON.stringify({ channel: "test" }));
  open(); await until("a window", () => pids().length && ui("windows"), 60);
  await replaceItself();
  await step("quit and start the new version again", async () => { await quit(); open(); await until("a window", () => pids().length && ui("windows"), 60); await sleep(3000); });
  await step("quit", quit);
}

try {
  mkdirSync(out, { recursive: true });
  await step("install from the disk image", install);
  if (process.env.UPDATE === "true") await update();
  else await acceptance();
  if (problems.length) throw new Error(problems.join("; "));
  console.log(`${kind}: ${done.length} steps, all good${ignored ? `, but Cmd+Q was ignored ${ignored} times` : ""}`);
} catch (error) {
  shot("failed");
  try { tree("failed"); } catch { /* not running any more */ }
  console.log(`::error::${kind}, after "${done.at(-1) ?? "nothing"}": ${error.message}`);
  process.exitCode = 1;
}

/** An open app that nobody touches must rest (processor time over ten seconds, in per cent of one core). */
async function idle() {
  const used = () => run("/bin/ps", ["-o", "cputime=", "-p", String(pids()[0])]).split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
  const before = used();
  await sleep(10_000);
  const share = (used() - before) * 10;
  console.log(`    at rest: ${share.toFixed(0)} % of one core`);
  if (share > 25) throw new Error(`The app uses ${share.toFixed(0)} % of a core while nothing happens`);
}

/** The window buttons of the system stand in one row in the middle of the app's own title bar (48 high). */
function buttons() {
  try { console.log(`    window: ${ui("onscreen")}`); } catch { problems.push(`The window is not all on the screen: ${ui("windows")}`); }
  const places = ui("buttons").split("\n").map((line) => line.split(" ").map(Number));
  console.log(`    window buttons: ${JSON.stringify(places)}`);
  if (places.some(([x, y], n) => Math.abs(y - 24) > 2 || Math.abs(x - 25 - n * 20) > 2)) problems.push(`The window buttons are out of place: ${JSON.stringify(places)}`);
}

async function acceptance() {
  await step("light, dark, Finder", () => { process.stdout.write(`${run(path.join(tools, "mac-smoke"), [app, kind], { timeout: 420_000 })}\n`); });
  await scenarios[kind]();
}
