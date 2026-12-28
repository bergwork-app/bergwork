// Handy Etappe 1 (Fundament): Größenskala, Menü nach Zeigertyp (Aktionsblatt), langes Drücken als Menü (auch ohne
// Browser-`contextmenu`, wie iOS), Zurück-Stapel (Blatt → Detail → Liste), Detail-Modus der Hülle (NavBar).
// Finger laufen über CDP-Touch (die Emulation meldet langes Drücken nicht als `contextmenu` – genau wie iOS).
// Lauf: BERGWORK_TEST_URL=http://127.0.0.1:<port>/projects/ npx playwright test tests/mobil-fundament.spec.ts
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

/** Finger aufsetzen, `hold` ms ruhig halten, loslassen */
async function longPress(page: Page, x: number, y: number, hold = 650) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await page.waitForTimeout(hold);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

const size = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));

test.describe("Handy 390 px – Fundament", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("Größenskala: Handy-Leiter aus den Tokens (Zeile 17, Unterzeile 15, Etikett 12)", async ({ page }) => {
    await page.goto("#/personal/chat");
    await page.locator(".cht-row-title").first().waitFor();
    const root = await page.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      return ["--ui-text-body", "--ui-text-dense", "--app-text-label", "--app-text-micro", "--app-large-title"].map((v) => cs.getPropertyValue(v).trim());
    });
    expect(root).toEqual(["17px", "15px", "12px", "11px", "32px"]);
    expect(await size(page, ".cht-row-title")).toBe(17);
  });

  test("Menü mit dem Finger: Aktionsblatt statt Kontextmenü, ohne Kürzel", async ({ page }) => {
    await page.goto("#/personal/mail");
    await page.locator(".ml-row").nth(1).tap();
    await page.getByRole("button", { name: "Weitere Aktionen" }).first().tap();
    const sheet = page.locator(".bw-asheet");
    await expect(sheet).toBeVisible();
    await expect(page.locator(".ui-menu")).toHaveCount(0);
    await expect(sheet.getByRole("menuitem", { name: /Projekt zuordnen/ })).toBeVisible();
    expect(await sheet.textContent()).not.toMatch(/Strg|Ctrl|Entf/);
    // Zeilen sind fingerhoch
    expect((await sheet.getByRole("menuitem").first().boundingBox())!.height).toBeGreaterThanOrEqual(44);
  });

  test("Langes Drücken öffnet das Menü erst nach dem Loslassen – ohne Browser-contextmenu (iOS-Weg)", async ({ page }) => {
    await page.goto("#/personal/contacts");
    const row = page.locator(".ct-row").first();
    await row.waitFor();
    const b = (await row.boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] });
    await page.waitForTimeout(650);
    // gehalten: Zeile hebt sich ab, Menü noch zu
    await expect(page.locator("[data-longpress]")).toHaveCount(1);
    await expect(page.locator(".bw-asheet")).toHaveCount(0);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(page.locator(".bw-asheet")).toBeVisible();
    // der Klick des Loslassens öffnete den Kontakt nicht
    await expect(page).not.toHaveURL(/item=/);
  });

  test("Kopieren/Ausschneiden/Einfügen fehlen im Aktionsblatt", async ({ page }) => {
    await page.goto("#/personal/contacts");
    const row = page.locator(".ct-row").first();
    await row.waitFor();
    const b = (await row.boundingBox())!;
    await longPress(page, b.x + b.width / 2, b.y + b.height / 2);
    const sheet = page.locator(".bw-asheet");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("menuitem", { name: /^(Kopieren|Ausschneiden|Einfügen)/ })).toHaveCount(0);
  });

  test("Zurück-Stapel: Blatt → Detail → Liste, eine Ebene je Schritt; NavBar im Detail, ☰ und Tab-Leiste weg", async ({ page }) => {
    await page.goto("#/personal/mail");
    await page.locator(".ml-row").first().waitFor();
    await expect(page.locator(".tabbar")).toBeVisible();
    await page.locator(".ml-row").nth(1).tap();
    await expect(page).toHaveURL(/item=/);
    // Detail-Modus: „‹ Mail“ oben, kein ☰, keine Tab-Leiste
    await expect(page.locator(".bw-navbar-back")).toHaveText(/Mail/);
    await expect(page.getByRole("button", { name: "Navigation" })).toHaveCount(0);
    await expect(page.locator(".tabbar")).toBeHidden();
    // Blatt öffnen, Zurück schließt nur das Blatt
    await page.getByRole("button", { name: "Weitere Aktionen" }).first().tap();
    await expect(page.locator(".bw-asheet")).toBeVisible();
    await page.goBack();
    await expect(page.locator(".bw-asheet")).toHaveCount(0);
    await expect(page).toHaveURL(/item=/);
    // nächstes Zurück: zur Liste
    await page.goBack();
    await expect(page).toHaveURL(/#\/personal\/mail$/);
    await expect(page.locator(".tabbar")).toBeVisible();
    await expect(page.locator(".bw-navbar")).toHaveCount(0);
  });

  test("Blatt schließt selbst (Eintrag gewählt): Zurück danach geht nicht ins Leere", async ({ page }) => {
    await page.goto("#/personal/contacts");
    await page.locator(".ct-row").first().tap();
    await expect(page).toHaveURL(/item=/);
    await page.getByRole("button", { name: "Weitere Aktionen" }).first().tap().catch(() => {});
    const sheet = page.locator(".bw-asheet");
    // das Blatt öffnet nach dem Antippen asynchron: erst abwarten, sonst legt es seinen Verlaufseintrag nach der Prüfung an
    await sheet.first().waitFor({ timeout: 3000 }).catch(() => {});
    if (await sheet.count()) {
      // Blatt per Griff/Scrim schließen
      await page.locator(".bw-sheet-scrim").click({ position: { x: 10, y: 10 } });
      await expect(sheet).toHaveCount(0);
      // das Blatt geht seinen eigenen Verlaufseintrag zurück (asynchron) – erst danach drückt der Nutzer Zurück
      await expect.poll(() => page.evaluate(() => (history.state as { bwLayer?: number } | null)?.bwLayer ?? 0)).toBe(0);
    }
    await page.goBack();
    await expect(page).not.toHaveURL(/item=/);
    await expect(page.locator(".ct-row").first()).toBeVisible();
  });

  test("Alle Reiter: Detail öffnen legt einen Eintrag an, Zurück führt zur Liste (Kontakte, Aufgaben, Chat)", async ({ page }) => {
    for (const [hash, row] of [
      ["#/personal/contacts", ".ct-row"],
      ["#/personal/tasks", ".tk-mrow"],
      ["#/personal/chat", ".cht-row"],
    ] as const) {
      await page.goto(hash);
      await page.locator(row).first().waitFor();
      await page.locator(row).first().tap();
      await expect(page).toHaveURL(/item=/);
      await expect(page.locator(".bw-navbar")).toBeVisible();
      await page.goBack();
      await expect(page).not.toHaveURL(/item=/);
      await expect(page.locator(".bw-navbar")).toHaveCount(0);
    }
  });

  test("Reiterwechsel: Zurück führt zum Einstiegsreiter, nicht durch alle Reiter", async ({ page }) => {
    await page.goto("#/personal/tasks");
    await page.locator(".tabbar").waitFor();
    await page.locator(".tabbar").getByText("Mail", { exact: true }).tap();
    await expect(page).toHaveURL(/personal\/mail/);
    await page.locator(".tabbar").getByText("Kalender", { exact: true }).tap();
    await expect(page).toHaveURL(/personal\/calendar/);
    await page.goBack();
    await expect(page).toHaveURL(/personal\/tasks/);
  });

  test("Dialog (Blatt „Mehr“) im Zurück-Stapel", async ({ page }) => {
    await page.goto("#/personal/mail");
    await page.locator(".tabbar").getByText("Mehr", { exact: true }).tap();
    await expect(page.locator(".app-dialog")).toBeVisible();
    await page.goBack();
    await expect(page.locator(".app-dialog")).toHaveCount(0);
    await expect(page).toHaveURL(/personal\/mail/);
  });

  test("Tippflächen: kleine Symbolknöpfe und Häkchen haben 44 px Trefferfläche", async ({ page }) => {
    await page.goto("#/personal/mail");
    await page.locator(".ml-row").first().waitFor();
    const hit = await page.evaluate(() => {
      // Kopfleiste ausgenommen: dort sind die Symbole schon 44 × 44 (ohne zusätzliche Fläche)
      const el = document.querySelector<HTMLElement>("main :is(.app-icon-btn, .app-check)");
      if (!el) return null;
      const cs = getComputedStyle(el, "::before");
      return { w: parseFloat(cs.width), h: parseFloat(cs.height), content: cs.content };
    });
    expect(hit).not.toBeNull();
    expect(hit!.w).toBeGreaterThanOrEqual(44);
    expect(hit!.h).toBeGreaterThanOrEqual(44);
  });
});

