// #297 (Rückmeldung 03.12.2026: Links aus der App heraus öffnen sich nicht): ein Klick auf eine Web-Adresse
// erreicht auf jeder Oberfläche die eine Öffnen-Stelle (src/platform/external-link.ts → platform.openUrl; im Browser
// window.open, in der App der Systembrowser) – Mail (Verlauf hell und dunkel, klassisch im iframe), Chat, Notiz,
// Aufgabe, Projekt-Eigenschaft und Termin. Die App selbst navigiert dabei nie weg. Markierter Linktext bleibt kopierbar.
import { expect, test, type Page } from "@playwright/test";
import { myInboxConversation, opened, read, patch, projectPage, recordOpens, seedSaved } from "./links-helfer";

test.use({ viewport: { width: 1440, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
test.describe.configure({ timeout: 120_000 });
test.beforeEach(({ page }) => page.setDefaultTimeout(45_000));

const URL = "https://example.org/plan-297?x=1";

async function expectOpened(page: Page, url = URL) {
  await expect.poll(() => opened(page)).toEqual([url]);
  // die App bleibt, wo sie ist
  expect(page.url()).toContain("/projects/");
}

const HTML = `<html><body><p>Hallo,</p><p>die Pläne liegen <a href="${URL}">auf der Projektseite</a>.</p></body></html>`;

/** Eine Mail im persönlichen Posteingang bekommt HTML mit Link; liefert ihre Unterhaltung */
async function mailWithHtml(page: Page) {
  await seedSaved(page);
  const conv = await myInboxConversation(page);
  await patch(page, "for (const m of s.mails) if (m.conversationId === arg.conv) m.html = arg.html;", { conv, html: HTML });
  return conv;
}

for (const scheme of ["light", "dark"] as const)
  test.describe(() => {
    test.use({ colorScheme: scheme });
    test(`Mail (Verlauf, ${scheme === "dark" ? "dunkel" : "hell"}): Klick auf Link im HTML öffnet die Adresse`, async ({ page }) => {
      await recordOpens(page);
      const conv = await mailWithHtml(page);
      await page.goto(`#/personal/mail?item=${conv}`);
      await page.reload();
      const link = page.locator(".vl-html").locator("a", { hasText: "auf der Projektseite" }).first();
      await expect(link).toBeVisible({ timeout: 15_000 });
      await link.click();
      await expectOpened(page);
    });
  });

// Beispieldaten: lokale HTML-Mail zeigt die klassische Ansicht direkt im Lesebereich (echte Mails im iframe:
// tests/links-graph-297.spec.ts)
test("Mail (klassisch): Klick auf Link im HTML öffnet die Adresse", async ({ page, context }) => {
  await context.addInitScript(() => {
    try {
      if (localStorage.getItem("mail:layoutStart") === null) localStorage.setItem("mail:layoutStart", JSON.stringify("classic"));
    } catch {
      /* Standard */
    }
  });
  await recordOpens(page);
  // alle eingehenden Mails des eigenen Postfachs bekommen das HTML: welche zuoberst steht, ist egal
  await seedSaved(page);
  await patch(page, "for (const m of s.mails) if (m.direction === 'in' && m.mailboxId === 'mb-alex') m.html = arg;", HTML);
  await page.goto("#/personal/mail");
  await page.reload();
  // klassisch öffnet die Unterhaltung per Klick auf die Zeile (wie in Outlook)
  await page.locator(".ml-row").first().click();
  const link = page.locator(".ml-msg:not(.is-collapsed) a", { hasText: "auf der Projektseite" }).first();
  await expect(link).toBeVisible({ timeout: 15_000 });
  await link.click();
  await expectOpened(page);
});

test("Chat: Web-Adresse in einer Nachricht öffnet", async ({ page }) => {
  await recordOpens(page);
  await page.goto("#/personal/chat?item=chat-jana");
  const composer = page.locator(".cht-conv .cht-composer textarea");
  await composer.fill(`Plan: ${URL}`);
  await composer.press("Enter");
  const link = page.locator(".cht-conv a.cht-link", { hasText: "example.org" }).last();
  await expect(link).toBeVisible();
  await link.click();
  await expectOpened(page);
});

test("Notiz: Link in einer Notizseite öffnet", async ({ page }) => {
  await recordOpens(page);
  await seedSaved(page);
  const where = await projectPage(page);
  await patch(page, "const p = s.pages.find((x) => x.id === arg.id); p.blocks.unshift({ id: 'b-297', type: 'text', text: 'Pläne: ' + arg.url, runs: [{ text: 'Pläne: ' }, { text: 'Projektseite', href: arg.url }] }, { id: 'b-297b', type: 'text', text: 'roh ' + arg.url });", { id: where.id, url: URL });
  await page.goto(`#/project/${where.projectId}/notes?item=${where.id}`);
  await page.reload();
  const link = page.getByRole("link", { name: "Projektseite" }).first();
  await expect(link).toBeVisible({ timeout: 15_000 });
  await link.click();
  await expectOpened(page);
});

test("Aufgabe: Link in den Notizen öffnet (Vorschau und Karte)", async ({ page }) => {
  await recordOpens(page);
  await page.goto("#/project/p-sonnenhain/tasks");
  await page.locator(".tk-card").first().click();
  const peek = page.locator(".app-cpeek");
  const field = peek.locator("textarea.tk-notes");
  await field.click();
  await field.fill(`Siehe ${URL}`);
  await field.press("Control+Enter");
  const link = peek.locator(".tk-notes.is-display a.loc-link");
  await expect(link).toBeVisible();
  await link.click();
  await expectOpened(page);
  // Klick auf den Link öffnet nicht das Eingabefeld
  await expect(peek.locator("textarea.tk-notes")).toHaveCount(0);
});

test("Projekt-Eigenschaft: Web-Adresse als Wert ist ein Link und öffnet; Klick daneben bearbeitet", async ({ page }) => {
  await recordOpens(page);
  await seedSaved(page);
  await patch(page, "const p = s.projects.find((x) => x.id === 'p-sonnenhain'); p.variables.push({ key: 'portal', label: 'Portal', type: 'text', value: arg });", URL);
  await page.goto("#/project/p-sonnenhain/files");
  await page.reload();
  await page.getByRole("button", { name: "Eigenschaften", exact: true }).first().click();
  const peek = page.locator(".project-peek");
  const link = peek.getByRole("link", { name: URL });
  await expect(link).toBeVisible();
  await link.click();
  await expectOpened(page);
  const field = peek.locator('input[aria-label="Portal"], textarea[aria-label="Portal"]');
  await expect(field).toHaveCount(0);
  // Klick neben den Link: bearbeiten wie jedes Feld
  // rechts neben dem Link (der Wert ist ganz Link)
  const shown = peek.locator(".prop-input.is-display");
  const w = (await shown.boundingBox())!;
  const l = (await link.boundingBox())!;
  expect(w.x + w.width - (l.x + l.width)).toBeGreaterThan(20);
  await shown.click({ position: { x: w.width - 3, y: w.height / 2 } });
  await expect(field).toBeFocused();
});

test("Termin: Link in der Beschreibung öffnet", async ({ page }) => {
  await recordOpens(page);
  await seedSaved(page);
  const id = await read<string>(page, "return s.events.find((e) => !e.projectId).id;");
  await patch(page, "s.events.find((e) => e.id === arg.id).description = 'Treffpunkt: ' + arg.url;", { id, url: URL });
  await page.goto(`#/personal/calendar?item=${id}`);
  await page.reload();
  const link = page.locator(".cal-notes a.loc-link");
  await expect(link).toBeVisible({ timeout: 15_000 });
  await link.click();
  await expectOpened(page);
});

// Markieren wie im Browser, in Teams und Outlook: die Markierung beginnt im Text vor dem Link und läuft über ihn (in einem
// Link selbst beginnt Ziehen nie eine Markierung). Loslassen öffnet nichts und schaltet nicht ins Eingabefeld; Strg C
// kopiert genau das Markierte.
test("Markierter Text samt Link lässt sich kopieren (Aufgaben-Notiz)", async ({ page }) => {
  await recordOpens(page);
  await page.goto("#/project/p-sonnenhain/tasks");
  await page.locator(".tk-card").first().click();
  const peek = page.locator(".app-cpeek");
  const field = peek.locator("textarea.tk-notes");
  await field.click();
  await field.fill(`Siehe ${URL} bitte`);
  await field.press("Control+Enter");
  const shown = peek.locator(".tk-notes.is-display");
  const link = shown.locator("a.loc-link");
  await expect(link).toBeVisible();
  const from = (await shown.boundingBox())!;
  const box = (await link.boundingBox())!;
  await page.mouse.move(from.x + 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 });
  await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  const selected = await page.evaluate(() => getSelection()?.toString() ?? "");
  expect(selected).toContain(URL);
  await expect(shown).toBeVisible();
  await expect(field).toHaveCount(0);
  await page.keyboard.press("Control+c");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(selected);
  expect(await opened(page)).toEqual([]);
});
