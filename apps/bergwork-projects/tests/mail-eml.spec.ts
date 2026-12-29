// Rückmeldung 22.11.2026: „Mailanhänge ablegen“ legt auf Wunsch die Mail selbst als .eml mit ab. In der echten Oberfläche:
// ⚡ Automationen → „Alle Automationen …“ → „Mailanhänge ablegen“ → Schalter „Mail selbst als .eml mitablegen“, dann
// eine Mail per Rechtsklick einem Projekt zuordnen → Anhänge und die .eml liegen im selben Ordner. Zustand über
// localStorage (wie kerna.spec.ts).
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

const KEY = "bergwork-projects:v3";
type File = { id: string; name: string; kind: string; parentId: string | null; rootId: string; sourceMailId?: string; mailCopy?: boolean; mime?: string; trashedAt?: string };
type Snap = { files: File[]; mails: { id: string; conversationId: string; archivedFolderId?: string }[]; setup?: { automations?: { id: string; values?: Record<string, unknown> }[] } };

async function state(page: Page): Promise<Snap> {
  await page.waitForFunction((k) => !!localStorage.getItem(k), KEY);
  return page.evaluate((k) => JSON.parse(localStorage.getItem(k)!).state ?? JSON.parse(localStorage.getItem(k)!), KEY);
}
const item = (page: Page, text: string | RegExp) => page.locator("[role='menuitem'], [role='menuitemradio'], [role='menuitemcheckbox']").filter({ hasText: text }).last();

test.use({ viewport: { width: 1440, height: 900 } });

test("Mailanhänge ablegen mit „Mail selbst als .eml mitablegen“: Anhänge und .eml im selben Ordner", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("#/personal/mail");
  await page.locator(".tabbar").waitFor();
  // die mitgelieferte Automation übernimmt die Anhang-Regel kurz nach dem Start
  await expect.poll(async () => (await state(page)).setup?.automations?.some((a) => a.id === "bergwork.mail-attachments") ?? false, { timeout: 30_000 }).toBe(true);

  await page.getByRole("button", { name: "Automationen", exact: true }).first().click();
  await page.getByRole("button", { name: "Alle Automationen …" }).click();
  await page.locator(".auto-row-main").filter({ hasText: "Mailanhänge ablegen" }).click();
  const toggle = page.getByRole("switch", { name: "Mail selbst als .eml mitablegen" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");

  await page.locator(".ml-row").filter({ hasText: "Neue Halle – wo genau abstecken?" }).click({ button: "right" });
  await item(page, "Projekt zuordnen").click();
  // gemeinsame Projektwahl (ui/projectPick.tsx): tippen, Enter
  await page.locator(".pp-dialog input").fill("Mühlenhof");
  await page.keyboard.press("Enter");

  const filed = async () => {
    const s = await state(page);
    const mail = s.mails.find((m) => m.conversationId === "conv-maier-anfrage" && m.archivedFolderId);
    if (!mail) return null;
    const files = s.files.filter((f) => f.kind === "file" && f.sourceMailId === mail.id && !f.trashedAt && f.rootId === "root:p-muehlenhof");
    const eml = files.filter((f) => f.mailCopy);
    if (!eml.length) return null;
    return { eml: eml.map((f) => ({ name: f.name, mime: f.mime, same: f.parentId === mail.archivedFolderId })), attachments: files.filter((f) => !f.mailCopy).map((f) => f.name).sort() };
  };
  await expect.poll(filed, { timeout: 30_000 }).not.toBeNull();
  const out = (await filed())!;
  expect(out.attachments).toEqual(["Hallenplan_Statik.pdf", "Lage_Skizze.jpg"]);
  expect(out.eml).toEqual([{ name: expect.stringMatching(/ Neue Halle – wo genau abstecken\.eml$/), mime: "message/rfc822", same: true }]);
});
