// Aufgabe aus Mail in einem Schritt (Rückmeldung 24.11.2026: beim Anlegen einer Aufgabe aus einer Mail auch Zuständige
// und Bucket wählen). Projekt, Zuständige und
// Bucket im selben Fenster; Enter legt an, Tab wandert, Tippen sucht. Derselbe Baustein für Chat-Nachrichten und „Neu“.
// Bilder hell und dunkel in den Testausgaben (Oracle holt out-e2e an den PC); mit AAM_SHOTS in diesen Ordner.
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1280, height: 800 } });

type Snap = {
  me: string;
  tasks: { id: string; projectId: string; title: string; bucketId: string; assigneeIds: string[]; createdAt: string; deleted?: boolean }[];
  buckets: { id: string; projectId: string; name: string; isDefault?: boolean; order: number }[];
  projects: { id: string; name: string }[];
  people: { id: string; name: string }[];
};

const state = (page: Page): Promise<Snap> => page.evaluate(async () => (await window.__bergworkMod("store/store")).getState());
const SHOTS = process.env.AAM_SHOTS;
const shot = (name: string) => (SHOTS ? `${SHOTS}/${name}` : test.info().outputPath(name));

const newest = async (page: Page, projectId: string) => {
  const s = await state(page);
  return s.tasks.filter((t) => t.projectId === projectId && !t.deleted).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1)!;
};
const startBucket = (s: Snap, projectId: string) => s.buckets.filter((b) => b.projectId === projectId).sort((a, b) => a.order - b.order).find((b) => b.isDefault)!;

async function openFromMail(page: Page, subject: string) {
  await page.goto("#/personal/mail");
  await page.locator(".ml-row").filter({ hasText: subject }).click({ button: "right" });
  await page.locator("[role='menuitem']").filter({ hasText: "Aufgabe erstellen" }).last().click();
  const dialog = page.locator(".pp-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Projekt ohne Buckets (Ordner-Projekt, leere Vorlage): Ablauf des Unternehmens als Vorschau */
async function addEmptyProject(page: Page) {
  await page.evaluate(async () => {
    const store = await window.__bergworkMod("store/store");
    store.mutate("Testprojekt", (d: { projects: Record<string, unknown>[]; buckets: { projectId: string }[] }) => {
      const base = d.projects.find((p) => p.id === "p-lindenweg")!;
      d.projects.push({ ...JSON.parse(JSON.stringify(base)), id: "p-e2e-leer", name: "Zzleer Talweg", number: "25-997", templateId: undefined, graph: undefined });
      d.buckets = d.buckets.filter((b) => b.projectId !== "p-e2e-leer");
    });
  });
}

test("nur Tastatur: Projekt tippen, Tab zum Zuständigen, tippen, Enter, Tab zum Bucket, Enter legt an", async ({ page }) => {
  const dialog = await openFromMail(page, "Neue Halle – wo genau abstecken?");
  const people = dialog.locator(".tp-chip[data-tp='people']");
  const bucket = dialog.locator(".tp-chip[data-tp='bucket']");
  // vorbelegt: ich, Startstatus des vorgeschlagenen Projekts
  await expect(people).toContainText("Ich");
  let s = await state(page);
  await expect(dialog.locator(".tp-lead")).toContainText("Absteckung Mühlenhof");
  await expect(bucket).toContainText(startBucket(s, "p-muehlenhof").name);
  // Projekt wechseln: Bucket folgt
  await dialog.locator(".pp-search input").fill("26021");
  await expect(dialog.locator(".tp-lead")).toContainText("Teilung Uferbogen 12");
  await expect(bucket).toContainText(startBucket(s, "p-uferbogen").name);
  // Tab → Zuständig; tippen sucht
  await page.keyboard.press("Tab");
  await expect(people).toBeFocused();
  await page.keyboard.press("j");
  const pop = dialog.locator(".tp-pop");
  await expect(pop.locator("input")).toBeFocused();
  await expect(pop.locator("input")).toHaveValue("j");
  await page.keyboard.type("ana");
  await expect(pop.locator(".tp-opt").first()).toContainText("Jana Hoffmann");
  await page.keyboard.press("Enter");
  await expect(pop).toHaveCount(0);
  await expect(people).toBeFocused();
  await expect(people).toContainText("Jana Hoffmann");
  // Tab → Bucket; ↓ öffnet, einen anderen wählen
  await page.keyboard.press("Tab");
  await expect(bucket).toBeFocused();
  const other = s.buckets.filter((b) => b.projectId === "p-uferbogen" && !b.isDefault).sort((a, b) => a.order - b.order)[0]!;
  await page.keyboard.press(other.name[0]!);
  await page.keyboard.type(other.name.slice(1));
  await expect(dialog.locator(".tp-pop .tp-opt").first()).toContainText(other.name);
  await page.keyboard.press("Enter");
  await expect(bucket).toContainText(other.name);
  await expect(bucket).toBeFocused();
  await dialog.screenshot({ path: shot("dunkel-gewaehlt.png") });
  // Enter legt an
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".app-toast").filter({ hasText: "Aufgabe für Jana Hoffmann in Teilung Uferbogen 12 erstellt" })).toBeVisible();
  const t = await newest(page, "p-uferbogen");
  expect(t.title).toBe("Neue Halle – wo genau abstecken?");
  expect(t.assigneeIds).toEqual(["u-jana"]);
  expect(t.bucketId).toBe(other.id);
  s = await state(page);
  expect(s.tasks.filter((x) => x.title === t.title && x.projectId === "p-muehlenhof")).toHaveLength(0);
});

