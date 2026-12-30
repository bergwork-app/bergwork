import { expect, test } from "@playwright/test";

for (const mobile of [false, true]) test.describe(mobile ? "Handy" : "Desktop", () => {
  if (mobile) test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  for (const verbunden of [false, true]) test(`${verbunden ? "Erste Ablage" : "Erstanmeldung"} – Übersicht und Leiste, Auswahl erst nach Übernahme`, async ({ page }) => {
    await page.goto("?seed=allgemein#/company/projects");
    await page.locator("main").waitFor();
    await page.evaluate(async (verbunden) => {
      const store = await window.__bergworkMod("store/store") as typeof import("../src/store/store");
      const laden = await window.__bergworkMod("store/laden") as typeof import("../src/store/laden");
      const mod = await window.__bergworkMod("store/projektvorschau") as typeof import("../src/store/projektvorschau");
      const account = { tenantId: "test", userId: "a", name: "Test", email: "a@example.org" };
      const projects = store.getState().projects.filter((p) => !p.archived).slice(0, 4)
        .map((p, i) => ({ ...p, name: ["Halle", "Brücke", "Werkstatt", "Park"][i]!, number: String(104 - i), graph: { id: p.id, extra: { driveId: "d", folderId: p.id } } }));
      laden.ladenBeginnt("start");
      store.applyExternal((s) => {
        s.projects = [];
        s.graph = { pending: 0, account, lastSync: verbunden ? new Date().toISOString() : undefined };
      });
      const lauf = mod.beginneVorschau(account);
      for (const [i, p] of projects.entries()) lauf.zeige({ ...p, driveId: "d", folderId: p.id }, i + 1, 8);
      Object.assign(window, { uebernehmen() {
        store.applyExternal((s) => { s.projects = projects; s.graph!.lastSync = new Date().toISOString(); });
        lauf.uebernehmen(store.getState());
        laden.ladenEndet("start");
      } });
    }, verbunden);
    const main = page.locator("main");
    const rows = main.locator("[data-vorschau]");
    await expect(rows).toHaveCount(4);
    await expect(rows.first()).toContainText("Park");
    await expect(main).toContainText("Projekte werden eingelesen: 4 von 8");
    await rows.first().click();
    await expect(rows.first()).toHaveAttribute("aria-busy", "true");
    if (mobile) await page.locator(".titlebar-context").tap();
    const leiste = page.locator(mobile ? ".mdrawer" : ".sidebar");
    const zeilen = leiste.locator("[data-vorschau]");
    await expect(zeilen).toHaveCount(4);
    await expect(zeilen.first()).toContainText("Brücke");
    await expect(leiste).toContainText("Projekte werden eingelesen: 4 von 8");
    await expect(zeilen.locator("[draggable=true], .app-count, [aria-haspopup]")).toHaveCount(0);
    const ziel = zeilen.filter({ hasText: "Halle" });
    if (mobile) await ziel.tap();
    else await ziel.click();
    await expect(ziel).toHaveAttribute("aria-busy", "true");
    await expect(ziel.locator(".app-loading")).toBeVisible();
    if (!verbunden && process.env.BILD_453) {
      await page.waitForTimeout(500);
      await page.screenshot({ path: process.env.BILD_453 + (mobile ? "/handy.png" : "/desktop.png") });
    }
    await expect(page).toHaveURL(/company\/projects/);
    const id = await ziel.getAttribute("data-vorschau");
    await page.evaluate(async () => {
      const store = await window.__bergworkMod("store/store") as typeof import("../src/store/store");
      if (store.getState().projects.length) throw Error("Vorzeitig übernommen");
      (window as unknown as { uebernehmen(): void }).uebernehmen();
    });
    await expect(page.locator("[data-vorschau]")).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(id!));
    if (mobile) await expect(leiste).not.toBeVisible();
  });
});
