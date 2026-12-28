// #278 (Rückmeldung 30.11.2026): Glocke und Chat-Downloads.
// - Ein Eintrag der Glocke bleibt, bis er abgehakt ist – Anklicken bzw. Öffnen nimmt ihn nicht weg (auch Chat).
// - Schrift der Glocke wie im Rest der App, auch nachdem die Notizen geladen waren (gleiche Klassennamen).
// - Download aus dem Chat erscheint sofort oben in der Liste – auch wenn der Inhalt erst lädt oder nicht ladbar ist.
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

type Msg = { id: string; channelId: string; authorId: string; text: string; at: string; reactions: unknown[]; attachments?: unknown[] };
type S = {
  me: string;
  people: { id: string; name: string }[];
  projects: { id: string; archived?: boolean; ownerId: string; memberIds: string[] }[];
  tasks: { id: string; title: string; projectId: string; completedAt?: string; deleted?: boolean }[];
  channels: { id: string; kind: string; name: string; memberIds: string[]; projectId?: string }[];
  chat: Msg[];
  notices?: unknown[];
};
type Api = { store: { getState(): S; applyExternal(fn: (d: S) => void): void } };
// Prüfmandant mit Test-Schnittstelle (wie tests/benachrichtigen.spec.ts)
const BASE = "?seed=gross&e2e=1";
const api = (page: Page) => expect.poll(() => page.evaluate(() => !!(window as unknown as { __bergworkTest?: Api }).__bergworkTest), { timeout: 90_000 }).toBe(true);
const bell = (page: Page) => page.locator(".titlebar-notices");
const composer = (page: Page) => page.locator(".cht-conv .cht-composer textarea");
const lastMsg = (page: Page) => page.locator(".cht-conv .cht-msg").last();

/** offene Aufgabe in einem eigenen Projekt und ein Kollege */
const pick = (page: Page) =>
  page.evaluate(() => {
    const s = (window as unknown as { __bergworkTest: Api }).__bergworkTest.store.getState();
    const mine = new Set(s.projects.filter((p) => !p.archived && (p.ownerId === s.me || p.memberIds.includes(s.me))).map((p) => p.id));
    const task = s.tasks.find((t) => mine.has(t.projectId) && !t.completedAt && !t.deleted)!;
    const chat = s.channels.find((c) => c.kind === "chat" && c.memberIds.includes(s.me) && c.memberIds.some((id) => id !== s.me))!;
    return { me: s.me, task: { id: task.id, title: task.title, projectId: task.projectId }, from: s.people.find((p) => p.id !== s.me)!.id, chat: { id: chat.id, other: chat.memberIds.find((id) => id !== s.me)! } };
  });

/** offene Dialoge (z. B. die geöffnete Aufgabe) schließen */
async function closeDialogs(page: Page) {
  for (let i = 0; i < 3 && (await page.locator("[role=dialog]").count()); i += 1) await page.keyboard.press("Escape");
  await expect(page.locator("[role=dialog]")).toHaveCount(0);
}

const injectNotice = (page: Page, id: string, task: { id: string; title: string; projectId: string }, from: string) =>
  page.evaluate(
    ([id, task, from]) =>
      (window as unknown as { __bergworkTest: Api }).__bergworkTest.store.applyExternal((d) => {
        d.notices = [...(d.notices ?? []), { id, from, to: d.me, projectId: task.projectId, kind: "task", item: task.id, title: task.title, at: new Date().toISOString() }];
      }),
    [id, task, from] as const,
  );

const injectChat = (page: Page, msg: Omit<Msg, "at" | "reactions">) =>
  page.evaluate((msg) => (window as unknown as { __bergworkTest: Api }).__bergworkTest.store.applyExternal((d) => void d.chat.push({ ...msg, at: new Date().toISOString(), reactions: [] })), msg);

test("Punkt 3: Klick auf einen Eintrag führt hin, der Eintrag bleibt bis zum Haken", async ({ page }) => {
  await page.goto(`${BASE}#/personal/mail`);
  await api(page);
  const { task, from } = await pick(page);
  await injectNotice(page, "n-278-klick", task, from);
  await expect(bell(page).locator(".bell-count")).toHaveText("1", { timeout: 10_000 });
  await bell(page).click();
  await page.locator(".bell-row").first().locator(".bell-main").click();
  await expect(page).toHaveURL(new RegExp(`#/project/${task.projectId}/tasks.*${task.id}`));
  // geöffnet, nicht abgehakt: Zahl und Eintrag bleiben
  await page.waitForTimeout(600);
  await expect(bell(page).locator(".bell-count")).toHaveText("1");
  // die Aufgabe ist geöffnet (Dialog kommt mit der Ansicht des Projekts): schließen, dann die Liste
  await expect(page.getByRole("dialog", { name: task.title })).toBeVisible({ timeout: 10_000 });
  await closeDialogs(page);
  await bell(page).click();
  const row = page.locator(".bell-row", { hasText: task.title });
  await expect(row).toBeVisible();
  await expect(page.locator(".bell-empty")).toHaveCount(0);
  // Haken am Eintrag: weg
  await row.locator(".bell-ack").click();
  await expect(bell(page).locator(".bell-count")).toHaveCount(0);
  await expect(page.locator(".bell-empty")).toBeVisible();
});

