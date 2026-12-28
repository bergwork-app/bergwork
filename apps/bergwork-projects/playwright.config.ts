import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";
// Büro-Tag (docs/BUERO-TAG.md, tests/buero-tag*.spec.ts): lange Prüfstrecke vor jedem Release, nur wenn ausdrücklich
// genannt (`npx playwright test tests/buero-tag.spec.ts` bzw. BUERO_TAG=1), nicht in jedem e2e-Lauf
const bueroTag = !!process.env.BUERO_TAG || process.argv.some((a) => a.includes("buero-tag"));
if (bueroTag) process.env.BUERO_TAG = "1";
// Ergebnisse neben den Tests (gitignoriert), also je Worktree: im früheren gemeinsamen Ordner löschten sich gleichzeitige
// Läufe die Spuren. BERGWORK_QA_DIR legt sie woandershin.
const ergebnisse = process.env.BERGWORK_QA_DIR ?? join(import.meta.dirname, "test-results");
// Eigener Dev-Server je Lauf auf einem freien Port: auf dem festen 4173 antwortete auch der Server eines anderen Worktrees,
// und Playwright prüfte still dessen Code. BERGWORK_E2E_PORT wählt den Port; ist er belegt, bricht der Lauf ab. Die Worker
// laden diese Datei neu und finden den gewählten Port in der Umgebung. Bewusst gegen einen laufenden: BERGWORK_TEST_URL.
const eigenerServer = !process.env.BERGWORK_STATIC_TEST && !process.env.BERGWORK_TEST_URL;
if (eigenerServer) process.env.BERGWORK_E2E_PORT ||= freierPort();
const devUrl = `http://127.0.0.1:${process.env.BERGWORK_E2E_PORT}/projects/`;
export default defineConfig({
  testDir: "./tests",
  testIgnore: bueroTag ? undefined : ["**/buero-tag*"],
  // Dev-Server einmal anwärmen, sonst sehen die ersten Specs unter vielen Workern kalte Übersetzungen (tests/warmup.ts)
  globalSetup: "./tests/warmup.ts",
  workers: 1,
  fullyParallel: false,
  timeout: 30000,
  // Erwartungen am Vite-Entwicklungsserver 10 s statt 5 s (#361): dort lädt jede Seite ~600 Einzelmodule und jeder
  // nachgeladene Teil seine eigenen; auf Oracle unter 4–8 Workern kam so in 54 Läufen (18./19.12.) bei rund 40 Specs je
  // ein- bis zweimal das erste Bild bzw. ein nachgeladener Teil nach > 5 s (Traces: Anfragen doppelt so lang,
  // Hauptfaden mit `?seed=gross` 5–7 s belegt). Die häufigen Fälle warten gezielt (tests/laden.ts); dies fängt den Rest.
  // Gegen den gebauten Stand (BERGWORK_TEST_URL, Satz projects-build) gelten weiter Playwrights 5 s.
  expect: { timeout: process.env.BERGWORK_TEST_URL || process.env.BERGWORK_STATIC_TEST ? 5_000 : 10_000 },
  outputDir: join(ergebnisse, "playwright-results"),
  reporter: [
    ["list"],
    [
      "html",
      {
        outputFolder: join(ergebnisse, "playwright-report"),
        open: "never",
      },
    ],
  ],
  use: {
    baseURL: process.env.BERGWORK_TEST_URL ?? (process.env.BERGWORK_STATIC_TEST
      ? "http://bergwork.invalid/projects/"
      : devUrl),
    headless: true,
    // Die App folgt der Browsersprache: Tests laufen auf Deutsch (EN-Durchlauf in tests/i18n.spec.ts)
    locale: "de-DE",
    // Ohne Filmstreifen: Playwright nimmt jeden Test auf und verwirft Grünes erst später, die Bilder waren zwei Drittel von
    // bis zu 3 GB je Lauf. Die Seite steht im Trace als DOM-Stand je Schritt, dazu ein Bild am Ende roter Tests
    trace: { mode: "retain-on-failure", screenshots: false },
    screenshot: "only-on-failure",
    launchOptions: {
      // fest eingetragene Revision fehlte nach Playwright-Updates (Laptop 30.11.2026: 1228 erwartet, 1254 installiert) –
      // ohne BERGWORK_CHROMIUM die neueste vorhandene Headless-Shell, sonst Playwrights eigene
      executablePath: process.env.BERGWORK_CHROMIUM ?? newestHeadlessShell(),
      args: ["--no-sandbox"],
    },
  },
  webServer: eigenerServer
    ? {
        command: `npm run dev -- --port ${process.env.BERGWORK_E2E_PORT} --strictPort`,
        url: devUrl,
        reuseExistingServer: false,
      }
    : undefined,
});

/** Vom System vergebener freier Port; synchron, weil die Config ihn beim Laden braucht */
function freierPort(): string {
  const js = "const s = require('node:net').createServer().listen(0, '127.0.0.1', () => { console.log(s.address().port); s.close(); })";
  return execFileSync(process.execPath, ["-e", js], { encoding: "utf8" }).trim();
}

function newestHeadlessShell(): string | undefined {
  const dir = join(homedir(), ".cache", "ms-playwright");
  try {
    const revs = readdirSync(dir).map((n) => /^chromium_headless_shell-(\d+)$/.exec(n)?.[1]).filter((r): r is string => !!r).map(Number).sort((a, b) => b - a);
    for (const r of revs) {
      const bin = join(dir, `chromium_headless_shell-${r}`, "chrome-headless-shell-linux64", "chrome-headless-shell");
      if (existsSync(bin)) return bin;
    }
  } catch {
    // kein Cache: Playwright entscheidet
  }
  return undefined;
}
