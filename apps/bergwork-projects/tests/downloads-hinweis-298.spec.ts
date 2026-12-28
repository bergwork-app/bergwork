// #298 (Rückmeldung 03.12.2026, Wache 19:10): fertige Downloads melden sich unten – aber nie auf Kosten anderer Hinweise.
// Mehrere Downloads aus einer Aktion ergeben einen Hinweis („5 Dateien gespeichert“); ein stehender Hinweis mit
// „Rückgängig“ wird nie von einem Download-Hinweis verdrängt (höchstens drei Hinweise, store/ui.ts).
import { expect, test } from "@playwright/test";
import { klassischVorab } from "./darstellung";

test.beforeEach(klassischVorab);
test.use({ viewport: { width: 1440, height: 900 } });
test.setTimeout(90_000);

test("Fünf Anhänge auf einmal herunterladen, während ein Rückgängig-Hinweis steht: ein Download-Hinweis, Rückgängig bleibt", async ({ page }) => {
  await page.goto("#/personal/mail");
  const row = page.locator(".ml-row[data-conv]").first();
  await row.waitFor({ timeout: 60_000 });
  await row.click();
  const conv = (await row.getAttribute("data-conv"))!;
  // fünf Anhänge an die neueste Nachricht der Unterhaltung (Textinhalt, sofort speicherbar)
  await page.evaluate(async (conv) => {
    const { applyExternal } = await window.__bergworkMod("store/store");
    applyExternal((d: { mails: { conversationId: string; date: string; isDraft?: boolean; attachments: unknown[] }[] }) => {
      const m = d.mails.filter((x) => x.conversationId === conv && !x.isDraft).sort((a, b) => b.date.localeCompare(a.date))[0]!;
      m.attachments = Array.from({ length: 5 }, (_, i) => ({ id: `att-298-${i}`, name: `Messprotokoll ${i + 1}.csv`, mime: "text/csv", size: 20, content: { type: "text", text: `nr;x;y\n${i};0;0` } }));
    });
  }, conv);
  const chips = page.locator(".ml-reader .ml-att", { hasText: "Messprotokoll" });
  await expect(chips).toHaveCount(5);
  await chips.nth(0).locator(".ml-att-main").click({ modifiers: ["Control"] });
  await chips.nth(4).locator(".ml-att-main").click({ modifiers: ["Shift"] });
  // ein stehender Hinweis mit Rückgängig (wie „Verschoben · überschneidet sich …“)
  await page.evaluate(async () => {
    const { toast } = await window.__bergworkMod("store/ui");
    toast("Verschoben · überschneidet sich mit „Probe A“", { label: "Rückgängig", run: () => undefined });
  });
  const undo = page.locator(".app-toast", { hasText: "Verschoben · überschneidet sich" });
  await expect(undo).toBeVisible();
  await chips.nth(2).click({ button: "right" });
  const downloads: string[] = [];
  page.on("download", (d) => downloads.push(d.suggestedFilename()));
  await page.getByRole("menuitem", { name: "Herunterladen", exact: true }).click();
  await expect.poll(() => downloads.length, { timeout: 30_000 }).toBe(5);
  // genau ein Download-Hinweis, zusammengefasst; der Rückgängig-Hinweis steht weiter
  await expect(page.locator(".app-toast", { hasText: "5 Dateien gespeichert" })).toBeVisible();
  await expect(page.locator(".app-toast", { hasText: /Messprotokoll|Dateien gespeichert/ })).toHaveCount(1);
  await expect(undo).toBeVisible();
  await expect(undo.getByRole("button", { name: "Rückgängig" })).toBeVisible();
  // die Liste der Aktivitäten bleibt zu, der Punkt am Knopf zeigt „neu fertig“
  await expect(page.locator(".titlebar-transfers")).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".titlebar-transfers .tr-new")).toBeVisible();
});
