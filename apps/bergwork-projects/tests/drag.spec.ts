// Grundprinzip „Objekte wandern zwischen Reitern“ (docs/INTERAKTION.md, Abschnitt 5): federnde Reiter, Drop-Ziele,
// Rückgängig. Florians Beispiele (11.11.) plus Teile der Matrix Quelle × Ziel.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
import { geladen } from "./laden";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ permissions: ["clipboard-read", "clipboard-write"], viewport: { width: 1440, height: 900 } });
// Mehrstufiges Ziehen über Reiterwechsel (lazy geladene Ansichten) braucht auf ausgelasteten Rechnern mehr Zeit
test.describe.configure({ timeout: 90_000 });

const center = async (l: Locator) => {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

/** Ziehen über mehrere Stationen; `wait` = verweilen (federnde Reiter); Ziel als Funktion = Punkt erst dort messen */
type Point = { x: number; y: number };
async function drag(page: Page, from: Locator, stations: { to: Locator | Point | (() => Promise<Point>); wait?: number }[]) {
  const a = await center(from);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 8, a.y + 6, { steps: 3 });
  for (const st of stations) {
    const p = typeof st.to === "function" ? await st.to() : "x" in st.to ? st.to : await center(st.to);
    await page.mouse.move(p.x, p.y, { steps: 6 });
    if (st.wait) {
      await page.waitForTimeout(st.wait);
      // nach dem Federn kurz nachrücken, damit das neue Ziel unter dem Zeiger erkannt wird
      await page.mouse.move(p.x + 1, p.y + 1);
    }
  }
  await page.mouse.up();
}

const tab = (page: Page, name: string) => page.locator(`.tab[data-tab="${name}"]`);

test("Florian: Mail anfangen → Dateien → Datei auf den Mail-Reiter → öffnet sich → in den Entwurf = Anhang", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/mail");
  await page.locator(".ml-toolbar").getByRole("button", { name: "Neu", exact: true }).click();
  await page.locator(".ml-composer [aria-label=Betreff]").fill("Unterlagen Sonnenhain");
  await tab(page, "files").click();
  await page.locator(".fx-item[data-kind=folder]", { hasText: "07_Bilder" }).dblclick();
  const file = page.locator(".fx-item[data-kind=file]").first();
  await expect(file).toBeVisible();
  const name = (await file.locator(".fx-name, .app-ellipsis").first().textContent())?.trim() ?? "";
  await drag(page, file, [{ to: tab(page, "mail"), wait: 1300 }, { to: page.locator(".ml-composer") }]);
  await expect(page.locator(".tab.is-on")).toHaveAttribute("data-tab", "mail");
  const composer = page.locator(".ml-composer");
  await expect(composer.locator("[aria-label=Betreff]")).toHaveValue("Unterlagen Sonnenhain");
  await expect(composer.locator(".ml-att")).toHaveCount(1);
  if (name) await expect(composer.locator(".ml-att")).toContainText(name);
  // Rückgängig nimmt den Anhang wieder heraus
  await page.locator(".app-toast").getByRole("button", { name: "Rückgängig" }).click();
  await expect(composer.locator(".ml-att")).toHaveCount(0);
});

const strip = (t: string) => t.replace(/^((AW|WG|RE|FW|Fwd):\s*)+/i, "").trim();

test("Florian: Mail auf eine Aufgabe ziehen = als Notiz anheften (Reiter Aufgaben federt auf)", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/mail");
  const row = page.locator(".ml-row[data-conv]").first();
  const subject = strip((await row.locator(".ml-row-subject").textContent()) ?? "");
  const card = page.locator(".tk-card[data-task-id]").first();
  await drag(page, row, [{ to: tab(page, "tasks"), wait: 1300 }, { to: card }]);
  await expect(page.locator(".app-toast").filter({ hasText: "angeheftet" })).toBeVisible();
  await card.click();
  await expect(page.locator(".app-cpeek .tk-atts")).toContainText(subject.slice(0, 20));
  await expect(page.locator(".app-cpeek")).toContainText("Mail von");
});

test("Florian: Mail in die Aufgabenliste ziehen = neue Aufgabe, Mail gilt als erledigt", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/mail");
  const row = page.locator(".ml-row[data-conv]:not(.is-done):not(:has(.ml-row-check-ph))").first();
  const conv = (await row.getAttribute("data-conv"))!;
  const subject = strip((await row.locator(".ml-row-subject").textContent()) ?? "");
  // in die leere Fläche unter den Karten der ersten Spalte (Spalte ist volle Höhe, Karten stehen oben)
  const col = page.locator(".tk-col").first();
  await drag(page, row, [{ to: tab(page, "tasks"), wait: 1300 }, { to: async () => { const b = (await col.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height - 40 }; } }]);
  await expect(page.locator(".app-toast").filter({ hasText: "Mail erledigt" })).toBeVisible();
  await expect(page.locator(".tk-card", { hasText: subject.slice(0, 20) }).first()).toBeVisible();
  await tab(page, "mail").click();
  await expect(page.locator(`.ml-row[data-conv="${conv}"]`)).toHaveClass(/is-done/);
});

