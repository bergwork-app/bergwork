// Zweiter Beispielmandant (`?seed=agentur`, Werbeagentur „Studio Nordlicht“, docs/VERALLGEMEINERUNG.md §5):
// Rundgang durch alle Ansichten (persönlich, Unternehmen, jedes Projekt, alle Reiter), Einstellungen, Einrichtung,
// Dialoge und mobil – auf Deutsch und Englisch. Prüft: keine Fehler, kein Fachbegriff/Name des Standard-Mandanten
// im sichtbaren Text, sinnvolle Leerzustände, Bedeutungen statt Namen (Gruppe „Beim Kunden“, Verworfen zählt nicht).
// Bilder: BERGWORK_SHOTS=<ordner> legt je Station ein Bildschirmfoto und eine Übersichtstafel ab.
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

const SHOTS = process.env.BERGWORK_SHOTS;
const PROJECTS = ["p-alpenmilch", "p-kranich", "p-northwind", "p-korn", "p-ammann", "p-website"];
const PROJECT_TABS = ["files", "mail", "tasks", "chat", "calendar", "contacts", "notes", "insights"];
const COMPANY_TABS = ["projects", ...PROJECT_TABS, "people", "templates"];

/** Fachbegriffe und Namen des Standard-Mandanten (Vermessungsbüro) */
const FOREIGN = /Vermess|Gemarkung|Flurst|Kataster|ÖbVI|Absteck|Schnurgerüst|Baulast|Lageplan|Kanaldeckel|Tachymeter|Behörde|\bAmt\b|Außendienst|Auftraggeber|Bauherr|Kerbler|Sonnenhain|Alex Weber|\b0\d_(Eingang|Ausgang)\b|Bearbeitung Extern|Wartet extern|surveyor|cadastr|stake-?out|site plan/i;

const LABELS = {
  de: { account: "Konto", my: "Meine Einstellungen", company: "Unternehmenseinstellungen", varsRoles: "Variablen & Rollen", newProject: "Neues Projekt", nav: "Navigation", more: "Mehr", waiting: "Beim Kunden", edit: "Bearbeiten" },
  en: { account: "Account", my: "My settings", company: "Company settings", varsRoles: "Variables & roles", newProject: "New project", nav: "Navigation", more: "More", waiting: "Beim Kunden", edit: "Edit" },
};

function watch(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  return errors;
}

async function shot(page: Page, lang: string, name: string) {
  if (!SHOTS) return;
  mkdirSync(join(SHOTS, lang), { recursive: true });
  await page.screenshot({ path: join(SHOTS, lang, `${name}.png`) });
}

/** Sichtbarer Text der Seite (inkl. offener Dialoge/Menüs, Tooltips, Beschriftungen) ohne fremde Fachbegriffe */
async function clean(page: Page, where: string) {
  const text = await page.evaluate(() => {
    const attrs = [...document.querySelectorAll("[data-tip], [title], [aria-label], [placeholder]")].flatMap((el) => ["data-tip", "title", "aria-label", "placeholder"].map((a) => el.getAttribute(a) ?? ""));
    return [document.body.innerText, ...attrs].join("\n");
  });
  expect(text.match(FOREIGN)?.[0] ?? null, `${where}: Begriff des Standard-Mandanten sichtbar`).toBeNull();
}

async function go(page: Page, hash: string) {
  await page.evaluate((h) => (location.hash = h), hash);
  await page.waitForTimeout(180);
}

