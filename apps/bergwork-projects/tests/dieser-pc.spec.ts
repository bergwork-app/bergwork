// „Dieser PC“ (Rückmeldung 23.11.2026): Laufwerke unter Meine Dateien wie im Explorer, USB-Stick anheften und wiedererkennen,
// auf den Stick kopieren (Ziehen zwischen Laufwerken kopiert), „Senden an“, „Nicht eingesteckt“. Web-Vorschau mit
// simulierten Laufwerken (src/demo/drives.ts), der Stick wird über `window.__bergworkDrives` gezogen und gesteckt.
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

const tree = (page: Page, name: string | RegExp) => page.locator(".fx-tree-row", { hasText: name }).first();
const drives = (page: Page, op: "plug" | "unplug") => page.evaluate((o) => (window as unknown as { __bergworkDrives: Record<string, () => void> }).__bergworkDrives[o]!(), op);

test("Dieser PC: Laufwerke als Kacheln, Stick öffnen, anheften, abziehen und wieder einstecken", async ({ page }) => {
  await page.goto("#/personal/files");
  await tree(page, "Dieser PC").click();
  const tiles = page.locator(".fx-drive[data-drive]");
  await expect(tiles).toHaveCount(3);
  await expect(tiles.nth(0)).toContainText("Lokaler Datenträger (C:)");
  await expect(tiles.nth(0)).toContainText(/frei von/);
  await expect(tiles.nth(2)).toContainText("AUSSENDIENST (E:)");
  await expect(page.locator(".fx-address .fx-crumb")).toHaveText(["Dieser PC"]);

  // öffnen: Inhalt des Sticks, Adresszeile Dieser PC › Stick
  await tiles.nth(2).dblclick();
  await expect(page.locator(".fx-address .fx-crumb")).toHaveText(["Dieser PC", "AUSSENDIENST (E:)"]);
  await expect(page.locator(".fx-item", { hasText: "Fotos" })).toBeVisible();

  // nicht angeheftet: abziehen → verschwindet
  await drives(page, "unplug");
  await expect(tree(page, "AUSSENDIENST")).toHaveCount(0);
  await drives(page, "plug");
  await expect(tree(page, "AUSSENDIENST (E:)")).toBeVisible();

  // anheften: bleibt mit „Nicht eingesteckt“
  await tree(page, "AUSSENDIENST (E:)").click({ button: "right" });
  await page.getByRole("menuitemradio", { name: "Anheften" }).click();
  await drives(page, "unplug");
  const pinned = tree(page, "AUSSENDIENST");
  await expect(pinned).toHaveClass(/is-absent/);
  await expect(pinned).toHaveAttribute("data-tip", /Nicht eingesteckt · Zuletzt gesehen/);
  await pinned.click();
  await expect(page.getByText("„AUSSENDIENST (E:)“ ist nicht eingesteckt")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("nicht-eingesteckt.png") });

  // wieder eingesteckt: Inhalt statt Hinweis
  await drives(page, "plug");
  await expect(page.locator(".fx-item", { hasText: "Fotos" })).toBeVisible();
  await expect(pinned).not.toHaveClass(/is-absent/);
});

test("Senden an › Stick kopiert, die Datei bleibt im Ordner", async ({ page }) => {
  await page.goto("#/personal/files");
  // Laufwerke kennen (Stick eingesteckt), dann zurück in die eigene Ablage
  await tree(page, "Dieser PC").click();
  await expect(page.locator(".fx-drive[data-drive]")).toHaveCount(3);
  await tree(page, "Meine Dateien").click();
  const file = page.locator('.fx-item[data-kind="file"]').first();
  const name = (await file.locator(".fx-name").innerText()).trim();
  await file.click({ button: "right" });
  // Untermenü öffnet beim Verweilen; unter Last (Oracle) ging es einmal nicht auf – hovern, bis der Stick dasteht
  const stick = page.getByRole("menuitem", { name: "AUSSENDIENST (E:)" });
  await expect(async () => {
    await page.getByRole("menuitem", { name: "Senden an" }).hover();
    await expect(stick).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 15_000 });
  await stick.click();
  await expect(page.locator(".app-toast", { hasText: "kopiert" }).first()).toBeVisible();
  await expect(page.locator('.fx-item[data-kind="file"]', { hasText: name }).first()).toBeVisible();
  await tree(page, "AUSSENDIENST (E:)").click();
  await expect(page.locator(".fx-item", { hasText: name })).toBeVisible();
});

