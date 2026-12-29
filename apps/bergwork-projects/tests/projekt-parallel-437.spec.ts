import { expect, test } from "@playwright/test";

// Abgleich genau zwischen der eigenen Eingabe und dem Verlassen des Felds, noch vor dem ersten Schreibauftrag.
for (const dialog of [false, true]) {
  for (const [feld, eingabe, kollege] of [["name", "Talweg West", "Talweg Ost"], ["number", "438", "439"]] as const) {
    for (const sofort of [true, false]) {
      test(`${dialog ? "Einstellungen" : "Eigenschaften"} – ${feld} während der Eingabe geändert (${sofort ? "vor dem nächsten Bild" : "Tab"})`, async ({ page }) => {
        await page.goto("#/project/p-sonnenhain/tasks");
        await page.getByRole("button", { name: "Eigenschaften", exact: true }).first().click();
        const peek = page.locator(".project-peek");
        if (dialog) await peek.getByRole("button", { name: "Projekteinstellungen" }).click();
        const input = dialog
          ? page.locator(".ps-body input.app-input").nth(feld === "name" ? 0 : 1)
          : peek.locator(feld === "name" ? "textarea.app-peek-title" : "input.app-num");
        await input.fill(eingabe);
        await page.evaluate(async ({ feld, kollege, sofort }) => {
          const store = await window.__bergworkMod("store/store");
          store.applyExternal((d: { projects: { id: string; name: string; number: string }[] }) => {
            d.projects.find((p) => p.id === "p-sonnenhain")![feld] = kollege;
          });
          if (sofort) (document.activeElement as HTMLElement).blur();
        }, { feld, kollege, sofort });
        if (!sofort) await input.press("Tab");
        await expect(input).toHaveValue(kollege);
        await expect(page.locator(".app-toast").filter({ hasText: eingabe })).toBeVisible();
      });
    }
  }
}
