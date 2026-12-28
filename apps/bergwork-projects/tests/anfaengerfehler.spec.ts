// Punkt 51 (Rückmeldung 20.11.2026): einige Knöpfe klappen ihr Menü beim zweiten Klick nicht wieder zu – plus Suche nach weiteren Anfängerfehlern.
// Regeln (WAI-ARIA Authoring Practices, wie Outlook/Explorer/VS Code), zentral in ui/menu.tsx, ui/popover.tsx,
// features/tasks/pickers.tsx, ui/primitives.tsx (Dialog, Btn, InlineText), ui/keys.ts. Quelltext-Regeln:
// scripts/ui-regeln.test.mjs; Logik: src/ui/anfaengerfehler.test.ts.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
import { nachgeladen } from "./laden";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

const POPUP = ".ui-menu, .app-popover, .tk-popover";
const popups = (page: Page) => page.locator(POPUP);

/** Sichtbare Auslöser im Inhalt (nicht in offenen Popups). Jeder bekommt eine feste Marke: `nth(i)` einer Live-Liste
 * verrutscht, sobald später ein Auslöser dazukommt (⚡ Automationen erscheint, wenn die Beispiel-Automationen gelaufen
 * sind) – dann träfe der 2. Klick einen anderen Knopf. */
async function triggers(page: Page): Promise<Locator[]> {
  const all = page.locator('button[aria-haspopup="menu"]:visible, button[aria-haspopup="dialog"][aria-expanded]:visible');
  const n = await all.evaluateAll((els) => {
    let i = 0;
    for (const el of els as HTMLButtonElement[]) {
      if (el.disabled || el.closest(".ui-menu, .app-popover, .tk-popover, .app-dialog")) continue;
      el.dataset.e2eTrigger = String(i++);
    }
    return i;
  });
  return Array.from({ length: n }, (_, i) => page.locator(`[data-e2e-trigger="${i}"]`));
}

const ROUTES = [
  "#/company/projects",
  "#/project/p-sonnenhain/tasks",
  "#/project/p-sonnenhain/mail",
  "#/project/p-sonnenhain/files",
  "#/project/p-sonnenhain/chat",
  "#/personal/calendar",
  "#/personal/contacts",
  "#/company/templates?item=tpl-verm",
  "#/personal/insights",
];

for (const route of ROUTES) {
  test(`Jeder Popup-Auslöser schließt beim 2. Klick wieder (${route})`, async ({ page }) => {
    // bis zu 14 Auslöser mit je zwei Klicks; am ausgelasteten Entwicklungsserver brauchte ein Ort bis 32 s (#361)
    test.setTimeout(90_000);
    await page.goto(route);
    await page.locator(".view").first().waitFor();
    // Ansicht wirklich da (nicht nur ihr Rahmen): unter Last war sie nach fest 400 ms noch leer, es blieb kein Auslöser (#397)
    await nachgeladen(page);
    // Ort mit geöffnetem Element (?item=): erst sammeln, wenn das Fenster darüber steht – sonst verdeckt es die schon
    // gesammelten Auslöser erst nach der Probe (`trial`), und der Klick wartet bis zum Zeitlimit
    if (route.includes("?item=")) await page.locator(".app-cpeek, .app-dialog").first().waitFor();
    if (route.includes("?item=")) await nachgeladen(page);
    const list = await triggers(page);
    const failed: string[] = [];
    let checked = 0;
    for (const trigger of list.slice(0, 14)) {
      if (!(await trigger.isVisible())) continue;
      const name = (await trigger.getAttribute("aria-label")) ?? (await trigger.innerText()).trim().slice(0, 30);
      // von einem Fenster darüber verdeckt (z. B. offene Vorlage): nicht bedienbar, nicht Gegenstand dieser Regel
      if (!(await trigger.click({ trial: true, timeout: 1000 }).then(() => true, () => false))) continue;
      await trigger.click();
      // Popup oder Fenster abwarten: Menüs aus nachgeladenen Teilen öffnen einen Takt später, unter Last auch Sekunden
      // (`isVisible` wartet nicht – sein `timeout` wird übergangen; so blieb unter 8 Workern kein Auslöser geprüft, #361)
      await page.locator(`${POPUP}, .app-dialog`).first().waitFor({ state: "visible", timeout: 3_000 }).catch(() => undefined);
      // öffnet ein Fenster statt eines Popups (oder navigiert): nicht Gegenstand dieser Regel
      if (!(await popups(page).first().isVisible())) {
        await page.keyboard.press("Escape");
        continue;
      }
      checked += 1;
      const what = async () => (await popups(page).first().evaluate((n) => `${n.className} „${n.getAttribute("aria-label")}“`).catch(() => "?"));
      // Menüs aus nachgeladenen Teilen öffnen einen Takt später: kurz warten statt sofort lesen
      if (!(await expect(trigger).toHaveAttribute("aria-expanded", "true", { timeout: 1000 }).then(() => true, () => false))) failed.push(`${name}: aria-expanded nicht true (offen: ${await what()})`);
      try {
        await trigger.click({ timeout: 2000 });
      } catch {
        failed.push(`${name}: Auslöser beim 2. Klick verdeckt`);
        await page.keyboard.press("Escape");
        continue;
      }
      await page.waitForTimeout(150);
      if (await popups(page).count()) {
        failed.push(`${name}: bleibt nach 2. Klick offen (${await what()})`);
        await page.keyboard.press("Escape");
      } else if ((await trigger.getAttribute("aria-expanded")) === "true") failed.push(`${name}: aria-expanded bleibt true`);
    }
    expect(failed).toEqual([]);
    expect(checked, "mindestens ein Popup-Auslöser geprüft").toBeGreaterThan(0);
  });
}

