// Rückmeldung 24.11.2026: eine nicht erledigte Mail war vorhanden, die Zahl am Reiter Mail fehlte – eine Mail vor dem Beginn mit berg:work zählt nicht. Die Zeile zeigt
// das (gestrichelter Haken, Grund im Tooltip), „Trotzdem zählen“ im Menü hebt die Zahl am Reiter Mail.
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

const SUBJECT = "E2E Altlast vor dem Beginn";
type Draft = Record<string, unknown>;
type Api = { store: { mutate(label: string, fn: (d: { me: string; mails: Draft[]; mailboxes: { id: string; kind: string; ownerId?: string }[]; personalSetup?: Record<string, Draft> }) => void): void } };

async function mailTabCount(page: Page): Promise<number> {
  const badge = page.locator('[role="tab"][data-tab="mail"] .tab-count');
  return (await badge.count()) ? Number((await badge.innerText()).trim()) : 0;
}

// Prüfmandant mit Test-Schnittstelle (wie tests/terminzaehlung.spec.ts)
const BASE = "?seed=gross&e2e=1";

test("vor dem Beginn mit berg:work: gestrichelter Haken mit Grund, „Trotzdem zählen“ hebt die Zahl am Reiter", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto(`${BASE}#/personal/mail`);
  await expect.poll(() => page.evaluate(() => !!(window as unknown as { __bergworkTest?: Api }).__bergworkTest), { timeout: 90_000 }).toBe(true);
  await page.locator(".tabbar").waitFor({ timeout: 90_000 });
  const before = await mailTabCount(page);

  await page.evaluate((subject) => {
    const t = (window as unknown as { __bergworkTest: Api }).__bergworkTest;
    t.store.mutate("E2E Altlast", (d) => {
      const box = d.mailboxes.find((b) => b.kind === "personal" && b.ownerId === d.me)!.id;
      // Beginn in einer Stunde: die eben eingegangene Mail liegt davor und steht oben in der Liste (Liste lädt nur einen Ausschnitt)
      d.personalSetup![d.me] = { ...d.personalSetup![d.me], since: new Date(Date.now() + 3_600_000).toISOString() };
      d.mails.push({ id: "m-e2e-alt", mailboxId: box, folderId: `${box}:inbox`, conversationId: "conv-e2e-alt", direction: "in", from: { name: "Kunde Alt", email: "alt@kunde.example" }, to: [], cc: [], subject, body: "Noch offen", date: new Date(Date.now() - 60_000).toISOString(), read: true, done: false, flagged: false, attachments: [] });
    });
  }, SUBJECT);

  const row = page.locator(".ml-list .ml-row", { hasText: SUBJECT });
  await expect(row).toHaveCount(1);
  await expect(row.locator(".ml-row-check.is-settled")).toHaveCount(1);
  await expect(row.getByRole("checkbox", { name: "Als erledigt abhaken" })).toHaveAttribute("data-tip", /Zählt nicht als offen: vor deinem Beginn mit berg:work/);
  expect(await mailTabCount(page)).toBeLessThanOrEqual(before);
  const counted = await mailTabCount(page);

  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Trotzdem zählen" }).click();
  await expect.poll(() => mailTabCount(page)).toBe(counted + 1);
  await expect(row.locator(".ml-row-check.is-settled")).toHaveCount(0);
  await expect(page.locator('[role="tab"][data-tab="mail"] .tab-count')).toHaveAttribute("data-tip", /Nicht gezählt: Mails vor deinem Beginn/);

  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "„Trotzdem zählen“ aufheben" }).click();
  await expect.poll(() => mailTabCount(page)).toBe(counted);

  // der Beginn selbst ist wählbar: Menü führt zu „Meine Einstellungen“ mit Datum und Herkunft
  await expect(row.getByRole("checkbox", { name: "Als erledigt abhaken" })).toHaveAttribute("data-tip", /automatisch: erster Abgleich.*\n.*„Beginn mit berg:work ändern“/s);
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Beginn mit berg:work ändern" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator(".ob-start")).toContainText("automatisch: erster Abgleich");
  await expect(dialog.getByRole("button", { name: "Beginn mit berg:work" })).toBeVisible();
});
