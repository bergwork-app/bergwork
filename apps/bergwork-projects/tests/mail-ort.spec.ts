// Rückmeldung 24.11.2026: Martin fand eine zugeordnete Mail aus dem freigegebenen Postfach info@ in Outlook nirgends – sie lag
// in info@ › Projekte › <Projekt>. Im Mail-Reiter steht jetzt, wo die Mail in Outlook liegt; im Projektordner des
// gemeinsamen Postfachs gibt es „Zurück in den Posteingang“ (Zuordnung bleibt).
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

const KEY = "bergwork-projects:v3";
type Snap = { mails: { id: string; conversationId: string; folderId: string }[]; conversations: Record<string, string> };

async function state(page: Page): Promise<Snap> {
  await page.waitForFunction((k) => !!localStorage.getItem(k), KEY);
  return page.evaluate((k) => JSON.parse(localStorage.getItem(k)!).state ?? JSON.parse(localStorage.getItem(k)!), KEY);
}

test.use({ viewport: { width: 1440, height: 900 } });

test("Mail aus info@ im Projekt: Ort in Outlook sichtbar, „Zurück in den Posteingang“ behält das Projekt", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("#/project/p-lindenweg/mail");
  await page.locator(".ml-row").filter({ hasText: "Fortführungsmitteilung 2026/1182" }).click();
  const ort = page.getByTestId("mail-ort").first();
  await expect(ort).toContainText(/In Outlook: info@\S+ › Projekte › /);
  await ort.getByRole("button", { name: "Zurück in den Posteingang" }).click();
  await expect(ort).toContainText(/In Outlook: info@\S+ › Posteingang/);
  await expect(ort.getByRole("button", { name: "Zurück in den Posteingang" })).toHaveCount(0);
  await expect
    .poll(async () => {
      const s = await state(page);
      const m = s.mails.find((x) => x.conversationId === "conv-info-amt");
      return { folder: m?.folderId, project: s.conversations["conv-info-amt"] };
    })
    .toEqual({ folder: "mb-info:inbox", project: "p-lindenweg" });
  // bleibt im Projekt-Mail-Reiter
  await expect(page.locator(".ml-row").filter({ hasText: "Fortführungsmitteilung 2026/1182" })).toBeVisible();
});
