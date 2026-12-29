// Handy Etappe 2 (Mail, Chat, Aufgaben wie die Vorbilder) bei 390 px mit echten Touch-Ereignissen (CDP): Wischen,
// langes Drücken (ohne Browser-`contextmenu`, wie iOS), Auswahlmodus, Projekt-Blatt mit Vorschlag aus festen Daten,
// Vollbild-Lesen/Verfassen, Sprechblasen und Reaktionsleiste, Aufgabenliste nach Fälligkeit, Aktionsblatt mit
// „Verschieben nach“, Board mit Spaltenreitern, Schnelleingabe (angelegt erst beim Senden). Am Ende: Desktop bleibt.
// Lauf: BERGWORK_TEST_URL=http://127.0.0.1:<port>/projects/ npx playwright test tests/mobil-bereiche.spec.ts
import { expect, test, type Locator, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

async function cdp(page: Page) {
  return page.context().newCDPSession(page);
}

/** Finger aufsetzen, `hold` ms ruhig halten, loslassen */
async function longPress(page: Page, target: Locator, hold = 650) {
  const b = (await target.boundingBox())!;
  const c = await cdp(page);
  const p = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [p] });
  await page.waitForTimeout(hold);
  await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/** Waagrecht wischen (dx < 0: nach links); `step` ms je Schritt (12 Schritte; 55 ms ≈ 660 ms langsames Wischen) */
async function swipe(page: Page, target: Locator, dx: number, step = 16) {
  const b = (await target.boundingBox())!;
  const c = await cdp(page);
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let i = 1; i <= 12; i++) {
    await c.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (dx * i) / 12, y }] });
    await page.waitForTimeout(step);
  }
  await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

const row = (page: Page, text: string) => page.locator(".ml-row", { hasText: text }).first();

