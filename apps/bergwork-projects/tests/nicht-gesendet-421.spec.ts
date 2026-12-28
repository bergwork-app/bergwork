// Eine nicht gesendete Mail steht in den Benachrichtigungen, bis sie erledigt ist – auch wenn ihre Unterhaltung nicht offen war,
// als Senden anhielt, und der Abgleich ihr inzwischen die Kennung von Exchange gegeben hat.
import { expect, test, type Page } from "@playwright/test";
import { klassisch } from "./darstellung";

const BETREFF = "Angebot Dachgeschoss";
const einspielen = (page: Page) =>
  page.evaluate(async (betreff) => {
    const { applyExternal } = (await window.__bergworkMod("store/store")) as typeof import("../src/store/store");
    applyExternal((d) => {
      const vorlage = d.mails.find((m) => m.direction === "in" && !m.shared && m.mailboxId === d.mailboxes[0]!.id)!;
      d.mails.push({
        ...JSON.parse(JSON.stringify(vorlage)), id: "m-421", conversationId: "conv-421", direction: "out", isDraft: true, done: false, read: true, folderId: `${vorlage.mailboxId}:drafts`,
        from: vorlage.to[0] ?? vorlage.from, to: [vorlage.from], cc: [], bcc: [], subject: betreff, body: "Guten Tag", inReplyTo: undefined, date: new Date().toISOString(),
        internetMessageId: undefined, html: undefined, quoted: undefined, attachments: [], graph: { id: "g-421" }, sendError: { at: new Date().toISOString(), text: "In Outlook geändert: Anhänge", pruefen: true },
      } as never);
    });
  }, BETREFF);
const aendern = (page: Page, was: Record<string, unknown>) =>
  page.evaluate(async (was) => {
    const { applyExternal } = (await window.__bergworkMod("store/store")) as typeof import("../src/store/store");
    applyExternal((d) => void Object.assign(d.mails.find((m) => m.id === "m-421")!, was));
  }, was);
const zeile = (page: Page) => page.locator(".bell-row", { hasText: BETREFF });

for (const art of ["Verlauf", "Klassisch"] as const)
  test(`${art}: Aufgaben offen, Senden hält an, Abgleich ersetzt die Kennung – über die Benachrichtigung gefunden`, async ({ page, context }) => {
    await page.setViewportSize({ width: 1360, height: 860 });
    if (art === "Klassisch") await klassisch(context);
    await page.goto("?seed=verlauf#/personal/mail");
    await expect(page.locator(".vl-row, .ml-row").first()).toBeVisible();
    await page.evaluate(() => (location.hash = "#/personal/tasks"));
    await expect(page.locator(".vl-row, .ml-row")).toHaveCount(0);
    await einspielen(page);
    await aendern(page, { conversationId: "AAQkAD-421" });
    await page.locator(".titlebar-notices").click();
    await expect(zeile(page)).toContainText("Nicht gesendet");
    await zeile(page).locator(".bell-main").click();
    await expect(page).toHaveURL(/mail\?item=AAQkAD-421/);
    await expect(page.locator(art === "Verlauf" ? ".vl-failed" : ".ml-send-error-tag")).toContainText("Nicht gesendet");
    // geöffnet ist nicht erledigt; gesendet bzw. gelöscht nimmt den Eintrag weg
    await page.locator(".titlebar-notices").click();
    await expect(zeile(page)).toHaveCount(1);
    await aendern(page, { folderId: "x:trash" });
    await expect(zeile(page)).toHaveCount(0);
  });
