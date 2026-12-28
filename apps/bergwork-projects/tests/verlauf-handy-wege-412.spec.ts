// #412: Die Wege, die man am Handy täglich nutzt, wirken im Verlauf (Standard) wirklich – nicht nur halb gewischt:
// ganz nach rechts erledigt mit „Rückgängig“, ganz nach links Projekt-Blatt und Zuordnen, Mehrfachauswahl mit „Erledigt“,
// senkrechtes Scrollen über einer Zeile löst weder Wischen noch Auswahl aus, danach bringt „Nach oben“ an den Anfang.
// Beispieldaten, Handy 390 px. Bilder hell und dunkel in den Testausgaben, mit BERGWORK_SHOTS auch in diesen Ordner.
import { expect, test, type Locator, type Page } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

const shots = process.env.BERGWORK_SHOTS;
async function bild(page: Page, name: string) {
  const vorher = await page.evaluate(() => document.documentElement.className);
  for (const dark of [false, true]) {
    await page.evaluate((d) => {
      document.documentElement.classList.toggle("hc-theme-light", !d);
      document.documentElement.classList.toggle("hc-theme-dark", d);
      for (const x of document.querySelectorAll<HTMLElement>(".tip-card, .tour-offer")) x.style.display = "none";
    }, dark);
    await page.waitForTimeout(150);
    const file = `${name}-${dark ? "dunkel" : "hell"}.png`;
    await page.screenshot({ path: shots ? `${shots}/${file}` : test.info().outputPath(file) });
  }
  await page.evaluate((c) => void (document.documentElement.className = c), vorher);
}

const cdp = (page: Page) => page.context().newCDPSession(page);

/** Finger aufsetzen, `hold` ms ruhig halten, loslassen */
async function langDruecken(page: Page, target: Locator, hold = 650) {
  const b = (await target.boundingBox())!;
  const c = await cdp(page);
  const p = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [p] });
  await page.waitForTimeout(hold);
  await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/** Ziehen um dx/dy in 12 Schritten (`step` ms je Schritt) */
async function ziehen(page: Page, target: Locator, dx: number, dy = 0, step = 16) {
  const b = (await target.boundingBox())!;
  const c = await cdp(page);
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let i = 1; i <= 12; i++) {
    await c.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (dx * i) / 12, y: y + (dy * i) / 12 }] });
    await page.waitForTimeout(step);
  }
  await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

const zeile = (page: Page, text: string) => page.locator(".vl-row.is-m", { hasText: text }).first();

async function verlauf(page: Page, base = "") {
  await page.goto(`${base}#/personal/mail`);
  await expect(page.locator(".vl-view.is-mobile")).toHaveCount(1, { timeout: 60_000 });
  await expect(page.locator(".vl-row.is-m").first()).toBeVisible();
}

test("ganz nach rechts wischen: erledigt, Hinweis mit „Rückgängig“ stellt es zurück", async ({ page }) => {
  await verlauf(page);
  const r = zeile(page, "Mira Schulte");
  await expect(r).not.toHaveClass(/is-done/);
  await ziehen(page, r, 220);
  await expect(zeile(page, "Mira Schulte")).toHaveClass(/is-done/);
  // am Handy steht kein Haken an der Zeile: erledigt muss man ihr trotzdem ansehen (wie klassisch blasser)
  await expect(zeile(page, "Mira Schulte")).toHaveCSS("opacity", "0.6");
  const hinweis = page.locator(".app-toast", { hasText: "Als erledigt markiert" }).last();
  await expect(hinweis).toBeVisible();
  await bild(page, "412-handy-erledigt");
  await hinweis.getByRole("button", { name: "Rückgängig" }).tap();
  await expect(zeile(page, "Mira Schulte")).not.toHaveClass(/is-done/);
  await expect(zeile(page, "Mira Schulte")).toHaveCSS("opacity", "1");
});

