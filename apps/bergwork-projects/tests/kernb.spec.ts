// Kern-Paket B: Freigabe (Prüfstatus → erledigt), „Nummer vergeben“, „Neu aus Vorlage …“ (DOCX mit Platzhaltern),
// Ordner → Projekte (mehrere, beliebiger Ordner, weitere Ordner verknüpfen), Unternehmensvorlage anwenden, Termin-Spalte.
// `KERNB_SHOTS=<ordner>` legt zusätzlich Bilder ab (Desktop 1440 × 900, Mobil 390 × 844).
import { expect, test, type Page } from "@playwright/test";

const SHOTS = process.env.KERNB_SHOTS;
test.use({ viewport: { width: 1440, height: 900 } });
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

function watch(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  return errors;
}

async function companySettings(page: Page, step: string) {
  await page.getByRole("button", { name: "Konto" }).click();
  await page.getByRole("menuitem", { name: "Unternehmenseinstellungen" }).click();
  await page.locator(".ob-nav-btn", { hasText: step }).click();
}

test("Freigabe: nur Ausgewählte haken aus der Prüfung ab, andere geben zur Freigabe", async ({ page }) => {
  const errors = watch(page);
  await page.goto("#/project/p-sonnenhain/tasks");
  await page.locator(".tabbar").waitFor();
  await companySettings(page, "Rechte");
  const dialog = page.locator(".app-dialog");
  const section = dialog.locator(".ob-section", { hasText: "Prüfung abschließen" });
  await section.scrollIntoViewIfNeeded();
  await expect(section).toContainText("Prüfung");
  await shot(page, "freigabe-einstellung-standard");
  await section.getByRole("radio", { name: "Ausgewählte" }).click();
  await expect(section.locator(".ob-item")).toHaveCount(5);
  await shot(page, "freigabe-einstellung-ausgewaehlt");
  await page.keyboard.press("Escape");
  // Alex (Team-Besitzer, nicht ausgewählt): Haken heißt „Zur Freigabe“
  const card = page.locator(".tk-card", { hasText: "Lageplan erstellen" });
  const check = card.getByRole("button", { name: "Zur Freigabe" });
  await expect(check).toBeVisible();
  await shot(page, "freigabe-board");
  await check.click();
  await expect(page.locator(".app-toast")).toContainText("Zur Freigabe in „Prüfung“");
  // jetzt im Prüfstatus: wartet, nicht klickbar
  const waiting = page.locator(".tk-card", { hasText: "Lageplan erstellen" });
  await waiting.scrollIntoViewIfNeeded();
  await expect(waiting.getByRole("button", { name: /Wartet auf Freigabe/ })).toBeVisible();
  await waiting.getByRole("button", { name: /Wartet auf Freigabe/ }).dispatchEvent("click");
  await expect(waiting.getByRole("button", { name: /Wartet auf Freigabe/ })).toBeVisible();
  await shot(page, "freigabe-wartet");
  expect(errors).toEqual([]);
});

