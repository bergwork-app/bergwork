// Punkt 51, Etappe 2 (0.1.18): Tastatur und Rückgängig dort, wo Etappe 1 Lücken gefunden hat (docs/INTERAKTION.md §8).
// Bausteine: ui/roving.ts (Pfeiltasten in Gruppen), ui/focusTrap.ts (Tab-Falle), Zielordner-Baum (files/dialogs.tsx),
// Kontaktliste, Mail-Leser. Logik: src/ui/anfaengerfehler.test.ts.
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

const focused = (page: Page) => page.evaluate(() => {
  const a = document.activeElement as HTMLElement | null;
  return { role: a?.getAttribute("role") ?? "", label: a?.getAttribute("aria-label") ?? a?.textContent?.trim().slice(0, 40) ?? "", checked: a?.getAttribute("aria-checked") ?? a?.getAttribute("aria-selected") ?? "" };
});

test("Umschalter (Segmente): Tab landet auf der Wahl, Pfeile wählen, Tab verlässt die Gruppe", async ({ page }) => {
  await page.goto("#/personal/contacts");
  const group = page.locator(".ct-toolbar [role=radiogroup]").first();
  await group.waitFor();
  const radios = group.getByRole("radio");
  await expect(radios.first()).toHaveAttribute("aria-checked", "true");
  // per Tab hinein: vom Element davor
  await radios.nth(1).click();
  await expect(radios.nth(1)).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("ArrowRight");
  await expect(radios.nth(2)).toHaveAttribute("aria-checked", "true");
  await expect(radios.nth(2)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(radios.first()).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("ArrowLeft");
  await expect(radios.last()).toHaveAttribute("aria-checked", "true");
  // Tab springt aus der Gruppe (nicht zum nächsten Segment)
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => !!document.activeElement?.closest("[role=radiogroup]"))).toBe(false);
  // Umschalt Tab zurück: auf die Wahl, nicht auf das letzte/erste Segment davor
  await page.keyboard.press("Shift+Tab");
  await expect(radios.last()).toBeFocused();
});

test("Reiterleiste: Pfeile bewegen den Fokus, Enter öffnet den Reiter", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  const tabs = page.locator(".tabs [role=tab]");
  await tabs.first().waitFor();
  const on = page.locator(".tabs [role=tab][aria-selected=true]");
  await on.focus();
  const start = page.url();
  await page.keyboard.press("ArrowRight");
  expect(page.url()).toBe(start);
  const f = await focused(page);
  expect(f.role).toBe("tab");
  expect(f.checked).toBe("false");
  await page.keyboard.press("Enter");
  await expect.poll(() => page.url()).not.toBe(start);
});

// Seit Tinte (Studie 8, 20.12.2026) wählt man für ein Projekt ein Emoji statt Symbol und Farbe: dieselbe Prüfung an
// der Emoji-Auswahl – Pfeile in den Gruppen-Reitern (Fokus wandert, Enter öffnet), Pfeile im Raster, Wahl erst mit Enter
test("Emoji-Wahl: Pfeile in den Gruppen-Reitern und im Emoji-Raster, Wahl erst mit Enter", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  await page.getByRole("complementary", { name: "Projekte" }).getByRole("link", { name: "Neubau Sonnenhain" }).first().click({ button: "right" });
  await page.locator(".ui-menu [role=menuitem]").filter({ hasText: /Emoji/ }).first().click();
  const picker = page.locator(".emoji-picker");
  await picker.waitFor();
  const tabs = picker.locator(".emoji-picker-groups [role=tab]");
  await expect.poll(() => tabs.count()).toBeGreaterThan(3);
  const first = picker.locator(".emoji-picker-groups [aria-selected=true]");
  const before = await first.getAttribute("aria-label");
  await first.focus();
  await page.keyboard.press("ArrowRight");
  // Reiter: der Fokus wandert, gewählt wird erst mit Enter
  await expect(picker.locator(".emoji-picker-groups [aria-selected=true]")).toHaveAttribute("aria-label", before ?? "");
  await page.keyboard.press("Enter");
  await expect(picker.locator(".emoji-picker-groups [aria-selected=true]")).not.toHaveAttribute("aria-label", before ?? "");
  // Raster: ↓ springt eine Zeile, Fokus bleibt im Raster, Auswahl erst mit Enter
  const options = picker.locator(".emoji-picker-grid [role=option]");
  await expect.poll(() => options.count()).toBeGreaterThan(20);
  await options.first().focus();
  await page.keyboard.press("ArrowDown");
  const idx = await page.evaluate(() => {
    const all = Array.from(document.querySelectorAll(".emoji-picker-grid [role=option]"));
    return all.indexOf(document.activeElement as Element);
  });
  expect(idx).toBeGreaterThan(1);
  await expect(picker.locator(".emoji-picker-grid [aria-selected=true]")).toHaveCount(0);
  const chosen = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
  await page.keyboard.press("Enter");
  await expect(picker).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "Projekte" }).locator('[data-project="p-sonnenhain"] .app-emoji').first()).toBeVisible();
  expect(chosen).toBeTruthy();
});

