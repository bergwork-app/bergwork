// Vite-Dev-Server vor den Tests einmal anwärmen. Der Dev-Server übersetzt jedes Modul erst beim ersten Abruf; unter
// 8 Workern liefen die ersten Specs einer Ansicht (chat.spec, ablegen-ort, onboarding) in kalte Übersetzungen und
// sahen nach 5 s noch eine leere Seite (Trace 0.1.15: Chat-Module nach 6 s noch offen, keine Neu-Optimierung).
// Ein Browser öffnet hier nacheinander die Ansichten; danach liefert der Server aus seinem Cache. Nur mit eigenem
// Dev-Server (webServer startet vor globalSetup), nicht gegen statische Bauten oder BERGWORK_TEST_URL.
import { chromium, type FullConfig } from "@playwright/test";

const ROUTES = [
  "#/personal/mail",
  "#/project/p-sonnenhain/files",
  "#/project/p-sonnenhain/chat",
  "#/project/p-sonnenhain/tasks",
  "#/personal/calendar",
  "#/project/p-sonnenhain/notes",
  "#/personal/contacts",
  "#/company/projects",
  "?seed=empty#/personal/mail",
  // Mail-Verlauf (mail-verlauf, mail-klassisch-verlauf): eigener Seed und Thread-Ansicht, kalt > 5 s im Sammellauf (#320)
  "?seed=verlauf#/personal/mail?item=conv-v-halle",
];

export default async function warmup(config: FullConfig) {
  if (process.env.BERGWORK_STATIC_TEST || process.env.BERGWORK_TEST_URL) return;
  const use = config.projects[0]?.use ?? {};
  const base = use.baseURL;
  if (!base) throw new Error("Anwärmen ohne baseURL: playwright.config.ts setzt sie auf den eigenen Dev-Server");
  const started = Date.now();
  const browser = await chromium.launch(use.launchOptions);
  try {
    const page = await browser.newPage({ locale: "de-DE", viewport: { width: 1440, height: 900 } });
    for (const route of ROUTES) {
      await page.goto(new URL(route, base).toString(), { waitUntil: "networkidle", timeout: 60_000 }).catch(() => undefined);
    }
  } finally {
    await browser.close();
  }
  console.log(`Dev-Server angewärmt (${ROUTES.length} Ansichten, ${Math.round((Date.now() - started) / 1000)} s)`);
}
