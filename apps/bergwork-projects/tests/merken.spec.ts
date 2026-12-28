// Rückmeldung 20.11.2026: Scrollposition und Aufklappen immer merken (src/ui/remember.ts)
import { expect, test } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 420 } });

test("Seitenleiste: aufgeklappte Gruppe und Scrollstelle bleiben nach dem Neuladen", async ({ page }) => {
  await page.goto("#/personal/mail");
  const list = page.locator(".sidebar-list");
  await list.locator(".project-row").first().waitFor();
  // eine zugeklappte Gruppe aufklappen
  const closed = list.locator('.app-group-head button[aria-expanded="false"]').first();
  const label = (await closed.textContent())!.trim();
  await closed.click();
  await expect(list.locator(".app-group-head button", { hasText: label })).toHaveAttribute("aria-expanded", "true");
  await list.evaluate((el) => (el.scrollTop = 60));
  const top = await list.evaluate((el) => el.scrollTop);
  expect(top).toBeGreaterThan(0);
  await page.waitForTimeout(600);
  await page.reload();
  await list.locator(".project-row").first().waitFor();
  await expect(list.locator(".app-group-head button", { hasText: label })).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(top);
});

test("Mail: Scrollstelle je Ordner beim Zurückkehren", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/mail");
  const list = page.locator(".ml-list");
  await list.locator('[role="option"]').nth(2).waitFor({ state: "attached" });
  await list.evaluate((el) => (el.scrollTop = 50));
  const top = await list.evaluate((el) => el.scrollTop);
  await page.waitForTimeout(600);
  await page.goto("#/project/p-sonnenhain/tasks");
  await page.locator(".tk-card, .tk-row, tr").first().waitFor();
  await page.goto("#/project/p-sonnenhain/mail");
  await list.locator('[role="option"]').first().waitFor();
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(top);
});

test("Abgleich (Änderung von außen) lässt Seitenleiste und Mailliste stehen", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/mail");
  const side = page.locator(".sidebar-list");
  const list = page.locator(".ml-list");
  await list.locator('[role="option"]').nth(2).waitFor({ state: "attached" });
  await side.evaluate((el) => (el.scrollTop = 60));
  await list.evaluate((el) => (el.scrollTop = 50));
  const before = [await side.evaluate((el) => el.scrollTop), await list.evaluate((el) => el.scrollTop)];
  // wie ein Abgleich: neue Mail und geänderter Projektname kommen von außen
  await page.evaluate(async () => {
    const store = await window.__bergworkMod("store/store");
    store.applyExternal((d: { mails: { subject: string }[]; projects: { name: string }[] }) => {
      d.mails.push({ ...structuredClone(d.mails[0]!), id: "m-abgleich", subject: "Neu aus dem Abgleich" } as never);
      d.projects[0]!.name += " ";
    });
  });
  await page.waitForTimeout(500);
  expect([await side.evaluate((el) => el.scrollTop), await list.evaluate((el) => el.scrollTop)]).toEqual(before);
});

test("Mail: aufgeklappte Nachrichten je Konversation bleiben gemerkt", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/mail");
  const rows = page.locator(".ml-list [role=option]");
  await rows.first().waitFor();
  // Konversation mit zugeklappten (älteren) Nachrichten suchen
  const count = await rows.count();
  let found = -1;
  for (let i = 0; i < count && found < 0; i += 1) {
    await rows.nth(i).click();
    await page.waitForTimeout(300);
    if (await page.locator(".ml-msg.is-collapsed").count()) found = i;
  }
  test.skip(found < 0, "keine Konversation mit zugeklappten Nachrichten im Beispiel");
  const collapsedBefore = await page.locator(".ml-msg.is-collapsed").count();
  await page.locator(".ml-msg.is-collapsed").first().click();
  await expect(page.locator(".ml-msg.is-collapsed")).toHaveCount(collapsedBefore - 1);
  await page.waitForTimeout(500);
  await page.reload();
  await rows.nth(found).click();
  await expect(page.locator(".ml-msg.is-collapsed")).toHaveCount(collapsedBefore - 1);
});

// Rückmeldung 20.11.: je Projekt und darin je Reiter merken, wo man zuletzt war, z. B. Ordner oder Mail (store/nav.ts: je Projekt+Reiter, nicht je Fenster)
test("je Projekt und Reiter: Ordner und Mail bleiben beim Wechseln und nach dem Neuladen", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const hashOf = () => page.evaluate(() => decodeURIComponent(location.hash));
  const row = (name: RegExp) => page.locator(".sidebar-list .project-row", { hasText: name }).first();

  // Sonnenhain › Mail: eine Konversation öffnen
  await page.goto("#/project/p-sonnenhain/mail");
  const conv = page.locator(".ml-list [role=option]").nth(1);
  await conv.click();
  await expect.poll(hashOf).toMatch(/#\/project\/p-sonnenhain\/mail\?item=/);
  const mailHash = await hashOf();

  // Sonnenhain › Dateien: in einen Ordner gehen
  await page.locator(".tabs").getByRole("tab", { name: "Dateien" }).click();
  const folder = page.locator(".fx-item[data-kind=folder]").first();
  await folder.waitFor();
  await folder.dblclick();
  await expect.poll(hashOf).toMatch(/#\/project\/p-sonnenhain\/files\?item=/);
  const filesHash = await hashOf();

  // anderes Projekt und zurück: wieder Dateien im selben Ordner
  await row(/Uferbogen/).click();
  await expect.poll(hashOf).toContain("p-uferbogen");
  await row(/Sonnenhain/).click();
  await expect.poll(hashOf).toBe(filesHash);

  // Reiter Mail: dieselbe Konversation
  await page.locator(".tabs").getByRole("tab", { name: "Mail" }).click();
  await expect.poll(hashOf).toBe(mailHash);
  await expect(page.locator(".ml-list [role=option][aria-selected=true]")).toHaveCount(1);

  // Neustart: Projekt über die Seitenleiste öffnen → zuletzt offener Reiter mit Auswahl
  await page.waitForTimeout(500);
  await page.goto("#/personal/tasks");
  await page.reload();
  await row(/Sonnenhain/).click();
  await expect.poll(hashOf).toBe(mailHash);
});
