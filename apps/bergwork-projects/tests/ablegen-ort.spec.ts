// Wo man nach dem Ablegen steht (Rückmeldung 20.11.2026: nach einer Sekunde über dem Zielordner wechselt die Ansicht
// hinein und bleibt dort; bei direktem Loslassen auf dem Ordner bleibt sie im Ausgangsordner
// (a) Verweilen ≥ 1 s → Wechsel → Ablegen → bleibt im Zielordner.
// (b) Direkt auf den Ordner ziehen und loslassen → bleibt im Ausgangsordner, Toast mit „Zu … wechseln“.
// Ursache von (b) bis 0.1.14: die Ordnerzeile stoppt das drop-Ereignis, die verschobene Quellzeile verschwindet, kein
// dragend kommt an – die angefangene Federzeit lief weiter und wechselte ~1 s NACH dem Loslassen (ui/dnd.ts).
import { expect, test, type Locator, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 60_000 });

const TARGET = "07_Bilder";

const center = async (l: Locator) => {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

/**
 * Mitte des Ziels, wenn es sich nicht mehr bewegt: Der Ziehbeginn wählt die Quelle aus, die Vorschau öffnet sich rechts
 * und das Raster fließt um – unter Last (Oracle, mehrere Worker) später als nach 400 ms. Einmal gemessen landete der
 * Zeiger dann auf dem Nachbarordner (`05_Prüfung` statt `07_Bilder`, Oracle 23.11.).
 */
async function settledCenter(page: Page, l: Locator) {
  let prev = await center(l);
  for (let i = 0; i < 25; i += 1) {
    await page.waitForTimeout(150);
    const next = await center(l);
    if (Math.abs(next.x - prev.x) < 1 && Math.abs(next.y - prev.y) < 1) return next;
    prev = next;
  }
  return prev;
}

async function open(page: Page, view: "details" | "tiles") {
  // Ansicht über die gespeicherte Einstellung (der Umschalter ist bei schmaler Werkzeugleiste ausgeblendet)
  await page.addInitScript((v) => localStorage.setItem("files:prefs", JSON.stringify({ view: v })), view);
  await page.goto("#/project/p-sonnenhain/files");
  // erster Aufruf unter 8 parallelen Workern braucht teils über 5 s (Abnahme 0.1.15: einmal rot beim Aufbau)
  await expect(page.locator(".fx-item[data-kind=folder]", { hasText: TARGET })).toBeVisible({ timeout: 15_000 });
}

const address = (page: Page) => page.locator(".fx-address").first();
/** Gezogenes Element: der Nachbarordner des Ziels (in der Projektwurzel liegen nur Ordner; nah am Ziel, damit beide auch
 * in der großen Kachelansicht sichtbar sind); er verschwindet nach dem Verschieben */
const source = (page: Page) => page.locator(".fx-item[data-kind=folder]", { hasText: "06_Abgabe" });
const byId = (page: Page, id: string) => page.locator(`.fx-item[data-id="${id}"]`);

/** Ziel je Ort: Ordner in der Liste/Kachel oder im Ordnerbaum links */
function target(page: Page, where: "list" | "tree"): Locator {
  return where === "list" ? page.locator(".fx-item[data-kind=folder]", { hasText: TARGET }) : page.locator(".fx-tree-row", { hasText: TARGET }).first();
}

async function startDrag(page: Page, from: Locator) {
  const a = await center(from);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 8, a.y + 6, { steps: 3 });
  // Auswahl öffnet die Vorschau rechts; in der Kachelansicht fließt das Raster um – Ziele erst danach anpeilen
  await page.waitForTimeout(400);
}

for (const view of ["details", "tiles"] as const) {
  for (const where of ["list", "tree"] as const) {
    if (view === "tiles" && where === "tree") continue; // der Baum sieht in beiden Ansichten gleich aus
    const name = where === "tree" ? "Ordnerbaum" : view === "tiles" ? "Kacheln" : "Liste";

    test(`(b) ${name}: direkt auf den Ordner ziehen und loslassen → man bleibt im Ausgangsordner`, async ({ page }) => {
      await open(page, view);
      if (where === "tree") await expect(target(page, "tree")).toBeVisible();
      const file = source(page);
      const id = (await file.getAttribute("data-id"))!;
      await target(page, where).scrollIntoViewIfNeeded();
      const before = await address(page).innerText();
      await startDrag(page, file);
      const b = await settledCenter(page, target(page, where));
      await page.mouse.move(b.x, b.y, { steps: 6 });
      await page.mouse.move(b.x + 2, b.y + 1, { steps: 2 });
      // kurz (unter der Federzeit) auf dem Ziel – es muss als Ablageziel markiert sein – dann loslassen
      if (where === "list") await expect(target(page, where)).toHaveClass(/is-drop/);
      // Unter Last dauerten Schritte und Prüfung zusammen über 1 s, die Federzeit lief vor dem Loslassen ab (Oracle
      // 23.11.: Ordner sprang auf, das Ablegen landete darin). Eine Bewegung über CALM_PX (8 px) auf dem Ziel startet
      // die Wartezeit neu, direkt danach loslassen: sicher kürzer als die Federzeit, wie ein Mensch, der zieht und loslässt.
      await page.mouse.move(b.x - 10, b.y + 1);
      await page.mouse.up();
      // länger als die Federzeit abwarten: darf NICHT nachträglich hineinwechseln
      await page.waitForTimeout(1600);
      await expect(address(page)).toHaveText(before);
      await expect(address(page)).not.toContainText(TARGET);
      await expect(byId(page, id)).toHaveCount(0);
      const toast = page.locator(".app-toast").last();
      await expect(toast).toContainText(TARGET);
      // wer hinein will, klickt
      await toast.getByRole("button", { name: `Zu „${TARGET}“ wechseln` }).click();
      await expect(address(page)).toContainText(TARGET);
      await expect(byId(page, id)).toHaveCount(1);
    });

    test(`(a) ${name}: 1 s über dem Ordner verweilen → hinein → dort ablegen → man bleibt im Zielordner`, async ({ page }) => {
      await open(page, view);
      const file = source(page);
      const id = (await file.getAttribute("data-id"))!;
      await target(page, where).scrollIntoViewIfNeeded();
      await startDrag(page, file);
      const b = await settledCenter(page, target(page, where));
      await page.mouse.move(b.x, b.y, { steps: 6 });
      // ruhig verweilen (kleine Bewegungen unter 8 px halten die Wartezeit), bis der Ordner aufspringt
      await page.waitForTimeout(700);
      await page.mouse.move(b.x + 2, b.y + 1, { steps: 2 });
      await page.waitForTimeout(700);
      await expect(address(page)).toContainText(TARGET);
      // im Zielordner auf freie Fläche der Liste ablegen
      const body = page.locator(".fx-body").first();
      const r = (await body.boundingBox())!;
      await page.mouse.move(r.x + r.width / 2, r.y + r.height - 30, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(1600);
      await expect(address(page)).toContainText(TARGET);
      await expect(byId(page, id)).toHaveCount(1);
    });
  }
}
