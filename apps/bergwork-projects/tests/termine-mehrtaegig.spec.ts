// Termine über Mitternacht und über mehrere Tage (Rückmeldung 24.11.: Termine über zwei Tage lassen sich nicht gut
// eintragen): im Raster über die Tagesgrenze aufziehen und verlängern, im Monat über drei Tage aufziehen, Beginn und
// Ende je mit Tag im Dialog, Anzeige als Stück je Tag bzw. durchgehender Balken, Lage am Tag der Zeitumstellung.
import { expect, test, type Locator, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 }, timezoneId: "Europe/Berlin" });

const lane = (page: Page, day: string) => page.locator(`.cal-lane[data-day="${day}"]`);

/** Punkt in einer Tagesspalte zur Uhrzeit (die Spalte ist 24 Stunden hoch, gescrollt wird im Raster) */
async function point(l: Locator, h: number, m = 0, dy = 4) {
  const box = (await l.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + ((h * 60 + m) / 1440) * box.height + dy };
}

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 4, from.y + 6, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();
}

async function openWeek(page: Page, now: string) {
  await page.clock.setFixedTime(new Date(now));
  await page.goto("#/personal/calendar");
  await page.locator(".cal-grid").waitFor();
  await page.keyboard.press("w");
}

test("Woche: über Mitternacht aufziehen = Termin Di 18:00 bis Mi 09:00, je Tag ein Stück mit Fortsetzungsmarke", async ({ page }) => {
  await openWeek(page, "2026-11-24T08:00:00+01:00");
  await drag(page, await point(lane(page, "2026-11-24"), 18), await point(lane(page, "2026-11-25"), 9));
  // Entwurf: Beginn und Ende je mit Tag
  const peek = page.locator(".cal-detail");
  await expect(peek.getByRole("button", { name: "Beginntag" })).toContainText("24.");
  await expect(peek.getByRole("button", { name: "Endtag" })).toContainText("25.");
  await expect(peek.getByLabel("Beginn", { exact: true })).toHaveValue("18:00");
  await expect(peek.getByLabel("Ende", { exact: true })).toHaveValue("09:00");
  await peek.getByLabel("Titel").fill("Nachtbaustelle");
  await peek.getByLabel("Titel").press("Enter");

  const first = lane(page, "2026-11-24").locator(".cal-block.is-cont-bottom", { hasText: "Nachtbaustelle" });
  const second = lane(page, "2026-11-25").locator(".cal-block.is-cont-top", { hasText: "Nachtbaustelle" });
  await expect(first).toContainText("ab 18:00");
  await expect(second).toContainText("bis 09:00");
  await expect(page.locator(".cal-allday .cal-bar", { hasText: "Nachtbaustelle" })).toHaveCount(0);
});

test("Woche: Ende über die Tagesgrenze ziehen verlängert bis zum nächsten Tag", async ({ page }) => {
  await openWeek(page, "2026-11-24T08:00:00+01:00");
  await drag(page, await point(lane(page, "2026-11-24"), 16), await point(lane(page, "2026-11-24"), 17, 0, -4));
  const peek = page.locator(".cal-detail");
  await peek.getByLabel("Titel").fill("Betonage");
  await peek.getByLabel("Titel").press("Enter");
  const block = lane(page, "2026-11-24").locator(".cal-block", { hasText: "Betonage" });
  await expect(block).toContainText("16:00");
  await page.keyboard.press("Escape");
  // unteren Rand greifen und in den Mittwoch bis 10:00 ziehen
  const box = (await block.boundingBox())!;
  await drag(page, { x: box.x + box.width / 2, y: box.y + box.height - 2 }, await point(lane(page, "2026-11-25"), 10, 0, 0));
  await expect(lane(page, "2026-11-25").locator(".cal-block.is-cont-top", { hasText: "Betonage" })).toContainText("bis 10:00");
  await expect(lane(page, "2026-11-24").locator(".cal-block.is-cont-bottom", { hasText: "Betonage" })).toContainText("ab 16:00");
  // Ziehen öffnet nichts; ein Klick öffnet
  await expect(peek).toHaveCount(0);
  await lane(page, "2026-11-25").locator(".cal-block", { hasText: "Betonage" }).click();
  await expect(peek.getByRole("button", { name: "Endtag" })).toContainText("25.");
  await expect(peek.getByLabel("Ende", { exact: true })).toHaveValue("10:00");
});

