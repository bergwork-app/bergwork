// Kern-Paket A in der Oberfläche: geteilte Projektmails (Herkunft, Antwort aus dem eigenen Postfach mit Zuordner in
// CC, „Nur für mich“ beim Zuordnen), Eingang-Zahlen an Name und Unternehmen, Ordner „Einzusortieren“, nicht
// zugewiesene Aufgaben → Rolle, Neues Projekt aus Mail (Ziehen auf die Projektleiste und Rechtsklick),
// Sichtbarkeit des Firmenpostfachs. Zustand über localStorage.
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

const KEY = "bergwork-projects:v3";
type Snap = {
  setup?: { unassignedTasksFor?: string; mailboxAccess?: Record<string, { policy: string; personIds: string[] }>; intakeFolders?: string[] };
  personalSetup?: Record<string, { areaCount?: string; privateMail?: string[] }>;
  mails: { id: string; conversationId: string; mailboxId: string; shared?: { by: string } }[];
  conversations: Record<string, string>;
  projects: { id: string; name: string; roles: { key: string; contactIds: string[] }[] }[];
};
async function state(page: Page): Promise<Snap> {
  await page.waitForFunction((k) => !!localStorage.getItem(k), KEY);
  await page.waitForTimeout(400);
  return page.evaluate((k) => JSON.parse(localStorage.getItem(k)!).state ?? JSON.parse(localStorage.getItem(k)!), KEY);
}
const item = (page: Page, text: string | RegExp) => page.locator("[role='menuitem'], [role='menuitemradio'], [role='menuitemcheckbox']").filter({ hasText: text }).last();
async function open(page: Page, hash: string) {
  await page.goto(hash);
  await page.locator(".tabbar").waitFor();
  await page.waitForTimeout(300);
}
async function palette(page: Page, text: string) {
  await page.keyboard.press("Control+k");
  await page.locator("input:focus").waitFor();
  await page.keyboard.type(text);
  await page.waitForTimeout(200);
  await page.keyboard.press("Enter");
}
const row = (page: Page, label: string) => page.locator(".ob-row").filter({ hasText: label }).first();
const area = (page: Page, i: 0 | 1) => page.locator(".sidebar-areas .area-row").nth(i);

