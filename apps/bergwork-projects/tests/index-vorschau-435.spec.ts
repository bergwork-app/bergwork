// #435: Ein Klick noch vor dem nächsten Bild erreicht den Handler, dessen Dateiliste die neue ID noch nicht kennt.
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { FilesApi } from "../src/platform/types";
import type { State } from "../src/domain/types";

test.describe.configure({ timeout: 180_000 });

async function ordner(page: Page, touch = false) {
  await page.goto("?seed=gross&e2e=1#/project/p-g299/files");
  await page.locator(".fx-item").first().waitFor({ timeout: 150_000 });
  const ziel = page.locator('.fx-item[data-kind="folder"]', { hasText: "Punktwolke Export" }).first();
  if (touch) await ziel.tap();
  else await ziel.dblclick();
  await page.locator('.fx-item[data-id^="@ix:"]').nth(7).waitFor({ timeout: 60_000 });
  return page.locator('.fx-body .fx-item[data-kind="file"]').filter({ has: page.locator(".fx-name", { hasText: /\.txt$/i }) });
}

// Alles in einem Durchlauf: zwischen Drücken und Öffnen kann React die Liste noch nicht neu zeichnen.
async function sofort(row: Locator, aktion: "Kontextmenü" | "Doppelklick" | "Klick", pointerType = "mouse") {
  await expect(row).toHaveAttribute("data-id", /^@ix:/);
  await row.evaluate((el, { aktion, pointerType }) => {
    const menu = aktion === "Kontextmenü";
    const { x, y } = el.getBoundingClientRect();
    const event = (type: string, detail: number) => el.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerType, isPrimary: true, button: menu ? 2 : 0, clientX: x + 80, clientY: y + 10, detail,
    }));
    for (let i = 1; i <= (aktion === "Doppelklick" ? 2 : 1); i++) {
      event("pointerdown", i);
      event("pointerup", i);
      event(menu ? "contextmenu" : "click", i);
    }
    if (aktion === "Doppelklick") event("dblclick", 2);
  }, { aktion, pointerType });
}

type Probe = Window & {
  __bergworkTest: { platform: { files: FilesApi }; store: { getState(): State; applyExternal(fn: (s: State) => void): void } };
  geschrieben: string[];
  __bergworkMod(name: "platform/applog"): Promise<{ recentLog(): string[] }>;
};

async function desktop(page: Page) {
  const texte = await ordner(page);
  const andere = texte.first();
  await andere.dispatchEvent("click");
  await expect(andere).toHaveAttribute("aria-selected", "true");
  const ziel = texte.nth(1);
  const name = await ziel.locator(".fx-name").innerText();
  await page.evaluate(() => {
    const w = window as Probe;
    const disk = w.__bergworkTest.platform.files;
    disk.hasApp = async () => false;
    const write = disk.write;
    w.geschrieben = [];
    disk.write = async (path, data, opts) => {
      const result = await write(path, data, opts);
      if (new TextDecoder().decode(data) === "Probe 435") w.geschrieben.push(path.split("/").pop()!);
      return result;
    };
  });
  return { andere, ziel, name };
}

for (const weg of ["Kontextmenü", "Doppelklick", "Leertaste"] as const) {
  test(`Desktop: ${weg} auf frischer Zeile zeigt und bearbeitet genau diese Datei`, async ({ page }) => {
    const { andere, ziel, name } = await desktop(page);
    await sofort(ziel, weg === "Leertaste" ? "Klick" : weg);
    if (weg === "Kontextmenü") await page.getByRole("menuitem", { name: /^Schnellansicht/ }).click();
    if (weg === "Leertaste") {
      await expect(ziel).toHaveAttribute("aria-selected", "true");
      await page.keyboard.press("Space");
    }
    const voll = page.locator(".fx-full");
    await expect(voll.locator(".fx-full-name")).toHaveText(name);
    const text = voll.locator("textarea.fx-textarea");
    // Die simulierte Platte liefert als Inhalt den Namen der gelesenen Datei.
    await expect(text).toHaveValue(name);
    await text.fill("Probe 435");
    await voll.getByRole("button", { name: /Speichern/ }).click();
    await expect.poll(() => page.evaluate(() => (window as Probe).geschrieben)).toEqual([name]);
    const id = await ziel.getAttribute("data-id");
    const vorher = await andere.getAttribute("data-id");
    await voll.getByRole("button", { name: "Weitere Aktionen" }).click();
    if (weg === "Doppelklick") {
      await page.getByRole("menuitem", { name: /^Umbenennen/ }).click();
      await expect(page.locator(".fx-rename")).toHaveValue(name);
      await page.keyboard.press("Control+a");
      await page.keyboard.type("Probe 435.txt");
      await page.keyboard.press("Enter");
      await expect.poll(() => page.evaluate((id) => (window as Probe).__bergworkTest.store.getState().files.find((n) => n.id === id)?.name, id)).toBe("Probe 435.txt");
    } else {
      await page.getByRole("menuitem", { name: /^Löschen\b/ }).click();
      await expect(voll).toHaveCount(0);
      await expect.poll(() => page.evaluate(([a, b]) => {
        const { files } = (window as Probe).__bergworkTest.store.getState();
        return [a, b].map((id) => files.some((n) => n.id === id && !n.trashedAt));
      }, [vorher, id])).toEqual([true, false]);
    }
  });
}

for (const weg of ["Rechtsklick", "Doppelklick"] as const) {
  test(`Desktop: nativer ${weg} auf frische Zeile`, async ({ page }) => {
    const { ziel, name } = await desktop(page);
    if (weg === "Doppelklick") await ziel.dblclick({ position: { x: 90, y: 10 } });
    else {
      await ziel.click({ button: "right" });
      await page.getByRole("menuitem", { name: /^Schnellansicht/ }).click();
    }
    await expect(page.locator(".fx-full-name")).toHaveText(name);
  });
}

test("Desktop: Datei verschwindet während der Programmabfrage, keine Ersatzdatei", async ({ page }) => {
  const { ziel } = await desktop(page);
  await page.evaluate(() => {
    const { platform, store } = (window as Probe).__bergworkTest;
    platform.files.hasApp = async (name) => {
      store.applyExternal((s) => { s.files = s.files.filter((n) => n.name !== name); });
      return false;
    };
  });
  await sofort(ziel, "Doppelklick");
  await expect.poll(() => page.evaluate(async () => {
    const log = await (window as Probe).__bergworkMod("platform/applog");
    return log.recentLog().find((l) => l.includes("Schnellansicht verworfen"));
  })).toContain("Datei nicht mehr verfügbar");
  await expect(page.locator(".fx-full")).toHaveCount(0);
});

test.describe("Handy", () => {
  // Android hat keinen einklappenden Seitentitel. Der Index kommt für diesen Test von der simulierten Platte.
  test.use({
    viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
    userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36",
  });
  for (const pointerType of ["touch", "pen", "mouse"]) {
    test(`${pointerType} vor dem nächsten Bild öffnet die gedrückte Datei`, async ({ page }) => {
      const texte = await ordner(page, true);
      const ziel = texte.first();
      const name = await ziel.locator(".fx-name").innerText();
      await sofort(ziel, "Klick", pointerType);
      await expect(ziel).not.toHaveAttribute("data-id", /^@ix:/);
      await expect(page.getByRole("dialog", { name })).toBeVisible();
    });
  }
});