test("ganz nach links wischen: Projekt-Blatt, Projekt wählen, Unterhaltung ist zugeordnet", async ({ page }) => {
  await verlauf(page);
  const r = zeile(page, "Georg Maier");
  await expect(r.locator(".app-project-tag")).toHaveCount(0);
  const conv = await r.getAttribute("data-conv");
  await ziehen(page, r, -220);
  const blatt = page.locator(".bw-pick");
  await expect(blatt).toBeVisible();
  await bild(page, "412-handy-projektblatt");
  await blatt.getByRole("searchbox").fill("Mühlenhof");
  await blatt.getByRole("option").first().tap();
  await expect(blatt).toHaveCount(0);
  // zugeordnet (zugeordnete Mails verlassen den Posteingang – Voreinstellung; Hinweis nennt das Projekt)
  await expect.poll(() => page.evaluate(async (c) => {
    const s = (await window.__bergworkMod("store/store")).getState() as { conversations: Record<string, string>; projects: { id: string; name: string }[] };
    return s.projects.find((p) => p.id === s.conversations[c!])?.name ?? null;
  }, conv)).toMatch(/Mühlenhof/);
  await expect(page.locator(".app-toast", { hasText: /Mühlenhof/ }).last()).toBeVisible();
});

test("Mehrfachauswahl: zwei wählen, „Erledigt“, beide erledigt, Auswahl beendet, Neu-Knopf wieder da", async ({ page }) => {
  await verlauf(page);
  const offen = page.locator(".vl-row.is-m:not(.is-done)");
  await expect(offen.nth(1)).toBeVisible();
  const ids = [await offen.nth(0).getAttribute("data-conv"), await offen.nth(1).getAttribute("data-conv")];
  await langDruecken(page, offen.nth(0));
  await expect(page.getByText("1 ausgewählt")).toBeVisible();
  await page.locator(`.vl-row.is-m[data-conv="${ids[1]}"] button[aria-label="Auswählen"]`).tap();
  await expect(page.getByText("2 ausgewählt")).toBeVisible();
  await expect(page.locator(".ml-fab")).toHaveCount(0);
  await page.locator(".bw-selmode-bar").getByRole("button", { name: "Erledigt" }).tap();
  for (const id of ids) await expect(page.locator(`.vl-row.is-m[data-conv="${id}"]`)).toHaveClass(/is-done/);
  await expect(page.locator(".bw-selmode-head")).toHaveCount(0);
  await expect(page.locator(".ml-fab")).toBeVisible();
});

test("senkrecht scrollen über einer Zeile: kein Wischen, keine Auswahl; „Nach oben“ bringt an den Anfang", async ({ page }) => {
  // genug Zeilen zum Scrollen: großer Prüfmandant, „Alle Mails“
  test.setTimeout(120_000);
  await verlauf(page, "?seed=gross");
  await page.getByRole("button", { name: "Ordner", exact: true }).tap();
  // am Handy ein Aktionsblatt
  await page.locator(".bw-asheet-row", { hasText: "Alle Mails" }).tap();
  const liste = page.locator(".vl-list");
  await expect(page.locator(".vl-row.is-m").nth(6)).toBeAttached();
  const top = () => liste.evaluate((el) => el.scrollTop);
  expect(await top()).toBe(0);
  // „Nach oben“ erscheint wie in der klassischen Liste erst nach mehr als zwei Bildschirmhöhen (ui/scrollJump)
  const hoehe = await liste.evaluate((el) => el.clientHeight);
  // Finger jedes Mal mitten in der Liste aufsetzen (dort liegt immer eine Zeile), nicht auf einer Zeile, die schon hinausgescrollt ist
  // mit Abstand über die Grenze (drei Bildschirme), damit das Ausrollen nach dem Loslassen nicht zählt
  const wege: number[] = [];
  for (let i = 0; i < 12 && (await top()) <= 3 * hoehe; i++) {
    await ziehen(page, liste, 0, -420, 12);
    wege.push(await top());
  }
  await expect.poll(top).toBeGreaterThan(3 * hoehe);
  await expect(page.locator(".bw-swipe.is-moving")).toHaveCount(0);
  await expect(page.locator(".bw-selmode-head")).toHaveCount(0);
  await expect(page.locator(".vl-row.is-selected")).toHaveCount(0);
  const nachOben = page.getByRole("button", { name: "Nach oben" });
  await expect(nachOben).toBeVisible().catch(async (e: Error) => {
    // Messwerte für die Fehlersuche: springt die Liste nach dem Scrollen zurück?
    throw new Error(`${e.message}\nHöhe ${hoehe}, nach jedem Zug ${wege.join(", ")}, jetzt ${await top()}, Knöpfe ${await page.locator(".bw-jump").count()}`);
  });
  await bild(page, "412-handy-nach-oben");
  await nachOben.tap();
  await expect.poll(top).toBe(0);
});
