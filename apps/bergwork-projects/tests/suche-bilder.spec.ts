// Abnahmebilder der Suche (Strg K, #246): gleiche Zustände vorher (main) und nachher, 1440 und 1024 px, hell und
// dunkel. Nur mit SUCHE_SHOTS=<ordner> (wie VORSCHAU_SHOTS in vorschau.spec.ts); Bilder ≤ 1440 px breit.
import { expect, test } from "@playwright/test";
import { COORD_QUERY, withSucheIndex } from "./fixtures/suche-index";

const SHOTS = process.env.SUCHE_SHOTS;

/** `pick`: Treffer, der markiert sein soll (Vorschau rechts) */
const CASES: { name: string; q: string; pick?: string }[] = [
  { name: "1-leer", q: "" },
  { name: "2-datei", q: "Lageplan", pick: "Lageplan_Sonnenhain_Entwurf.pdf" },
  { name: "3-pdf-volltext", q: "Kanaldeckel", pick: "2026-11_Bestandsaufnahme_Protokoll.pdf" },
  { name: "4-koordinate", q: COORD_QUERY, pick: "Sonnenhain_Absteckung.dxf" },
  { name: "5-mail", q: "Halle" },
];

test("Abnahmebilder Suche", async ({ browser }) => {
  test.skip(!SHOTS, "nur mit SUCHE_SHOTS");
  test.setTimeout(480_000);
  for (const theme of ["dark", "light"] as const)
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
    ] as const) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, locale: "de-DE", colorScheme: theme });
      await ctx.addInitScript((t) => {
        try {
          localStorage.setItem("bergwork-projects:theme", t);
        } catch {
          // ohne Speicher: Standard
        }
      }, theme);
      const page = await ctx.newPage();
      await withSucheIndex(page);
      const base = test.info().project.use.baseURL;
      if (!base) throw new Error("ohne baseURL: playwright.config.ts setzt sie auf den eigenen Dev-Server");
      await page.goto(new URL("#/project/p-sonnenhain/tasks", base).href);
      await page.locator(".tabbar").waitFor();
      for (const c of CASES) {
        await page.keyboard.press("Escape");
        await page.keyboard.press("Control+k");
        const input = page.locator(".palette input").first();
        await expect(input).toBeVisible();
        await input.fill(c.q);
        await page.waitForTimeout(900);
        // vorher (main) gibt es keine Vorschau: dort steht der Treffer nur markiert in der Liste
        // mit ↓ bis zum Treffer (wie man es tippt), höchstens 30 Schritte
        for (let i = 0; c.pick && i < 30; i += 1) {
          if (((await page.locator(".palette-item.is-on").first().textContent().catch(() => "")) ?? "").includes(c.pick)) break;
          await input.press("ArrowDown");
        }
        await page.waitForTimeout(c.pick ? 900 : 0);
        await page.screenshot({ path: `${SHOTS}/${c.name}-${w}-${theme}.png` });
      }
      await ctx.close();
    }
});
