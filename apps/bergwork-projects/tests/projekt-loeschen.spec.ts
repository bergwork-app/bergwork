// „Projekt löschen…“ (#135, interne Notiz projekt-loeschen) in der Oberfläche: Rechtsklick → Dialog mit den
// Teilen und sicherer Voreinstellung (Ordner in den Papierkorb an, Plan aus), Löschen, Hinweis; Hinweis „von Kollegen
// gelöscht“ an der Projektliste.
import { expect, test, type Page } from "@playwright/test";
import { startRuhig } from "./laden";

test.use({ viewport: { width: 1440, height: 900 } });

type S = {
  me: string;
  projects: { id: string; name: string; archived?: boolean; baseId?: string; vanishedAt?: string; graph?: { extra?: Record<string, string> } }[];
  people: { id: string; name: string }[];
  graph?: { pending: number; deletions?: { entries: Record<string, unknown> } };
};
type Api = { store: { getState(): S; applyExternal(fn: (d: S) => void): void } };
const BASE = "?seed=gross&e2e=1";

// Testzugang da und Start ruhig (`?seed=gross` rechnet danach noch Sekunden, #361)
const api = startRuhig;
const has = (page: Page, id: string) => page.evaluate((x) => (window as unknown as { __bergworkTest: Api }).__bergworkTest.store.getState().projects.some((p) => p.id === x), id);

test("Rechtsklick → Projekt löschen…: Teile mit sicherer Voreinstellung, Löschen nimmt das Projekt heraus", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(`${BASE}#/company/projects`);
  await api(page);
  // erstes Projekt der Projektleiste (Rechtsklick wie im Alltag)
  const row = page.locator(".project-row[data-project]").first();
  await row.waitFor({ timeout: 60_000 });
  const id = (await row.getAttribute("data-project"))!;
  const p = await page.evaluate((x) => ({ id: x, name: (window as unknown as { __bergworkTest: Api }).__bergworkTest.store.getState().projects.find((q) => q.id === x)!.name }), id);
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Projekt löschen…" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(`„${p.name}“ löschen`);
  const parts = dialog.getByTestId("delete-project-parts");
  await expect(parts.locator('[data-part="folder"] [role="checkbox"]')).toHaveAttribute("aria-checked", "true");
  if (await parts.locator('[data-part="plan"]').count()) await expect(parts.locator('[data-part="plan"] [role="checkbox"]')).toHaveAttribute("aria-checked", "false");
  await page.screenshot({ path: test.info().outputPath("dialog.png") });
  await test.info().attach("dialog", { path: test.info().outputPath("dialog.png"), contentType: "image/png" });
  // Plan ankreuzen → zweite Rückfrage „Endgültig löschen?“; abbrechen führt zurück in den Dialog
  if (await parts.locator('[data-part="plan"]').count()) {
    await parts.locator('[data-part="plan"] [role="checkbox"]').click();
    await dialog.getByRole("button", { name: "Löschen" }).click();
    const confirm = page.getByRole("dialog").filter({ hasText: "Endgültig löschen?" });
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Abbrechen" }).click();
    await parts.locator('[data-part="plan"] [role="checkbox"]').click();
  }
  await page.getByRole("dialog").getByRole("button", { name: "Löschen" }).click();
  await expect.poll(() => has(page, p.id), { timeout: 20_000 }).toBe(false);
  await expect(page.getByText(`„${p.name}“ gelöscht`).first()).toBeVisible();
});

test("Von Kollegen gelöscht: Hinweis mit Name statt „Projektordner fehlt“, Ausblenden schließt ihn", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(`${BASE}#/company/projects`);
  await api(page);
  const name = await page.evaluate(() => {
    const api = (window as unknown as { __bergworkTest: Api }).__bergworkTest;
    const s = api.store.getState();
    const p = s.projects.find((x) => !x.archived && !x.baseId)!;
    const other = s.people.find((x) => x.id !== s.me)!;
    api.store.applyExternal((d) => {
      const q = d.projects.find((x) => x.id === p.id)!;
      q.archived = true;
      q.vanishedAt = new Date().toISOString();
      d.graph = { pending: d.graph?.pending ?? 0, ...d.graph, deletions: { entries: { [p.id]: { id: p.id, name: p.name, by: { id: other.id, name: "Martin" }, at: new Date().toISOString(), keys: [], folder: "trash", parts: ["data", "folder"] } } } };
    });
    return p.name;
  });
  const hint = page.getByTestId("projects-deleted");
  await expect(hint).toBeVisible();
  await expect(hint).toContainText(name);
  await expect(hint).toContainText("von Martin");
  await expect(page.getByTestId("projects-vanished")).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("hinweis.png") });
  await test.info().attach("hinweis", { path: test.info().outputPath("hinweis.png"), contentType: "image/png" });
  await hint.getByRole("button", { name: "Ausblenden" }).click();
  await expect(hint).toHaveCount(0);
});
