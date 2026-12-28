// #297, OneNote (Rückmeldung 03.12.2026 nach Rückmeldung: OneNote-Links funktionieren nicht): Links aus „Link zu Seite kopieren“ –
// Web-Form mit `wd=target(Abschnitt.one|GUID/Seitentitel|GUID/)` und `onenote:`-Form mit `#Seitentitel&…&end`, mit
// Umlauten, Leerzeichen, Klammern, `|`, `{}` und `#` – werden in Chat, Notiz, Aufgabe, Mail und Projekt-Eigenschaft
// als genau EIN ganzer Link erkannt und byte-gleich an die Öffnen-Stelle gegeben: `onenote:` an die OneNote-App (Web:
// Link mit dem Schema), `https` an den Browser (window.open). Zwei eingefügte Zeilen bleiben zwei Links.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { ONENOTE_APP, ONENOTE_APP_PERSONAL, ONENOTE_PASTE, ONENOTE_WEB, ONENOTE_WEB_LIVE } from "../src/testing/onenote-links";
import { myInboxConversation, opened, patch, projectPage, recordOpens, seedSaved } from "./links-helfer";

test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 120_000 });
test.beforeEach(async ({ page }) => {
  page.setDefaultTimeout(45_000);
  await recordOpens(page);
});

/** Beide Links der eingefügten OneNote-Zeilen anklicken: genau diese beiden Adressen, byte-gleich, in dieser Reihenfolge */
async function clickBoth(page: Page, scope: Locator) {
  const web = scope.locator("a", { hasText: "Doc.aspx" });
  const app = scope.locator("a", { hasText: "onenote:https" });
  await expect(web).toHaveCount(1);
  await expect(app).toHaveCount(1);
  // der ganze Link ist ein Link (nicht am ersten Leerzeichen abgeschnitten)
  await expect(web).toHaveText(ONENOTE_WEB);
  await expect(app).toHaveText(ONENOTE_APP);
  await web.click();
  await expect.poll(() => opened(page)).toEqual([ONENOTE_WEB]);
  await app.click();
  await expect.poll(() => opened(page)).toEqual([ONENOTE_WEB, ONENOTE_APP]);
  expect(page.url()).toContain("/projects/");
}

test("Chat: eingefügte OneNote-Zeilen sind zwei ganze Links und öffnen byte-gleich", async ({ page }) => {
  await page.goto("#/personal/chat?item=chat-jana");
  const composer = page.locator(".cht-conv .cht-composer textarea");
  await composer.fill(`Protokoll Ortstermin:\n${ONENOTE_PASTE}`);
  await composer.press("Enter");
  const msg = page.locator(".cht-msg").filter({ hasText: "Protokoll Ortstermin" }).last();
  await clickBoth(page, msg);
});

test("Aufgabe: OneNote-Zeilen in den Notizen öffnen byte-gleich", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/tasks");
  await page.locator(".tk-card").first().click();
  const peek = page.locator(".app-cpeek");
  const field = peek.locator("textarea.tk-notes");
  await field.click();
  await field.fill(`Notizen vom Termin:\n${ONENOTE_PASTE}`);
  await field.press("Control+Enter");
  await clickBoth(page, peek.locator(".tk-notes.is-display"));
});

test("Notiz: OneNote-Zeilen im Text und ein Link mit eigenem Text öffnen byte-gleich", async ({ page }) => {
  await seedSaved(page);
  const where = await projectPage(page);
  await patch(
    page,
    "const p = s.pages.find((x) => x.id === arg.id); p.blocks.unshift({ id: 'b-297a', type: 'text', text: arg.paste }, { id: 'b-297b', type: 'text', text: 'Übergabe', runs: [{ text: 'Siehe ' }, { text: 'Übergabe Tor 2', href: arg.personal }] });",
    { id: where.id, paste: ONENOTE_PASTE, personal: ONENOTE_APP_PERSONAL },
  );
  await page.goto(`#/project/${where.projectId}/notes?item=${where.id}`);
  await page.reload();
  const pageView = page.locator("main, .app-main").first();
  await clickBoth(page, pageView);
  await pageView.getByRole("link", { name: "Übergabe Tor 2" }).click();
  await expect.poll(() => opened(page)).toEqual([ONENOTE_WEB, ONENOTE_APP, ONENOTE_APP_PERSONAL]);
});

test("Mail (HTML): OneNote-Links in href öffnen byte-gleich", async ({ page }) => {
  await seedSaved(page);
  const conv = await myInboxConversation(page);
  const attr = (u: string) => u.replace(/&/g, "&amp;");
  const html = `<html><body><p>Hallo,</p><p><a href="${attr(ONENOTE_WEB)}">Ortstermin (Web)</a></p><p><a href="${attr(ONENOTE_APP)}">Ortstermin (OneNote)</a></p></body></html>`;
  await patch(page, "for (const m of s.mails) if (m.conversationId === arg.conv) m.html = arg.html;", { conv, html });
  await page.goto(`#/personal/mail?item=${conv}`);
  await page.reload();
  const body = page.locator(".vl-html").filter({ hasText: "Ortstermin (Web)" }).first();
  await body.locator("a", { hasText: "Ortstermin (Web)" }).click();
  await expect.poll(() => opened(page)).toEqual([ONENOTE_WEB]);
  await body.locator("a", { hasText: "Ortstermin (OneNote)" }).click();
  await expect.poll(() => opened(page)).toEqual([ONENOTE_WEB, ONENOTE_APP]);
});

