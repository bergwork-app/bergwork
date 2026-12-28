// Exchange ersetzt die Kennung der Unterhaltung, während jemand darin schreibt oder gerade woanders ist: Text, Cursor und
// Ansicht bleiben. Vorher baute sich die Leseansicht neu auf, der Cursor sprang an den Anfang oder das Feld war leer.
import { expect, test, type Page } from "@playwright/test";
import { klassisch } from "./darstellung";

test.use({ viewport: { width: 1360, height: 860 } });

/** eigene neue Mail in einer Unterhaltung mit eigener Kennung: angehalten (Entwurf) oder gesendet */
async function offen(page: Page, gesendet = false) {
  await page.goto("?seed=verlauf#/personal/mail");
  await expect(page.locator(".vl-row, .ml-row").first()).toBeVisible();
  await page.evaluate(async (gesendet) => {
    const { applyExternal } = (await window.__bergworkMod("store/store")) as typeof import("../src/store/store");
    applyExternal((d) => {
      const v = d.mails.find((m) => m.direction === "in" && !m.shared && m.mailboxId === d.mailboxes[0]!.id)!;
      d.mails.push({
        ...JSON.parse(JSON.stringify(v)), id: "m-421", conversationId: "conv-eigen", direction: "out", isDraft: !gesendet, done: false, read: true, folderId: `${v.mailboxId}:${gesendet ? "sent" : "drafts"}`,
        from: v.to[0] ?? v.from, to: [v.from], cc: [], bcc: [], subject: "Angebot Dachgeschoss", body: "Guten Tag", html: "<p>Guten Tag</p>", inReplyTo: undefined, date: new Date().toISOString(),
        internetMessageId: undefined, quoted: undefined, attachments: [], graph: { id: "g-421" }, ...(gesendet ? {} : { sendError: { at: new Date().toISOString(), text: "In Outlook geändert: Anhänge", pruefen: true } }),
      } as never);
    });
    location.hash = "#/personal/mail?item=conv-eigen";
  }, gesendet);
}
/** wie der Abgleich (graph/map.ts) */
const wechsel = (page: Page) =>
  page.evaluate(async () => {
    const { applyExternal } = (await window.__bergworkMod("store/store")) as typeof import("../src/store/store");
    const { ziehUm } = (await window.__bergworkMod("domain/kennung-umzug")) as typeof import("../src/domain/kennung-umzug");
    applyExternal((d) => {
      const m = d.mails.find((x) => x.id === "m-421")!;
      ziehUm(d, m, "AAQ-neu");
      m.conversationId = "AAQ-neu";
    });
  });
const inUnterhaltung = (page: Page, conv: string) =>
  page.evaluate(async (conv) => {
    const { getState } = (await window.__bergworkMod("store/store")) as typeof import("../src/store/store");
    return getState().mails.filter((m) => m.conversationId === conv).map((m) => m.body.split("\n")[0]);
  }, conv);

for (const pause of [0, 800])
  test(`Klassisch: im Entwurf weitertippen, Wechsel ${pause ? "nach dem Speichern" : "mitten im Satz"}`, async ({ page, context }) => {
    await klassisch(context);
    await offen(page);
    const feld = page.locator(".ml-rich").first();
    await feld.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" eins zwei");
    await page.waitForTimeout(pause);
    await wechsel(page);
    await expect(page).toHaveURL(/item=AAQ-neu/);
    await page.keyboard.type(" re drei");
    await expect(feld).toHaveText("Guten Tag eins zwei re drei");
    await expect.poll(() => inUnterhaltung(page, "AAQ-neu")).toEqual(["Guten Tag eins zwei re drei"]);
    expect(await inUnterhaltung(page, "conv-eigen")).toEqual([]);
  });

for (const pause of [0, 800])
  test(`Verlauf: Antwort unter der eigenen Mail weitertippen, Wechsel ${pause ? "nach dem Speichern" : "mitten im Satz"}`, async ({ page }) => {
    await offen(page, true);
    const feld = page.locator(".vl-reply .ml-rich");
    await feld.click();
    await page.keyboard.type("Nachtrag eins");
    await page.waitForTimeout(pause);
    await wechsel(page);
    await expect(page).toHaveURL(/item=AAQ-neu/);
    await page.keyboard.type(" re zwei");
    await expect(feld).toContainText("Nachtrag eins re zwei");
    await expect.poll(() => inUnterhaltung(page, "AAQ-neu")).toEqual(["Guten Tag", "Nachtrag eins re zwei"]);
    expect(await inUnterhaltung(page, "conv-eigen")).toEqual([]);
  });

for (const [geraet, viewport] of [["Schreibtisch", { width: 1360, height: 860 }], ["Handy", { width: 390, height: 844 }]] as const)
  test(`${geraet}: Wechsel, während ein anderer Reiter offen ist; zurück steht die Mail da`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await offen(page);
    await expect(page.locator(".vl-failed")).toBeVisible();
    await page.evaluate(() => void (location.hash = "#/personal/tasks"));
    await expect(page.locator(".vl-failed")).toHaveCount(0);
    await wechsel(page);
    await page.goBack();
    await expect(page.locator(".vl-failed")).toContainText("In Outlook geändert");
    await expect(page).toHaveURL(/item=AAQ-neu/);
  });
