// #284 (Rückmeldung 30.11.): Im Vorlagen-Editor stand bei Eigenschaften nur „Keine“, ohne Hinzufügen-Knopf; beim Projekt
// anlegen gab es den Schritt nur, wenn die Vorlage schon Eigenschaften hatte. Jetzt: „+ Eigenschaft“ in der Vorlage
// (wirkt für neue Projekte) und im Neues-Projekt-Dialog (nur dieses Projekt). Ohne Recht bleibt der Knopf sichtbar
// und nennt, wer Vorlagen ändern darf.
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

const KEY = "bergwork-projects:v3";

/** Eigenschaften eines Projekts im gespeicherten Stand, sobald es dort steht */
async function savedVariables(page: Page, name: string) {
  const handle = await page.waitForFunction(
    ({ k, n }) => {
      const raw = JSON.parse(localStorage.getItem(k) ?? "null");
      const s = raw?.state ?? raw;
      const p = s?.projects?.find((x: { name: string }) => x.name === n);
      return p ? p.variables.map((v: { label: string; type: string; value: string }) => [v.label, v.type, v.value]) : null;
    },
    { k: KEY, n: name },
  );
  return handle.jsonValue();
}

test("leere Vorlage: + Eigenschaft anlegen, umbenennen, entfernen; neues Projekt erbt sie samt Wert und bekommt eine eigene dazu", async ({ page }) => {
  await page.goto("?seed=edge#/company/templates?item=tpl-leer");
  const peek = page.locator(".app-peek");
  const add = peek.getByRole("button", { name: "Eigenschaft", exact: true });
  await expect(add).toBeVisible();

  // zwei anlegen, eine wieder entfernen
  await add.click();
  await add.click();
  const rows = peek.locator(".tv-variables > .app-row");
  await expect(rows).toHaveCount(2);
  await rows.nth(1).getByRole("button", { name: "Entfernen" }).click();
  await expect(rows).toHaveCount(1);

  // umbenennen, Typ bleibt Text, Pflicht an
  const name = rows.first().getByRole("textbox", { name: "Eigenschaft" });
  await name.fill("Kennung");
  await name.press("Enter");
  await expect(rows.first().getByRole("textbox", { name: "Eigenschaft" })).toHaveValue("Kennung");
  await rows.first().locator(".tv-required").getByRole("checkbox").click();
  await expect(rows.first()).toHaveAttribute("data-tip", /kennung/);

  // Projekt aus der Vorlage: geerbte Eigenschaft ausfüllen, eigene dazu
  await page.locator(".app-peek-head .app-btn").first().click();
  const dlg = page.getByRole("dialog", { name: "Neues Projekt" });
  await dlg.locator(".ob-nav-btn").filter({ hasText: /^Projekt/ }).first().click();
  await dlg.locator(".np-name").fill("Projekt 284");
  await dlg.locator(".ob-nav-btn").filter({ hasText: "Eigenschaften und Rollen" }).click();
  await dlg.getByRole("textbox", { name: "Kennung" }).fill("A-7");
  await dlg.getByRole("button", { name: "Eigenschaft", exact: true }).click();
  const own = dlg.locator(".np-var-row");
  await expect(own).toHaveCount(1);
  await own.getByRole("textbox", { name: "Name" }).fill("Bereich");
  await own.getByRole("textbox", { name: "Bereich" }).fill("Nord");
  // Vorschau zeigt beide
  await dlg.locator(".ob-nav-btn").filter({ hasText: "Vorschau" }).click();
  await dlg.locator(".np-phead").filter({ hasText: "Eigenschaften" }).click();
  await expect(dlg.getByText("Kennung: A-7")).toBeVisible();
  await expect(dlg.getByText("Bereich: Nord")).toBeVisible();
  await dlg.getByRole("button", { name: "Projekt anlegen" }).click();
  await expect(dlg).toHaveCount(0);

  expect(await savedVariables(page, "Projekt 284")).toEqual([
    ["Kennung", "text", "A-7"],
    ["Bereich", "text", "Nord"],
  ]);
});

test("Projekt ohne Vorlage: Schritt Eigenschaften ist da, eigene Eigenschaft mit Typ Zahl landet im Projekt", async ({ page }) => {
  await page.goto("#/company/templates?item=tpl-verm");
  await page.locator(".app-peek-head .app-btn").first().click();
  const dlg = page.getByRole("dialog", { name: "Neues Projekt" });
  await dlg.getByRole("radio", { name: /^Leer/ }).click();
  await dlg.locator(".ob-nav-btn").filter({ hasText: /^Projekt/ }).first().click();
  await dlg.locator(".np-name").fill("Leer 284");
  await dlg.locator(".ob-nav-btn").filter({ hasText: "Eigenschaften und Rollen" }).click();
  await dlg.getByRole("button", { name: "Eigenschaft", exact: true }).click();
  const own = dlg.locator(".np-var-row");
  await own.getByRole("textbox", { name: "Name" }).fill("Menge");
  await own.getByRole("button", { name: "Typ" }).click();
  await page.locator("[role='menuitem'], [role='menuitemradio'], [role='option']").filter({ hasText: /^Zahl$/ }).last().click();
  await own.getByRole("spinbutton", { name: "Menge" }).fill("12");
  await dlg.getByRole("button", { name: "Projekt anlegen" }).click();
  await expect(dlg).toHaveCount(0);
  expect(await savedVariables(page, "Leer 284")).toEqual([["Menge", "number", "12"]]);
});

test("ohne Recht: + Eigenschaft bleibt sichtbar und nennt, wer Vorlagen ändern darf", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.waitForFunction((k) => !!localStorage.getItem(k), KEY);
  await page.waitForTimeout(500);
  await page.evaluate((k) => {
    const raw = JSON.parse(localStorage.getItem(k)!);
    const s = raw.state ?? raw;
    s.people.find((p: { id: string }) => p.id === s.me).msRoles = ["team-member"];
    if (s.setup) {
      delete s.setup.steward;
      s.setup.editTemplates = "owners";
    }
    localStorage.setItem(k, JSON.stringify(raw));
  }, KEY);
  await page.evaluate(() => (location.hash = "/company/templates?item=tpl-verm"));
  await page.reload();
  const peek = page.locator(".app-peek");
  const rows = peek.locator(".tv-variables > .app-row");
  await expect(rows.first()).toBeVisible();
  const before = await rows.count();
  await peek.getByRole("button", { name: "Eigenschaft", exact: true }).click();
  await expect(page.getByText(/^Vorlagen ändern dürfen: \S/)).toBeVisible();
  await expect(rows).toHaveCount(before);
});
