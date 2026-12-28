// Statusmodell in der Oberfläche: Florians Beispiele (VERALLGEMEINERUNG.md §3.3) und verlustfreie Migration alter
// Stände (Bucketklasse → Grundart). Zustand wird über localStorage geprüft, Darstellung über das Board.
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

const KEY = "bergwork-projects:v3";
type Bucket = { id: string; projectId: string; name: string; kind: string; icon?: string; color?: string; actionable?: boolean; isDefault?: boolean; order: number };
type Snapshot = { buckets: Bucket[]; tasks: { id: string; projectId: string; bucketId: string; title: string; completedAt?: string; deleted?: boolean }[] };

const column = (page: Page, name: string) => page.locator(".tk-col").filter({ has: page.locator(".tk-col-title", { hasText: new RegExp(`^${name}$`) }) }).first();
/** gespeicherter Zustand (wartet, bis die App gespeichert hat) */
async function state(page: Page): Promise<Snapshot> {
  await page.waitForFunction((k) => !!localStorage.getItem(k), KEY);
  await page.waitForTimeout(300);
  return page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), KEY);
}
const projectTip = (page: Page, id: string) => page.locator(`.project-row[data-project="${id}"] .project-open`).getAttribute("data-tip");

async function openBoard(page: Page) {
  await page.goto("#/project/p-sonnenhain/tasks");
  await column(page, "Prüfung").waitFor();
}

/** Eine echte Änderung (umbenennen und zurück), damit der Zustand im localStorage gespeichert wird */
async function touch(page: Page) {
  for (const name of ["Backlog 2", "Backlog"]) {
    await column(page, name === "Backlog" ? "Backlog 2" : "Backlog").locator(".tk-col-title").dblclick();
    await page.keyboard.press("Control+a");
    await page.keyboard.type(name);
    await page.keyboard.press("Enter");
    await expect(column(page, name)).toBeVisible();
  }
}

