// #169 (Neueste oben, frühere Mails des Verlaufs eingeklappt), #186 (das Antwortfeld war zu klein und nach oben hin
// nicht ziehbar), #187 (Weiterleitungen/Antworten übersichtlich), #177 (Bilder inline):
// Konversation wie Outlook, Antwort unten angedockt und ziehbar, Bilder im Editor als eingebettete Anhänge.
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

const reader = (page: Page) => page.locator(".ml-reader").first();
const thread = (page: Page) => reader(page).locator(".ml-thread > *");

async function openLenz(page: Page) {
  await page.goto("#/project/p-sonnenhain/mail");
  await page.locator(".tabbar").waitFor();
  await page.locator(".ml-row").filter({ hasText: "Abstandsflächen" }).first().click();
  await expect(reader(page).locator(".ml-thread")).toBeVisible();
}

/** Store der laufenden App (wie in den anderen Specs) */
async function mutate(page: Page, fn: string) {
  await page.evaluate(async (body) => {
    const store = await window.__bergworkMod("store/store");
    store.mutate("Test", new Function("d", body) as (d: unknown) => void);
  }, fn);
}

test("neueste Nachricht oben und offen, frühere eingeklappt mit Absender und erster Zeile", { tag: "@critical" }, async ({ page }) => {
  await openLenz(page);
  await expect(thread(page)).toHaveCount(3);
  // oben: neueste („Genau, Deckel KD 1003.“), aufgeklappt
  await expect(thread(page).first()).toContainText("Deckel KD 1003");
  await expect(thread(page).first()).not.toHaveClass(/is-collapsed/);
  // darunter: frühere eingeklappt, älteste ganz unten
  const older = thread(page).nth(1);
  await expect(older).toHaveClass(/is-collapsed/);
  await expect(older).toContainText("Alex");
  await expect(older).toContainText("Hallo Clara,");
  await expect(thread(page).last()).toHaveClass(/is-collapsed/);
  await expect(thread(page).last()).toContainText("wir haben die Planung nochmal angepasst");
  // Klick klappt auf, Kopfzeile klappt wieder zu
  await thread(page).last().click();
  await expect(thread(page).last()).not.toHaveClass(/is-collapsed/);
  await expect(thread(page).last()).toContainText("Abstandsflächen nach der neuen Lage");
  await thread(page).last().locator(".ml-msg-line").click();
  await expect(thread(page).last()).toHaveClass(/is-collapsed/);
});

test("zitierter Verlauf eingeklappt („…“), Weiterleitung offen mit Absender", async ({ page }) => {
  await openLenz(page);
  await mutate(
    page,
    `const m = d.mails.find((x) => x.body.startsWith("Genau, Deckel KD 1003"));
     m.body = "Genau, Deckel KD 1003.\\n\\n\\nVon: Alex Weber <alex@example.com>\\nGesendet: Montag\\nBetreff: AW: Sonnenhain\\n\\n> Zur EFH: Bezug ist der Kanaldeckel";`,
  );
  const newest = thread(page).first();
  await expect(newest).toContainText("Deckel KD 1003");
  await expect(newest).not.toContainText("Bezug ist der Kanaldeckel");
  await newest.getByRole("button", { name: "Verlauf anzeigen" }).click();
  await expect(newest).toContainText("Bezug ist der Kanaldeckel");

  // Weiterleitung: „Weitergeleitet“ im Kopf, weitergeleiteter Inhalt offen mit „von …“
  await mutate(
    page,
    `const m = d.mails.find((x) => x.body.startsWith("Genau, Deckel KD 1003"));
     m.subject = "WG: Sonnenhain – Abstandsflächen";
     m.body = "Zur Info\\n\\n\\nVon: Markus Feld <feld@example.com>\\nGesendet: Montag\\n\\nBauzeitenplan anbei";`,
  );
  await expect(newest.locator(".ml-msg-fwd")).toHaveText("Weitergeleitet");
  await expect(newest.getByRole("button", { name: /Weitergeleitete Nachricht von Markus Feld/ })).toHaveAttribute("aria-expanded", "true");
  await expect(newest).toContainText("Bauzeitenplan anbei");
});