test("Kurz zögern über einem Reiter (unter 1 s) wechselt nicht: fallen lassen = Standardwirkung, Ansicht bleibt", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/mail");
  const row = page.locator(".ml-row[data-conv]:not(.is-done):not(:has(.ml-row-check-ph))").first();
  const conv = (await row.getAttribute("data-conv"))!;
  await drag(page, row, [{ to: tab(page, "tasks"), wait: 800 }]);
  await expect(page.locator(".app-toast").filter({ hasText: "Mail erledigt" })).toBeVisible();
  await expect(page).toHaveURL(/\/mail/);
  await expect(page.locator(`.ml-row[data-conv="${conv}"]`)).toHaveClass(/is-done/);
});

test("Datei auf eine Aufgabe = Anhang; Rückgängig nimmt ihn wieder ab", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/files");
  await page.locator(".fx-item[data-kind=folder]", { hasText: "07_Bilder" }).dblclick();
  const file = page.locator(".fx-item[data-kind=file]").first();
  const name = ((await file.locator(".fx-name, .app-ellipsis").first().textContent()) ?? "").trim();
  const card = page.locator(".tk-card[data-task-id]").first();
  await drag(page, file, [{ to: tab(page, "tasks"), wait: 1300 }, { to: card }]);
  await expect(page.locator(".app-toast").filter({ hasText: "Anhang an" })).toBeVisible();
  await card.click();
  // Bilder stehen als Vorschaubild unter der Notiz (#300), andere Dateien in der Anhangsliste
  const attached = page.locator(`.app-cpeek .tk-img-btn[aria-label="${name}"], .app-cpeek .tk-atts li:has-text("${name}")`);
  await expect(attached).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.locator(".app-toast").filter({ hasText: "Anhang an" }).getByRole("button", { name: "Rückgängig" }).click();
  await card.click();
  await expect(page.locator(".app-cpeek")).toBeVisible();
  await expect(attached).toHaveCount(0);
});

test("Aufgabe aus dem Board auf den Kalender-Reiter → Termin zur Uhrzeit unter dem Zeiger", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  const card = page.locator(".tk-card[data-task-id]").first();
  const title = (await card.getAttribute("aria-label")) ?? "";
  await drag(page, card, [{ to: tab(page, "calendar"), wait: 1300 }, { to: page.locator(".cal-grid .cal-lane, .cal-grid [class*=lane]").nth(2) }]);
  await expect(page.locator(".app-toast").filter({ hasText: "Termin" })).toBeVisible();
  await expect(page.locator(`[data-clip-kind="event"]`, { hasText: title.slice(0, 16) }).first()).toBeVisible();
});

test("Aufgabe auf ein anderes Projekt in der Seitenleiste = umhängen (mit Rückgängig)", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  const card = page.locator(".tk-card[data-task-id]").first();
  const id = (await card.getAttribute("data-task-id"))!;
  await drag(page, card, [{ to: page.locator('.project-row[data-project="p-uferbogen"]') }]);
  await expect(page.locator(".app-toast").filter({ hasText: "Teilung Uferbogen" })).toBeVisible();
  await expect(page.locator(`.tk-card[data-task-id="${id}"]`)).toHaveCount(0);
  await page.locator(".app-toast").filter({ hasText: "Teilung Uferbogen" }).getByRole("button", { name: "Rückgängig" }).click();
  await expect(page.locator(`.tk-card[data-task-id="${id}"]`)).toBeVisible();
});

test("Esc bricht das Ziehen ab: nichts passiert, kein Ziel bleibt markiert", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  const card = page.locator(".tk-card[data-task-id]").first();
  const a = await center(card);
  const target = await center(page.locator('.project-row[data-project="p-uferbogen"]'));
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 10, a.y + 10, { steps: 3 });
  await page.mouse.move(target.x, target.y, { steps: 8 });
  await expect(page.locator(".app-drop-pill")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(page.locator("[data-drop-over]")).toHaveCount(0);
  await expect(page.locator(".app-drag-card.is-live")).toHaveCount(0);
  await expect(page.locator(".app-toast")).toHaveCount(0);
});

test("Kontakt in den offenen Mailentwurf = Empfänger", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/mail");
  await page.locator(".ml-toolbar").getByRole("button", { name: "Neu", exact: true }).click();
  // Vorbedingung: der Entwurf ist offen (gebauter Stand unter Last, Oracle 18.12.: Mail-Reiter ohne Entwurf, der Test
  // wartete 90 s auf ihn; so zeigt ein Fehlschlag die Stelle, #361)
  await expect(page.locator(".ml-composer")).toBeVisible();
  await tab(page, "contacts").click();
  const row = page.locator('.ct-row[data-clip-kind="contact"]').first();
  const name = ((await row.locator(".ct-row-name").textContent()) ?? "").trim();
  await drag(page, row, [{ to: tab(page, "mail"), wait: 1300 }, { to: page.locator(".ml-composer") }]);
  await expect(page.locator(".ml-composer")).toContainText(name);
});