test("Punkt 1/3: neue Chatnachricht steht in der Glocke und bleibt, wenn der Chat geöffnet und gelesen ist", async ({ page }) => {
  await page.goto(`${BASE}#/personal/mail`);
  await api(page);
  const { chat } = await pick(page);
  // Startpunkt der Glocke setzt die nachgeladene Glocke beim ersten Start: Nachricht erst danach
  await expect(bell(page)).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(300);
  await injectChat(page, { id: "msg-278-chat", channelId: chat.id, authorId: chat.other, text: "Kannst du kurz drüberschauen?" });
  await expect(bell(page).locator(".bell-count")).toHaveText("1", { timeout: 10_000 });
  await bell(page).click();
  const row = page.locator(".bell-row", { hasText: "Kannst du kurz drüberschauen?" });
  await expect(row).toBeVisible();
  await row.locator(".bell-main").click();
  await expect(page).toHaveURL(new RegExp(`/chat`));
  await expect(page.locator('.cht-conv .cht-msg[data-msg="msg-278-chat"]')).toBeVisible();
  // gelesen (der offene Chat markiert), aber nicht abgehakt
  await page.waitForTimeout(600);
  await expect(bell(page).locator(".bell-count")).toHaveText("1");
  await closeDialogs(page);
  await bell(page).click();
  await page.locator(".bell-panel").getByRole("button", { name: "Alle zur Kenntnis genommen" }).click();
  await expect(bell(page).locator(".bell-count")).toHaveCount(0);
});

test("Punkt 4: Titelzeile der Glocke in der Schrift der Liste, auch nach den Notizen", async ({ page }) => {
  await page.goto(`${BASE}#/company/notes`);
  await api(page);
  await expect(page.locator(".nt-nav-body")).toBeVisible({ timeout: 30_000 });
  const { task, from } = await pick(page);
  await injectNotice(page, "n-278-schrift", task, from);
  await expect(bell(page).locator(".bell-count")).toHaveText("1", { timeout: 10_000 });
  await bell(page).click();
  const row = page.locator(".bell-row").first();
  const size = (sel: string) => row.locator(sel).evaluate((el) => ({ size: parseFloat(getComputedStyle(el).fontSize), weight: Number(getComputedStyle(el).fontWeight) }));
  const head = await size(".bell-head");
  const title = await size(".bell-title");
  expect(title.size).toBe(head.size);
  expect(title.size).toBeLessThanOrEqual(14);
  expect(title.weight).toBeLessThan(600);
});

test("Punkt 2: Chat-Anhang herunterladen erscheint oben in der Liste (Beispieldaten)", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/chat");
  await composer(page).waitFor();
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(["Punktliste"], "Punkte.csv", { type: "text/csv" }));
    const target = document.querySelector(".cht-conv")!;
    target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
    target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  await expect(page.locator(".cht-composer-items .cht-file")).toContainText("Punkte.csv");
  await composer(page).press("Enter");
  const file = lastMsg(page).locator(".cht-file", { hasText: "Punkte.csv" });
  await file.hover();
  const download = page.waitForEvent("download");
  await file.getByRole("button", { name: "Herunterladen" }).click();
  expect((await download).suggestedFilename()).toBe("Punkte.csv");
  // ohne Klick sichtbar (#298, wie Edge/Chrome): Hinweis unten mit dem Dateinamen, Punkt am Aktivitäten-Knopf; die Liste
  // klappt nicht über die Unterhaltung
  await expect(page.locator(".app-toast", { hasText: "Punkte.csv" })).toBeVisible();
  const button = page.locator(".titlebar-transfers");
  await expect(button.locator(".tr-new")).toBeVisible();
  await expect(button).toHaveAttribute("aria-expanded", "false");
  // Klick: oben in der Liste, fertig; danach gilt er als angesehen
  await button.click();
  await expect(page.locator(".tr-row").first()).toContainText("Punkte.csv");
  await expect(page.locator(".tr-row").first()).toContainText("Fertig");
  await expect(button.locator(".tr-new")).toHaveCount(0);
});

test("Punkt 2: Teams-Anhang ohne geladenen Inhalt erscheint trotzdem oben (mit Grund, wenn nicht ladbar)", async ({ page }) => {
  await page.goto(`${BASE}#/personal/mail`);
  await api(page);
  const { chat } = await pick(page);
  await injectChat(page, {
    id: "msg-278-datei",
    channelId: chat.id,
    authorId: chat.other,
    text: "Plan anbei",
    attachments: [{ id: "att-278", name: "Plan-278.pdf", mime: "application/pdf", size: 2048, graph: { id: "g-278", webUrl: "https://example.invalid/plan", extra: { share: "1" } } }],
  });
  await page.goto(`${BASE}#/personal/chat/${chat.id}`);
  const file = page.locator(".cht-conv .cht-file", { hasText: "Plan-278.pdf" });
  await expect(file).toBeVisible({ timeout: 30_000 });
  await file.hover();
  await file.getByRole("button", { name: "Herunterladen" }).click();
  const button = page.locator(".titlebar-transfers");
  await expect(button).toBeVisible();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  // ohne Microsoft 365 (Prüfmandant) nicht ladbar: der Eintrag steht trotzdem da, mit Grund
  await expect(page.locator(".tr-row", { hasText: "Plan-278.pdf" })).toContainText("Inhalt nicht ladbar");
});
