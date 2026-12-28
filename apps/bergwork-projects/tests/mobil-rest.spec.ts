// Handy Etappe 3 (Rest der App: Kalender, Dateien/Navigation, überall erreichbar) bei 390 px mit echten Touch-Ereignissen
// (CDP, kein Browser-`contextmenu` wie auf iOS): Agenda als Start, Wochenstreifen ↔ Monat, 3 Tage, Leseblatt mit Zusage,
// „Verschieben…“ mit Zeitblatt, Neu-Blatt mit abwählbarem Projekt-Chip, angehobener Termin mit runden Griffen; Dateien
// mit einer Leiste, „+“-Blatt, Auswahlmodus und Ordner-Zielwähler, Vollbild-Vorschau; Schublade statt ☰, Rückweg
// „‹ Projekte“, Projektliste als Zeilen, Vollbild-Suche mit Bereichs-Chips; Hover-Reste. Am Ende: Desktop bleibt.
// Lauf: BERGWORK_TEST_URL=http://127.0.0.1:<port>/projects/ npx playwright test tests/mobil-rest.spec.ts
import { expect, test, type Locator, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
import { geladen } from "./laden";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

async function cdp(page: Page) {
  return page.context().newCDPSession(page);
}

async function center(target: Locator) {
  const b = (await target.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/** Finger aufsetzen, `hold` ms ruhig halten, loslassen */
async function longPress(page: Page, target: Locator, hold = 650) {
  const p = await center(target);
  const c = await cdp(page);
  await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [p] });
  await page.waitForTimeout(hold);
  await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/** Finger aufsetzen (optional halten), senkrecht ziehen, loslassen */
async function fingerDrag(page: Page, from: { x: number; y: number }, dy: number, hold = 0) {
  const c = await cdp(page);
  await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
  if (hold) await page.waitForTimeout(hold);
  for (let i = 1; i <= 10; i++) {
    await c.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x, y: from.y + (dy * i) / 10 }] });
    await page.waitForTimeout(16);
  }
  await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

async function calView(page: Page, name: string) {
  await page.locator(".cal-mbar-view").tap();
  await page.locator(".bw-asheet-row", { hasText: name }).first().tap();
}

const agendaRow = (page: Page, title: string) => page.locator(".cal-mrow", { has: page.locator(".cal-mrow-title", { hasText: title }) }).first();