test("Mail (Text): eingefügte OneNote-Zeilen im Text öffnen byte-gleich", async ({ page }) => {
  await seedSaved(page);
  const conv = await myInboxConversation(page);
  await patch(page, "for (const m of s.mails) if (m.conversationId === arg.conv) { delete m.html; m.body = 'Hallo,\\n\\nhier die Seite:\\n' + arg.paste + '\\n\\nGruß'; }", { conv, paste: ONENOTE_PASTE });
  await page.goto(`#/personal/mail?item=${conv}`);
  await page.reload();
  const text = page.locator(".vl-view, .ml-reader").filter({ hasText: "hier die Seite" }).first();
  await clickBoth(page, text);
});

test("Projekt-Eigenschaft: OneNote-Link als Wert öffnet byte-gleich", async ({ page }) => {
  await seedSaved(page);
  await patch(page, "s.projects.find((x) => x.id === 'p-sonnenhain').variables.push({ key: 'notizbuch', label: 'Notizbuch', type: 'text', value: arg });", ONENOTE_WEB_LIVE);
  await page.goto("#/project/p-sonnenhain/files");
  await page.reload();
  await page.getByRole("button", { name: "Eigenschaften", exact: true }).first().click();
  const link = page.locator(".project-peek a", { hasText: "onenoteframe.aspx" });
  await expect(link).toHaveText(ONENOTE_WEB_LIVE);
  await link.click();
  await expect.poll(() => opened(page)).toEqual([ONENOTE_WEB_LIVE]);
});

// Rückmeldung 03.12.2026 (Sicherheit): fremder Inhalt darf nie per Klick Word mit fremder Datei oder den OneDrive-Abgleich
// starten – `ms-word:`/`odopen:` in einer empfangenen Mail und im Notiztext sind kein Link und öffnen nichts;
// `onenote:` und `https` gehen weiter.
const WORD = "ms-word:ofe|u|https://fremd.example/Rechnung.docm";
const ODOPEN = "odopen://sync/?siteId=1&webUrl=https://fremd.example/x";

test("Mail (HTML) von außen: ms-word:/odopen: sind kein Link, OneNote und https öffnen", async ({ page }) => {
  await seedSaved(page);
  const conv = await myInboxConversation(page);
  const attr = (u: string) => u.replace(/&/g, "&amp;");
  const html = `<html><body><p><a href="${attr(WORD)}">Rechnung (Word)</a></p><p><a href="${attr(ODOPEN)}">Ordner synchronisieren</a></p><p><a href="${attr(ONENOTE_APP)}">Ortstermin (OneNote)</a></p><p><a href="https://example.org/plan">Plan (Web)</a></p></body></html>`;
  await patch(page, "for (const m of s.mails) if (m.conversationId === arg.conv) m.html = arg.html;", { conv, html });
  await page.goto(`#/personal/mail?item=${conv}`);
  await page.reload();
  const body = page.locator(".vl-html").filter({ hasText: "Rechnung (Word)" }).first();
  await expect(body.locator("a", { hasText: "Plan (Web)" })).toBeVisible();
  // Programm-Schemata: kein href, Klick öffnet nichts
  await expect(body.locator("a[href]", { hasText: "Rechnung (Word)" })).toHaveCount(0);
  await expect(body.locator("a[href]", { hasText: "Ordner synchronisieren" })).toHaveCount(0);
  await body.getByText("Rechnung (Word)").click();
  await body.getByText("Ordner synchronisieren").click();
  await body.locator("a", { hasText: "Ortstermin (OneNote)" }).click();
  await body.locator("a", { hasText: "Plan (Web)" }).click();
  await expect.poll(() => opened(page)).toEqual([ONENOTE_APP, "https://example.org/plan"]);
});

test("Notiz von außen: ms-word:/odopen: im Text sind kein Link, OneNote und https öffnen", async ({ page }) => {
  await seedSaved(page);
  const where = await projectPage(page);
  await patch(
    page,
    "const p = s.pages.find((x) => x.id === arg.id); p.blocks.unshift({ id: 'b-297w', type: 'text', text: 'Rechnung: ' + arg.word }, { id: 'b-297o', type: 'text', text: 'Abgleich: ' + arg.odopen }, { id: 'b-297r', type: 'text', text: 'Link', runs: [{ text: 'Word-Link ', href: arg.word }] }, { id: 'b-297n', type: 'text', text: arg.one + '\\nhttps://example.org/plan' });",
    { id: where.id, word: WORD, odopen: ODOPEN, one: ONENOTE_APP },
  );
  await page.goto(`#/project/${where.projectId}/notes?item=${where.id}`);
  await page.reload();
  const view = page.locator("main, .app-main").first();
  await expect(view.getByText("Rechnung:", { exact: false }).first()).toBeVisible();
  await expect(view.locator('a[href^="ms-word"], a[href^="odopen"]')).toHaveCount(0);
  await expect(view.locator("a", { hasText: "fremd.example" })).toHaveCount(0);
  await view.getByText("Word-Link").first().click();
  await view.locator("a", { hasText: "onenote:https" }).click();
  await view.locator("a", { hasText: "https://example.org/plan" }).click();
  await expect.poll(() => opened(page)).toEqual([ONENOTE_APP, "https://example.org/plan"]);
});