test.describe("Handy 390 px – Mail, Chat, Aufgaben", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("Mail: Avatar statt Erledigt-Kreis, Tipp auf den Avatar und langes Drücken starten den Auswahlmodus", async ({ page }) => {
    await page.goto("#/personal/mail");
    const first = page.locator(".ml-row").first();
    await first.waitFor();
    await expect(page.locator(".ml-row .app-avatar").first()).toBeVisible();
    await expect(page.locator(".ml-row-check")).toHaveCount(0);
    // langes Drücken: Auswahl statt Öffnen, Kopf und Aktionsleiste ersetzen Kopf- und Reiterleiste
    await longPress(page, row(page, "Georg Maier"));
    await expect(page.locator(".bw-selmode-head")).toContainText("1 ausgewählt");
    await expect(page).not.toHaveURL(/item=/);
    await expect(page.locator(".bw-selmode-bar").getByRole("button", { name: "Projekt" })).toBeVisible();
    // Tipp auf weitere Zeile wählt sie dazu
    await row(page, "Nina Sauter").tap();
    await expect(page.locator(".bw-selmode-head")).toContainText("2 ausgewählt");
    // Zurück beendet den Auswahlmodus, nicht die Ansicht
    await page.goBack();
    await expect(page.locator(".bw-selmode-head")).toHaveCount(0);
    await expect(page).toHaveURL(/personal\/mail/);
    // Tipp auf den Avatar wählt ebenfalls aus
    await row(page, "Lukas Brandt").locator(".ml-row-face").tap();
    await expect(page.locator(".bw-selmode-head")).toContainText("1 ausgewählt");
  });

  test("Mail: Wischen nach links öffnet das Projekt-Blatt – Vorschlag mit Warum, nie automatisch", async ({ page }) => {
    await page.goto("#/personal/mail");
    const r = row(page, "Georg Maier");
    await r.waitFor();
    // gestrichelter Vorschlag in der Zeile, aber noch nicht zugeordnet
    await expect(r.locator(".ml-psug")).toContainText("Absteckung Mühlenhof?");
    await expect(r.locator(".app-project-tag")).toHaveCount(0);
    await swipe(page, r, -200);
    const sheet = page.locator(".bw-pick");
    await expect(sheet).toBeVisible();
    await expect(sheet.locator(".bw-pick-suggest")).toContainText("Absteckung Mühlenhof");
    await expect(sheet.locator(".bw-pick-why")).toContainText("Georg Maier ist Auftraggeber in diesem Projekt");
    await expect(sheet.getByText("Zuletzt verwendet")).toBeVisible();
    // Suche nach Nummer
    await sheet.getByRole("searchbox").fill("26-027");
    await expect(sheet.getByRole("option")).toHaveCount(1);
    await sheet.getByRole("searchbox").fill("");
    await sheet.getByRole("button", { name: "Zuordnen" }).tap();
    await expect(sheet).toHaveCount(0);
    // Toast der Zuordnung, gesucht nach Text: ist die mitgelieferte „Mailanhänge ablegen“ schon übernommen (kurz nach dem
    // Start), läuft sie beim Zuordnen mit (Mail mit Anhang, mail.assigned – gewollt) und meldet sich seit #241 über die
    // Warteschlange mit Marke etwas später; welcher Toast zuletzt kommt, ist nicht festgelegt
    await expect(page.locator(".app-toast", { hasText: /Mühlenhof/ })).toBeVisible();
  });

  test("Mail: Wischen nach rechts erledigt mit Rückgängig", async ({ page }) => {
    await page.goto("#/personal/mail");
    const r = row(page, "Mira Schulte");
    await r.waitFor();
    await swipe(page, r, 200);
    await expect(row(page, "Mira Schulte")).toHaveClass(/is-done/);
    await expect(page.locator(".app-toast").last()).toContainText("Rückgängig");
  });

  // Wache 28.11.2026 zu 8041407e2: Wischen über die Haltezeit (450 ms) führt nur die Wisch-Aktion aus – keine Auswahl
  test("Mail: langsames Wischen (≈ 660 ms) erledigt, startet aber keine Auswahl", async ({ page }) => {
    await page.goto("#/personal/mail");
    const r = row(page, "Mira Schulte");
    await r.waitFor();
    await swipe(page, r, 200, 55);
    await expect(row(page, "Mira Schulte")).toHaveClass(/is-done/);
    await expect(page.locator(".bw-selmode-head")).toHaveCount(0);
    await expect(page.locator(".ml-row.is-selected")).toHaveCount(0);
  });

  test("Mail: Lesen mit Leiste im Daumenbereich, Antworten im Vollbild mit Senden oben", async ({ page }) => {
    await page.goto("#/personal/mail");
    await row(page, "Georg Maier").tap();
    await expect(page).toHaveURL(/item=/);
    const bar = page.locator(".ml-mbar");
    await expect(bar).toBeVisible();
    const box = (await bar.boundingBox())!;
    expect(box.y + box.height).toBeGreaterThan(800);
    // ↑/↓ und Archiv in der NavBar statt einer zweiten Leiste
    await expect(page.locator(".bw-navbar").getByRole("button", { name: "Nächste Mail" })).toBeVisible();
    await expect(page.locator(".ml-reader-bar")).toHaveCount(0);
    await bar.getByRole("button", { name: "Antworten" }).first().tap();
    const composer = page.locator(".ml-composer.is-mfull");
    await expect(composer).toBeVisible();
    const send = composer.getByRole("button", { name: "Senden" });
    expect((await send.boundingBox())!.y).toBeLessThan(80);
    // Zurück schließt die Antwort (Entwurf bleibt), die Mail bleibt offen
    await page.goBack();
    await expect(composer).toHaveCount(0);
    await expect(page).toHaveURL(/item=/);
  });

  test("Chat: fester Reiter mit Zahl, Sprechblasen, langes Drücken → Reaktionsleiste", async ({ page }) => {
    await page.goto("#/personal/chat");
    await page.locator(".cht-row").first().waitFor();
    await expect(page.locator(".tabbar .tab[data-tab='chat'] .tab-count")).toHaveText(/\d+/);
    await page.locator(".cht-row", { hasText: "Jana Hoffmann" }).first().tap();
    const own = page.locator(".cht-msg.is-bubble.is-own .cht-msg-main").last();
    const other = page.locator(".cht-msg.is-bubble:not(.is-own) .cht-msg-main").last();
    await expect(own).toBeVisible();
    // eigene Blase rechts, fremde links
    expect((await own.boundingBox())!.x).toBeGreaterThan((await other.boundingBox())!.x + 40);
    // Antippen öffnet nichts
    await other.tap();
    await expect(page.locator(".bw-asheet")).toHaveCount(0);
    await longPress(page, other);
    const sheet = page.locator(".bw-asheet");
    await expect(sheet).toBeVisible();
    await expect(sheet.locator(".cht-rbar")).toBeVisible();
    await expect(sheet.getByRole("menuitem", { name: "Text kopieren" })).toBeVisible();
    await sheet.getByRole("button", { name: "Reagieren mit 👍" }).tap();
    await expect(sheet).toHaveCount(0);
    await expect(page.locator(".cht-msg.is-bubble:not(.is-own)").last().locator(".cht-reaction", { hasText: "👍" })).toBeVisible();
  });

  test("Chat: Kanal als Beitragskarten mit „Antworten“, Eingabeleiste „+ · Feld · Kamera“", async ({ page }) => {
    await page.goto("#/personal/chat");
    await page.locator(".cht-row", { hasText: "Neubau Sonnenhain" }).first().tap();
    await expect(page.locator(".cht-msg.is-post").first()).toBeVisible();
    await expect(page.locator(".cht-post-reply").first()).toHaveText(/Antworten/);
    await expect(page.getByPlaceholder("Neuer Beitrag")).toBeVisible();
    await expect(page.getByRole("button", { name: "Foto aufnehmen" })).toBeVisible();
    await page.getByPlaceholder("Neuer Beitrag").fill("Hallo");
    await expect(page.getByRole("button", { name: "Senden" })).toBeVisible();
    await page.getByRole("button", { name: "Anhängen" }).tap();
    await expect(page.locator(".bw-asheet").getByRole("menuitem", { name: "Foto aufnehmen" })).toBeVisible();
  });

  test("Aufgaben: Liste als Start, nach Fälligkeit; loslassen → Aktionsblatt mit „Verschieben nach“", async ({ page }) => {
    await page.goto("#/personal/tasks");
    const first = page.locator(".tk-mrow").first();
    await first.waitFor();
    await expect(page.locator(".tk-board")).toHaveCount(0);
    await expect(page.locator(".tk-mgroup-chip")).toHaveText(/Fälligkeit/);
    const title = (await first.locator(".tk-mrow-title").textContent())!;
    // gehalten: noch kein Blatt, erst nach dem Loslassen
    const b = (await first.boundingBox())!;
    const c = await cdp(page);
    await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] });
    await page.waitForTimeout(650);
    await expect(page.locator(".bw-asheet")).toHaveCount(0);
    await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    const sheet = page.locator(".bw-asheet");
    await expect(sheet).toBeVisible();
    await expect(page).not.toHaveURL(/item=/);
    await expect(sheet.locator(".tk-sheet-title")).toHaveText(title);
    await expect(sheet.getByText("Verschieben nach")).toBeVisible();
    await sheet.getByRole("menuitem", { name: /In Bearbeitung/ }).tap();
    await expect(sheet).toHaveCount(0);
    await expect(page.locator(".tk-mrow", { hasText: title }).first().locator(".app-tag")).toContainText("In Bearbeitung");
  });

  test("Aufgaben: Schnelleingabe – Erkanntes als Chip „aus Text ×“, angelegt erst beim Senden", async ({ page }) => {
    await page.goto("#/personal/tasks");
    await page.locator(".tk-qbar").tap();
    const input = page.getByRole("textbox", { name: "Neue Aufgabe" });
    await input.fill("Grenzpunkte nachmessen morgen @Lukas");
    await expect(page.locator(".tk-qchip.is-text")).toHaveCount(2);
    // × verwirft die Erkennung des Datums (Text bleibt)
    await page.getByRole("button", { name: "„morgen“ verwerfen" }).tap();
    await expect(page.locator(".tk-qchip.is-text")).toHaveCount(1);
    // Abbrechen (Zurück): nichts angelegt, kein „Neue Aufgabe“-Müll
    await page.goBack();
    await expect(page.locator(".tk-qsheet")).toHaveCount(0);
    await expect(page.locator(".tk-mrow", { hasText: /Grenzpunkte|Neue Aufgabe/ })).toHaveCount(0);
    // Senden legt an (Titel ohne die erkannten Stellen), das Feld bleibt offen für die nächste
    await page.locator(".tk-qbar").tap();
    await input.fill("Grenzpunkte nachmessen morgen");
    await input.press("Enter");
    await expect(input).toHaveValue("");
    await expect(page.locator(".app-toast").last()).toContainText("„Grenzpunkte nachmessen“ angelegt");
    await page.goBack();
    const made = page.locator(".tk-mrow", { hasText: "Grenzpunkte nachmessen" });
    await expect(made).toHaveCount(1);
    await expect(made.locator(".tk-mrow-title")).toHaveText("Grenzpunkte nachmessen");
    await expect(made.locator(".tk-mrow-due")).toHaveText(/Morgen/);
  });

  test("Board: Spaltenreiter; lang drücken + loslassen → Blatt, lang drücken + bewegen → Ziehen", async ({ page }) => {
    await page.goto("#/project/p-uferbogen/tasks");
    await page.locator(".tk-mtoolbar").getByText("Board", { exact: true }).tap();
    await expect(page.locator(".tk-btab").first()).toBeVisible();
    await expect(page.locator(".tk-btab.is-on")).toHaveCount(1);
    await page.locator(".tk-btab").nth(1).tap();
    await expect(page.locator(".tk-btab").nth(1)).toHaveClass(/is-on/);
    await page.locator(".tk-btab").first().tap();
    await page.waitForTimeout(600); // weiches Scrollen zur Spalte abwarten
    const card = page.locator(".tk-card").first();
    await longPress(page, card);
    await expect(page.locator(".bw-asheet").getByText("Verschieben nach")).toBeVisible();
    await page.goBack();
    await expect(page.locator(".bw-asheet")).toHaveCount(0);
    // bewegen nach dem Anheben: Ziehen wie bisher (Geist folgt dem Finger)
    const b = (await card.boundingBox())!;
    const c = await cdp(page);
    const x = b.x + b.width / 2;
    const y = b.y + b.height / 2;
    await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await page.waitForTimeout(600);
    for (let i = 1; i <= 8; i++) await c.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + i * 8 }] });
    await expect(page.locator(".tk-ghost")).toBeVisible();
    await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(page.locator(".tk-ghost")).toHaveCount(0);
    await expect(page.locator(".bw-asheet")).toHaveCount(0);
  });
});

test.describe("Desktop 1440 – unverändert", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("Mail mit Erledigt-Kreis, Aufgaben als Board, Chat ohne Blasen, keine Handy-Leisten", async ({ page }) => {
    await page.goto("#/personal/mail");
    await page.locator(".ml-row").first().waitFor();
    await expect(page.locator(".ml-row-check").first()).toBeVisible();
    await expect(page.locator(".ml-row-face, .ml-fab, .ml-fchips")).toHaveCount(0);
    await page.goto("#/personal/tasks");
    await expect(page.locator(".tk-board, .tk-table").first()).toBeVisible();
    await expect(page.locator(".tk-mlist, .tk-qbar")).toHaveCount(0);
    await page.goto("#/personal/chat");
    await page.locator(".cht-row", { hasText: "Jana Hoffmann" }).first().click();
    await expect(page.locator(".cht-msg").first()).toBeVisible();
    await expect(page.locator(".cht-msg.is-bubble, .cht-msg.is-post")).toHaveCount(0);
  });
});
