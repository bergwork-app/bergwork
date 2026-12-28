// Inhaltssuche (Rückmeldung 20.11.2026): Namen sofort, Inhalte parallel mit Zähler am Umschalter „Inhalte N“, eigener
// Abschnitt mit markierter Fundzeile und „Z. n“, Klick öffnet die große Vorschau mit Fundstellen-Leiste. Web-Vorschau:
// Textinhalte des Beispielmandanten (kein Index, kein Microsoft 365).
import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

test("Inhalte zählen schon vor dem Umschalten, Abschnitt zeigt die Fundzeile, Klick springt in die Vorschau", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/files");
  const search = page.locator(".fx-search input");
  await expect(search).toBeVisible();

  // Wort, das nur im Inhalt steht: Namensliste leer, Zähler am Umschalter trotzdem 1
  await search.fill("Kanaldeckel");
  const toggle = page.locator(".fx-ctoggle");
  await expect(toggle).toContainText("Inhalte");
  await expect(toggle.locator(".fx-ctoggle-n")).toHaveText("1");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".fx-contents")).toHaveCount(0);
  await expect(page.locator(".fx-body .fx-item")).toHaveCount(0);

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  const hit = page.locator(".fx-chit", { hasText: "Notizen Ortstermin.txt" });
  await expect(hit).toBeVisible();
  await expect(hit.locator(".fx-cspot mark")).toHaveText("Kanaldeckel");
  await expect(hit.locator(".fx-cspot-at")).toHaveText("Z. 4");
  // Web-Vorschau: Text aus dem App-Zustand, kein Abzeichen „Lokal“
  await expect(hit.locator(".fx-cbadge")).toHaveCount(0);

  // Zahl am Stück mit Komma statt Punkt findet die Koordinate
  await search.fill("3532881,214");
  await expect(page.locator(".fx-chit", { hasText: "Sonnenhain_Bestand.csv" }).locator("mark")).toHaveText("3532881.214");

  // Klick auf die Fundzeile: große Vorschau mit Fundstellen-Leiste
  await search.fill("Kanaldeckel");
  await page.locator(".fx-chit", { hasText: "Notizen Ortstermin.txt" }).locator(".fx-cspot").first().click();
  const find = page.locator(".fx-find");
  await expect(find).toBeVisible();
  await expect(find.locator(".fx-find-line.is-current mark")).toHaveText("Kanaldeckel");
  // Nachbarzeilen mit Zeilennummer
  await expect(find.locator(".fx-find-line")).toHaveCount(3);
  await expect(find.locator(".fx-find-line.is-current .fx-find-no")).toHaveText("4");
  await expect(find).toContainText("1 von 1");
  await page.keyboard.press("Escape");
  await expect(find).toHaveCount(0);

  // Umschalter bleibt gemerkt
  await page.reload();
  await page.locator(".fx-search input").fill("Kanaldeckel");
  await expect(page.locator(".fx-ctoggle")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".fx-contents")).toBeVisible();
});

test("Mit Inhalten stehen zuerst nur 8 Namen, der Rest klappt auf", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/files");
  // Ein Buchstabe trifft viele Namen; Inhalte erst ab zwei Zeichen. Umschalter „Inhalte“ einschalten (die Einstellung
  // liegt seit 0.1.17 in den Konto-Einstellungen, nicht mehr unter einem eigenen localStorage-Schlüssel)
  await page.locator(".fx-search input").fill("an");
  const toggle = page.locator(".fx-ctoggle");
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  await expect(page.locator(".fx-contents")).toBeVisible();
  const names = page.locator(".fx-body .fx-item");
  const more = page.locator(".fx-allnames");
  if (await more.count()) {
    await expect(names).toHaveCount(8);
    await more.click();
    await expect.poll(() => names.count()).toBeGreaterThan(8);
  }
});