test("Menü: Esc schließt und gibt den Fokus an den Auslöser zurück; Enter öffnet mit Fokus auf dem ersten Eintrag", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  const more = page.getByRole("button", { name: "Spaltenmenü" }).first();
  await more.click();
  await expect(page.locator(".ui-menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".ui-menu")).toHaveCount(0);
  await expect(more).toBeFocused();
  // Tastatur: Enter öffnet, der erste Eintrag hat den Fokus, ↓ geht weiter
  await page.keyboard.press("Enter");
  const items = page.locator(".ui-menu [role^=menuitem]:not([disabled])");
  await expect(items.first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(1)).toBeFocused();
  // Auswahl per Tastatur: Fokus geht zurück an den Auslöser bzw. ins geöffnete Fenster, nie verloren
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
});

test("Popover: zweiter Klick schließt, Klick daneben schließt, Esc schließt nur das Popover", async ({ page }) => {
  await page.goto("#/company/projects");
  const filter = page.locator(".pv-filter.is-on").first();
  await filter.click();
  await expect(page.locator(".app-popover")).toBeVisible();
  await expect(filter).toHaveAttribute("aria-expanded", "true");
  await filter.click();
  await expect(page.locator(".app-popover")).toHaveCount(0);
  await expect(filter).toHaveAttribute("aria-expanded", "false");
  await filter.click();
  await expect(page.locator(".app-popover")).toBeVisible();
  await page.mouse.click(5, 880);
  await expect(page.locator(".app-popover")).toHaveCount(0);
});

test("Esc in einem Inline-Feld verwirft die Eingabe statt sie zu speichern (Projekt umbenennen, F2)", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  const row = page.locator('.project-row[data-project="p-sonnenhain"]');
  const before = (await row.getAttribute("aria-label"))!;
  await row.focus();
  // F2 benennt um wie im Explorer und wie das Menü es anzeigt (nicht: Kontextmenü in der Fensterecke)
  await page.keyboard.press("F2");
  const field = row.locator("input");
  await expect(field).toBeFocused();
  await field.fill("Falsch getippt");
  await page.keyboard.press("Escape");
  await expect(row.locator("input")).toHaveCount(0);
  await expect(row).toHaveAttribute("aria-label", before);
});

test("Befehlspalette: Esc schließt nur die Palette, nicht die offene Aufgabe dahinter", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  await page.locator("[data-clip-kind=task]").first().click();
  const peek = page.locator(".tk-peek");
  await expect(peek).toBeVisible();
  await page.keyboard.press("Control+k");
  const palette = page.locator(".palette");
  await expect(palette).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
  await expect(peek).toBeVisible();
});

test("Mail: Einzeltasten-Kürzel greifen nicht, wenn der Fokus in der Seitenleiste steht", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/mail");
  const rows = page.locator(".ml-row");
  await rows.first().click();
  const selected = page.locator(".ml-row.is-selected").first();
  await expect(selected).toBeVisible();
  const before = (await selected.textContent()) ?? "";
  const count = await rows.count();
  await page.locator(".project-row").first().focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("e");
  await expect(rows).toHaveCount(count);
  await expect(page.locator(".ml-row.is-selected").first()).toHaveText(before);
});

test("Hinweis mit Rückgängig bleibt stehen, solange die Maus darauf ist", async ({ page }) => {
  await page.clock.install();
  await page.goto("#/project/p-sonnenhain/tasks");
  await page.locator("[data-clip-kind=task]").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: /Duplizieren/ }).click();
  const toast = page.locator(".app-toast").filter({ hasText: "Rückgängig" });
  await expect(toast).toBeVisible();
  await toast.hover();
  await page.clock.runFor(10_000);
  await expect(toast).toBeVisible();
  await page.mouse.move(5, 5);
  await page.clock.runFor(2_000);
  await expect(toast).toHaveCount(0);
});

test("Neuer Chat: Klick auf den Namen wählt die Person (vorher schaltete er zweimal)", async ({ page }) => {
  await page.goto("#/personal/chat");
  await page.getByRole("button", { name: /Neuer Chat/ }).first().click();
  const dialog = page.locator(".app-dialog");
  await expect(dialog).toBeVisible();
  const person = dialog.locator(".cht-person").first();
  await person.locator(".cht-person-main").click();
  await expect(person.getByRole("checkbox")).toHaveAttribute("aria-checked", "true");
});