test("Kontaktliste: ↑/↓ wählen den nächsten Kontakt, der Fokus folgt", async ({ page }) => {
  await page.goto("#/personal/contacts");
  const rows = page.locator(".ct-list [role=option]");
  await rows.nth(2).waitFor();
  await rows.nth(1).click();
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(2)).toHaveAttribute("aria-selected", "true");
  await expect(rows.nth(2)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Home");
  await expect(rows.first()).toHaveAttribute("aria-selected", "true");
  // ein Tab-Stopp: nur die gewählte Zeile ist per Tab erreichbar
  expect(await page.locator(".ct-list [role=option][tabindex='0']").count()).toBe(1);
});

test("Zielordner-Baum („Verschieben nach“): Pfeile wählen, → klappt auf, ← zu bzw. zum Elternordner", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/files");
  const file = page.locator('.fx-item[data-kind="file"], .fx-item[data-kind="folder"]').first();
  await file.waitFor();
  await file.click({ button: "right" });
  await page.locator(".ui-menu [role=menuitem]").filter({ hasText: /Verschieben|Kopieren nach/ }).first().click();
  const tree = page.locator(".app-dialog [role=tree]");
  await tree.waitFor();
  const selected = tree.locator("[role=treeitem][aria-selected=true]");
  // zuerst das Suchfeld (gemeinsame Projektwahl), ↓ führt in den Baum
  await expect(page.locator(".app-dialog .fx-pick-search input")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(selected).toBeFocused();
  const first = await selected.innerText();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await expect(tree.locator("[role=treeitem][aria-selected=true]")).not.toHaveText(first);
  await expect(tree.locator("[role=treeitem][aria-selected=true]")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(tree.locator("[role=treeitem][aria-selected=true]")).toHaveText(first);
  await expect(tree.locator("[role=treeitem][aria-selected=true]")).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowLeft");
  await expect(tree.locator("[role=treeitem][aria-selected=true]")).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Escape");
  await expect(tree).toHaveCount(0);
});

test("Zielordner-Baum: ↑ in der obersten Zeile zurück ins Suchfeld, Buchstaben tippen dort; ausgeblendetes Ziel ist nicht wählbar", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/files");
  const file = page.locator('.fx-item[data-kind="file"], .fx-item[data-kind="folder"]').first();
  await file.waitFor();
  await file.click({ button: "right" });
  await page.locator(".ui-menu [role=menuitem]").filter({ hasText: /Verschieben|Kopieren nach/ }).first().click();
  const dialog = page.locator(".app-dialog");
  const search = dialog.locator(".fx-pick-search input");
  const move = dialog.getByRole("button", { name: "Verschieben", exact: true });
  await expect(search).toBeFocused();
  // Ziel ist der aktuelle Ordner; die Suche blendet seine Ablage aus → nichts gewählt, Knöpfe gesperrt
  await expect(move).toBeEnabled();
  await search.fill("zzzz");
  await expect(dialog.locator("[role=treeitem]")).toHaveCount(0);
  await expect(move).toBeDisabled();
  await search.fill("");
  await expect(move).toBeEnabled();
  // ↓ in den Baum, ganz nach oben und weiter ↑ → Suchfeld; ein Buchstabe im Baum landet im Suchfeld
  await page.keyboard.press("ArrowDown");
  await expect(dialog.locator("[role=treeitem][aria-selected=true]")).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowUp");
  await expect(search).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.type("uf");
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("uf");
  await expect(dialog.locator("[role=treeitem]").first()).toContainText("Uferbogen");
});

test("Mail-Leser: Empfänger anzeigen und Zuklappen per Tastatur", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/mail");
  await page.locator(".ml-row").first().click();
  const msg = page.locator("article.ml-msg").last();
  await msg.waitFor();
  const to = msg.locator("button.ml-msg-to");
  await to.focus();
  await expect(to).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Enter");
  await expect(to).toHaveAttribute("aria-expanded", "true");
  const count = await page.locator("article.ml-msg").count();
  const line = msg.locator(".ml-msg-line[role=button]");
  await line.focus();
  await page.keyboard.press("Enter");
  // eine einzelne Nachricht bleibt offen (Leser zeigt die letzte immer), mehrere: eine weniger offen
  if (count > 1) await expect(page.locator("article.ml-msg")).toHaveCount(count - 1);
});