test.describe("Desktop bleibt (Fundament)", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("Schriftgrößen am Desktop wie vor der Größenskala", async ({ page }) => {
    await page.goto("#/personal/chat");
    await page.locator(".cht-row-title").first().waitFor();
    expect(await size(page, ".cht-row-title")).toBe(13.5);
    expect(await size(page, ".tab")).toBe(14);
    const root = await page.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      return ["--ui-text-body", "--ui-text-dense", "--app-text-label", "--app-text-micro", "--app-text-meta"].map((v) => cs.getPropertyValue(v).trim());
    });
    expect(root).toEqual(["14px", "13px", "11px", "10px", "12px"]);
  });

  test("Rechtsklick öffnet weiter das Kontextmenü mit Kürzeln, ohne Verlaufseintrag", async ({ page }) => {
    await page.goto("#/personal/mail");
    await page.locator(".ml-row").first().waitFor();
    const len = await page.evaluate(() => history.length);
    await page.locator(".ml-row").nth(1).click({ button: "right" });
    await expect(page.locator(".ui-menu")).toBeVisible();
    await expect(page.locator(".bw-asheet")).toHaveCount(0);
    expect(await page.locator(".ui-menu").textContent()).toMatch(/Strg|Ctrl|⌘/);
    expect(await page.evaluate(() => history.length)).toBe(len);
  });

  test("Kein NavBar-Detailmodus am Desktop, Reiterwechsel legen weiter Einträge an", async ({ page }) => {
    await page.goto("#/personal/mail");
    await page.locator(".ml-row").first().waitFor();
    await page.locator(".ml-row").nth(1).click();
    await expect(page.locator(".bw-navbar")).toHaveCount(0);
    await expect(page.locator(".titlebar")).toBeVisible();
  });
});

