// Links in der App (docs/LINKS.md, Rückmeldung 24.11.2026): überall klickbar – auch in Aufgaben-Notizen –, alte
// `http://tauri.localhost/#/…`-Links öffnen in berg:work statt im Browser, ein Link, der nichts trifft, sagt warum.
import { expect, test } from "@playwright/test";

test.use({ permissions: ["clipboard-read", "clipboard-write"], viewport: { width: 1440, height: 900 } });

async function noteWith(page: import("@playwright/test").Page, text: string) {
  await page.goto("#/project/p-sonnenhain/tasks");
  await page.locator(".tk-card").first().click();
  const peek = page.locator(".app-cpeek");
  await expect(peek).toBeVisible();
  const field = peek.locator("textarea.tk-notes");
  await field.click();
  await field.fill(text);
  await field.press("Control+Enter");
  // nach dem Speichern: Anzeige mit Link (kurz danach, `InlineText` wartet auf den gespeicherten Stand)
  const link = peek.locator(".tk-notes.is-display a.loc-link");
  await expect(link).toBeVisible();
  return { peek, link };
}

test("Aufgaben-Notiz: alter tauri.localhost-Link ist klickbar und öffnet das Projekt in der App; Klick daneben bearbeitet", async ({ page }) => {
  const { peek, link } = await noteWith(page, "Pläne liegen hier: http://tauri.localhost/#/project/p-uferbogen/files danke");
  await expect(link).toHaveText("http://tauri.localhost/#/project/p-uferbogen/files");
  // Klick auf den Text neben dem Link: wieder das Eingabefeld, Inhalt unverändert
  await peek.locator(".tk-notes.is-display").click({ position: { x: 4, y: 6 } });
  await expect(peek.locator("textarea.tk-notes")).toBeFocused();
  await expect(peek.locator("textarea.tk-notes")).toHaveValue(/tauri\.localhost/);
  await page.keyboard.press("Tab");
  await peek.locator(".tk-notes.is-display a.loc-link").click();
  await expect(page).toHaveURL(/#\/project\/p-uferbogen\/files/);
});

test("Link kopieren → in einer Notiz einfügen → Klick öffnet genau diese Aufgabe", async ({ page }) => {
  await page.goto("#/project/p-uferbogen/tasks");
  const card = page.locator('[data-clip-kind="task"]').first();
  const title = (await card.getAttribute("aria-label"))!.split(",")[0]!.trim();
  await card.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Link kopieren" }).click();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toMatch(/^bergwork:\/\/o\/task\?p=p-uferbogen/);
  expect(link).not.toContain("localhost");
  await page.keyboard.press("Escape");
  const { link: shown } = await noteWith(page, `Vorher erledigen: ${link}`);
  await shown.click();
  await expect(page).toHaveURL(/#\/project\/p-uferbogen\/tasks\?item=/);
  await expect(page.locator(".app-cpeek")).toContainText(title);
});

test("Alter Link auf eine Aufgabe, die es hier nicht gibt: Projekt öffnet, Hinweis sagt warum (kein Browser)", async ({ page }) => {
  const opened: string[] = [];
  await page.exposeFunction("__linkOpened", (u: string) => opened.push(u));
  await page.addInitScript(() => {
    const open = window.open.bind(window);
    window.open = (url?: string | URL, ...rest: unknown[]) => {
      (window as unknown as { __linkOpened: (u: string) => void }).__linkOpened(String(url));
      return open(url, ...(rest as [string?, string?]));
    };
  });
  const { link } = await noteWith(page, "http://tauri.localhost/#/project/p-uferbogen/tasks?item=task-nur-auf-einem-anderen-geraet");
  await link.click();
  await expect(page).toHaveURL(/#\/project\/p-uferbogen\/tasks/);
  await expect(page.getByText(/Aufgabe aus dem Link nicht gefunden/).first()).toBeVisible();
  expect(opened).toEqual([]);
});