test("Maus: mehrere Zuständige wie in Planner, Niemand; Esc schließt nur die Auswahl; Klick auf ein Projekt wählt nur", async ({ page }) => {
  const dialog = await openFromMail(page, "Neue Halle – wo genau abstecken?");
  const people = dialog.locator(".tp-chip[data-tp='people']");
  await people.click();
  const pop = dialog.locator(".tp-pop");
  await pop.locator(".tp-opt", { hasText: "Lukas Brandt" }).click();
  // erste Wahl ersetzt „ich“, die zweite kommt hinzu; Auswahl bleibt offen
  await expect(people).toContainText("Lukas Brandt");
  await pop.locator(".tp-opt", { hasText: "Mira Schulte" }).click();
  await expect(people).toContainText("Lukas Brandt +1");
  await expect(pop.locator(".tp-opt.is-on")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);
  await expect(dialog).toBeVisible();
  // Klick auf eine Projektzeile wählt sie nur (Bucket folgt), legt nicht an
  const row = dialog.locator(".pp-row", { hasText: "Teilung Uferbogen 12" }).first();
  await row.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".tp-lead")).toContainText("Teilung Uferbogen 12");
  await dialog.getByRole("button", { name: "Anlegen" }).click();
  await expect(dialog).toHaveCount(0);
  let t = await newest(page, "p-uferbogen");
  expect(t.assigneeIds).toEqual(["u-lukas", "u-mira"]);

  // Niemand (andere Mail: die erste ist mit der Aufgabe erledigt und verlässt den Posteingang)
  const again = await openFromMail(page, "Urlaubsplanung Dezember");
  await again.locator(".tp-chip[data-tp='people']").click();
  await again.locator(".tp-pop .tp-opt", { hasText: "Niemand" }).click();
  await expect(again.locator(".tp-chip[data-tp='people']")).toContainText("Niemand");
  await again.locator(".pp-search input").fill("26021");
  await page.keyboard.press("Enter");
  await expect(page.locator(".app-toast").filter({ hasText: "Aufgabe ohne Zuständigen in Teilung Uferbogen 12 erstellt" })).toBeVisible();
  t = await newest(page, "p-uferbogen");
  expect(t.assigneeIds).toEqual([]);
});

test("Projekt ohne Buckets: Spalten des künftigen Ablaufs; gewählter Bucket entsteht einmal, zweite Aufgabe legt nichts doppelt an", async ({ page }) => {
  await page.goto("#/personal/mail");
  await page.locator(".ml-row").first().waitFor();
  await addEmptyProject(page);
  const create = async (subject: string, bucketName?: string) => {
    const dialog = await openFromMail(page, subject);
    await dialog.locator(".pp-search input").fill("Zzleer");
    await expect(dialog.locator(".tp-lead")).toContainText("Zzleer Talweg");
    const bucket = dialog.locator(".tp-chip[data-tp='bucket']");
    if (bucketName) {
      await bucket.click();
      await dialog.locator(".tp-pop .tp-opt", { hasText: bucketName }).click();
      await expect(bucket).toContainText(bucketName);
    }
    await dialog.getByRole("button", { name: "Anlegen" }).click();
    await expect(dialog).toHaveCount(0);
  };
  // Vorschau: Spalten ablesen, ohne etwas anzulegen
  const dialog = await openFromMail(page, "Neue Halle – wo genau abstecken?");
  await dialog.locator(".pp-search input").fill("Zzleer");
  await dialog.locator(".tp-chip[data-tp='bucket']").click();
  const names = (await dialog.locator(".tp-pop .tp-opt").allInnerTexts()).map((x) => x.trim());
  expect(names.length).toBeGreaterThan(2);
  expect((await state(page)).buckets.filter((b) => b.projectId === "p-e2e-leer")).toHaveLength(0);
  await page.screenshot({ path: shot("dunkel-bucket-vorschau.png") });
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  const pick = names[names.length - 2]!;
  await create("Neue Halle – wo genau abstecken?", pick);
  let s = await state(page);
  const buckets = s.buckets.filter((b) => b.projectId === "p-e2e-leer");
  expect(buckets.map((b) => b.name)).toEqual(names);
  const t = await newest(page, "p-e2e-leer");
  expect(buckets.find((b) => b.id === t.bucketId)!.name).toBe(pick);
  await create("Urlaubsplanung Dezember", pick);
  s = await state(page);
  expect(s.buckets.filter((b) => b.projectId === "p-e2e-leer").map((b) => b.name)).toEqual(names);
});