test("Senden an … (Kontextmenü statt Ziehen): Mail → Aufgaben", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/mail");
  const row = page.locator(".ml-row[data-conv]").first();
  await row.click({ button: "right" });
  await page.locator(".ui-menu [role=menuitem]", { hasText: "Senden an" }).hover();
  await page.locator(".ui-menu [role=menuitem]", { hasText: "Aufgaben: Neue Aufgabe aus Mail" }).click();
  await expect(page.locator(".app-toast").filter({ hasText: "Aufgabe angelegt" })).toBeVisible();
});

// Nachbesserung 11.11.: Chat-Komponist als direktes Ziel, Chatnachrichten als Quelle, Ordner federn auf
test("Aufgabe → Chat-Reiter federt auf → auf den Komponisten = Verweiskarte", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  const card = page.locator(".tk-card[data-task-id]").first();
  const title = ((await card.locator(".tk-card-title, textarea, .app-inline-text").first().textContent()) ?? "").trim();
  await drag(page, card, [{ to: tab(page, "chat"), wait: 1300 }, { to: page.locator(".cht-composer-box") }]);
  await expect(page.locator(".tab.is-on")).toHaveAttribute("data-tab", "chat");
  const ref = page.locator(".cht-composer-items .cht-ref");
  await expect(ref).toHaveCount(1);
  if (title) await expect(ref).toContainText(title.slice(0, 12));
});

test("Chatnachricht (am Avatar gezogen) → Aufgaben-Reiter → auf eine Aufgabe = Kommentar", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/chat");
  const msg = page.locator(".cht-msg:not(.is-compact)").last();
  const text = ((await msg.locator(".cht-msg-text").first().textContent()) ?? "").trim();
  const card = page.locator(".tk-card[data-task-id]").first();
  await drag(page, msg.locator(".cht-msg-gutter"), [{ to: tab(page, "tasks"), wait: 1300 }, { to: card }]);
  await expect(page.locator(".app-toast").filter({ hasText: "angeheftet" })).toBeVisible();
  await card.click();
  await expect(page.locator(".app-cpeek")).toContainText(text.slice(0, 20));
});

// Zeit über die Test-Uhr (page.clock): angehalten, je Schritt genau 200 ms – unter Last lag sonst mehr als SPRING_MS
// zwischen zwei Bewegungen und der Ordner sprang doch auf (#231). Gegenkontrolle am Ende: ruhig halten → springt auf.
test("Dateien: langsames Überfahren eines Ordners wechselt nicht hinein (Rückmeldung 20.11.)", async ({ page }) => {
  await page.clock.install();
  await page.goto("#/project/p-sonnenhain/files");
  const file = page.locator(".fx-item[data-kind=folder]", { hasNotText: "07_Bilder" }).first();
  const folder = page.locator(".fx-item[data-kind=folder]", { hasText: "07_Bilder" });
  await geladen(folder);
  const a = await center(file);
  const b = (await folder.boundingBox())!;
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 8, a.y + 6, { steps: 3 });
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  // 1,6 s über dem Ordner, aber der Zeiger wandert weiter (je 12 px alle 200 ms)
  for (let i = 0; i < 8; i++) {
    await page.mouse.move(b.x + 20 + i * 12, b.y + b.height / 2, { steps: 2 });
    await page.clock.runFor(200);
  }
  await expect(page.locator(".fx-address").first()).not.toContainText("07_Bilder");
  // Gegenkontrolle: ruhig halten, länger als SPRING_MS → springt auf (die Test-Uhr treibt die Feder wirklich)
  await page.clock.runFor(1200);
  await expect(page.locator(".fx-address").first()).toContainText("07_Bilder");
  await page.clock.resume();
  await page.keyboard.press("Escape");
  await page.mouse.up();
});

test("Dateien: Ordner federt beim Ziehen auf (wie Explorer)", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/files");
  const file = page.locator(".fx-item[data-kind=folder]", { hasNotText: "07_Bilder" }).first();
  const folder = page.locator(".fx-item[data-kind=folder]", { hasText: "07_Bilder" });
  await geladen(folder);
  const a = await center(file);
  const b = await center(folder);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 8, a.y + 6, { steps: 3 });
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.waitForTimeout(700);
  await page.mouse.move(b.x + 2, b.y + 1, { steps: 2 });
  await page.waitForTimeout(700);
  await page.mouse.move(b.x + 3, b.y + 2);
  await expect(page.locator(".fx-address").first()).toContainText("07_Bilder");
  await page.keyboard.press("Escape");
  await page.mouse.up();
});