test("Ziehen von der Ablage auf den Stick kopiert (anderer Datenträger), Umschalt verschiebt", async ({ page }) => {
  await page.goto("#/personal/files");
  await tree(page, "Dieser PC").click();
  await expect(page.locator(".fx-drive[data-drive]")).toHaveCount(3);
  await tree(page, "Meine Dateien").click();
  const files = page.locator('.fx-item[data-kind="file"]');
  const first = (await files.nth(0).locator(".fx-name").innerText()).trim();
  await files.nth(0).dragTo(tree(page, "AUSSENDIENST (E:)"));
  await expect(page.locator('.fx-item[data-kind="file"]', { hasText: first }).first()).toBeVisible();
  await expect(page.locator(".app-toast", { hasText: "kopiert" }).first()).toBeVisible();
});

// #202 (Rückmeldung 26.11.2026): der TSC5 (Trimble-Controller per USB) fehlte unter „Dieser PC“, im Explorer stand er da.
// Tragbare Geräte (MTP) haben keinen Buchstaben; die Web-Vorschau simuliert eines (src/demo/devices.ts).
test("Tragbares Gerät ohne Buchstaben (TSC5): öffnen, Ordner durchgehen, herauskopieren, hineinkopieren, abziehen", async ({ page }) => {
  const crumbs = page.locator(".fx-address .fx-crumb");
  const item = (name: string) => page.locator(".fx-item", { hasText: name }).first();
  const devices = (op: "plug" | "unplug") => page.evaluate((o) => (window as unknown as { __bergworkDevices: Record<string, () => void> }).__bergworkDevices[o]!(), op);
  await page.goto("#/personal/files");
  await tree(page, "Dieser PC").click();
  const device = page.locator(".fx-drive[data-device]");
  await expect(device).toHaveCount(1);
  await expect(device).toContainText("TSC5");
  await expect(tree(page, "TSC5")).toBeVisible();

  // öffnen und durch die Ordner bis zum Job
  await device.dblclick();
  await expect(crumbs).toHaveText(["Dieser PC", "TSC5"]);
  for (const name of ["Interner Speicher", "Trimble Data", "Projects", "Musterstraße"]) await item(name).dblclick();
  await expect(crumbs).toHaveText(["Dieser PC", "TSC5", "Interner Speicher", "Trimble Data", "Projects", "Musterstraße"]);
  await expect(item("Absteckung.job")).toBeVisible();

  // „Kopieren nach …“ fehlt nicht, Löschen/Umbenennen gibt es auf dem Gerät nicht
  await item("Aufnahme.csv").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Kopieren nach…" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /Löschen|Umbenennen/ })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // herausziehen auf „Meine Dateien“ kopiert, die Datei bleibt auf dem Gerät
  await item("Aufnahme.csv").dragTo(tree(page, "Meine Dateien"));
  await expect(page.locator(".app-toast", { hasText: "kopiert" }).first()).toBeVisible();
  await expect(item("Aufnahme.csv")).toBeVisible();
  await tree(page, "Meine Dateien").click();
  const copied = page.locator('.fx-item[data-kind="file"]', { hasText: "Aufnahme.csv" });
  await expect(copied).toHaveCount(1);

  // hineinkopieren: Strg C in der Ablage, Strg V im Ordner auf dem Gerät; zweimal → freier Name, nichts überschrieben
  await copied.click();
  await page.keyboard.press("Control+c");
  await tree(page, "TSC5").click();
  for (const name of ["Interner Speicher", "Documents"]) await item(name).dblclick();
  await expect(crumbs).toHaveText(["Dieser PC", "TSC5", "Interner Speicher", "Documents"]);
  await page.locator(".fx-body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+v");
  await expect(item("Aufnahme.csv")).toBeVisible();
  await page.keyboard.press("Control+v");
  await expect(item("Aufnahme (2).csv")).toBeVisible();
  await expect(item("Messprotokoll.txt")).toBeVisible();

  // abziehen: zurück zu „Dieser PC“, Gerät weg; wieder einstecken: wieder da
  await devices("unplug");
  await expect(crumbs).toHaveText(["Dieser PC"]);
  await expect(device).toHaveCount(0);
  await devices("plug");
  await expect(device).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath("tsc5-dieser-pc.png") });
});

