// Startpfad am gebauten Stand (#254): Was lädt der Browser bis zum ersten Bild wirklich? Gezählt über das Netz
// (Resource Timing bis zur Marke `bw:first-frame`), nicht über Chunk-Namen. Das ist mehr als der Startpfad des Budgets
// (scripts/bundle-budget.mjs `startJs`/`startFiles`): die App lädt die Ansicht der Route schon vor. Geprüft wird
// (1) eigene Grenzen `netFiles`/`netJs` gegen Rückschritte und (2) dass die Dateien, die das Budget als Startpfad zählt
// (.vite/start-modules.json), wirklich beim Start kommen. Nur gegen einen Build (`vite preview`, BERGWORK_TEST_URL).
import { gzipSync } from "node:zlib";
import { expect, test } from "@playwright/test";
import { BUDGET } from "../scripts/bundle-budget.mjs";

test.use({ viewport: { width: 1440, height: 900 } });

test("bis zum ersten Bild: höchstens BUDGET.netFiles JS-Dateien und BUDGET.netJs kB gzip; Startpfad des Budgets ist dabei", async ({ page, request }, info) => {
  const viteDev: string[] = [];
  page.on("request", (r) => r.url().includes("/@vite/") && viteDev.push(r.url()));
  await page.goto("#/personal/mail");
  await page.waitForFunction(() => performance.getEntriesByName("bw:first-frame").length > 0, null, { timeout: 60_000 });
  // Prüfung am Build (BERGWORK_BUILD_TEST=1, docs/RELEASE.md §9, Oracle `projects-build`): Entwicklungsserver ist ein
  // Fehler, kein Überspringen – sonst ginge „übersprungen“ als grün durch
  if (process.env.BERGWORK_BUILD_TEST) expect(viteDev, "BERGWORK_BUILD_TEST gesetzt, aber gegen den Entwicklungsserver (BERGWORK_TEST_URL auf `vite preview` zeigen lassen)").toEqual([]);
  test.skip(viteDev.length > 0, "Entwicklungsserver: keine Bündelung (gegen `vite preview` laufen lassen)");
  const loaded = await page.evaluate(() => {
    const first = performance.getEntriesByName("bw:first-frame")[0]!.startTime;
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
    const scripts = (performance.getEntriesByType("resource") as PerformanceResourceTiming[]).filter((r) => r.startTime <= first && /\.js(\?|$)/.test(r.name)).map((r) => r.name);
    // der Einstieg selbst steht nicht in Resource Timing, wenn er im HTML steht: aus dem Dokument dazu
    const entry = [...document.querySelectorAll<HTMLScriptElement>("script[type=module][src]")].map((s) => s.src);
    return { first, html: nav.name, js: [...new Set([...entry, ...scripts])] };
  });
  let bytes = 0;
  const rows: string[] = [];
  for (const url of loaded.js) {
    const body = await (await request.get(url)).body();
    const gz = gzipSync(body).length;
    bytes += gz;
    rows.push(`${(gz / 1024).toFixed(1).padStart(6)} kB  ${url.replace(/^.*\/assets\//, "")}`);
  }
  const kb = Math.round(bytes / 1024);
  // Bericht fürs Release (docs/RELEASE.md §9): was genau beim Start geladen wurde
  await info.attach("startpfad-netz.txt", { body: `erstes Bild nach ${Math.round(loaded.first)} ms\n${loaded.js.length} JS-Dateien, ${kb} kB gzip\n${rows.join("\n")}\n`, contentType: "text/plain" });
  console.log(`Über das Netz bis zum ersten Bild: ${loaded.js.length} JS-Dateien, ${kb} kB gzip (Grenzen ${BUDGET.netFiles} Dateien, ${BUDGET.netJs} kB)`);
  expect(loaded.js.length, rows.join("\n")).toBeLessThanOrEqual(BUDGET.netFiles);
  expect(kb, rows.join("\n")).toBeLessThanOrEqual(BUDGET.netJs);
  // Gegenprobe zur Messung am Build: was das Budget als Startpfad zählt (vite.config.ts `startModules`), lädt hier auch
  const modules = (await (await request.get(new URL(".vite/start-modules.json", loaded.html).href)).json()) as Record<string, string>;
  const names = new Set(loaded.js.map((u) => u.replace(/^.*\/assets\//, "")));
  for (const src of ["src/main.tsx", "src/App.tsx", "src/platform/session.ts", "src/graph/boot.ts", "src/store/variant.ts", "src/i18n/de.ts"]) {
    expect(names.has(modules[src]!.replace(/^assets\//, "")), `${src} (${modules[src]}) beim Start geladen`).toBe(true);
  }
});