test("Eigene Symbole: Status per Rechtsklick auf den Spaltenkopf bearbeiten (Symbol, Farbe)", async ({ page }) => {
  await openBoard(page);
  const tipBefore = await projectTip(page, "p-sonnenhain");
  await column(page, "Prüfung").locator(".tk-col-head").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Status bearbeiten" }).click();
  const pop = page.getByRole("dialog", { name: "„Prüfung“ bearbeiten" });
  await expect(pop).toBeVisible();
  await pop.getByRole("button", { name: "Symbol und Farbe" }).click();
  const picker = page.getByRole("dialog", { name: "Symbol und Farbe" });
  await picker.getByRole("option", { name: "Freigabe" }).click();
  await picker.getByRole("radio", { name: "Pink" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  // Spaltenkopf zeigt das neue Symbol in der neuen Farbe; Rechnung unverändert
  await expect(column(page, "Prüfung").locator(".tk-col-tag")).toHaveClass(/is-pink/);
  await expect(column(page, "Prüfung").locator(".tk-col-tag svg.lucide-badge-check")).toHaveCount(1);
  const s = await state(page);
  expect(s.buckets.find((b) => b.projectId === "p-sonnenhain" && b.name === "Prüfung")).toMatchObject({ icon: "badge-check", color: "pink", kind: "active" });
  expect(await projectTip(page, "p-sonnenhain")).toBe(tipBefore);
});

test("„Abgeschlossen“ umbenennen – der Erledigt-Haken landet weiter dort, Fortschritt zählt", async ({ page }) => {
  await openBoard(page);
  await column(page, "Abgeschlossen").locator(".tk-col-title").dblclick();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("Fertig gestellt");
  await page.keyboard.press("Enter");
  await expect(column(page, "Fertig gestellt")).toBeVisible();
  const before = (await state(page)).tasks.filter((t) => t.projectId === "p-sonnenhain" && !t.deleted && t.completedAt).length;
  await expect.poll(async () => projectTip(page, "p-sonnenhain")).toContain(`${before} von`);
  // Aufgabe aus „ToDo“ abhaken → wandert nach „Fertig gestellt“
  const card = column(page, "ToDo").locator(".tk-card").first();
  const id = await card.getAttribute("data-task-id");
  await card.getByRole("checkbox", { name: "Als erledigt markieren" }).click();
  await expect(column(page, "Fertig gestellt").locator(`.tk-card[data-task-id="${id}"]`)).toBeVisible();
  await expect.poll(async () => projectTip(page, "p-sonnenhain")).toContain(`${before + 1} von`);
  // persönliches Board: Spalte nach Grundart „Erledigt“, nicht nach dem Namen
  await page.goto("#/personal/tasks");
  await expect(page.locator('.tk-col[data-col-id="kind:done"]')).toHaveCount(1);
});

test("Weiterer Status, der wie „Bearbeitung Extern“ nicht als erledigt zählt (Projekteinstellungen › Status)", async ({ page }) => {
  await openBoard(page);
  await page.getByRole("button", { name: "Weitere Aktionen" }).first().click();
  await page.getByRole("menuitem", { name: "Status bearbeiten" }).click();
  const dialog = page.locator(".ps-dialog");
  await expect(dialog.getByRole("list", { name: "Status" })).toBeVisible();
  await dialog.getByRole("button", { name: "Status hinzufügen" }).click();
  const row = dialog.getByRole("listitem", { name: "Neuer Status" });
  await row.getByRole("textbox", { name: "Name" }).fill("Beim Kunden");
  await row.getByRole("textbox", { name: "Name" }).press("Enter");
  const added = dialog.getByRole("listitem", { name: "Beim Kunden" });
  // Grundart „In Arbeit“, aber nicht in „Meine Aufgaben“ (wie extern, ohne das Projekt zu parken)
  await added.getByRole("button", { name: "Grundart" }).click();
  await page.getByRole("menuitem", { name: "In Arbeit" }).click();
  await added.getByRole("button", { name: "Eigenschaften" }).click();
  await added.getByRole("switch", { name: "Steht in „Meine Aufgaben“" }).click();
  await expect(added.getByRole("switch", { name: "Steht in „Meine Aufgaben“" })).toHaveAttribute("aria-checked", "false");
  await expect(added.getByRole("switch", { name: "Zählt als erledigt" })).toHaveAttribute("aria-checked", "false");
  await dialog.getByRole("button", { name: "Fertig" }).click();

  const tipBefore = (await projectTip(page, "p-sonnenhain")) ?? "";
  const done = /(\d+) von (\d+)/.exec(tipBefore)!;
  // Aufgabe dorthin verschieben (Kartenmenü – Alternative zum Ziehen)
  const card = column(page, "In Bearbeitung").locator(".tk-card").first();
  await card.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Verschieben nach" }).hover();
  await page.getByRole("menuitem", { name: "Beim Kunden" }).click();
  await expect(column(page, "Beim Kunden").locator(".tk-card")).toHaveCount(1);
  await expect(column(page, "Beim Kunden").getByRole("checkbox").first()).toHaveAttribute("aria-checked", "false");
  // nicht erledigt: gleicher Fortschritt; nicht handlungsfähig: eine offene Aufgabe weniger
  await expect.poll(async () => projectTip(page, "p-sonnenhain")).toContain(`${done[1]} von ${done[2]}`);
  const s = await state(page);
  expect(s.buckets.find((b) => b.name === "Beim Kunden")).toMatchObject({ kind: "active", actionable: false });
});

test("Migration: alter Stand mit Bucketklassen sieht nach dem Laden gleich aus und rechnet gleich", async ({ page }) => {
  await openBoard(page);
  // einmal speichern lassen, dann in die alte Form (Datenstand 2) zurückschreiben
  await touch(page);
  await expect.poll(async () => (await state(page)).buckets.some((b) => b.name === "Backlog 2")).toBe(false);
  const fresh = await state(page);
  const look = (s: Snapshot) => s.buckets.filter((b) => b.projectId === "p-sonnenhain").sort((a, b) => a.order - b.order).map((b) => `${b.name}|${b.kind}|${b.icon ?? ""}|${b.color ?? ""}|${!!b.isDefault}`);
  await page.evaluate((k) => {
    const s = JSON.parse(localStorage.getItem(k)!);
    const cls = (b: { kind: string; icon?: string }) => (b.kind === "done" ? "completed" : b.kind === "waiting" ? "waiting_external" : b.kind === "active" ? (b.icon === "eye" ? "review" : "in_progress") : b.icon === "circle-dashed" ? "backlog" : "todo");
    const old = (b: Record<string, unknown>) => {
      const { kind, icon, color, isDefault, ...rest } = b;
      void color;
      void isDefault;
      return { ...rest, cls: cls({ kind: kind as string, icon: icon as string | undefined }) };
    };
    s.version = 2;
    s.buckets = s.buckets.map(old);
    for (const t of s.templates) t.buckets = t.buckets.map(old);
    localStorage.setItem(k, JSON.stringify(s));
  }, KEY);
  const tipBefore = await projectTip(page, "p-sonnenhain");
  await page.reload();
  await page.evaluate(() => (location.hash = "/project/p-sonnenhain/tasks"));
  await column(page, "Prüfung").waitFor();
  await expect(column(page, "Prüfung").locator(".tk-col-tag svg.lucide-eye")).toHaveCount(1);
  await expect(column(page, "Backlog").locator(".tk-col-tag svg.lucide-circle-dashed")).toHaveCount(1);
  expect(await projectTip(page, "p-sonnenhain")).toBe(tipBefore);
  // nächste Änderung speichert im neuen Datenstand – identisch zum frischen
  await touch(page);
  await expect.poll(async () => (await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!).version, KEY))).toBe(3);
  await expect.poll(async () => look(await state(page))).toEqual(look(fresh));
});
