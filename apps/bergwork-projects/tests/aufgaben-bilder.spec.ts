// Bilder an Aufgaben (#300, Rückmeldung 03.12.2026: Notizen an Aufgaben sollen Bilder aufnehmen): Strg+V in die
// Notiz bzw. ein Bild auf die Aufgabe ziehen → Datei im Eingangsordner des Projekts, Anhang der Aufgabe, Vorschaubild
// unter der Notiz; Klick öffnet die Vorschau. Dasselbe Bild noch einmal ergibt nichts Doppeltes.
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });

/** PNG mit Inhalt (Canvas), `seed` macht verschiedene Bilder */
async function pngInPage(page: Page, seed: number) {
  return page.evaluateHandle(async (n) => {
    const c = document.createElement("canvas");
    c.width = 320;
    c.height = 200;
    const g = c.getContext("2d")!;
    g.fillStyle = `hsl(${(n * 67) % 360} 30% 60%)`;
    g.fillRect(0, 0, 320, 200);
    g.strokeStyle = "#222";
    g.lineWidth = 4;
    g.beginPath();
    g.moveTo(160, 0);
    g.lineTo(150 + (n % 5) * 8, 200);
    g.stroke();
    return new Promise<Blob>((r) => c.toBlob((b) => r(b!), "image/png"));
  }, seed);
}

async function openTask(page: Page) {
  await page.goto("#/project/p-uferbogen/tasks");
  const card = page.locator('[data-clip-kind="task"]').first();
  const title = (await card.getAttribute("aria-label"))!.split(",")[0]!.trim();
  await card.click();
  const peek = page.locator(".app-cpeek");
  await expect(peek).toBeVisible();
  return { peek, title };
}

/** Strg+V mit einem Bild in der Zwischenablage, Fokus in der Notiz */
async function pasteImage(page: Page, seed: number) {
  const blob = await pngInPage(page, seed);
  await page.evaluate(async (b) => navigator.clipboard.write([new ClipboardItem({ "image/png": b })]), blob);
  await page.keyboard.press("Control+V");
}

test("Strg+V in die Notiz: Vorschaubild unter der Notiz, Name nach der Aufgabe, Klick öffnet die Vorschau; noch einmal → nichts doppelt", async ({ page }) => {
  const { peek, title } = await openTask(page);
  await peek.locator(".tk-notes").first().click();
  await expect(peek.locator("textarea.tk-notes")).toBeFocused();
  await pasteImage(page, 1);
  const tiles = peek.locator(".tk-imgs .tk-img");
  await expect(tiles).toHaveCount(1);
  const name = `${title.replace(/["*:<>?/\\|]/g, " ").replace(/\s+/g, " ").trim()} 1.png`;
  await expect(tiles.first().locator(".tk-img-btn")).toHaveAttribute("aria-label", name);
  await expect(tiles.first().locator("img")).toBeVisible();
  // Notiztext bleibt Text (kein Bild im Text, das in Planner nie ankäme)
  await expect(peek.locator("textarea.tk-notes, .tk-notes.is-display").first()).not.toContainText("png");
  // Bilder stehen nicht zusätzlich in der Anhangsliste
  await expect(peek.locator(".tk-atts li", { hasText: name })).toHaveCount(0);

  // dasselbe Bild noch einmal: kein zweites
  await peek.locator(".tk-notes").first().click();
  await pasteImage(page, 1);
  await expect(page.getByText("Schon angehängt")).toBeVisible();
  await expect(tiles).toHaveCount(1);

  // Klick öffnet die Vorschau mit dem Bild
  await tiles.first().locator(".tk-img-btn").click();
  const dialog = page.locator(".tk-img-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(name);
  await expect(dialog.locator(".ml-preview img")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // die Datei liegt im Eingangsordner des Projekts
  await page.goto("#/project/p-uferbogen/files");
  await page.locator(".fx-item[data-kind=folder]", { hasText: "Eingang" }).first().dblclick();
  await expect(page.locator(".fx-item", { hasText: name })).toHaveCount(1);
});

test("Bild aus dem Explorer auf die Aufgabe ziehen: Name bleibt, Vorschaubild erscheint, Klick öffnet die Vorschau", async ({ page }) => {
  const { peek } = await openTask(page);
  const blob = await pngInPage(page, 2);
  const box = (await peek.locator(".tk-notes").first().boundingBox())!;
  await page.evaluate(
    ({ x, y, b }) => {
      const dt = new DataTransfer();
      dt.items.add(new File([b], "Riss Nordwand.png", { type: "image/png" }));
      const at = { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt };
      const el = document.elementFromPoint(x, y)!;
      el.dispatchEvent(new DragEvent("dragenter", at));
      el.dispatchEvent(new DragEvent("dragover", at));
      el.dispatchEvent(new DragEvent("drop", at));
    },
    { x: box.x + box.width / 2, y: box.y + box.height / 2, b: blob },
  );
  const tile = peek.locator(".tk-imgs .tk-img");
  await expect(tile).toHaveCount(1);
  await expect(tile.locator(".tk-img-btn")).toHaveAttribute("aria-label", "Riss Nordwand.png");
  await expect(tile.locator("img")).toBeVisible();
  await tile.locator(".tk-img-btn").click();
  const dialog = page.locator(".tk-img-dialog");
  await expect(dialog).toContainText("Riss Nordwand.png");
  await expect(dialog.locator(".ml-preview img")).toBeVisible();
});

test("Vorschaubild kommt aus den eingefügten Bytes, nicht aus der Datei in der Ablage (#308: Desktop zeigte bis zum Sync ein Datei-Symbol)", async ({ page }) => {
  const { peek, title } = await openTask(page);
  const taskUrl = page.url();
  await peek.locator(".tk-notes").first().click();
  await pasteImage(page, 3);
  const tile = peek.locator(".tk-imgs .tk-img");
  await expect(tile.locator("img")).toBeVisible();
  // ohne Upload kein Balken, keine Warnung (ein normaler Zwischenzustand ist keine Warnung)
  await expect(tile.locator(".app-progress")).toHaveCount(0);
  await expect(peek.locator(".tk-att-error, .hw-card")).toHaveCount(0);
  // die Datei der Ablage ist (noch) nicht lesbar – hier: im Dateien-Reiter gelöscht; das Vorschaubild bleibt das Bild
  const name = `${title.replace(/["*:<>?/\\|]/g, " ").replace(/\s+/g, " ").trim()} 1.png`;
  await page.goto("#/project/p-uferbogen/files");
  await page.locator(".fx-item[data-kind=folder]", { hasText: "Eingang" }).first().dblclick();
  await page.locator(".fx-item", { hasText: name }).first().click();
  await page.keyboard.press("Delete");
  const confirm = page.getByRole("dialog").getByRole("button", { name: /Löschen|In den Papierkorb/ });
  if (await confirm.isVisible().catch(() => false)) await confirm.click();
  await expect(page.locator(".fx-item", { hasText: name })).toHaveCount(0);
  await page.goto(taskUrl);
  await expect(page.locator(".app-cpeek .tk-imgs .tk-img img")).toBeVisible();
});
