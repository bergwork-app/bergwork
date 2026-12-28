// #240 (Rückmeldung 27.11.2026: die Adresse wird nicht als anklickbarer Link gezeigt – ein
// `bergwork://o/file?…&r=04_Ausgang%2F…`-Link stand in den Notizen der Aufgabe als Rohtext über drei Zeilen. Ein
// berg:work-Link erscheint als kurzer Verweis (Symbol + Name des Objekts, voller Link im Tooltip), Web-Adressen als
// Link; Klick öffnet, daneben klicken bearbeitet. Notizen (Peek, Vollbild, Board-Karte) und Kommentare.
import { expect, test, type Locator } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

const FOLDER = "bergwork://o/file?p=p-sonnenhain&r=07_Bilder";
const ELSEWHERE = "bergwork://o/file?p=p-sonnenhain&pd=b!Y56cgh-Sg0lfFYX7&pi=01PN5VX7LS27&r=04_Ausgang%2F2026-11-27%20-%20Weite%20-%20Lageplan";
const WEB = "https://example.com/plaene/lageplan.pdf";

async function expectRefs(area: Locator) {
  const links = area.locator("a.loc-link");
  await expect(links).toHaveCount(2);
  // Verweis: Name statt Adresse, Symbol davor, voller Link im Tooltip
  const ref = links.first();
  await expect(ref).toHaveText("07_Bilder");
  await expect(ref).toHaveAttribute("data-tip", FOLDER);
  await expect(ref.locator("svg")).toHaveCount(1);
  await expect(links.nth(1)).toHaveText(WEB);
}

test("berg:work-Link und Web-Adresse in Notizen und Kommentar: Verweis mit Namen, klickbar – Peek, Vollbild, Board-Karte", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  await page.locator(".tk-card").first().click();
  const peek = page.locator(".app-cpeek");
  await expect(peek).toBeVisible();
  const field = peek.locator("textarea.tk-notes");
  await field.click();
  await field.fill(`Bilder: ${FOLDER}\nPlan: ${WEB}`);
  await field.press("Control+Enter");
  const notes = peek.locator(".tk-notes.is-display");
  await expectRefs(notes);
  // Kommentar: im Feld Rohtext, nach dem Absenden der Verweis (Name aus r=, Objekt hier nicht vorhanden)
  const input = peek.getByRole("textbox", { name: "Kommentar", exact: true });
  await input.fill(`Ausgang: ${ELSEWHERE} und ${WEB}`);
  await expect(input).toHaveValue(/bergwork:\/\/o\/file/);
  await input.press("Enter");
  const comment = peek.locator(".tk-comment").last();
  const refs = comment.locator("a.loc-link");
  await expect(refs).toHaveCount(2);
  await expect(refs.first()).toHaveText("2026-11-27 - Weite - Lageplan");
  await expect(refs.first()).toHaveAttribute("data-tip", ELSEWHERE);
  await expect(refs.nth(1)).toHaveText(WEB);
  // Vollbild: dieselben Verweise
  await peek.getByRole("button", { name: "Vollbild" }).click();
  await expect(page.locator(".app-cpeek.is-full")).toBeVisible();
  await expectRefs(page.locator(".app-cpeek.is-full .tk-notes.is-display"));
  // daneben klicken bearbeitet (Rohtext im Feld)
  await notes.click({ position: { x: 4, y: 6 } });
  await expect(peek.locator("textarea.tk-notes")).toBeFocused();
  await expect(peek.locator("textarea.tk-notes")).toHaveValue(new RegExp(FOLDER.replace(/[?.]/g, "\\$&")));
  await page.keyboard.press("Tab");
  await peek.getByRole("button", { name: "Verkleinern" }).click();
  // Klick auf den Verweis öffnet den Ordner in den Dateien
  await peek.locator(".tk-notes.is-display a.loc-link").first().click();
  await expect(page).toHaveURL(/#\/project\/p-sonnenhain\/files/);
  await expect(page.locator(".fx-address, .fx-crumbs").first()).toContainText("07_Bilder");
  // Board-Karte: Verweis auch in der Vorschau der Notizen
  await page.goto("#/project/p-sonnenhain/tasks");
  await expectRefs(page.locator(".tk-card .tk-card-notes").filter({ has: page.locator("a.loc-link") }).first());
});