for (const lang of ["de", "en"] as const) {
  const L = LABELS[lang];
  test.describe(`?seed=agentur (${lang})`, () => {
    test.use({ locale: lang === "de" ? "de-DE" : "en-US" });

    test("alle Ansichten laden ohne Fehler und ohne Begriffe des Standard-Mandanten", async ({ page }) => {
      test.setTimeout(240_000);
      const errors = watch(page);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("?seed=agentur#/personal/tasks");
      await page.locator(".tabbar").waitFor();
      const routes = [
        ...PROJECT_TABS.map((t) => `/personal/${t}`),
        ...COMPANY_TABS.map((t) => `/company/${t}`),
        ...PROJECTS.flatMap((p) => PROJECT_TABS.map((t) => `/project/${p}/${t}`)),
      ];
      for (const r of routes) {
        await go(page, r);
        await expect(page.locator(".main"), r).toBeVisible();
        await clean(page, r);
        expect(errors, r).toEqual([]);
        await shot(page, lang, `d${r.replace(/\//g, "-")}`);
      }
    });

    test("Bedeutungen statt Namen: Gruppen, Fortschritt, eigener Ablauf", async ({ page }) => {
      await page.goto("?seed=agentur#/project/p-alpenmilch/tasks");
      // Projektleiste: Gruppe „wartet“ heißt im Mandanten „Beim Kunden“, abgeschlossene Projekte „Fertig“
      await expect(page.locator(".sidebar")).toContainText(L.waiting);
      // Board: Spalten = Status der Vorlage (frei benannt, eigene Symbole)
      for (const name of ["Briefing", "Konzept", "Freigabe Kunde", "Umsetzung", "In Produktion"]) await expect(page.locator(".main")).toContainText(name);
      // Projekt ohne Nummer, ohne Kanal, ohne OneNote: knappe Leerzustände statt Fehler
      await go(page, "/project/p-website/chat");
      await expect(page.locator(".main")).toBeVisible();
      await go(page, "/project/p-website/notes");
      await expect(page.locator(".main")).toBeVisible();
      await clean(page, "Leerzustände");
    });

    test("Einstellungen, Einrichtung, Dialoge und Vorschauen", async ({ page }) => {
      test.setTimeout(180_000);
      const errors = watch(page);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("?seed=agentur#/project/p-alpenmilch/files");
      await page.locator(".tabbar").waitFor();

      // Konto-Menü
      await page.getByRole("button", { name: L.account }).click();
      await clean(page, "Konto");
      await shot(page, lang, "p-account");
      await page.keyboard.press("Escape");

      // Meine Einstellungen und Unternehmenseinstellungen (Einrichtung): jeder Abschnitt
      for (const [label, name] of [[L.my, "p-personal-setup"], [L.company, "p-company-setup"]] as const) {
        await page.getByRole("button", { name: L.account }).click();
        await page.getByRole("menuitem", { name: label }).click();
        const dialog = page.locator(".app-dialog");
        await expect(dialog).toBeVisible();
        const steps = dialog.locator(".ob-nav-btn");
        const count = await steps.count();
        expect(count, name).toBeGreaterThan(1);
        for (let i = 0; i < count; i += 1) {
          await steps.nth(i).click();
          await page.waitForTimeout(120);
          await clean(page, `${name} ${i}`);
          await shot(page, lang, `${name}-${i + 1}`);
        }
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
      }

      // Projekteinstellungen: alle Bereiche (Status, Eigenschaften, Rollen, Verknüpfungen, Mailanhänge). Mails zählen im
      // Mandanten nicht als offene Arbeit (Paket 5) – die Kampagne steht unter „Meine“ in der zugeklappten Gruppe „Beim
      // Kunden“, daher die ganze Liste
      await page.locator(".list-filter [role=radio]").nth(1).click();
      await page.locator(".project-row", { hasText: "Herbstkampagne" }).click({ button: "right" });
      await page.getByRole("menuitem", { name: L.varsRoles }).click();
      const ps = page.locator(".ps-dialog");
      await expect(ps).toBeVisible();
      const areas = ps.locator(".app-segments").first().getByRole("radio");
      for (let i = 0; i < (await areas.count()); i += 1) {
        await areas.nth(i).click();
        await page.waitForTimeout(120);
        await clean(page, `Projekteinstellungen ${i}`);
        await shot(page, lang, `p-project-settings-${i + 1}`);
      }
      await page.keyboard.press("Escape");

      // Neues Projekt (Vorschlag, Vorlagen der Agentur)
      await page.locator(".new-project").click();
      await expect(page.locator(".app-dialog")).toBeVisible();
      await clean(page, "Neues Projekt");
      await shot(page, lang, "p-new-project");
      await page.keyboard.press("Escape");

      // Befehlssuche
      await page.keyboard.press("Control+k");
      await page.keyboard.type("Alpen");
      await page.waitForTimeout(200);
      await clean(page, "Suche");
      await shot(page, lang, "p-palette");
      await page.keyboard.press("Escape");

      // Datei-Vorschau: Kopf des Dokuments kommt aus dem Mandanten
      await go(page, "/project/p-alpenmilch/files");
      await page.getByText("Entwürfe", { exact: true }).first().dblclick();
      await page.getByText("KV_Variante_A.pdf").first().click();
      const art = page.locator("svg[role=img]").filter({ hasText: "Studio Nordlicht" }).first();
      await expect(art).toBeVisible();
      await expect(art).toContainText("Kommunikation und Gestaltung");
      await clean(page, "Vorschau");
      await shot(page, lang, "s-files-preview");

      // Mail lesen, Aufgabe im Seitenblick, Termin, Kontakt, Kanal
      await go(page, "/personal/mail");
      await page.locator(".ml-row").first().click();
      await clean(page, "Mail");
      await shot(page, lang, "s-mail-reader");
      await go(page, "/project/p-alpenmilch/tasks");
      await page.locator(".tk-card", { hasText: "Reinzeichnung" }).click({ position: { x: 200, y: 20 } });
      await clean(page, "Aufgabe");
      await shot(page, lang, "s-task-peek");
      await page.keyboard.press("Escape");
      await go(page, "/personal/calendar");
      await page.locator(".cal-block").first().click();
      await clean(page, "Termin");
      await shot(page, lang, "s-cal-event");
      await page.keyboard.press("Escape");
      await go(page, "/personal/contacts");
      await page.locator(".ct-row", { hasText: "Emma" }).first().click();
      await clean(page, "Kontakt");
      await shot(page, lang, "s-contact");
      await go(page, "/project/p-northwind/chat");
      await clean(page, "Kanal");
      expect(errors).toEqual([]);
    });

    test("mobil: Reiter, Projektleiste und Mehr-Blatt", async ({ page }) => {
      test.setTimeout(180_000);
      const errors = watch(page);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("?seed=agentur#/project/p-alpenmilch/tasks");
      await page.waitForTimeout(400);
      for (const r of [...PROJECT_TABS.map((t) => `/project/p-alpenmilch/${t}`), "/personal/tasks", "/personal/mail", "/personal/calendar", "/company/projects", "/project/p-northwind/mail"]) {
        await go(page, r);
        await clean(page, r);
        expect(errors, r).toEqual([]);
        await shot(page, lang, `m${r.replace(/\//g, "-")}`);
      }
      // Etappe 3: Schublade öffnet der Kontext oben links (kein ☰ mehr)
      await page.locator(".titlebar .titlebar-context").first().click();
      await page.waitForTimeout(300);
      await clean(page, "Projektleiste mobil");
      await shot(page, lang, "m-drawer");
      await page.keyboard.press("Escape");
      // Termin mobil: Zeitfelder (12-h-Format im Englischen) dürfen nicht umbrechen
      await go(page, "/personal/calendar");
      // Etappe 3: Agenda → Leseblatt → Bearbeiten öffnet das Formular mit den Zeitfeldern
      await page.locator(".cal-mrow.is-event").first().click();
      await page.locator(".cal-esheet-head").getByRole("button", { name: L.edit }).click();
      await page.waitForTimeout(300);
      await shot(page, lang, "m-cal-detail");
      const times = page.locator(".app-time-field .app-num");
      expect(await times.count()).toBeGreaterThan(0);
      for (const label of await times.all()) {
        const box = await label.boundingBox();
        expect(box!.height, `Zeitfeld bricht um: ${await label.textContent()}`).toBeLessThan(30);
      }
      expect(errors).toEqual([]);
    });
  });
}

