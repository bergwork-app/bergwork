// #285 (Rückmeldung 30.11.2026: die Ausrufezeichen sitzen unschön und werden beim Darüberfahren nicht zum Haken): ein Element überall – !, beim Überfahren der Haken, Klick nimmt zur Kenntnis; in der Glocke auf der
// ersten Zeile, in der Mailliste bündig vor der Zeit.
import { expect, test, type Locator, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

type Mail = Record<string, unknown> & { id: string; mailboxId: string; conversationId: string };
type S = { me: string; mailboxes: { id: string; kind: string; ownerId?: string }[]; mails: Mail[] };
type Api = { store: { getState(): S; applyExternal(fn: (d: S) => void): void } };
const BASE = "?seed=gross&e2e=1";
const api = (page: Page) => expect.poll(() => page.evaluate(() => !!(window as unknown as { __bergworkTest?: Api }).__bergworkTest), { timeout: 90_000 }).toBe(true);
const bell = (page: Page) => page.locator(".titlebar-notices");

/** neue ungelesene Mail im eigenen Posteingang (nach dem Startpunkt der Glocke) */
async function injectMail(page: Page, subject: string) {
  await expect(bell(page)).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(300);
  return page.evaluate((subject) => {
    const t = (window as unknown as { __bergworkTest: Api }).__bergworkTest;
    const s = t.store.getState();
    const own = s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!;
    const conv = "conv-285-e2e";
    t.store.applyExternal((d) => {
      d.mails.push({ id: "m-285-e2e", mailboxId: own.id, folderId: `${own.id}:inbox`, conversationId: conv, direction: "in", from: { name: "Kunde Beispiel", email: "kunde@example.invalid" }, to: [], cc: [], subject, body: "Bitte um Rückmeldung.", date: new Date().toISOString(), read: false, done: false, flagged: false, attachments: [], internetMessageId: "<e2e-285@example.invalid>" });
    });
    return conv;
  }, subject);
}

const box = async (l: Locator) => (await l.boundingBox())!;

/** ! → beim Überfahren Haken */
async function hoverTick(flag: Locator) {
  await expect(flag.locator(".notice-flag-bang")).toBeVisible();
  await expect(flag.locator(".notice-flag-tick")).toBeHidden();
  await flag.hover();
  await expect(flag.locator(".notice-flag-tick")).toBeVisible();
  await expect(flag.locator(".notice-flag-bang")).toBeHidden();
}

test("Glocke: ! auf der ersten Zeile, beim Überfahren der Haken, Klick nimmt zur Kenntnis", async ({ page }) => {
  await page.goto(`${BASE}#/personal/files`);
  await api(page);
  await injectMail(page, "Angebot Lageplan 285");
  await expect(bell(page).locator(".bell-count")).toHaveText("1", { timeout: 10_000 });
  await bell(page).click();
  const row = page.locator(".bell-row", { hasText: "Angebot Lageplan 285" });
  const flag = row.locator(".bell-ack");
  // auf der Höhe der ersten Zeile (wie das Symbol links), nicht darüber oder darunter
  const f = await box(flag);
  const head = await box(row.locator(".bell-head"));
  expect(Math.abs(f.y + f.height / 2 - (head.y + head.height / 2))).toBeLessThanOrEqual(3);
  await hoverTick(flag);
  await flag.click();
  await expect(bell(page).locator(".bell-count")).toHaveCount(0);
});

test("Mailliste: ! bündig vor der Zeit, beim Überfahren der Haken, Klick nimmt zur Kenntnis, Mail bleibt ungelesen", async ({ page }) => {
  await page.goto(`${BASE}#/personal/mail`);
  await api(page);
  const conv = await injectMail(page, "Angebot Lageplan 285");
  await expect(bell(page).locator(".bell-count")).toHaveText("1", { timeout: 10_000 });
  const row = page.locator(`[data-conv="${conv}"]`);
  await expect(row).toBeVisible({ timeout: 10_000 });
  const flag = row.locator(".notice-flag");
  const time = row.locator(".vl-row-time, .ml-row-time").first();
  const f = await box(flag);
  const t = await box(time);
  // gleiche Zeile wie die Zeit, direkt davor
  expect(Math.abs(f.y + f.height / 2 - (t.y + t.height / 2))).toBeLessThanOrEqual(3);
  expect(f.x + f.width).toBeLessThanOrEqual(t.x);
  expect(t.x - (f.x + f.width)).toBeLessThanOrEqual(12);
  await hoverTick(flag);
  await flag.click();
  await expect(bell(page).locator(".bell-count")).toHaveCount(0);
  await expect(row.locator(".notice-flag")).toHaveCount(0);
  // nur zur Kenntnis genommen, nicht geöffnet: Mail bleibt ungelesen, keine Auswahl
  await expect(row).toHaveClass(/is-unread/);
  await expect(row).not.toHaveClass(/is-selected/);
});

test("Projektzeile: ! vor der Zahl, Haken beim Überfahren; Klick nimmt auch neue Mail zur Kenntnis (nicht nur Kollegen)", async ({ page }) => {
  await page.goto(`${BASE}#/personal/files`);
  await api(page);
  await expect(page.locator(".project-row").first()).toBeVisible();
  await expect(bell(page)).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(300);
  const shown = await page.locator(".project-row").evaluateAll((rows) => rows.map((r) => r.getAttribute("data-project")));
  const pid = await page.evaluate((shown) => {
    const t = (window as unknown as { __bergworkTest: Api }).__bergworkTest;
    const s = t.store.getState() as S & { projects: { id: string }[]; conversations: Record<string, string> };
    const pid = shown.find((id) => s.projects.some((p) => p.id === id))!;
    const own = s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!;
    t.store.applyExternal((d) => {
      (d as unknown as { conversations: Record<string, string> }).conversations["conv-285-p"] = pid;
      d.mails.push({ id: "m-285-p", mailboxId: own.id, folderId: `${own.id}:inbox`, conversationId: "conv-285-p", direction: "in", from: { name: "Kunde Beispiel", email: "kunde@example.invalid" }, to: [], cc: [], subject: "Lageplan 285", body: "", date: new Date().toISOString(), read: false, done: false, flagged: false, attachments: [], internetMessageId: "<e2e-285-p@example.invalid>" });
    });
    return pid;
  }, shown);
  await expect(bell(page).locator(".bell-count")).toHaveText("1", { timeout: 10_000 });
  const row = page.locator(`.project-row[data-project="${pid}"]`);
  const flag = row.locator(".notice-flag");
  // direkt vor der Zahl, auf einer Höhe
  const count = row.locator(".project-open, .project-next").first();
  if (await count.count()) {
    const f = await box(flag);
    const c = await box(count);
    expect(Math.abs(f.y + f.height / 2 - (c.y + c.height / 2))).toBeLessThanOrEqual(3);
    expect(f.x + f.width).toBeLessThanOrEqual(c.x + 1);
  }
  await hoverTick(flag);
  await flag.click();
  await expect(row.locator(".notice-flag")).toHaveCount(0);
  await expect(bell(page).locator(".bell-count")).toHaveCount(0);
});