test.describe("Desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("geteilte Projektmail: Herkunft, Antwort aus dem eigenen Postfach, Zuordner in CC", async ({ page }) => {
    await open(page, "#/project/p-uferbogen/mail");
    const shared = page.locator(".ml-row").filter({ hasText: "Grenzstein an der Südecke" });
    await expect(shared.locator(".ml-shared-by")).toHaveText(/von Tobias/);
    await shared.click();
    await expect(page.locator(".ml-shared-tag")).toContainText("Von Tobias Kerbler zugeordnet");
    // reine Kopie: kein Archivieren/Löschen (gehört in den Projektordner)
    await expect(page.locator(".ml-reader-bar, .ml-reader-head").first().getByRole("button", { name: "Löschen" })).toHaveCount(0);
    await page.locator(".ml-msg-actions").first().getByRole("button", { name: "Antworten" }).click();
    await expect(page.locator(".ml-composer, .cmp").first()).toContainText("Tobias Kerbler");
    await expect(page.locator(".ml-composer, .cmp").first()).toContainText("Alex Weber");
  });

  test("Zuordnen zeigt „mit dem Projektteam geteilt“, „Nur für mich“ nimmt die Kopie heraus", async ({ page }) => {
    await open(page, "#/personal/mail");
    const before = Number((await area(page, 0).locator(".app-count").textContent()) ?? "0");
    await page.locator(".ml-row").filter({ hasText: "Neue Halle – wo genau abstecken?" }).click({ button: "right" });
    await item(page, "Projekt zuordnen").click();
    // gemeinsame Projektwahl (ui/projectPick.tsx): tippen, Enter
    await page.locator(".pp-dialog input").fill("Mühlenhof");
    await page.keyboard.press("Enter");
    const toast = page.locator(".app-toast").last();
    await expect(toast).toContainText("mit dem Projektteam geteilt");
    // Zahl am eigenen Namen = Eingang: eine Konversation weniger
    await expect(area(page, 0).locator(".app-count")).toHaveText(String(before - 1));
    let s = await state(page);
    expect(s.mails.some((m) => m.conversationId === "conv-maier-anfrage" && m.shared?.by === "u-alex")).toBe(true);
    await toast.getByRole("button", { name: "Nur für mich" }).click();
    s = await state(page);
    expect(s.mails.some((m) => m.conversationId === "conv-maier-anfrage" && m.shared)).toBe(false);
    expect(s.personalSetup?.["u-alex"]?.privateMail).toContain("conv-maier-anfrage");
    expect(s.conversations["conv-maier-anfrage"]).toBe("p-muehlenhof");
    // im Projekt: Umschalter zurück auf geteilt
    await open(page, "#/project/p-muehlenhof/mail");
    await page.locator(".ml-row").filter({ hasText: "Neue Halle" }).click();
    await expect(page.locator(".ml-share-chip")).toHaveText(/Nur für mich/);
    await page.locator(".ml-share-chip").click();
    await item(page, "Mit Projektteam geteilt").click();
    await expect(page.locator(".ml-share-chip")).toHaveText(/Mit Projektteam geteilt/);
  });

  test("Eingang am Unternehmen; Ordner „Einzusortieren“ per Rechtsklick", async ({ page }) => {
    await open(page, "#/company/files");
    const count = async () => Number((await area(page, 1).locator(".app-count").textContent().catch(() => "0")) || "0");
    const before = await count();
    expect(before).toBeGreaterThan(0);
    // Scan-Eingang ist markiert (Beispieldaten) – Markierung lösen, Zahl sinkt um die Scans
    await page.locator(".fx-row, [role='row']").filter({ hasText: "Scan-Eingang" }).first().click({ button: "right" });
    await item(page, "Einzusortieren").click();
    await expect.poll(count).toBe(before - 2);
    const s = await state(page);
    expect(s.setup?.intakeFolders ?? []).toEqual([]);
  });

  test("Zahl am Namen: früheres Verhalten als Opt-in; nicht zugewiesene Aufgaben → Projektleitung", async ({ page }) => {
    await open(page, "#/personal/mail");
    const intake = await area(page, 0).locator(".app-count").textContent();
    await area(page, 0).click({ button: "right" });
    await item(page, "Meine Einstellungen").click();
    await page.getByRole("button", { name: /Postfächer/ }).first().click();
    await row(page, "Zahl an meinem Namen").getByRole("radio", { name: "Alles Offene" }).click();
    await page.getByRole("button", { name: "Fertig" }).click();
    await expect(area(page, 0).locator(".app-count")).not.toHaveText(intake ?? "");
    let s = await state(page);
    expect(s.personalSetup?.["u-alex"]?.areaCount).toBe("all");

    await palette(page, "Unternehmenseinstellungen");
    await page.getByRole("button", { name: /Arbeitsweise/ }).first().click();
    await row(page, "Nicht zugewiesene Aufgaben zählen für").getByRole("button").click();
    await item(page, "Projektleitung").click();
    s = await state(page);
    expect(s.setup?.unassignedTasksFor).toBe("lead");
  });

  test("Neues Projekt aus Mail: Rechtsklick und Ziehen auf die Projektleiste, vorausgefüllt", async ({ page }) => {
    await open(page, "#/personal/mail");
    await page.locator(".ml-row").filter({ hasText: "Bodengutachten Sonnenhalde" }).click({ button: "right" });
    await item(page, "Neues Projekt aus Mail").click();
    const dlg = page.locator(".np-flow");
    await expect(dlg).toContainText("Aus Mail");
    await expect(dlg).toContainText("Bodengutachten Sonnenhalde");
    await dlg.getByRole("button", { name: "Projekt anlegen" }).click();
    await expect(page.locator(".ml-reader-title")).toHaveText("Bodengutachten Sonnenhalde");
    const s = await state(page);
    const p = s.projects.find((x) => x.name === "Bodengutachten Sonnenhalde")!;
    expect(s.conversations[s.mails.find((m) => m.mailboxId === "mb-alex" && m.conversationId && s.conversations[m.conversationId] === p.id)!.conversationId]).toBe(p.id);

    // Ziehen auf den Leerraum der Projektleiste
    await open(page, "#/personal/mail");
    const rowEl = page.locator(".ml-row").filter({ hasText: "Neue Halle" });
    const list = page.locator(".sidebar-list");
    const box = (await list.boundingBox())!;
    await rowEl.dragTo(list, { targetPosition: { x: 60, y: box.height - 40 } });
    await expect(page.locator(".np-flow")).toContainText("Neue Halle – wo genau abstecken?");
    await expect(page.locator(".np-flow")).toContainText("Georg Maier wird Auftraggeber");
  });

  test("Firmenpostfach nur für Ausgewählte sichtbar", async ({ page }) => {
    await open(page, "#/company/mail");
    await palette(page, "Unternehmenseinstellungen");
    await page.getByRole("button", { name: /Team und Postfach/ }).first().click();
    await row(page, "In berg:work sichtbar für").getByRole("radio", { name: "Ausgewählte" }).click();
    await page.getByLabel("Alex Weber: In berg:work sichtbar für").click();
    await page.getByRole("button", { name: "Anleitung für die IT" }).click();
    await expect(page.locator(".wk-guide-body")).toContainText("Vollzugriff");
    await page.getByRole("button", { name: "Fertig" }).click();
    await expect(page.locator(".view")).toContainText("Kein Firmenpostfach für dich freigegeben");
    const s = await state(page);
    expect(s.setup?.mailboxAccess?.["mb-info"]?.personIds).not.toContain("u-alex");
  });
});

test.describe("Mobil", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("geteilte Mail im Projekt, „Neues Projekt aus Mail“ im Menü", async ({ page }) => {
    await open(page, "#/project/p-uferbogen/mail");
    await expect(page.locator(".ml-row").filter({ hasText: "Grenzstein" }).locator(".ml-shared-by")).toBeVisible();
    await open(page, "#/personal/mail");
    await page.locator(".ml-row").filter({ hasText: "Bodengutachten" }).click({ button: "right" });
    await expect(item(page, "Neues Projekt aus Mail")).toBeVisible();
  });
});
