// Dateien aus Windows auf ein Projekt in der Seitenleiste ziehen: fehlt ein Ordner, der zum Eingangsmuster des
// Unternehmens passt (`*Eingang*`), steht er vorgewählt im Ablegen-Fenster und wird beim Ablegen angelegt – wie beim
// Ziehen eines Mailanhangs (domain/files-drop.ts `ensureDropTarget`). Abbrechen legt nichts an.
import { expect, test, type Page } from "@playwright/test";

type Node = { id: string; rootId: string; parentId: string | null; name: string; kind: string; trashedAt?: string };

const ROOT = "root:p-sonnenhain";
const KEY = "bergwork-projects:v3";
/** Gespeicherter Zustand (localStorage, wie tests/verallg34.spec.ts) */
async function files(page: Page): Promise<Node[]> {
  await page.waitForTimeout(400);
  return page.evaluate((k) => {
    const raw = JSON.parse(localStorage.getItem(k) ?? "{}");
    return ((raw.state ?? raw).files ?? []).filter((f: Node) => !f.trashedAt);
  }, KEY);
}

/** Datei aus dem Betriebssystem auf die Projektzeile fallen lassen (synthetische Drag-Ereignisse wie der Browser) */
async function dropFromOs(page: Page, name: string) {
  const row = page.locator('.project-row[data-project="p-sonnenhain"]');
  const box = (await row.boundingBox())!;
  await page.evaluate(
    ({ x, y, name }) => {
      const dt = new DataTransfer();
      dt.items.add(new File(["Messwerte"], name, { type: "text/plain" }));
      const at = { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt };
      const el = document.elementFromPoint(x, y)!;
      el.dispatchEvent(new DragEvent("dragenter", at));
      el.dispatchEvent(new DragEvent("dragover", at));
      el.dispatchEvent(new DragEvent("drop", at));
    },
    { x: box.x + box.width / 2, y: box.y + box.height / 2, name },
  );
}

test.use({ viewport: { width: 1440, height: 900 } });

test("Windows-Datei auf ein Projekt ohne Eingangsordner: Eingang vorgewählt, beim Ablegen angelegt, Abbrechen legt nichts an", async ({ page }) => {
  // Eingangsordner umbenennen, sodass keiner mehr zu `*Eingang*` passt
  await page.goto("#/project/p-sonnenhain/files");
  const inbox = page.locator(".fx-item[data-kind=folder]", { hasText: "01_Eingang" }).first();
  await inbox.click();
  await page.keyboard.press("F2");
  const field = page.locator(".fx-item input").first();
  await expect(field).toBeFocused();
  await field.fill("01_Post");
  await field.press("Enter");
  await expect(page.locator(".fx-item[data-kind=folder]", { hasText: "01_Post" })).toBeVisible();
  await expect.poll(async () => (await files(page)).some((f) => f.rootId === ROOT && f.name === "01_Post")).toBe(true);
  const count = (await files(page)).length;

  await dropFromOs(page, "Abbruch.txt");
  const pop = page.locator(".fx-drop-pop");
  await expect(pop.locator(".fx-drop-row.is-selected")).toHaveText("Eingang");
  await pop.getByRole("button", { name: "Abbrechen" }).click();
  await expect(pop).toHaveCount(0);
  expect((await files(page)).length).toBe(count);

  await dropFromOs(page, "Messung.txt");
  await expect(pop.locator(".fx-drop-row.is-selected")).toHaveText("Eingang");
  await pop.locator(".fx-drop-foot .app-btn").last().click();
  await expect
    .poll(async () => {
      const all = await files(page);
      const inbox = all.find((f) => f.rootId === ROOT && f.parentId === null && f.kind === "folder" && f.name === "Eingang");
      return inbox ? all.filter((f) => f.parentId === inbox.id).map((f) => f.name) : null;
    })
    .toEqual(["Messung.txt"]);
});
