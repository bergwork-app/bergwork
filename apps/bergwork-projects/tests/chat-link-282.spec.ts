// #282 (Rückmeldung 30.11.2026: ein OneNote-Link im Chat erscheint nur als Text, nicht anklickbar): Link mit eigenem Text in
// einer Chatnachricht ist ein klickbarer Link mit dem richtigen Ziel; OneNote-Ziele gehen an die OneNote-App,
// javascript: bleibt Text. Text der Nachricht wie nach dem Abgleich gespeichert (graph/chat-content.ts).
import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 1360, height: 860 } });

const APP = "onenote:https://contoso.sharepoint.com/sites/A/SiteAssets/Notizen/Termine.one#Montag&section-id={1A}&page-id={2B}&end";
const WEB = "https://contoso.sharepoint.com/sites/A/_layouts/15/Doc.aspx?sourcedoc={9C}&action=edit";

test("OneNote-Link im Chat: klickbar, Ziel stimmt, öffnet die App", async ({ page }) => {
  await page.goto("#/personal/chat?item=chat-jana");
  const composer = page.locator(".cht-conv .cht-composer textarea");
  await composer.fill("Start");
  await composer.press("Enter");
  await page.waitForFunction(() => !!localStorage.getItem("bergwork-projects:v3"));
  await page.evaluate(
    ([app, web]) => {
      const key = "bergwork-projects:v3";
      const s = JSON.parse(localStorage.getItem(key)!);
      s.chat.push({ id: "ln-1", channelId: "chat-jana", authorId: "u-jana", at: new Date().toISOString(), reactions: [], text: `Notizen: [Termine](${web}) bzw. [in OneNote öffnen](${app}) [Falle](javascript:alert(1)) ms-onenote:https://x/S.one` });
      localStorage.setItem(key, JSON.stringify(s));
    },
    [APP, WEB],
  );
  await page.reload();
  const msg = page.locator('[data-msg="ln-1"]');
  const app = msg.getByRole("link", { name: "in OneNote öffnen" });
  await expect(app).toBeVisible();
  await expect(app).toHaveAttribute("href", APP);
  await expect(msg.getByRole("link", { name: "Termine" })).toHaveAttribute("href", WEB);
  await expect(msg.getByRole("link", { name: "ms-onenote:https://x/S.one" })).toHaveAttribute("href", "ms-onenote:https://x/S.one");
  await expect(msg.getByRole("link")).toHaveCount(3);
  await expect(msg).toContainText("[Falle](javascript:alert(1))");
  // Vorschau in der Liste: nur der Linktext
  const row = page.locator(".cht-row").filter({ hasText: "in OneNote öffnen" }).first();
  await expect(row).toContainText("Notizen: Termine bzw. in OneNote öffnen");
  await expect(row).not.toContainText("sharepoint");

  // Klick: OneNote-Ziel geht an das Betriebssystem (Web: Link mit dem Schema), nie in den Browser-Tab
  await page.evaluate(() => {
    const w = window as unknown as { opened: string[] };
    w.opened = [];
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      w.opened.push(this.href);
    };
    window.open = ((u?: string | URL) => (w.opened.push(String(u)), null)) as typeof window.open;
  });
  await app.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { opened: string[] }).opened)).toEqual([APP]);
  await expect(page).toHaveURL(/#\/personal\/chat/);
});
