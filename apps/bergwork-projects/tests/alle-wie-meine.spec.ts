// „Alle“ wie „Meine“ (Rückmeldung 24.11.2026): drei Personenkreise mit denselben Gruppen; die Personenauswahl neben dem
// Umschalter entscheidet, was das zweite Element ist („Alle“ oder eine Person); „Erledigt“ und „Nichts offen“ getrennt;
// nach einem Neustart steht das zweite Element wieder auf „Alle“.
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

const group = (page: Page, key: string) => page.locator(`.sidebar-list [data-group="${key}"]`);
const second = (page: Page) => page.locator(".list-filter [role=radio]").nth(1);
const chooser = (page: Page) => page.locator(".list-filter-row").getByRole("button", { name: "Mitarbeiter" });

/** Drei Testprojekte: ohne Aufgaben, mit Aufgabe für Jana (offen), mit erledigter Aufgabe für Jana */
async function addProjects(page: Page) {
  await page.evaluate(async () => {
    const store = await window.__bergworkMod("store/store");
    store.mutate("Testprojekte", (d: { projects: Record<string, unknown>[]; buckets: Record<string, unknown>[]; tasks: Record<string, unknown>[] }) => {
      const base = d.projects.find((p) => p.id === "p-lindenweg")!;
      const make = (id: string, name: string) => d.projects.push({ ...JSON.parse(JSON.stringify(base)), id, name, number: "", ownerId: "u-tobias", memberIds: ["u-jana"], manualDone: undefined, archived: false });
      make("p-e2e-leer", "Zz Rechnung ohne Aufgabe");
      make("p-e2e-jana", "Zz Jana offen");
      make("p-e2e-fertig", "Zz Jana fertig");
      for (const id of ["p-e2e-jana", "p-e2e-fertig"]) {
        d.buckets.push({ id: `b-${id}-o`, projectId: id, order: 0, name: "Offen", kind: "open", actionable: true, countsTotal: true, isDefault: true });
        d.buckets.push({ id: `b-${id}-d`, projectId: id, order: 1, name: "Erledigt", kind: "done", countsDone: true, countsTotal: true });
      }
      const task = (id: string, projectId: string, done: boolean) => ({ id, projectId, bucketId: `b-${projectId}-${done ? "d" : "o"}`, title: id, notes: "", assigneeIds: ["u-jana"], color: "default", order: 0, checklist: [], createdAt: "2026-11-01T08:00:00.000Z", ...(done ? { completedAt: "2026-11-02T08:00:00.000Z" } : {}) });
      d.tasks.push(task("t-e2e-1", "p-e2e-jana", false), task("t-e2e-2", "p-e2e-fertig", true));
    });
  });
}

const inGroup = (page: Page, key: string, id: string) => group(page, key).locator(`[data-project="${id}"]`);

test("„Alle“ wie „Meine“ gegliedert, Erledigt und Nichts offen getrennt, Personenauswahl ersetzt „Alle“", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".sidebar-list .project-row").first().waitFor();
  await addProjects(page);
  await page.getByRole("radio", { name: "Alle" }).click();
  // nie eine Aufgabe angelegt: nicht erledigt, sondern „Nichts offen“
  await page.locator('[data-group="nothing"] .app-group-head button').click();
  await expect(inGroup(page, "nothing", "p-e2e-leer")).toBeVisible();
  await page.locator('[data-group="done"] .app-group-head button').click();
  await expect(inGroup(page, "done", "p-e2e-fertig")).toBeVisible();
  await expect(inGroup(page, "active", "p-e2e-jana")).toBeVisible();

  // Person wählen: zweites Element zeigt Jana und ist eingeschaltet; Liste wie Janas „Meine“
  await chooser(page).click();
  await page.getByRole("menuitem", { name: /Jana Hoffmann/ }).click();
  await expect(second(page)).toHaveText(/Jana Hoffmann/);
  await expect(second(page)).toHaveAttribute("aria-checked", "true");
  await expect(inGroup(page, "active", "p-e2e-jana")).toBeVisible();
  await expect(page.locator('.sidebar-list [data-project="p-e2e-leer"]')).toHaveCount(0);
  await expect(inGroup(page, "done", "p-e2e-fertig")).toBeVisible();

  // „Meine“ und zurück: Person bleibt das zweite Element
  await page.getByRole("radio", { name: "Meine" }).click();
  await expect(page.locator('.sidebar-list [data-project="p-e2e-jana"]')).toHaveCount(0);
  await second(page).click();
  await expect(second(page)).toHaveText(/Jana Hoffmann/);

  // Suche unter einer Person findet auch die übrigen, abgesetzt darunter
  await page.getByRole("button", { name: "Projekte durchsuchen" }).click();
  await page.keyboard.type("Rechnung ohne");
  await expect(group(page, "others").locator('[data-project="p-e2e-leer"]')).toBeVisible();
  await page.keyboard.press("Escape");

  // Über das Menü wieder „Alle“
  await chooser(page).click();
  await page.getByRole("menuitem", { name: "Alle", exact: true }).click();
  await expect(second(page)).toHaveText("Alle");

  // Kontextmenü der leeren Leiste: dieselbe Wahl
  // auf die Liste selbst (nicht auf eine Zeile): wie ein Rechtsklick in den Leerraum
  const box = (await page.locator(".sidebar-list").boundingBox())!;
  await page.locator(".sidebar-list").dispatchEvent("contextmenu", { clientX: box.x + 40, clientY: box.y + 40, button: 2 });
  await page.getByRole("menuitem", { name: "Projekte von Lukas Brandt" }).click();
  await expect(second(page)).toHaveText(/Lukas Brandt/);

  // Neustart: „Alle“ bleibt eingeschaltet, aber nie eine fremde Person
  await page.reload();
  await page.locator(".sidebar-list").waitFor();
  await expect(second(page)).toHaveText("Alle");
  await expect(second(page)).toHaveAttribute("aria-checked", "true");
});

test("Laufende Zeit einer Person macht das Projekt unter ihr aktiv, auch wenn es erledigt ist", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".sidebar-list .project-row").first().waitFor();
  await addProjects(page);
  await page.evaluate(async () => {
    const store = await window.__bergworkMod("store/store");
    const time = await window.__bergworkMod("domain/time");
    store.mutate("Zeit Jana", (d: never) => time.startActivity(d, "p-e2e-fertig", undefined, new Date(), "u-jana"), { undoable: false });
  });
  await chooser(page).click();
  await page.getByRole("menuitem", { name: /Jana Hoffmann/ }).click();
  await expect(inGroup(page, "active", "p-e2e-fertig")).toBeVisible();
});
