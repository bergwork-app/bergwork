// Hält das Senden einer NEUEN Mail an, steht die Rückfrage in ihrer Unterhaltung. Der nächste Abgleich gibt der
// Unterhaltung die Kennung von Exchange. Die Ansicht muss mitgehen: Vorher war der Lesebereich danach leer, und
// „Nicht gesendet“ war ungesehen weg (Graph-Probe am gebauten Paket, 26.12.2026).
import { expect, test, type Page } from "@playwright/test";
import { klassisch } from "./darstellung";

test.use({ viewport: { width: 1360, height: 860 } });

const BETREFF = "Angebot Dachgeschoss";

/** neuer Entwurf in einer Unterhaltung mit eigener Kennung, Senden hat angehalten */
const anlegen = (page: Page, fehler: Record<string, unknown>) =>
  page.evaluate(async ([betreff, sendError]) => {
    const { applyExternal } = (await window.__bergworkMod("store/store")) as typeof import("../src/store/store");
    applyExternal((d) => {
      const vorlage = d.mails.find((m) => m.direction === "in" && !m.shared && m.mailboxId === d.mailboxes[0]!.id)!;
      d.mails.push({
        ...JSON.parse(JSON.stringify(vorlage)), id: "m-kennung", conversationId: "conv-eigen", direction: "out", isDraft: true, done: false, read: true, folderId: `${vorlage.mailboxId}:drafts`,
        from: vorlage.to[0] ?? vorlage.from, to: [vorlage.from], cc: [], bcc: [], subject: betreff, body: "Guten Tag,\n\nanbei das Angebot.", inReplyTo: undefined, date: new Date().toISOString(),
        internetMessageId: undefined, html: undefined, quoted: undefined, attachments: [], graph: { id: "g-kennung" }, sendError: { at: new Date().toISOString(), ...(sendError as object) },
      } as never);
    });
  }, [BETREFF, fehler] as const);

/** was der Abgleich tut (graph/map.ts): dieselbe Nachricht, Kennung von Exchange */
const abgleich = (page: Page) =>
  page.evaluate(async () => {
    const { applyExternal } = (await window.__bergworkMod("store/store")) as typeof import("../src/store/store");
    applyExternal((d) => void (d.mails.find((m) => m.id === "m-kennung")!.conversationId = "AAQkAD-von-exchange"));
  });

const oeffnen = async (page: Page, fehler: Record<string, unknown>) => {
  await page.goto("?seed=verlauf#/personal/mail");
  await expect(page.locator(".vl-row, .ml-row").first()).toBeVisible();
  await anlegen(page, fehler);
  await page.evaluate(() => (location.hash = "#/personal/mail?item=conv-eigen"));
};

for (const [was, fehler, text] of [
  ["in Outlook geändert", { text: "In Outlook geändert: Anhänge", pruefen: true }, "In Outlook geändert: Anhänge"],
  ["anderer Sendefehler", { text: "Keine Berechtigung (403)" }, "Keine Berechtigung (403)"],
  ["Ausgang unklar", { text: "Nicht sicher, ob gesendet", unklar: true, unsicher: true }, "Nicht sicher, ob gesendet"],
] as const)
  test(`Verlauf: „Nicht gesendet“ bleibt nach dem Abgleich stehen – ${was}`, async ({ page }) => {
    await oeffnen(page, fehler);
    const zeile = page.locator(".vl-failed");
    await expect(zeile).toContainText(text);
    await abgleich(page);
    await page.waitForTimeout(600); // die Seite hat den neuen Stand gezeichnet
    await expect(zeile).toHaveCount(1);
    await expect(zeile).toContainText(text);
    await expect(page).toHaveURL(/item=AAQkAD-von-exchange/);
  });

test("Klassisch: der angehaltene Entwurf bleibt nach dem Abgleich offen", async ({ page, context }) => {
  await klassisch(context);
  await oeffnen(page, { text: "In Outlook geändert: Anhänge", pruefen: true });
  const marke = page.locator(".ml-send-error-tag");
  await expect(marke).toHaveText("Nicht gesendet");
  await abgleich(page);
  await page.waitForTimeout(600);
  await expect(marke).toHaveText("Nicht gesendet");
  await expect(page).toHaveURL(/item=AAQkAD-von-exchange/);
});
