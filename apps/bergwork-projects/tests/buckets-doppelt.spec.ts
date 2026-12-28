// Doppelte Buckets (Rückmeldung 23.11.2026: Buckets erscheinen doppelt): Hinweis im Board, Zusammenführen nur nach
// Rückfrage, Rückgängig im Hinweis (interne Notiz buckets-doppelt-0120).
import { expect, test } from "@playwright/test";
import { geladen } from "./laden";

test("gleichnamiger Bucket: Hinweis, Zusammenführen nach Rückfrage, Rückgängig", async ({ page }) => {
  await page.goto("?seed=edge#/project/p-edge-leer/tasks");
  const cols = page.locator(".tk-board .tk-col[data-col-id]");
  await geladen(cols.first());
  const first = (await cols.first().getAttribute("aria-label"))!;
  const count = await cols.count();
  await expect(page.locator(".tk-dupbar")).toHaveCount(0);
  // zweiter Bucket mit demselben Namen (wie von einem zweiten Gerät angelegt)
  await page.locator(".tk-col-new .tk-col-add").click();
  await page.locator(".tk-bucket-name").fill(first);
  await page.keyboard.press("Enter");
  await expect(cols).toHaveCount(count + 1);
  const bar = page.locator(".tk-dupbar");
  await expect(bar).toContainText(first);
  await bar.getByRole("button", { name: "Doppelte Buckets zusammenführen" }).click();
  // erst die Rückfrage: Abbrechen lässt alles stehen
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("leerer Bucket gelöscht");
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await expect(cols).toHaveCount(count + 1);
  await bar.getByRole("button", { name: "Doppelte Buckets zusammenführen" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Doppelte Buckets zusammenführen" }).click();
  await expect(cols).toHaveCount(count);
  await expect(page.locator(".tk-dupbar")).toHaveCount(0);
  await page.getByRole("button", { name: "Rückgängig" }).first().click();
  await expect(cols).toHaveCount(count + 1);
  await expect(page.locator(".tk-dupbar")).toBeVisible();
});