test("Antwort unten angedockt, an der Oberkante größer ziehbar, Höhe bleibt gemerkt", { tag: "@critical" }, async ({ page }) => {
  await openLenz(page);
  await page.keyboard.press("r");
  const dock = page.getByTestId("reply-dock");
  await expect(dock.locator("[data-composer]")).toBeVisible();
  const before = (await dock.boundingBox())!;
  expect(before.height).toBeGreaterThanOrEqual(400);
  // Verlauf bleibt darüber sichtbar
  await expect(thread(page).first()).toBeInViewport();

  const grip = dock.getByRole("separator", { name: "Höhe ändern" });
  const g = (await grip.boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, g.y - 80, { steps: 4 });
  await page.mouse.move(g.x + g.width / 2, g.y - 150, { steps: 4 });
  await page.mouse.up();
  const after = (await dock.boundingBox())!;
  expect(after.height).toBeGreaterThan(before.height + 120);
  // nie über den ganzen Lesebereich: oben bleibt Platz für den Verlauf
  await grip.focus();
  for (let i = 0; i < 30; i++) await page.keyboard.press("ArrowUp");
  const max = (await dock.boundingBox())!;
  const area = (await reader(page).boundingBox())!;
  expect(area.height - max.height).toBeGreaterThanOrEqual(150);

  await page.reload();
  await page.locator(".tabbar").waitFor();
  await openLenz(page);
  await reader(page).getByRole("button", { name: /Weiter bearbeiten|Antworten/ }).first().click();
  await expect(page.getByTestId("reply-dock")).toBeVisible();
  expect(Math.abs((await page.getByTestId("reply-dock").boundingBox())!.height - max.height)).toBeLessThan(4);
});

test("Antwort: Verlauf eingeklappt unter dem Editor, eingefügtes Bild geht als eingebettetes Bild mit cid", { tag: "@critical" }, async ({ page }) => {
  await openLenz(page);
  await page.keyboard.press("r");
  const composer = page.locator("[data-composer]").first();
  const text = composer.getByRole("textbox", { name: "Nachricht", exact: true });
  await expect(text).toBeFocused();
  // Verlauf nicht im Editor, sondern eingeklappt darunter
  await expect(text).not.toContainText("Deckel KD 1003");
  await composer.getByRole("button", { name: "Verlauf anzeigen" }).click();
  await expect(composer.locator(".ml-compose-quote-body")).toContainText("Deckel KD 1003");

  await text.press("Control+Home");
  await text.pressSequentially("Danke, siehe Skizze:");
  // Bildschirmfoto aus der Zwischenablage einfügen
  await text.evaluate((el) => {
    const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([png], "image.png", { type: "image/png" }));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await expect(text.locator("img")).toHaveCount(1);
  // eingebettet, nicht als Anhang-Kachel
  await expect(composer.locator(".ml-atts")).toHaveCount(0);
  await page.keyboard.press("Control+Enter");
  await expect(page.locator("[data-composer]")).toHaveCount(0);
  const sent = await page.evaluate(async () => {
    const store = await window.__bergworkMod("store/store");
    const s = store.getState() as { mails: { subject: string; isDraft?: boolean; direction: string; html?: string; quoted?: boolean; attachments: { inline?: boolean; contentId?: string }[] }[] };
    const m = s.mails.filter((x) => x.direction === "out" && !x.isDraft && /Abstandsflächen/.test(x.subject)).at(-1)!;
    return { html: m.html ?? "", quoted: m.quoted, inline: m.attachments.filter((a) => a.inline).map((a) => a.contentId ?? "") };
  });
  expect(sent.quoted).toBe(true);
  expect(sent.html).toContain("Danke, siehe Skizze:");
  expect(sent.inline).toHaveLength(1);
  expect(sent.html).toContain(`cid:${sent.inline[0]}`);
});