async function tabStaysIn(page: Page, selector: string) {
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press(i % 7 === 6 ? "Shift+Tab" : "Tab");
    const inside = await page.evaluate((sel) => !!document.activeElement?.closest(sel), selector);
    if (!inside) return `nach ${i + 1}× Tab draußen: ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120))}`;
  }
  return "";
}

test("Tab-Falle: Aufgabe (Center Peek) und Datei-Vollansicht lassen den Fokus nicht in die Liste dahinter", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  await page.locator(".tk-card").first().click();
  await page.locator(".app-cpeek").waitFor();
  expect(await tabStaysIn(page, ".app-cpeek")).toBe("");
  await page.keyboard.press("Escape");
  await expect(page.locator(".app-cpeek")).toHaveCount(0);

  await page.goto("#/project/p-sonnenhain/files");
  await page.locator(".fx-tree-row").filter({ hasText: "07_Bilder" }).first().click();
  const file = page.locator('.fx-item[data-kind="file"]').first();
  await file.waitFor();
  await file.locator(".fx-name").dblclick();
  await page.locator(".fx-full").waitFor();
  expect(await tabStaysIn(page, ".fx-full")).toBe("");
  // Leertaste auf einem Knopf löst den Knopf aus statt die Vollansicht zu schließen
  const next = page.locator(".fx-full").getByRole("button", { name: "Weiter", exact: true });
  if (await next.count()) {
    const name = await page.locator(".fx-full-name").innerText();
    await next.focus();
    await page.keyboard.press(" ");
    await expect(page.locator(".fx-full")).toHaveCount(1);
    await expect(page.locator(".fx-full-name")).not.toHaveText(name);
  }
  await page.keyboard.press("Escape");
  await expect(page.locator(".fx-full")).toHaveCount(0);
});

test("Freigabe beenden lässt sich rückgängig machen", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/files");
  const file = page.locator('.fx-item[data-kind="file"]').first();
  await page.locator(".fx-tree-row").filter({ hasText: "07_Bilder" }).first().click();
  await file.waitFor();
  await file.click({ button: "right" });
  await page.locator(".ui-menu [role=menuitem]").filter({ hasText: /^Freigeben/ }).first().click();
  const dialog = page.locator(".app-dialog");
  await dialog.getByRole("button", { name: "Link kopieren" }).last().click();
  await dialog.getByRole("button", { name: "Link kopieren" }).last().click();
  // zweimal kopieren: ein Link, nicht zwei
  await expect(dialog.locator(".fx-share-link")).toHaveCount(1);
  await dialog.getByRole("button", { name: "Freigabe aufheben" }).click();
  await expect(dialog.locator(".fx-share-link")).toHaveCount(0);
  await page.locator(".app-toast, .toast").getByRole("button", { name: "Rückgängig" }).first().click();
  await expect(dialog.locator(".fx-share-link")).toHaveCount(1);
});

test("Stundensatz und Leistungsart entfernen lässt sich rückgängig machen", async ({ page }) => {
  await page.goto("#/company/insights");
  await page.getByRole("button", { name: "Abrechnung und Freigabe" }).click();
  await page.getByRole("radio", { name: "Stundensätze" }).click();
  const rows = page.locator(".ins-settings-table tbody tr");
  await rows.first().waitFor();
  const n = await rows.count();
  await rows.first().getByRole("button", { name: "Entfernen" }).click();
  await expect(rows).toHaveCount(n - 1);
  await page.locator(".app-toast, .toast").getByRole("button", { name: "Rückgängig" }).first().click();
  await expect(rows).toHaveCount(n);
  await page.getByRole("radio", { name: "Leistungen" }).click();
  const services = page.locator(".ins-settings-table tbody tr");
  const m = await services.count();
  await page.getByRole("button", { name: "Leistung", exact: true }).click();
  await expect(services).toHaveCount(m + 1);
  await services.last().getByRole("button", { name: "Entfernen" }).click();
  await expect(services).toHaveCount(m);
  await page.locator(".app-toast, .toast").getByRole("button", { name: "Rückgängig" }).first().click();
  await expect(services).toHaveCount(m + 1);
});