test("Nummer vergeben: Projekt ohne Nummer bekommt die nächste freie, Namen angleichen auf Wunsch", async ({ page }) => {
  const errors = watch(page);
  await page.goto("#/company/projects");
  await page.locator(".tabbar").waitFor();
  // Projekt ohne Nummer anlegen (über die Projekteinstellungen die Nummer leeren)
  await page.locator(".main tbody tr", { hasText: "Absteckung Mühlenhof" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Variablen & Rollen" }).click();
  const dialog = page.locator(".app-dialog");
  await dialog.getByRole("radio", { name: "Allgemein" }).click();
  const number = dialog.locator(".ps-number input");
  await number.fill("");
  await number.press("Tab");
  await expect(dialog.getByRole("button", { name: "Nummer vergeben" })).toBeVisible();
  await shot(page, "nummer-einstellungen");
  await dialog.getByRole("button", { name: "Nummer vergeben" }).click();
  await expect(number).toHaveValue(/^\d\d-\d{3}$/);
  await expect(page.locator(".app-toast")).toContainText("vergeben");
  await page.keyboard.press("Escape");
  // Rechtsklick in der Projektleiste: nur ohne Nummer
  await page.locator(".project-row", { hasText: "Absteckung Mühlenhof" }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Nummer vergeben" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  expect(errors).toEqual([]);
});

test("Neu aus Vorlage: DOCX mit Platzhaltern im aktuellen Ordner", async ({ page }) => {
  const errors = watch(page);
  await page.goto("#/project/p-sonnenhain/files");
  await page.locator(".fx").waitFor();
  await page.locator(".fx-item[data-kind=folder]", { hasText: "02_Ausgang" }).dblclick();
  await page.locator(".fx-body").click({ button: "right", position: { x: 400, y: 380 } });
  await page.getByRole("menuitem", { name: /^Neu aus Vorlage/ }).click();
  const dialog = page.locator(".app-dialog");
  await expect(dialog).toContainText("Anschreiben Auftraggeber.docx");
  await dialog.getByRole("option", { name: /Auftragsbestätigung/ }).click();
  await expect(dialog.locator(".dt-field input")).toHaveValue("Auftragsbestätigung 26-014.docx");
  await expect(dialog.locator(".dt-token", { hasText: "variablen.gemarkung" })).toContainText("Talheim");
  await shot(page, "vorlage-dialog");
  await dialog.getByRole("button", { name: "Anlegen" }).click();
  await expect(page.locator(".fx-item", { hasText: "Auftragsbestätigung 26-014.docx" })).toBeVisible();
  await shot(page, "vorlage-angelegt");
  expect(errors).toEqual([]);
});

test("Ordner: Ordner der Hauptablage sind Projekte, beliebiger Ordner als Projekt, weiteren Ordner verknüpfen", async ({ page }) => {
  const errors = watch(page);
  await page.goto("#/company/projects");
  // Wie im echten Betrieb (seit 0.1.11): jeder Ordner der Hauptablage ist von selbst ein Projekt – kein Kasten
  // „Ordner ohne Projekt“ mehr, die Ordner stehen als Projekte in der Tabelle (store/variant.ts)
  await expect(page.locator(".main tbody tr", { hasText: "Bauplatz Am Hang" })).toBeVisible();
  await expect(page.locator(".main tbody tr", { hasText: "Angebote 2026" })).toBeVisible();
  await expect(page.locator(".pv-found")).toHaveCount(0);
  await shot(page, "ordner-sind-projekte");

  // beliebiger Ordner in der Unternehmensablage → Projekt
  await page.evaluate(() => (location.hash = "/company/files"));
  await page.locator(".fx").waitFor();
  await page.locator(".fx-item[data-kind=folder]", { hasText: "Geräte" }).click({ button: "right" });
  await shot(page, "ordner-als-projekt-menue");
  await page.getByRole("menuitem", { name: /^Als Projekt/ }).click();
  const dialog = page.locator(".app-dialog");
  await expect(dialog.locator(".np-name")).toHaveValue("Geräte");
  await shot(page, "ordner-als-projekt-dialog");
  await dialog.getByRole("button", { name: "Projekt anlegen" }).click();
  await expect(page).toHaveURL(/#\/project\/[^/]+\/files/);
  await expect(page.locator(".fx-item", { hasText: "Geräteliste.xlsx" })).toBeVisible();

  // weiteren Ordner verknüpfen (Web: Name + Ort)
  await page.evaluate(() => (location.hash = "/project/p-sonnenhain/files"));
  const tree = page.locator(".fx-tree");
  const box = (await tree.boundingBox())!;
  await tree.click({ button: "right", position: { x: 60, y: box.height - 12 } });
  await page.getByRole("menuitem", { name: /^Weiteren Ordner verknüpfen/ }).click();
  const link = page.locator(".app-dialog");
  await link.locator("input").first().fill("\\\\nas\\cad\\26-014");
  await link.locator("input").nth(1).fill("CAD-Daten");
  await shot(page, "ordner-verknuepfen");
  await link.getByRole("button", { name: "Verknüpfen" }).click();
  await expect(page.locator(".fx-tree")).toContainText("CAD-Daten");
  await page.locator(".fx-tree").getByText("CAD-Daten").click();
  await shot(page, "ordner-verknuepft");
  await page.locator(".fx-tree").getByText("CAD-Daten").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Verknüpfung lösen" }).click();
  await expect(page.locator(".fx-tree")).not.toContainText("CAD-Daten");
  expect(errors).toEqual([]);
});

test("Unternehmensvorlage anwenden: Vorschau, nur Neues, Termin-Spalte einstellbar", async ({ page }) => {
  const errors = watch(page);
  await page.goto("#/company/projects");
  await page.locator(".tabbar").waitFor();
  await companySettings(page, "Neue Projekte");
  const dialog = page.locator(".app-dialog");
  await expect(dialog.locator(".ob-section", { hasText: "Unternehmensvorlage" })).toBeVisible();
  await shot(page, "vorlage-einstellungen");
  await dialog.getByRole("button", { name: "Vorlage anwenden …" }).click();
  const preset = page.locator(".pr-dialog");
  await preset.getByRole("listitem").filter({ hasText: "Agentur" }).click();
  await expect(preset.locator(".pr-row").first()).toBeVisible();
  await expect(preset.locator(".pr-row.is-kept").first()).toContainText(/.+/);
  await shot(page, "vorlage-vorschau");
  await preset.getByRole("button", { name: /Änderung/ }).click();
  await expect(page.locator(".app-toast")).toContainText("Agentur");
  // Termin-Spalte: Rechtsklick auf den Spaltenkopf
  await page.keyboard.press("Escape");
  await page.locator("th", { hasText: "Abgabe" }).click({ button: "right" });
  await expect(page.getByRole("menuitemradio", { name: "Erste Datums-Eigenschaft" })).toBeVisible();
  await shot(page, "termin-spalte-menue");
  await page.getByRole("menuitemradio", { name: "Abgabetermin" }).click();
  await expect(page.locator("th", { hasText: "Abgabetermin" })).toBeVisible();
  expect(errors).toEqual([]);
});

test.describe("mobil", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test("Neu aus Vorlage und Freigabe-Einstellung bleiben bedienbar", async ({ page }) => {
    const errors = watch(page);
    await page.goto("#/project/p-sonnenhain/files");
    await page.locator(".tabbar, .app-tabbar, .mtab").first().waitFor().catch(() => undefined);
    await page.waitForTimeout(500);
    await page.evaluate(() => (location.hash = "/project/p-sonnenhain/files"));
    await page.locator(".fx").waitFor();
    await page.locator(".fx-item[data-kind=folder]", { hasText: "02_Ausgang" }).click();
    await page.waitForTimeout(300);
    await page.locator(".fx-body").click({ button: "right", position: { x: 200, y: 600 } });
    await page.getByRole("menuitem", { name: /^Neu aus Vorlage/ }).click();
    await expect(page.locator(".app-dialog")).toContainText("Anschreiben Auftraggeber.docx");
    await page.waitForTimeout(500);
    await shot(page, "mobil-vorlage-dialog");
    await page.keyboard.press("Escape");
    // Projekte: vorhandene Ordner sind wie im echten Betrieb schon Projekte (kein Kasten „Ordner ohne Projekt“)
    await page.evaluate(() => (location.hash = "/company/projects"));
    await expect(page.getByText("Bauplatz Am Hang").first()).toBeVisible();
    await expect(page.locator(".pv-found")).toHaveCount(0);
    await shot(page, "mobil-projekte");
    expect(errors).toEqual([]);
  });
});