test.describe("Handy 390 px – Kalender", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  // fester Tag (Montag 23.11.2026, wie die Bilder): die Beispieldaten liegen relativ zu heute, der Wochenstreifen auch
  test.beforeEach(async ({ page }) => page.clock.setFixedTime(new Date("2026-11-23T10:12:00")));

  test("Agenda ist die Startansicht; „November ▾“ klappt den Wochenstreifen zum Monat auf; leere Tage stehen da", async ({ page }) => {
    await page.goto("#/personal/calendar");
    await geladen(page.locator(".cal-magenda"));
    await expect(page.locator(".cal-mbar-view")).toContainText("Agenda");
    // keine Desktop-Leiste: kein ‹ ›, kein Seitenleisten-Knopf
    await expect(page.locator(".cal-toolbar")).toHaveCount(0);
    await expect(page.locator(".cal-mstrip .cal-mday")).toHaveCount(7);
    await page.locator(".cal-mbar-month").tap();
    await expect(page.locator(".cal-mstrip.is-open .cal-mday")).toHaveCount(42);
    await page.locator(".cal-mbar-month").tap();
    await expect(page.locator(".cal-mstrip .cal-mday")).toHaveCount(7);
    // Agenda: Uhrzeit ohne Umbruch, Tageskopf „Heute · …“, leere Tage als „Keine Termine“
    await expect(page.locator(".cal-mday-head").first()).toContainText("Heute");
    await expect(page.locator(".cal-mempty").first()).toHaveText("Keine Termine");
    const time = page.locator(".cal-mrow-time").first();
    expect((await time.locator("span").first().boundingBox())!.height).toBeLessThan(24);
  });

  test("Ansichten Tag, 3 Tage und Monat (Punkte-Raster mit Tagesliste); Wischen blättert", async ({ page }) => {
    await page.goto("#/personal/calendar");
    await calView(page, "3 Tage");
    await expect(page.locator(".cal-dayhead")).toHaveCount(3);
    const first = (await page.locator(".cal-dayhead").first().textContent())!;
    // nach links wischen: drei Tage weiter
    const c = await cdp(page);
    const body = await center(page.locator(".cal-body"));
    // Geste im festen Takt (16 ms) senden, nicht je Ereignis auf die Antwort warten: die App zählt nur Wischer unter 800 ms
    // (features/calendar/MobileCal.tsx useSwipe); unter Last machten die Rundläufe sie länger (#361)
    const geste: Promise<unknown>[] = [c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [body] })];
    for (let i = 1; i <= 8; i++) {
      geste.push(c.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: body.x - 20 * i, y: body.y }] }));
      await page.waitForTimeout(16);
    }
    geste.push(c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }));
    await Promise.all(geste);
    await expect(page.locator(".cal-dayhead").first()).not.toHaveText(first);
    await calView(page, "Tag");
    await expect(page.locator(".cal-lane")).toHaveCount(1);
    await calView(page, "Monat");
    await expect(page.locator(".cal-mmonth .cal-mday")).toHaveCount(42);
    // keine 10-px-Chips mehr
    await expect(page.locator(".cal-mchip")).toHaveCount(0);
  });

  test("Termin antippen: Leseblatt mit Zusage unten statt Formular; Bearbeiten öffnet das Formular", async ({ page }) => {
    await page.goto("#/personal/calendar");
    await agendaRow(page, "Grenztermin Uferbogen 12").tap();
    const sheet = page.locator(".cal-esheet");
    await expect(sheet).toBeVisible();
    await expect(sheet.locator(".cal-esheet-title")).toHaveText("Grenztermin Uferbogen 12");
    await expect(page.locator(".app-time-field")).toHaveCount(0);
    const rsvp = sheet.locator(".cal-esheet-rsvp button");
    await expect(rsvp).toHaveCount(3);
    for (const b of await rsvp.all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await rsvp.filter({ hasText: "Vielleicht" }).tap();
    await expect(rsvp.filter({ hasText: "Vielleicht" })).toHaveAttribute("aria-pressed", "true");
    await sheet.getByRole("button", { name: "Bearbeiten" }).tap();
    await expect(page.locator(".cal-esheet")).toHaveCount(0);
    await expect(page.locator(".cal-detail .app-time-field").first()).toBeVisible();
  });

  test("„…“ → „Verschieben…“ öffnet das Zeitblatt (Beginn · Ende · Dauer) – verschieben ohne Ziehen", async ({ page }) => {
    await page.goto("#/personal/calendar");
    const r = agendaRow(page, "Grenztermin Uferbogen 12");
    const end = (await r.locator(".cal-mrow-end").textContent())!;
    await r.tap();
    await page.locator(".cal-esheet-head").getByRole("button", { name: "Weitere Aktionen" }).tap();
    await page.locator(".bw-asheet-row", { hasText: "Verschieben" }).first().tap();
    const ts = page.locator(".cal-tsheet");
    await expect(ts).toBeVisible();
    await expect(ts).toContainText("Beginn");
    await expect(ts).toContainText("Dauer");
    // Dauer-Chips in derselben Schreibweise wie Kalender und Auswertung (#289): volle Stunden „2 h“
    await ts.locator(".cal-tsheet-chips button", { hasText: /^2 h$/ }).tap();
    await ts.getByRole("button", { name: "Fertig" }).tap();
    await expect(ts).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(agendaRow(page, "Grenztermin Uferbogen 12").locator(".cal-mrow-end")).not.toHaveText(end);
  });

  test("Neu-Blatt mit Plus-Knopf: Projekt im Projektkalender als abwählbarer Chip „aus diesem Projekt“", async ({ page }) => {
    await page.goto("#/project/p-uferbogen/calendar");
    const fab = page.locator(".cal-fab");
    expect((await fab.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    await fab.tap();
    const sheet = page.locator(".cal-nsheet");
    await expect(sheet).toBeVisible();
    await expect(sheet.locator(".cal-nsheet-chip")).toContainText("Teilung Uferbogen 12");
    await expect(sheet.locator(".cal-nsheet-from")).toHaveText("aus diesem Projekt");
    await sheet.getByRole("button", { name: /abwählen/ }).tap();
    await expect(sheet.locator(".cal-nsheet-chip")).toHaveCount(0);
    await expect(sheet.getByRole("button", { name: "Projekt wählen" })).toBeVisible();
    // Zeitblatt aus dem Neu-Blatt
    await sheet.locator(".cal-esheet-row.is-button").tap();
    await expect(page.locator(".cal-tsheet")).toBeVisible();
    await page.locator(".cal-tsheet").getByRole("button", { name: "Fertig" }).tap();
    await sheet.getByRole("textbox", { name: "Titel" }).fill("Abstimmung Handy-Test");
    await sheet.getByRole("button", { name: "Anlegen" }).tap();
    await expect(page.locator(".cal-nsheet")).toHaveCount(0);
    await page.goto("#/personal/calendar");
    await expect(agendaRow(page, "Abstimmung Handy-Test")).toBeVisible();
  });

  test("Langes Drücken hebt den Termin an: runde Griffe sichtbar (44 px), Griff ändert die Dauer, daneben tippen setzt ab", async ({ page }) => {
    await page.goto("#/personal/calendar");
    await calView(page, "3 Tage");
    await page.locator(".cal-mstrip .cal-mday", { hasText: "25" }).first().tap();
    const block = page.locator(".cal-block.is-event", { hasText: "Grenztermin" }).first();
    await block.scrollIntoViewIfNeeded();
    const endBefore = (await block.locator(".cal-block-end").textContent())!;
    await longPress(page, block);
    await expect(page.locator(".cal-block.is-lifted")).toHaveCount(1);
    // kein Detail geöffnet, keine Desktop-Leiste: Griffe und Pille
    await expect(page).not.toHaveURL(/item=/);
    const knobs = page.locator(".cal-knob");
    await expect(knobs).toHaveCount(2);
    for (const k of await knobs.all()) {
      const b = (await k.boundingBox())!;
      expect(b.width).toBeGreaterThanOrEqual(44);
      expect(b.height).toBeGreaterThanOrEqual(44);
      await expect(k).toBeVisible();
    }
    await expect(page.locator(".cal-liftpill")).toContainText("Fertig");
    // unteren Griff ziehen: sofort (kein zweites langes Drücken), Ende ändert sich, bleibt angehoben
    await fingerDrag(page, await center(page.locator(".cal-knob.is-bottom")), 60);
    await page.waitForTimeout(300);
    const lifted = page.locator(".cal-block.is-lifted");
    await expect(lifted).toHaveCount(1);
    await expect(lifted.locator(".cal-block-end")).not.toHaveText(endBefore);
    // daneben tippen setzt ab und legt keinen Entwurf an
    // freie Stelle im sichtbaren Raster (dritte Spalte, oben): kein Termin dort
    const lane = (await page.locator(".cal-lane").nth(2).boundingBox())!;
    const body = (await page.locator(".cal-body").boundingBox())!;
    await page.touchscreen.tap(lane.x + lane.width / 2, body.y + 24);
    await expect(page.locator(".cal-block.is-lifted")).toHaveCount(0);
    await expect(page.locator(".cal-nsheet")).toHaveCount(0);
  });

  test("Hover-Rest: Tippen auf einen Knopf mit Hinweis zeigt keinen stehen bleibenden Tooltip", async ({ page }) => {
    await page.goto("#/personal/calendar");
    await page.locator(".cal-magenda").waitFor();
    // Reiter in der Leiste unten tragen am Handy einen Hinweis (data-tip) – nach dem Tippen darf er nicht stehen bleiben
    const tab = page.locator(".tabbar .tab[data-tip]").first();
    await tab.tap();
    await page.waitForTimeout(800);
    await expect(page.locator(".app-tooltip")).toHaveCount(0);
  });
});

test.describe("Handy 390 px – Dateien", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const item = (page: Page, n: string) => page.locator(".fx-item").filter({ hasText: n }).first();

  test("Eine Leiste statt vier, „+“-Blatt mit Zielordner, Foto, Hochladen, Ordner und „Aus Vorlage“", async ({ page }) => {
    await page.goto("#/project/p-sonnenhain/files");
    await item(page, "01_Eingang").waitFor();
    await expect(page.locator(".fx-nav, .fx-commands")).toHaveCount(0);
    await expect(page.locator(".fx-mbar")).toContainText("Name ↑");
    // Zeilen nicht ziehbar mit dem Finger (Verschieben über Auswahl + Zielwähler)
    await expect(item(page, "01_Eingang")).toHaveAttribute("draggable", "false");
    await page.locator(".fx-fab").tap();
    const sheet = page.locator(".fx-newsheet");
    await expect(sheet).toContainText("Speichern in");
    await expect(sheet.locator(".fx-new-where")).toContainText("Neubau Sonnenhain");
    for (const t of ["Foto", "Hochladen", "Ordner"]) await expect(sheet.locator(".fx-new-tile", { hasText: t })).toBeVisible();
    await expect(sheet.getByRole("menuitem", { name: /Aus Vorlage/ })).toBeVisible();
    await expect(sheet.getByRole("menuitem", { name: "Word-Dokument" })).toBeVisible();
    // Zielordner sichtbar und wählbar
    await sheet.locator(".fx-new-where").tap();
    const pick = page.locator(".fx-fpick");
    await pick.locator(".fx-fpick-row", { hasText: "03_Messung" }).tap();
    await pick.getByRole("button", { name: "Hier speichern" }).tap();
    await expect(sheet.locator(".fx-new-where")).toContainText("Neubau Sonnenhain › 03_Messung");
    // Foto nimmt die Kamera (accept/capture)
    await expect(page.locator('input[type=file][capture="environment"][accept="image/*"]')).toHaveCount(1);
  });

  test("Auswahlmodus: „3 ausgewählt · Alle“, Leiste unten; Verschieben über den Ordner-Zielwähler", async ({ page }) => {
    await page.goto("#/project/p-sonnenhain/files");
    await item(page, "04_Planung").waitFor();
    await longPress(page, item(page, "04_Planung"));
    await item(page, "06_Abgabe").tap();
    await item(page, "07_Bilder").tap();
    await expect(page.locator(".bw-selmode-head")).toContainText("3 ausgewählt");
    await expect(page.locator(".bw-selmode-head").getByRole("button", { name: "Alle" })).toBeVisible();
    await expect(page.locator(".bw-selmode-bar")).toBeVisible();
    for (const b of await page.locator(".bw-selmode-act").all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await page.locator(".bw-selmode-act", { hasText: "Verschieben" }).tap();
    const pick = page.locator(".fx-fpick");
    await expect(pick).toContainText("3 Elemente verschieben");
    await expect(pick.locator(".fx-fpick-row.is-moving")).toHaveCount(3);
    await pick.locator(".fx-fpick-row", { hasText: "03_Messung" }).tap();
    await expect(pick.locator(".fx-fpick-where")).toContainText("03_Messung");
    await pick.getByRole("button", { name: "Hierher verschieben" }).tap();
    await expect(page.locator(".fx-fpick")).toHaveCount(0);
    await expect(page.locator(".fx-item").filter({ hasText: "04_Planung" })).toHaveCount(0);
    await item(page, "03_Messung").tap();
    await expect(item(page, "04_Planung")).toBeVisible();
  });

  test("Vorschau im Vollbild: Teilen (Link zuerst), Öffnen in, Info, Löschen; Zurück schließt", async ({ page }) => {
    await page.goto("#/project/p-sonnenhain/files");
    await item(page, "01_Eingang").tap();
    await item(page, "Ralf Baumann").tap();
    await item(page, ".pdf").tap();
    const full = page.locator(".fx-mfull");
    await expect(full).toBeVisible();
    const box = (await full.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(840);
    await expect(full.locator(".fx-mfull-bar button")).toHaveCount(4);
    await full.getByRole("button", { name: "Info" }).tap();
    await expect(page.locator(".fx-infosheet")).toBeVisible();
    await page.goBack();
    await expect(page.locator(".fx-infosheet")).toHaveCount(0);
    await full.getByRole("button", { name: "Öffnen in" }).tap();
    await expect(page.locator(".bw-asheet")).toContainText("Im Browser öffnen");
    await page.goBack();
    await full.getByRole("button", { name: "Teilen" }).tap();
    await expect(page.locator(".app-dialog")).toContainText(/Link/);
    await page.goBack();
    await page.goBack();
    await expect(page.locator(".fx-mfull")).toHaveCount(0);
  });
});

test.describe("Handy 390 px – Navigation und Suche", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("Kein ☰ mehr: der Kontext öffnet die neue Schublade (Suche, Zeilen 56 px, Menü per langem Druck)", async ({ page }) => {
    await page.goto("#/personal/mail");
    await expect(page.locator(".titlebar").getByRole("button", { name: "Navigation" })).toHaveCount(0);
    await page.locator(".titlebar-context").tap();
    const drawer = page.locator(".mdrawer");
    await expect(drawer).toBeVisible();
    const row = drawer.locator(".mdrawer-project", { hasText: "Teilung Uferbogen 12" });
    expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(52);
    await expect(row).toContainText("26-021");
    // keine Dauerknöpfe ▶/… mehr; Menü per langem Druck als Aktionsblatt
    await expect(drawer.locator(".project-actions")).toHaveCount(0);
    await longPress(page, row);
    await expect(page.locator(".bw-asheet")).toContainText("Tätigkeit");
    await page.goBack();
    await drawer.getByRole("searchbox").fill("Wald");
    await expect(drawer.locator(".mdrawer-project")).toHaveCount(1);
    await drawer.locator(".mdrawer-project").first().tap();
    await expect(page).toHaveURL(/#\/project\/p-wald/);
    await expect(page.locator(".mdrawer")).toHaveCount(0);
  });

  test("Projektliste als Zeilen; Projekt geöffnet → „‹ Projekte“ führt zurück", async ({ page }) => {
    await page.goto("#/company/projects");
    const row = page.locator(".pv-mrow", { hasText: "Neubau Sonnenhain" });
    await expect(row).toBeVisible();
    expect((await row.boundingBox())!.height).toBeLessThanOrEqual(80);
    expect(await page.locator(".pv-mrow").count()).toBeGreaterThan(5);
    await row.tap();
    await expect(page).toHaveURL(/#\/project\/p-sonnenhain/);
    const back = page.locator(".titlebar-back");
    await expect(back).toContainText("Projekte");
    await back.tap();
    await expect(page).toHaveURL(/#\/company\/projects/);
  });

  test("Suche im Vollbild mit Bereichs-Chips: Vorgabe = dieses Projekt und der Reiter, sichtbar und abwählbar", async ({ page }) => {
    await page.goto("#/project/p-sonnenhain/files");
    await page.locator(".titlebar-search").tap();
    const pal = page.locator(".palette.is-mobile");
    await expect(pal).toBeVisible();
    const box = (await pal.boundingBox())!;
    expect(box.y).toBeLessThanOrEqual(1);
    expect(box.height).toBeGreaterThanOrEqual(840);
    // Feld oben, nicht hinter der Tastatur
    expect((await pal.locator(".palette-input").boundingBox())!.y).toBeLessThan(60);
    await expect(pal.locator(".palette-chips button", { hasText: "Dieses Projekt" })).toHaveAttribute("aria-pressed", "true");
    await expect(pal.locator(".palette-chips button", { hasText: "Dateien" })).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.type("Ge");
    await expect(pal.locator(".palette-group").first()).toHaveText("Dateien");
    await pal.locator(".palette-chips button", { hasText: "Überall" }).tap();
    await pal.locator(".palette-chips button", { hasText: /^Alle$/ }).tap();
    await expect(pal.locator(".palette-group").filter({ hasNotText: "Dateien" }).first()).toBeVisible();
    await pal.getByRole("button", { name: "Abbrechen" }).tap();
    await expect(page.locator(".palette")).toHaveCount(0);
  });

  test("Hover-Reste: Zeilenknöpfe ohne Zeiger sichtbar; Rückgängig auch nach dem Hinweis (Schublade)", async ({ page }) => {
    await page.goto("#/personal/mail");
    expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(true);
    await page.locator(".titlebar-context").tap();
    await expect(page.locator(".mdrawer-foot").getByRole("button", { name: /Rückgängig/ })).toBeVisible();
  });
});

test.describe("Handy 390 px – Erreichbarkeit (Liste aus bereiche/6-touch.md §3)", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const sheet = (page: Page) => page.locator(".bw-asheet");

  test("Mailanhang: langes Drücken → Aktionsblatt (Ablage, Speichern unter, Senden an)", async ({ page }) => {
    await page.goto("#/personal/mail");
    const rows = page.locator(".ml-row");
    await rows.first().waitFor();
    // erste Mail mit Anhang (Beispieldaten liegen relativ zu heute)
    const att = page.locator(".ml-att").first();
    for (let i = 0; i < 12 && !(await att.count()); i++) {
      await rows.nth(i).tap();
      await page.waitForTimeout(300);
      if (!(await att.count())) await page.goBack();
    }
    await att.waitFor();
    await longPress(page, att);
    await expect(sheet(page)).toBeVisible();
    await expect(sheet(page)).toContainText("Senden an");
    await expect(page.locator(".ui-menu")).toHaveCount(0);
  });

  test("Mitarbeiter und Kontakte: langes Drücken → Aktionsblatt statt Rechtsklick", async ({ page }) => {
    for (const [hash, sel] of [["#/company/people", ".pe-row"], ["#/personal/contacts", ".ct-row"]]) {
      await page.goto(hash!);
      const row = page.locator(sel!).first();
      await row.waitFor();
      await longPress(page, row);
      await expect(sheet(page)).toBeVisible();
      expect(await sheet(page).getByRole("menuitem").count()).toBeGreaterThan(2);
      await page.goBack();
      await expect(sheet(page)).toHaveCount(0);
    }
  });

  test("Chat-Datei: langes Drücken → Aktionsblatt", async ({ page }) => {
    await page.goto("#/project/p-sonnenhain/chat");
    const ta = page.locator(".cht-conv .cht-composer textarea");
    await ta.waitFor();
    // Datei anhängen wie in chat.spec.ts (Ablegen), dann senden
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(["Punktliste"], "Punkte.csv", { type: "text/csv" }));
      const target = document.querySelector(".cht-conv")!;
      target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
      target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
    });
    await expect(page.locator(".cht-composer-items .cht-file")).toHaveCount(1);
    await page.locator(".cht-conv .cht-composer").getByRole("button", { name: "Senden" }).first().tap();
    const file = page.locator(".cht-msg .cht-file", { hasText: "Punkte.csv" }).last();
    await file.waitFor();
    await longPress(page, file);
    await expect(sheet(page)).toBeVisible();
  });

  test("Reiter und Zeitleiste: langes Drücken → Aktionsblatt (Ausblenden/Outlook bzw. Stempeln/Pause)", async ({ page }) => {
    await page.goto("#/personal/mail");
    await longPress(page, page.locator(".tabbar").getByText("Aufgaben", { exact: true }));
    await expect(sheet(page)).toBeVisible();
    await page.goBack();
    // Zeitleiste liegt am Handy unten in der Schublade
    await page.locator(".titlebar-context").tap();
    const work = page.locator(".timebar-work");
    await expect(work).toBeVisible();
    await longPress(page, work);
    await expect(sheet(page)).toBeVisible();
    await expect(sheet(page)).toContainText(/stempeln|Pause/i);
  });

  test("Kalender-Termin und Projektzeile: langes Drücken → Aktionsblatt mit „Verschieben…“ bzw. „Tätigkeit …“", async ({ page }) => {
    await page.goto("#/personal/calendar");
    await longPress(page, page.locator(".cal-mrow.is-event").first());
    await expect(sheet(page)).toContainText("Verschieben");
    await expect(sheet(page)).not.toContainText(/Strg|Ctrl/);
    await page.goto("#/company/projects");
    await longPress(page, page.locator(".pv-mrow").first());
    await expect(sheet(page)).toContainText("Tätigkeit");
  });

  test("Dateien: Leerraum-Menü über „…“, Pfadmenü über den Ordnertitel, „Alle“ statt Strg A", async ({ page }) => {
    await page.goto("#/project/p-sonnenhain/files");
    await page.locator(".fx-item", { hasText: "01_Eingang" }).first().tap();
    await expect(page.locator(".fx-mbar-back")).toContainText("Neubau");
    await page.locator(".fx-mbar-title").tap();
    await expect(sheet(page)).toContainText("Neubau Sonnenhain");
    await expect(sheet(page)).toContainText("01_Eingang");
    await page.goBack();
    await page.locator(".fx-mbar").getByRole("button", { name: "Weitere Aktionen" }).tap();
    await expect(sheet(page)).toContainText("Alles auswählen");
    await sheet(page).getByRole("menuitem", { name: /Alles auswählen/ }).tap();
    const count = await page.locator(".fx-item").count();
    await expect(page.locator(".bw-selmode-head")).toContainText(`${count} ausgewählt`);
    await page.locator(".bw-selmode-head").getByRole("button", { name: "Keine" }).tap();
    await expect(page.locator(".bw-selmode-head")).toHaveCount(0);
  });

  test("Zeitsegmente (Insights): Knöpfe ohne Zeiger sichtbar, Menü per langem Druck", async ({ page }) => {
    await page.goto("#/project/p-sonnenhain/insights");
    const bar = page.locator(".ins-bar, .ins-col .ins-hit, tr.is-click").first();
    await bar.waitFor();
    await bar.tap();
    const row = page.locator(".ins-seg-row").first();
    await row.waitFor();
    const btn = row.locator(".app-icon-btn").first();
    expect(await btn.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
    await longPress(page, row.locator(".ins-seg-what, .ins-seg-title").first());
    await expect(sheet(page)).toBeVisible();
  });
});

test.describe("Desktop bleibt (Etappe 3)", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("Kalender, Dateien, Projekte, Seitenleiste und Suche wie bisher", async ({ page }) => {
    await page.goto("#/personal/calendar");
    await geladen(page.locator(".cal-toolbar"));
    await expect(page.locator(".cal-toolbar").getByRole("button", { name: "Weiter", exact: true })).toBeVisible();
    await expect(page.locator(".cal-mbar, .cal-mstrip, .cal-fab")).toHaveCount(0);
    await page.goto("#/project/p-sonnenhain/files");
    await expect(page.locator(".fx-nav")).toBeVisible();
    await expect(page.locator(".fx-mbar, .fx-fab")).toHaveCount(0);
    await expect(page.locator(".fx-item").first()).toHaveAttribute("draggable", "true");
    await page.goto("#/company/projects");
    await expect(page.locator(".pv-table")).toBeVisible();
    await expect(page.locator(".pv-mrow")).toHaveCount(0);
    await expect(page.locator(".sidebar .area-row")).toHaveCount(2);
    await expect(page.locator(".titlebar-back")).toHaveCount(0);
    await page.keyboard.press("Control+k");
    await expect(page.locator(".palette")).toBeVisible();
    await expect(page.locator(".palette.is-mobile, .palette-chips")).toHaveCount(0);
  });
});
