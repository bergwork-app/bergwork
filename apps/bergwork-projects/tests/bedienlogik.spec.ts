// Rückmeldung 23.11.: weitere unlogische Stellen dieser Art suchen – kleine Fixe aus interne Notiz bedienlogik-0121.
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

const KEY = "bergwork-projects:v3";
type Snap = { projects: { id: string; variables: { label: string; value: string }[] }[] };
async function saved(page: Page, label: string): Promise<string | undefined> {
  await page.waitForTimeout(700);
  return page.evaluate(
    ([k, l]) => {
      const raw = JSON.parse(localStorage.getItem(k!) ?? "{}");
      const s = (raw.state ?? raw) as Snap;
      return s.projects?.find((p) => p.id === "p-sonnenhain")?.variables.find((v) => v.label === l)?.value;
    },
    [KEY, label],
  );
}

test("Eigenschaftswert in den Projekteinstellungen wird beim Verlassen gespeichert, nicht je Taste", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/files");
  await page.locator(".tabbar").waitFor();
  await page.locator(".project-row", { hasText: "Neubau Sonnenhain" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Variablen & Rollen" }).click();
  const ps = page.locator(".ps-dialog");
  await ps.getByRole("radio", { name: "Eigenschaften" }).click();
  const row = ps.locator(".ps-row").filter({ has: page.locator('input[value="Gemarkung"]') });
  const value = row.getByRole("textbox", { name: "Wert" });
  await value.fill("");
  await value.pressSequentially("Neuer Wert");
  // getippt, noch nicht verlassen: im Zustand steht noch nichts Halbes
  expect(await saved(page, "Gemarkung")).not.toBe("Neuer Wert");
  await value.press("Enter");
  expect(await saved(page, "Gemarkung")).toBe("Neuer Wert");
  await expect(value).toHaveValue("Neuer Wert");
});

test("gesperrter Reiter-Schalter nennt den Grund im Tooltip", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".tabbar").waitFor();
  await page.getByRole("button", { name: "Konto" }).click();
  await page.getByRole("menuitem", { name: "Meine Einstellungen" }).click();
  const files = page.locator(".app-dialog").getByRole("switch", { name: "Dateien" });
  await expect(files).toBeDisabled();
  await expect(files).toHaveAttribute("data-tip", "Dieser Reiter lässt sich nicht ausblenden");
});
