// Bilder der Inhaltssuche (Web-Vorschau, Beispielmandant): Abschnitt „In Inhalten“, Fundstellen-Leiste, Strg K – je
// hell/dunkel und de/en, 1000 px breit. Erwartet `vite preview` auf BERGWORK_URL (Standard http://127.0.0.1:4173/projects/).
//   node scripts/shots-suche.mjs <ausgabeordner>
import { chromium } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const out = process.argv[2] ?? "shots-suche";
fs.mkdirSync(out, { recursive: true });
const base = process.env.BERGWORK_URL ?? "http://127.0.0.1:4173/projects/";
const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {});
const words = { de: { q: "Kanaldeckel", n: "3532881,214" }, en: { q: "Manhole", n: "3532881.214" } };
for (const lang of ["de", "en"]) {
  for (const theme of ["light", "dark"]) {
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 680 }, locale: lang === "de" ? "de-DE" : "en-GB", colorScheme: theme });
    await ctx.addInitScript(([t, l]) => {
      localStorage.setItem("bergwork-projects:theme", t);
      localStorage.setItem("bergwork-projects:lang", l);
      localStorage.setItem("files:prefs", JSON.stringify({ contents: true, preview: false }));
    }, [theme, lang]);
    const page = await ctx.newPage();
    await page.goto(`${base}#/project/p-sonnenhain/files`);
    const search = page.locator(".fx-search input");
    await search.waitFor();
    const name = (k) => path.join(out, `${k}-${lang}-${theme}.png`);
    await search.fill(words[lang].q);
    await page.locator(".fx-chit").first().waitFor();
    await page.waitForTimeout(300);
    await page.screenshot({ path: name("inhalte") });
    await search.fill(words[lang].n);
    await page.locator(".fx-chit mark").first().waitFor();
    await page.waitForTimeout(300);
    await page.screenshot({ path: name("zahl") });
    await search.fill(words[lang].q);
    await page.locator(".fx-chit", { hasText: lang === "de" ? "Notizen Ortstermin" : "Site visit notes" }).locator(".fx-cspot").first().click();
    await page.locator(".fx-find").waitFor();
    await page.waitForTimeout(300);
    await page.screenshot({ path: name("vorschau") });
    await page.keyboard.press("Escape");
    await search.fill("");
    await page.keyboard.press("Control+k");
    await page.locator(".palette input").fill(words[lang].q);
    await page.waitForTimeout(800);
    await page.screenshot({ path: name("strgk") });
    await ctx.close();
  }
}
await browser.close();
console.log(`Bilder in ${out}`);