// Größenabgleich mit Gmail/WhatsApp auf einem echten Android-Handy (21.11.2026): Android bekommt Material 3
// (16 · 14 · 12, kein großer Titel), der Mail-Kopf ist eine Zeile (Ordner-Chip + Filter + Lupe) und mindestens so
// viele Mails passen auf den Schirm wie bei Gmail (7,3 bei 432 × 870 dp).
test.describe("Handy Android 432 dp – Material-Größen", () => {
  test.use({
    viewport: { width: 432, height: 870 },
    hasTouch: true,
    isMobile: true,
    userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36",
  });

  test("Skala 16/14/12, kein großer Titel, Bereich in der Kopfleiste", async ({ page }) => {
    await page.goto("#/personal/mail");
    await page.locator(".ml-row-from").first().waitFor();
    expect(await page.evaluate(() => document.documentElement.dataset.os)).toBe("android");
    const root = await page.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      return ["--ui-text-body", "--ui-text-dense", "--app-text-meta", "--app-tab-label"].map((v) => cs.getPropertyValue(v).trim());
    });
    expect(root).toEqual(["16px", "14px", "12px", "12px"]);
    expect(await size(page, ".ml-row-from")).toBe(16);
    expect(await size(page, ".ml-row-subject")).toBe(14);
    expect(await size(page, ".ml-row-time")).toBe(12);
    await expect(page.locator(".large-title")).toBeHidden();
    await expect(page.locator(".titlebar-screen")).toBeVisible();
    expect(await size(page, ".titlebar-screen")).toBe(16);
  });

  test("Mail-Kopf eine Zeile, Liste beginnt wie bei Gmail, ≥ 7 Zeilen je Bildschirm", async ({ page }) => {
    await page.goto("#/personal/mail");
    const rows = page.locator(".ml-row-from");
    await rows.first().waitFor();
    // Ordner und Filter in derselben Zeile
    const folder = (await page.locator(".ml-folder-btn").boundingBox())!;
    const chip = (await page.locator(".ml-fchip:not(.ml-folder-btn)").first().boundingBox())!;
    expect(Math.abs(folder.y - chip.y)).toBeLessThan(2);
    const first = (await page.locator(".ml-list-group").first().boundingBox())!;
    expect(first.y).toBeLessThanOrEqual(120);
    const a = (await rows.nth(0).boundingBox())!;
    const b = (await rows.nth(1).boundingBox())!;
    const pitch = b.y - a.y;
    expect(pitch).toBeLessThanOrEqual(90);
    expect((810 - first.y - 60) / pitch).toBeGreaterThanOrEqual(7);
  });

  // Abnahme 0.1.18: „Ältere Mails laden“ (nur echter Betrieb, MailView LoadOlder) und „Nach oben“ (am Handy mittig)
  // lagen am Listenende übereinander. Die Zeile wird hier mit denselben Klassen eingesetzt, weil die Web-Vorschau
  // keinen Abgleich hat.
  test("Listenende: „Nach oben“ verdeckt „Ältere Mails laden“ nicht", async ({ page }) => {
    await page.goto("?seed=gross#/personal/mail");
    await page.locator(".ml-row-from").first().waitFor({ timeout: 60_000 });
    const list = page.locator(".ml-list");
    await list.evaluate((l) => ((l.scrollTop = 4000), l.dispatchEvent(new Event("scroll"))));
    await expect(page.locator(".ml-list .bw-jump")).toBeVisible();
    const [older, jump] = await list.evaluate((l) => {
      const row = document.createElement("div");
      row.className = "ml-older-more";
      const b = document.createElement("button");
      b.className = "ui-btn";
      b.textContent = "Ältere Mails laden";
      row.append(b);
      l.insertBefore(row, l.querySelector(".bw-jump-wrap"));
      l.scrollTop = l.scrollHeight;
      return [b, l.querySelector(".bw-jump")!].map((e) => e.getBoundingClientRect().toJSON() as DOMRect);
    });
    expect(older.bottom <= jump.top || older.top >= jump.bottom).toBe(true);
  });

  // Rest nach Etappe 4 (22.11.2026): Chat-Kopf eine Leiste wie WhatsApp (56 dp) statt zwei (111 dp), Avatar 32 dp
  test("Projekt-Chat: Mitglieder und „…“ in der Kopfleiste, keine zweite Leiste", async ({ page }) => {
    await page.goto("#/project/p-sonnenhain/chat");
    await page.locator(".cht-msg").first().waitFor();
    await expect(page.locator(".titlebar .cht-tb .cht-tb-members")).toBeVisible();
    await expect(page.locator(".cht-head")).toHaveCount(0);
    const body = (await page.locator(".cht-body").boundingBox())!;
    expect(body.y).toBeLessThanOrEqual(64);
    // Konto bleibt ganz rechts, Mitglieder ohne mich (mein Avatar ist das Konto)
    const more = (await page.locator(".titlebar .cht-tb button").last().boundingBox())!;
    const account = (await page.locator(".titlebar-account").boundingBox())!;
    expect(more.x).toBeLessThan(account.x);
    await expect(page.locator(".titlebar .cht-tb .app-avatar")).toHaveCount(2);
    expect(await page.locator(".cht-msg-gutter .app-avatar").first().evaluate((e) => e.getBoundingClientRect().width)).toBe(32);
    // Suche über „…“: die Suchzeile erscheint nur, solange gesucht wird
    await page.locator(".titlebar .cht-tb button").last().click();
    await page.getByRole("menuitem", { name: "Im Verlauf suchen" }).click();
    await expect(page.locator(".cht-search input")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator(".cht-head")).toHaveCount(0);
  });

  test("persönlicher Chat: ‹, Avatar, Name und Symbole in einer Leiste (56 dp)", async ({ page }) => {
    await page.goto("#/personal/chat?item=chat-jana");
    await page.locator(".cht-nav").waitFor();
    const bar = (await page.locator(".bw-navbar").boundingBox())!;
    expect(bar.height).toBe(56);
    await expect(page.locator(".bw-navbar .cht-nav .cht-head-name")).toHaveText(/Jana/);
    await expect(page.locator(".cht-head")).toHaveCount(0);
    expect((await page.locator(".cht-body").boundingBox())!.y).toBeLessThanOrEqual(56);
    // Symbole rechtsbündig
    const more = (await page.locator(".cht-nav > button").last().boundingBox())!;
    expect(bar.width - (more.x + more.width)).toBeLessThan(12);
    await page.locator(".bw-navbar-back").click();
    await expect(page.locator(".cht-nav")).toHaveCount(0);
    await expect(page.locator(".titlebar")).toBeVisible();
  });
});