test("Chat-Nachricht „Als Aufgabe“: dasselbe Fenster, Kanalprojekt vorgewählt, Enter legt an", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/chat");
  const msg = page.locator(".cht-conv .cht-msg", { hasText: "Vorabsteckung" });
  await msg.hover();
  await msg.getByRole("button", { name: "Als Aufgabe" }).click();
  const dialog = page.locator(".pp-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".tp-lead")).toContainText("Neubau Sonnenhain");
  await expect(dialog.locator(".tp-chip[data-tp='people']")).toContainText("Ich");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Aufgabe in Neubau Sonnenhain angelegt")).toBeVisible();
  const t = await newest(page, "p-sonnenhain");
  expect(t.assigneeIds).toEqual([(await state(page)).me]);
});

test("hell: Bild des Fensters", async ({ page }) => {
  await page.addInitScript(() => {
    try {
      localStorage.setItem("bergwork-projects:theme", "light");
    } catch {
      /* ohne Speicher dunkel */
    }
  });
  const dialog = await openFromMail(page, "Neue Halle – wo genau abstecken?");
  await dialog.locator(".pp-search input").fill("26021");
  await dialog.locator(".tp-chip[data-tp='people']").click();
  await dialog.locator(".tp-pop .tp-opt", { hasText: "Jana Hoffmann" }).click();
  await page.screenshot({ path: shot("hell-zustaendige.png") });
  await page.keyboard.press("Escape");
  await dialog.screenshot({ path: shot("hell-gewaehlt.png") });
  await dialog.locator(".tp-chip[data-tp='bucket']").click();
  await page.screenshot({ path: shot("hell-bucket.png") });
});

test("dunkel: Bild des Fensters mit Zuständigen", async ({ page }) => {
  const dialog = await openFromMail(page, "Neue Halle – wo genau abstecken?");
  await dialog.locator(".tp-chip[data-tp='people']").click();
  await dialog.locator(".tp-pop .tp-opt", { hasText: "Jana Hoffmann" }).click();
  await dialog.locator(".tp-pop .tp-opt", { hasText: "Alex Weber" }).click();
  await page.screenshot({ path: shot("dunkel-zustaendige.png") });
});

test.describe("Handy 390 px", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("Zielwähler mit Zuständigen und Bucket; Tipp auf ein Projekt legt an", async ({ page }) => {
    await page.goto("#/project/p-sonnenhain/chat");
    const msg = page.locator(".cht-conv .cht-msg", { hasText: "Vorabsteckung" });
    await expect(msg).toBeVisible();
    // Handy: Aktionsblatt der Nachricht über langes Drücken bzw. Menü; direkt über die Aktion
    await page.evaluate(async () => {
      const m = await window.__bergworkMod("store/projectPick");
      m.openTaskPick({ title: "Als Aufgabe", current: "p-sonnenhain", onCreate: (t: { projectId: string; assigneeIds?: string[] }) => ((window as unknown as { __tp: unknown }).__tp = t, null) });
    });
    const sheet = page.locator(".bw-pick");
    await expect(sheet).toBeVisible();
    await expect(sheet.locator(".tp-chip[data-tp='people']")).toContainText("Ich");
    await sheet.locator(".tp-chip[data-tp='people']").tap();
    await sheet.locator(".tp-pop .tp-opt", { hasText: "Lukas Brandt" }).tap();
    // Auswahl über den Chip schließen (Esc schlösse am Handy das ganze Blatt)
    await sheet.locator(".tp-chip[data-tp='people']").tap();
    await expect(sheet.locator(".tp-pop")).toHaveCount(0);
    await expect(sheet.locator(".tp-chip[data-tp='people']")).toContainText("Lukas Brandt");
    await page.screenshot({ path: shot("dunkel-handy.png") });
    await sheet.locator(".bw-pick-row", { hasText: "Neubau Sonnenhain" }).first().tap();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __tp?: { projectId: string; assigneeIds?: string[] } }).__tp)).toMatchObject({ projectId: "p-sonnenhain", assigneeIds: ["u-lukas"] });
  });
});
