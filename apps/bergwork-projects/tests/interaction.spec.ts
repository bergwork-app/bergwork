// Inbox Zero, Popup (Center Peek), Zwischenablage, Tastaturhilfe (docs/INTERAKTION.md).
import { expect, test } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ permissions: ["clipboard-read", "clipboard-write"], viewport: { width: 1440, height: 900 } });

test("Inbox Zero: Zuordnen nimmt die Mail aus dem Posteingang (mit Rückgängig), leer = „Posteingang leer“", async ({ page }) => {
  await page.goto("?seed=empty#/personal/mail");
  const rows = page.locator('.ml-row[data-clip-kind="mail"]');
  await rows.first().waitFor();
  const n = await rows.count();
  // Projekt anlegen, dann alles dorthin zuordnen
  await page.locator(".new-project").click();
  await page.getByRole("button", { name: "Projekt anlegen" }).click();
  await page.evaluate(() => (location.hash = "/personal/mail"));
  await rows.first().click();
  await page.keyboard.press("Control+x");
  const project = await page.locator(".project-row").first().getAttribute("data-project");
  await page.evaluate((p) => (location.hash = `/project/${p}/mail`), project);
  await page.locator(".ml-list").click({ position: { x: 20, y: 400 } });
  await page.keyboard.press("Control+v");
  await expect(page.getByText("Rückgängig").first()).toBeVisible();
  await page.evaluate(() => (location.hash = "/personal/mail"));
  await expect(rows).toHaveCount(n - 1);
  // Zahl = offene Konversationen (Mails von vor dem Start mit berg:work gelten als erledigt, Zeilen bleiben sichtbar)
  await expect(page.locator(".tab.is-on .tab-count")).not.toHaveText(String(n));
  // Rest per Mehrfachauswahl zuordnen
  await rows.first().click();
  await rows.last().click({ modifiers: ["Shift"] });
  await page.getByRole("button", { name: "Projekt zuordnen" }).click();
  // gemeinsame Projektwahl (ui/projectPick.tsx): Enter nimmt den ersten Treffer
  await page.locator(".pp-dialog input").press("Enter");
  await expect(page.getByText("Posteingang leer")).toBeVisible();
  await page.locator(".ml-zero").getByRole("button", { name: "Alle Mails" }).click();
  // „Alle Mails“ zeigt alles (auch Gesendetes), die zugeordneten Konversationen eingeschlossen
  await expect.poll(() => rows.count()).toBeGreaterThanOrEqual(n);
});

test("Aufgabe öffnet als Popup: ←/→ blättert, Esc schließt, Vollbild-Schalter", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  await page.locator(".tk-card").first().click();
  const peek = page.locator(".app-cpeek");
  await expect(peek).toBeVisible();
  const first = page.url();
  await page.keyboard.press("ArrowRight");
  expect(page.url()).not.toBe(first);
  await page.getByRole("button", { name: "Vollbild" }).click();
  await expect(peek).toHaveClass(/is-full/);
  await page.getByRole("button", { name: "Verkleinern" }).click();
  await page.keyboard.press("Escape");
  await expect(peek).toHaveCount(0);
  // Klick daneben schließt ebenfalls
  await page.locator(".tk-card").first().click();
  await page.mouse.click(10, 450);
  await expect(peek).toHaveCount(0);
});

test("Strg C / Strg V: Aufgabe in ein anderes Projekt, Systemablage hat Text mit Link; Strg D dupliziert", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  const card = page.locator('[data-clip-kind="task"]').first();
  const title = (await card.getAttribute("aria-label"))!;
  await card.focus();
  await page.keyboard.press("Control+c");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("bergwork://o/task?p=p-sonnenhain");
  await page.evaluate(() => (location.hash = "/project/p-uferbogen/tasks"));
  await page.locator('[data-clip-kind="task"]').first().waitFor();
  const before = await page.locator('[data-clip-kind="task"]').count();
  const same = await page.locator(`[aria-label="${title}"]`).count();
  await page.locator(".tk-view").click({ position: { x: 600, y: 700 } });
  await page.keyboard.press("Control+v");
  await expect(page.locator('[data-clip-kind="task"]')).toHaveCount(before + 1);
  await expect(page.locator(`[aria-label="${title}"]`)).toHaveCount(same + 1);
  await page.locator(`[aria-label="${title}"]`).first().focus();
  await page.keyboard.press("Control+d");
  await expect(page.locator('[data-clip-kind="task"]')).toHaveCount(before + 2);
  await page.keyboard.press("Control+z");
  await expect(page.locator('[data-clip-kind="task"]')).toHaveCount(before + 1);
});

test("Termin: Strg C, Strg V ohne Zeiger über dem Kalender legt die Kopie sichtbar auf denselben Platz (Montag, Serie)", async ({ page }) => {
  // Montag kurz nach Mitternacht: der erste Block ist das Vorkommen der Serie „Teambesprechung“
  await page.clock.setFixedTime(new Date("2026-11-23T00:30:00+01:00"));
  await page.goto("#/personal/calendar");
  const events = page.locator('.cal-block[data-clip-kind="event"]');
  await events.first().waitFor();
  const n = await events.count();
  await events.first().focus();
  await page.keyboard.press("Control+c");
  await page.mouse.move(2, 2);
  await page.keyboard.press("Control+v");
  await expect(events).toHaveCount(n + 1);
});

test("Termin: Strg C, Strg V an der Mauszeiger-Zeit, Alt-Ziehen kopiert", async ({ page }) => {
  // feste Uhr (Mittwoch): Beispieltermine liegen relativ zu heute (Montag: Test darunter, Notiz
  // calendar-paste-series-occurrence)
  await page.clock.setFixedTime(new Date("2026-11-18T10:00:00+01:00"));
  await page.goto("#/personal/calendar");
  const events = page.locator('.cal-block[data-clip-kind="event"]');
  await events.first().waitFor();
  const n = await events.count();
  await events.first().focus();
  await page.keyboard.press("Control+c");
  // freie, sichtbare Stelle der Tagesspalte (der Kalender scrollt zur aktuellen Uhrzeit – feste Abstände zur
  // Spaltenoberkante lägen je nach Tageszeit über dem Kopf, dann zählte der Fokustag statt des Mauszeigers)
  const spot = await page.locator(".cal-lane").nth(3).evaluate((el) => {
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    for (let y = Math.max(r.top, 0) + 40; y < Math.min(r.bottom, innerHeight) - 10; y += 10) if (document.elementFromPoint(x, y) === el) return { x, y };
    return null;
  });
  expect(spot).not.toBeNull();
  await page.mouse.move(spot!.x, spot!.y);
  await page.keyboard.press("Control+v");
  await expect(events).toHaveCount(n + 1);
  const b = (await events.first().boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + 8);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + 60, { steps: 4 });
  await page.mouse.move(b.x + b.width / 2, b.y + 140, { steps: 4 });
  await page.keyboard.down("Alt");
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await expect(events).toHaveCount(n + 2);
});

test("Tastaturhilfe mit Strg /", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".tabbar").waitFor();
  await page.keyboard.press("Control+Shift+7");
  await expect(page.locator(".shortcut-help")).toBeVisible();
  await expect(page.locator(".shortcut-help")).toContainText("Strg D");
  await page.keyboard.press("Escape");
  await expect(page.locator(".shortcut-help")).toHaveCount(0);
});