// Übersichtstafel aller Bilder je Sprache
test.afterAll(async ({ browser }) => {
  if (!SHOTS) return;
  for (const lang of ["de", "en"]) {
    const dir = join(SHOTS, lang);
    let files: string[];
    try {
      files = readdirSync(dir).filter((f) => f.endsWith(".png") && !f.startsWith("tafel")).sort();
    } catch {
      continue;
    }
    const cells = files.map((f) => `<figure><img src="data:image/png;base64,${readFileSync(join(dir, f)).toString("base64")}"><figcaption>${f.replace(/\.png$/, "")}</figcaption></figure>`).join("");
    const page = await browser.newPage({ viewport: { width: 2400, height: 1000 } });
    await page.setContent(`<style>body{margin:16px;background:#111;color:#ccc;font:13px Inter,Arial}main{display:grid;grid-template-columns:repeat(6,1fr);gap:12px}figure{margin:0}img{width:100%;border:1px solid #333;border-radius:6px;object-fit:cover;object-position:top;aspect-ratio:16/10;background:#000}figcaption{margin-top:4px}</style><h1>?seed=agentur – ${lang}</h1><main>${cells}</main>`);
    await page.screenshot({ path: join(dir, "tafel.png"), fullPage: true });
    await page.close();
  }
});
