// Rückmeldung: Kopieren und Einfügen übernimmt Links und Bilder der Signatur nicht, 27.11.:
// in die Signatur lassen sich keine Bilder einfügen): Signatur-Dialog mit demselben Editor wie der Mailtext.
// Einfügen wie aus Outlook klassisch (Bild als lokale Datei, Inhalt im RTF-Teil der Zwischenablage), Link und Fett
// bleiben, die Signatur ersetzt die im offenen Entwurf, die gesendete Mail trägt das Bild als eingebettetes cid-Bild.
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

async function openReply(page: Page) {
  await page.goto("#/project/p-sonnenhain/mail");
  await page.locator(".tabbar").waitFor();
  await page.locator(".ml-row").filter({ hasText: "Abstandsflächen" }).first().click();
  await expect(page.locator(".ml-reader .ml-thread").first()).toBeVisible();
  await page.keyboard.press("r");
  return page.locator("[data-composer]").first();
}

test("Signatur aus Outlook einfügen: Link, Fett und Bild bleiben, Mail geht mit eingebettetem Bild", { tag: "@critical" }, async ({ page }) => {
  const composer = await openReply(page);
  await composer.getByRole("button", { name: "Signatur bearbeiten" }).click();
  const dialog = page.getByRole("dialog");
  const editor = dialog.getByRole("textbox", { name: /Signatur für/ });
  await expect(editor).toBeVisible();
  // kein Erklärtext im Dialog
  await expect(dialog).not.toContainText("Outlook gibt");
  await expect(dialog.getByRole("button", { name: "Bild einfügen" })).toBeVisible();

  await editor.press("Control+a");
  await editor.press("Delete");
  await editor.evaluate((el, png) => {
    const hex = Array.from(atob(png), (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
    const html = `<html><body><!--StartFragment--><p class=MsoNormal><b>Max Beispiel</b></p><p class=MsoNormal><a href="https://beispiel-vermessung.example/">beispiel-vermessung.example</a></p><p class=MsoNormal><img width=120 src="file:///C:/Users/X/AppData/Local/Temp/msohtmlclip1/01/clip_image001.png" alt="Logo"></p><!--EndFragment--></body></html>`;
    const rtf = `{\\rtf1{\\*\\shppict{\\pict\\picw1\\pich1\\pngblip ${hex}}}}`;
    const dt = new DataTransfer();
    dt.setData("text/html", html);
    dt.setData("text/rtf", rtf);
    dt.setData("text/plain", "Max Beispiel");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, PNG_B64);
  await expect(editor.locator("b")).toHaveText("Max Beispiel");
  await expect(editor.locator('a[href="https://beispiel-vermessung.example/"]')).toHaveCount(1);
  await expect(editor.locator("img")).toHaveCount(1);
  await expect(editor.locator("img")).toHaveAttribute("src", /^data:image\/png;base64,/);
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // offener Entwurf: neue Signatur statt der alten, Bild eingebettet (keine Anhang-Kachel)
  const text = composer.getByRole("textbox", { name: "Nachricht", exact: true });
  await expect(text.locator("b")).toHaveText("Max Beispiel");
  await expect(text.locator("img")).toHaveCount(1);
  await expect(text.locator('a[href="https://beispiel-vermessung.example/"]')).toHaveCount(1);
  await expect(composer.locator(".ml-atts")).toHaveCount(0);

  await text.press("Control+Home");
  await text.pressSequentially("Danke!");
  await page.keyboard.press("Control+Enter");
  await expect(page.locator("[data-composer]")).toHaveCount(0);
  const sent = await page.evaluate(async () => {
    const store = await window.__bergworkMod("store/store");
    const s = store.getState() as { mails: { subject: string; isDraft?: boolean; direction: string; html?: string; attachments: { inline?: boolean; contentId?: string; content?: { type: string; key?: string } }[] }[] };
    const m = s.mails.filter((x) => x.direction === "out" && !x.isDraft && /Abstandsflächen/.test(x.subject)).at(-1)!;
    return { html: m.html ?? "", inline: m.attachments.filter((a) => a.inline).map((a) => ({ cid: a.contentId ?? "", key: a.content?.key ?? "" })) };
  });
  expect(sent.html).toContain("Danke!");
  expect(sent.html).toContain('<div id="Signature">');
  expect(sent.html).toContain('href="https://beispiel-vermessung.example/"');
  expect(sent.inline).toHaveLength(1);
  expect(sent.inline[0]!.key).toMatch(/^sig-/);
  expect(sent.html.split(`cid:${sent.inline[0]!.cid}`).length - 1).toBe(1);
  expect(sent.html).not.toContain("data:image");

  // nächste Mail bekommt dieselbe Signatur samt Bild
  const next = await openReply(page);
  const nextText = next.getByRole("textbox", { name: "Nachricht", exact: true });
  await expect(nextText.locator("img")).toHaveCount(1);
  await expect(nextText.locator("img")).toHaveAttribute("src", /^blob:/);
  await expect(nextText.locator('a[href="https://beispiel-vermessung.example/"]')).toHaveCount(1);
});
