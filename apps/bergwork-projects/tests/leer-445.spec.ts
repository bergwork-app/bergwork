import { expect, test, type Page } from "@playwright/test";

async function laden(page: Page, start: boolean) {
  await page.evaluate(async (start) => {
    const m = await window.__bergworkMod("store/laden") as typeof import("../src/store/laden");
    if (start) m.ladenBeginnt("start");
    else m.ladenEndet("start");
  }, start);
}

for (const mobile of [true, false]) test.describe(mobile ? "Handy" : "Desktop", () => {
  if (mobile) test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("Erster Abgleich vor dem Leermelden", async ({ page }) => {
    await page.goto("?seed=allgemein#/company/projects");
    await page.locator("main").waitFor();
    await laden(page, true);
    await page.evaluate(async () => {
      const store = await window.__bergworkMod("store/store") as typeof import("../src/store/store");
      store.applyExternal((s) => {
        s.projects = [];
        s.tasks = [];
        s.contacts = [];
        s.mails = [];
        s.files = [];
        s.events = [];
        s.notebooks = [];
        s.channels = [];
        s.chat = [];
      });
    });
    if (mobile) {
      await page.locator(".titlebar-context").tap();
      const drawer = page.locator(".mdrawer");
      await expect(drawer).toBeVisible();
      await expect(drawer).not.toContainText("Keine Projekte");
      await expect(drawer.getByText("Wird geladen …")).toBeVisible();
      await laden(page, false);
      await expect(drawer).toContainText("Keine Projekte");
      await page.goBack();
    }
    const main = page.locator("main");
    for (const [view, empty] of [
      ["company/projects", "Noch keine Projekte"],
      ["company/tasks", "Noch keine Projekte"],
      ["personal/files", "Dieser Ordner ist leer."],
      ["personal/contacts", "Keine Kontakte"],
      ["personal/mail", "Posteingang leer"],
      ["personal/notes", "Kein Notizbuch"],
      ["personal/chat", "Noch keine Chats."],
      ...(mobile ? [["personal/calendar", "Keine Termine"]] : []),
    ]) {
      await laden(page, true);
      await page.evaluate((view) => (location.hash = "#/" + view), view);
      await expect(main.getByText("Wird geladen …").first(), view).toBeVisible();
      await expect(main).not.toContainText(empty!);
      await laden(page, false);
      await expect(main).toContainText(empty!);
    }
    await laden(page, true);
    await page.evaluate(async () => {
      const activity = await window.__bergworkMod("platform/activity") as typeof import("../src/platform/activity");
      const job = activity.startActivity({ key: "projects:main", kind: "projects" });
      job.progress(12, 40);
      location.hash = "#/company/projects";
    });
    await expect(main).toContainText("Projekte werden eingelesen: 12 von 40");
  });

  test("Eine andere fertige Ablage beendet das Warten nicht. Fehler und Wiederholen im Ordner", async ({ page }) => {
    await page.goto("?seed=allgemein#/personal/files");
    const list = page.locator(".fx-body");
    await list.waitFor();
    await page.evaluate(async () => {
      const store = await window.__bergworkMod("store/store") as typeof import("../src/store/store");
      const read = await window.__bergworkMod("store/lesestand") as typeof import("../src/store/lesestand");
      const rootId = "root:personal:" + store.getState().me;
      read.ablagenOffen([{ rootId }, { rootId: "zweite" }]);
      read.ablageFertig("zweite");
      store.applyExternal((s) => {
        s.fileRoots.find((r) => r.id === rootId)!.storage = { kind: "onedrive", site: "Test", library: "Test", path: "", url: "https://example.test/" };
        s.files = [];
      });
    });
    await expect(list).toContainText("Wird geladen …");
    await expect(list).not.toContainText("Dieser Ordner ist leer.");
    await page.evaluate(async () => {
      const store = await window.__bergworkMod("store/store") as typeof import("../src/store/store");
      const read = await window.__bergworkMod("store/lesestand") as typeof import("../src/store/lesestand");
      const id = "root:personal:" + store.getState().me;
      read.ablageFertig(id, { grund: "Keine Berechtigung.", erneut: () => read.ablageFertig(id) });
    });
    await expect(list).toContainText("Keine Berechtigung.");
    await expect(list).not.toContainText("Dieser Ordner ist leer.");
    await list.getByRole("button", { name: "Erneut versuchen" }).click();
    await expect(list).toContainText("Dieser Ordner ist leer.");

    // Ein späterer Abgleich im Hintergrund: „leer“ steht schon fest und flackert nicht.
    await page.evaluate(async () => {
      const activity = await window.__bergworkMod("platform/activity") as typeof import("../src/platform/activity");
      const job = activity.startActivity({ key: "sync", kind: "sync", retry: () => job.done() });
    });
    await page.waitForFunction(async () => {
      const activity = await window.__bergworkMod("platform/activity") as typeof import("../src/platform/activity");
      return activity.getActivities().some((a) => a.key === "sync" && a.state === "running");
    });
    await page.waitForTimeout(300);
    await expect(list).toContainText("Dieser Ordner ist leer.");
    await expect(list).not.toContainText("Wird geladen …");
    await page.evaluate(async () => {
      const activity = await window.__bergworkMod("platform/activity") as typeof import("../src/platform/activity");
      const job = activity.startActivity({ key: "sync", kind: "sync", retry: () => job.done() });
      job.wait("Keine Verbindung.");
    });
    await expect(list).toContainText("Keine Verbindung.");
    await list.getByRole("button", { name: "Erneut versuchen" }).click();
    await expect(list).toContainText("Dieser Ordner ist leer.");
  });
});