test("Dialog: Endzeit vor der Beginnzeit springt auf den nächsten Tag, Endtag wählbar", async ({ page }) => {
  await openWeek(page, "2026-11-24T08:00:00+01:00");
  await page.keyboard.press("Escape");
  await page.locator(".cal-toolbar").getByRole("button", { name: "Neu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Termin" }).click();
  const peek = page.locator(".cal-detail");
  await peek.getByLabel("Beginn", { exact: true }).fill("22:00");
  await peek.getByLabel("Beginn", { exact: true }).press("Enter");
  await peek.getByLabel("Ende", { exact: true }).fill("02:00");
  await peek.getByLabel("Ende", { exact: true }).press("Enter");
  await expect(peek.getByRole("button", { name: "Endtag" })).toContainText("25.");
  await expect(peek.locator(".cal-range-dur")).toHaveText("4 h");
  // zwei Tage mit Uhrzeit: Endtag auf Do
  await peek.getByRole("button", { name: "Endtag" }).click();
  await page.getByLabel("Datum eingeben").fill("26.11.2026");
  await page.getByLabel("Datum eingeben").press("Enter");
  await expect(peek.getByRole("button", { name: "Endtag" })).toContainText("26.");
  await expect(peek.getByLabel("Ende", { exact: true })).toHaveValue("02:00");
});

test("Monat: über drei Tage aufziehen = ganztägig Mi–Fr, durchgehender Balken in Monat und Woche", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-11-24T08:00:00+01:00"));
  await page.goto("#/personal/calendar");
  await page.locator(".cal-grid").waitFor();
  await page.keyboard.press("m");
  const cell = (d: string) => page.locator(`.cal-mcell[data-day="${d}"]`);
  const bottom = async (d: string) => {
    const b = (await cell(d).boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height - 6 };
  };
  await drag(page, await bottom("2026-11-25"), await bottom("2026-11-27"));
  const peek = page.locator(".cal-detail");
  await expect(peek.getByRole("checkbox", { name: "Ganztägig" })).toHaveAttribute("aria-checked", "true");
  await expect(peek.getByRole("button", { name: "Erster Tag" })).toContainText("25.");
  await expect(peek.getByRole("button", { name: "Letzter Tag" })).toContainText("27.");
  await expect(peek.locator(".cal-range-dur")).toHaveText("3 Tage");
  await peek.getByLabel("Titel").fill("Messe");
  await peek.getByLabel("Titel").press("Enter");

  await expect(cell("2026-11-25").locator(".cal-mchip.is-bar.is-cont-right")).toContainText("Messe");
  await expect(cell("2026-11-26").locator(".cal-mchip.is-bar.is-cont-left.is-cont-right")).toHaveCount(1);
  await expect(cell("2026-11-27").locator(".cal-mchip.is-bar.is-cont-left")).toHaveCount(1);
  await expect(cell("2026-11-28").locator(".cal-mchip.is-bar")).toHaveCount(0);

  await page.keyboard.press("Escape");
  await page.keyboard.press("w");
  const bar = page.locator(".cal-allday .cal-bar", { hasText: "Messe" });
  await expect(bar).toHaveCount(1);
  const span = (await bar.boundingBox())!;
  const wed = (await page.locator('.cal-allday-cell[data-day="2026-11-25"]').boundingBox())!;
  const fri = (await page.locator('.cal-allday-cell[data-day="2026-11-27"]').boundingBox())!;
  expect(span.x).toBeLessThan(wed.x + 8);
  expect(span.x + span.width).toBeGreaterThan(fri.x + fri.width - 8);

  // Agenda: an jedem der drei Tage, mit „Tag n/3“
  await page.keyboard.press("a");
  await expect(page.locator(".cal-agenda-row", { hasText: "Messe" })).toHaveCount(3);
  await expect(page.locator(".cal-agenda-row", { hasText: "Messe" }).nth(1)).toContainText("Tag 2/3");
});

test("Sommerzeit: am Tag der Umstellung steht ein 9-Uhr-Termin in der 9-Uhr-Zeile", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-29T12:00:00+02:00"));
  await page.goto("#/personal/calendar");
  await page.locator(".cal-grid").waitFor();
  await page.keyboard.press("d");
  const today = lane(page, "2026-03-29");
  await drag(page, await point(today, 9), await point(today, 10, 0, -4));
  const peek = page.locator(".cal-detail");
  await expect(peek.getByLabel("Beginn", { exact: true })).toHaveValue("09:00");
  await peek.getByLabel("Titel").fill("Umstellung");
  await peek.getByLabel("Titel").press("Enter");
  const block = today.locator(".cal-block", { hasText: "Umstellung" });
  const l = (await today.boundingBox())!;
  const b = (await block.boundingBox())!;
  expect(((b.y - l.y) / l.height) * 24).toBeCloseTo(9, 1);
});

