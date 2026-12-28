// The shared addition to the Windows installers (nsis/): waits for files in use instead of stopping at NSIS's question. How it
// behaves can only be seen on Windows; here the parts that would undo it quietly, and makensis where it is installed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const nsis = path.join(repo, "packages/desktop-release/nsis");
const read = (name) => readFileSync(path.join(nsis, name), "utf8");
const code = (name) => read(name).split("\n").map((line) => line.replace(/\s;.*$|^;.*$/, "")).join("\n");

test("berg:work PDF and Image use the shared hooks under their own names", () => {
  for (const [app, name] of [["pdf", "berg:work PDF"], ["image", "berg:work Image"]]) {
    const tauri = path.join(repo, `apps/bergwork-${app}/src-tauri`);
    const conf = JSON.parse(readFileSync(path.join(tauri, "tauri.conf.json"), "utf8"));
    assert.equal(path.resolve(tauri, conf.bundle.windows.nsis.installerHooks), path.join(nsis, `${app}.nsh`), app);
    assert.match(code(`${app}.nsh`), new RegExp(`^\\ufeff?!define BW_APP "${name}"\\n!include "\\$\\{__FILEDIR__\\}/hooks.nsh"`), app);
    // The pages say berg:work; the product name (folder, registry) must not have the colon.
    assert.match(conf.productName, /^bergwork /, app);
  }
});

test("only texts and waiting: names in paths and the registry stay as installed versions know them", () => {
  assert.doesNotMatch(code("hooks.nsh") + code("wait-for-files.nsh"), /^\s*(Name|InstallDir|BrandingText|!define\s+(PRODUCTNAME|UNINSTKEY|MANUPRODUCTKEY|BUNDLEID))\b/m);
  const text = code("hooks.nsh");
  for (const [, name] of text.matchAll(/\$\((bw\w+)\)/g)) {
    const file = name === "bwFilesBusy" ? code("wait-for-files.nsh") : text;
    for (const language of [1031, 1033]) assert.match(file, new RegExp(`^LangString ${name} ${language} "`, "m"), `${name} ${language}`);
  }
});

test("hook files are UTF-8 with BOM, or makensis reads the umlauts wrong", () => {
  for (const name of ["hooks.nsh", "image.nsh", "pdf.nsh", "wait-for-files.nsh"]) {
    assert.deepEqual([...readFileSync(path.join(nsis, name)).subarray(0, 3)], [0xef, 0xbb, 0xbf], name);
  }
});

test("waits up to 30 seconds, then says why in both languages and ends with an error", () => {
  const text = code("wait-for-files.nsh");
  const number = (name) => Number(new RegExp(`!define ${name} (\\d+)`).exec(text)[1]);
  assert.equal(number("BW_WAIT_STEP") * number("BW_WAIT_STEPS"), 30_000);
  for (const name of ["bwWaiting", "bwFilesBusy"]) for (const language of [1031, 1033]) assert.match(text, new RegExp(`^LangString ${name} ${language} "`, "m"));
  // The running app first, as in the template; then the files; the message closes the installer with an exit code.
  const order = ["!insertmacro CheckIfAppIsRunning", '!insertmacro bwFindBusyFile "*.exe"', "MessageBox MB_OK", "SetErrorLevel 2", "Quit", "AllowSkipFiles off"].map((part) => text.indexOf(part));
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? -1)), `order ${order}`);
  assert.match(text, /MessageBox [^\n]*\/SD IDOK/, "a silent installation must not wait for a click");
});

test("after installing, Windows is told that icons may have changed", () => {
  // Without it Explorer can go on showing the icon of the version before, for files and shortcuts alike.
  const macro = /^!macro NSIS_HOOK_POSTINSTALL\n([\s\S]*?)^!macroend/m.exec(code("hooks.nsh"))?.[1] ?? "";
  assert.match(macro, /^\s*System::Call 'shell32::SHChangeNotify\(i 0x08000000, i 0, p 0, p 0\)'$/m);
});

const makensis = spawnSync("makensis", ["-VERSION"]).status === 0;
test("makensis accepts the hooks in a script built like Tauri's", { skip: makensis ? false : "makensis is not installed" }, () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bw-nsis-"));
  try {
    writeFileSync(path.join(dir, "installer.nsi"), `\ufeffUnicode true
!include MUI2.nsh
!macro CheckIfAppIsRunning executableName productName
!macroend
!include "${path.join(nsis, "image.nsh")}"
!define PRODUCTNAME "bergwork Probe"
!define MAINBINARYNAME "bergwork-probe"
Name "\${PRODUCTNAME}"
OutFile "${path.join(dir, "bergwork-probe-setup.exe")}"
InstallDir "$TEMP\\bergwork-probe"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "German"
!insertmacro MUI_LANGUAGE "English"
Section Install
  SetOutPath $INSTDIR
  !insertmacro NSIS_HOOK_PREINSTALL
  File "/oname=bergwork-probe.exe" "${path.join(dir, "installer.nsi")}"
  !insertmacro NSIS_HOOK_POSTINSTALL
SectionEnd
`);
    const run = spawnSync("makensis", ["-INPUTCHARSET", "UTF8", "-WX", "-V2", path.join(dir, "installer.nsi")], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stdout + run.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