// #233 (Rückmeldung 27.11.2026, Handy per MTP mit 0.1.42): Speicher sichtbar, Öffnen meldete „entsperren und Dateiübertragung
// erlauben“, obwohl der Explorer ihn zeigte; Ursache war E_INVALIDARG. Die Meldung nennt jetzt den Code.
test("Gerät: Fehler beim Öffnen eines Speichers zeigt den Code, nicht „entsperren“", async ({ page }) => {
  const item = (name: string) => page.locator(".fx-item", { hasText: name }).first();
  await page.goto("#/personal/files");
  await tree(page, "Dieser PC").click();
  await page.locator(".fx-drive[data-device]").dblclick();
  await expect(item("Interner Speicher")).toBeVisible();
  await page.evaluate(() => (window as unknown as { __bergworkDevices: { failNext: (w: string) => void } }).__bergworkDevices.failNext("device:parse:1:0x80070057"));
  await item("Interner Speicher").dblclick();
  const note = page.locator(".fx-body").getByText(/ließ sich nicht lesen/);
  await expect(note).toContainText("0x80070057");
  await expect(page.locator(".fx-body")).not.toContainText("entsperren");
  // F5 liest neu: jetzt klappt es (Schlüssel SID-{…} statt Anzeigename im Pfad)
  await page.locator(".fx-body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("F5");
  await expect(item("Trimble Data")).toBeVisible();
});

// #263 (Rückmeldung 27.11.2026: Dateien eines angesteckten Messgeräts am Rechner ansehen): Klick auf eine Gerätedatei zeigt rechts dieselbe Vorschau wie für Dateien auf der Platte – erst ein
// Ladezustand (MTP ist langsam, Zwischenkopie), große Dateien erst auf Klick.
test("Gerätedatei: Vorschau rechts mit Ladezustand, große Datei erst auf Klick, Abziehen schließt", async ({ page }) => {
  const item = (name: string) => page.locator(".fx-item", { hasText: name }).first();
  const dev = <T,>(fn: string, arg?: unknown) => page.evaluate(([f, a]) => (window as unknown as { __bergworkDevices: Record<string, (x?: unknown) => T> }).__bergworkDevices[f as string]!(a), [fn, arg] as const);
  const peek = page.locator(".fx-peek-pane");
  await page.goto("#/personal/files");
  await tree(page, "Dieser PC").click();
  await page.locator(".fx-drive[data-device]").dblclick();
  for (const name of ["Interner Speicher", "Documents"]) await item(name).dblclick();

  // kleine Textdatei: Ladezustand, dann der Inhalt wie bei einer Datei der Platte
  await dev("slowRead", 1500);
  await item("Messprotokoll.txt").click();
  await expect(peek).toBeVisible();
  await expect(peek.locator(".app-loading")).toBeVisible();
  await expect(peek).toContainText("Messprotokoll", { timeout: 10_000 });
  await expect(peek.locator(".app-loading")).toHaveCount(0);
  await dev("slowRead", 0);

  // Messdaten im Job-Ordner: CSV als Tabelle bzw. Text
  await page.locator(".fx-address .fx-crumb", { hasText: "Interner Speicher" }).click();
  for (const name of ["Trimble Data", "Projects", "Musterstraße"]) await item(name).dblclick();
  await item("Aufnahme.csv").click();
  await expect(peek).toContainText("3512345.123");

  // große Datei (85 MB): nichts lesen, bis „Vorschau laden“ geklickt wird
  const before = await dev<number>("reads");
  await item("Scan.las").click();
  const load = peek.getByRole("button", { name: /Vorschau laden \(85(,0)? MB\)/ });
  await expect(load).toBeVisible();
  await page.waitForTimeout(300);
  expect(await dev<number>("reads")).toBe(before);
  await load.click();
  await expect.poll(() => dev<number>("reads")).toBe(before + 1);
  await expect(load).toHaveCount(0);

  // Abziehen: Ansicht zurück auf „Dieser PC“, keine Vorschau mehr
  await dev("unplug");
  await expect(page.locator(".fx-address .fx-crumb")).toHaveText(["Dieser PC"]);
  await expect(peek).toHaveCount(0);
});