test.describe("Handy", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("Zeitblatt: Endtag wählen = Termin über zwei Tage, das Blatt zeigt beide Tage", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-11-24T08:00:00+01:00"));
    await page.goto("#/personal/calendar");
    await page.locator(".cal-fab").tap();
    const sheet = page.locator(".cal-nsheet");
    await sheet.locator(".cal-esheet-row.is-button").tap();
    const times = page.locator(".cal-tsheet");
    await expect(times).toContainText("Beginn");
    await times.getByRole("button", { name: "Endtag" }).tap();
    await page.getByLabel("Datum eingeben").fill("25.11.2026");
    await page.getByLabel("Datum eingeben").press("Enter");
    await expect(times.getByRole("button", { name: "Endtag" })).toContainText("25.");
    await times.getByRole("button", { name: "Fertig" }).tap();
    await expect(sheet.locator(".cal-esheet-row.is-button .cal-esheet-text")).toContainText(/24\..*25\./);
    await sheet.getByRole("textbox", { name: "Titel" }).fill("Montage zwei Tage");
    await sheet.getByRole("button", { name: "Anlegen" }).tap();
    // Agenda: an beiden Tagen, mit „Tag n/2“
    const rows = page.locator(".cal-mrow", { hasText: "Montage zwei Tage" });
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(1)).toContainText("Tag 2/2");
  });
});

test("Termin verschieben öffnet ihn beim Loslassen nicht; ein Klick ohne Bewegung öffnet ihn", async ({ page }) => {
  await openWeek(page, "2026-11-24T08:00:00+01:00");
  await drag(page, await point(lane(page, "2026-11-24"), 15), await point(lane(page, "2026-11-24"), 16, 0, -4));
  const peek = page.locator(".cal-detail");
  await peek.getByLabel("Titel").fill("Bauabnahme");
  await peek.getByLabel("Titel").press("Enter");
  await page.keyboard.press("Escape");
  await expect(peek).toHaveCount(0);
  const block = lane(page, "2026-11-24").locator(".cal-block", { hasText: "Bauabnahme" });
  const box = (await block.boundingBox())!;
  // in der Mitte (15:30) greifen und auf Mittwoch 17:30 ziehen = Beginn Mi 17:00
  await drag(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, await point(lane(page, "2026-11-25"), 17, 30, 0));
  const moved = lane(page, "2026-11-25").locator(".cal-block", { hasText: "Bauabnahme" });
  await expect(moved).toContainText("17:00");
  await page.waitForTimeout(300);
  await expect(peek).toHaveCount(0);
  await moved.click();
  await expect(peek.getByLabel("Beginn", { exact: true })).toHaveValue("17:00");
  // ganztägiger Balken: verschieben öffnet ebenfalls nichts
  await page.keyboard.press("Escape");
  const cell = async (d: string) => {
    const b = (await page.locator(`.cal-allday-cell[data-day="${d}"]`).boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  await page.locator(".cal-allday-cell[data-day='2026-11-26']").dblclick();
  await peek.getByLabel("Titel").fill("Lieferung");
  await peek.getByLabel("Titel").press("Enter");
  await page.keyboard.press("Escape");
  const bar = page.locator(".cal-allday .cal-bar", { hasText: "Lieferung" });
  const bb = (await bar.boundingBox())!;
  await drag(page, { x: bb.x + bb.width / 2, y: bb.y + bb.height / 2 }, await cell("2026-11-27"));
  await expect(page.locator(".cal-allday .cal-bar", { hasText: "Lieferung" })).toHaveCount(1);
  const fri = (await page.locator('.cal-allday-cell[data-day="2026-11-27"]').boundingBox())!;
  expect((await bar.boundingBox())!.x).toBeGreaterThan(fri.x - 8);
  await page.waitForTimeout(300);
  await expect(peek).toHaveCount(0);
  await bar.click();
  await expect(peek.getByRole("button", { name: "Erster Tag" })).toContainText("27.");
});

test("Aufgabe im Board ziehen öffnet sie nicht; ein Klick öffnet sie", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  const card = page.locator(".tk-card[data-task-id]").first();
  await card.waitFor();
  const id = await card.getAttribute("data-task-id");
  const colId = await card.evaluate((el) => el.closest(".tk-col")?.getAttribute("data-col-id"));
  const target = page.locator(`.tk-col:not(.is-collapsed):not([data-col-id="${colId}"])`).first();
  await target.waitFor();
  const from = (await card.boundingBox())!;
  const to = (await target.boundingBox())!;
  // ziehen (das Board zieht wirklich: Klasse am Body) und in der anderen Spalte loslassen
  // in der Mitte greifen (oben rechts liegen Knöpfe der Karte)
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 8, from.y + from.height / 2 + 6, { steps: 3 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height - 40, { steps: 12 });
  await expect(page.locator("body.tk-dragging")).toHaveCount(1);
  await page.mouse.up();
  await expect(page.locator("body.tk-dragging")).toHaveCount(0);
  await page.waitForTimeout(300);
  await expect(page.locator(".app-cpeek")).toHaveCount(0);
  // Klick ohne Bewegung (Mitte wie in anfaengerfehler2; oben rechts liegt das Aufgabenmenü)
  await page.locator(`.tk-card[data-task-id="${id}"]`).click();
  await expect(page.locator(".app-cpeek")).toBeVisible();
});
