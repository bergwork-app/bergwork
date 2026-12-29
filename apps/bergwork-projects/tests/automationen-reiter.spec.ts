// Rückmeldung 23.11.2026 (Foto 0.1.18: Reiter „Mailanhänge“ mit Ordner Eingang/Ausgang und Anhang-Regel, darunter „Noch
// keine Automationen“, obwohl seine persönliche „Mailanhänge ablegen“ lief): in den Projekteigenschaften ein Reiter mit den Automationen des Projekts, dort lassen sich auch neue hinzufügen – Reiter „Automationen“ mit Herkunft, Schalter je Projekt, „Wieder erben“, „Neue Automation“.
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

type S = {
  me: string;
  setup?: { automations?: { id: string }[] };
  personalSetup?: Record<string, { automations?: unknown[] }>;
  projects: { id: string; automationOverrides?: Record<string, { enabled?: boolean }> }[];
};
type Api = { store: { getState(): S; mutate(label: string, fn: (d: S) => void): void }; ui: { openDialog(r: unknown): void } };

// Prüfmandant mit Test-Schnittstelle (wie tests/ort-einmal.spec.ts)
const BASE = "?seed=gross&e2e=1";

const api = (page: Page) => page.evaluate(() => !!(window as unknown as { __bergworkTest?: Api }).__bergworkTest);
const override = (page: Page, pid: string) =>
  page.evaluate((id) => (window as unknown as { __bergworkTest: Api }).__bergworkTest.store.getState().projects.find((p) => p.id === id)?.automationOverrides?.["e2e-mine"] ?? null, pid);

test.use({ viewport: { width: 1440, height: 900 } });

test("Projekteinstellungen › Automationen: geerbte und persönliche mit Herkunft, je Projekt abschalten, kein Eingang/Ausgang", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto(`${BASE}#/personal/mail`);
  await expect.poll(() => api(page), { timeout: 90_000 }).toBe(true);
  // die mitgelieferte „Mailanhänge ablegen“ übernimmt die Anhang-Regel kurz nach dem Start (Unternehmen)
  await expect
    .poll(() => page.evaluate(() => !!(window as unknown as { __bergworkTest: Api }).__bergworkTest.store.getState().setup?.automations?.some((a) => a.id === "bergwork.mail-attachments")), { timeout: 30_000 })
    .toBe(true);
  const pid = await page.evaluate(() => {
    const t = (window as unknown as { __bergworkTest: Api }).__bergworkTest;
    const id = t.store.getState().projects.find((p) => !(p as { archived?: boolean }).archived)!.id;
    t.store.mutate("Test", (d) => {
      d.personalSetup ??= {};
      const mine = (d.personalSetup[d.me] ??= {});
      (mine.automations ??= []).push({ id: "e2e-mine", code: "export default async function () {}", manifest: { name: "Meine Ablage", trigger: { manual: "project" } }, enabled: true, createdBy: d.me, createdAt: "", updatedAt: "" });
    });
    t.ui.openDialog({ type: "project-settings", projectId: id });
    return id;
  });

  const dialog = page.locator(".ps-dialog");
  const areas = dialog.locator(".app-segments").first();
  await expect(areas.getByRole("radio", { name: "Mailanhänge" })).toHaveCount(0);
  await areas.getByRole("radio", { name: "Automationen" }).click();

  const company = dialog.locator(".auto-level-row").filter({ hasText: "Mailanhänge ablegen" });
  await expect(company).toContainText("Unternehmen");
  const mine = dialog.locator(".auto-level-row").filter({ hasText: "Meine Ablage" });
  await expect(mine).toContainText("Persönlich");
  await expect(dialog.getByRole("button", { name: "Neue Automation", exact: true })).toBeVisible();
  // Ordnerrollen und Anhang-Regel gibt es hier nicht mehr
  await expect(dialog.locator(".ps-body")).not.toContainText("Ausgang");
  await expect(dialog.locator(".ps-body")).not.toContainText("Unternehmensstandard verwenden");

  // persönliche nur in diesem Projekt aus: „angepasst“, „Wieder erben“ hebt es auf
  await mine.getByRole("switch").click();
  await expect.poll(() => override(page, pid)).toEqual({ enabled: false });
  await expect(mine).toContainText("angepasst");
  await mine.locator(".auto-level-name").click();
  await mine.getByRole("button", { name: "Wieder erben" }).click();
  await expect.poll(() => override(page, pid)).toBeNull();
  await expect(mine).not.toContainText("angepasst");
});
