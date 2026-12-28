// #266 (Rückmeldung 27.11.2026: die Bildgröße lässt sich nicht ändern, vor allem in der Signatur): Bildgröße im Mail-Editor wie
// Outlook. Bild anklicken → Rahmen mit Anfassern an den Ecken, Ziehen ändert die Größe bei festem Seitenverhältnis;
// Rechtsklick → Klein/Mittel/Optimale Größe/Originalgröße; + / − per Tastatur. Die Größe bleibt nach Speichern und
// Neuladen (Signatur, Entwurf), die gesendete Mail trägt sie als `width`/`height`.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { klassisch } from "./darstellung";
import { geladen } from "./laden";

test.use({ viewport: { width: 1440, height: 900 } });

const composer = (page: Page) => page.locator("[data-composer]").first();

async function openReply(page: Page) {
  await page.goto("#/project/p-sonnenhain/mail");
  await page.locator(".tabbar").waitFor();
  await page.locator(".ml-row").filter({ hasText: "Abstandsflächen" }).first().click();
  await expect(page.locator(".ml-reader .ml-thread").first()).toBeVisible();
  await page.keyboard.press("r");
  return composer(page);
}

/** Bild 200 × 100 wie aus der Zwischenablage in den Editor einfügen (Inhalt ersetzt) */
async function pasteImage(editor: Locator) {
  await editor.press("Control+a");
  await editor.press("Delete");
  await editor.evaluate((el) => {
    const c = document.createElement("canvas");
    c.width = 200;
    c.height = 100;
    const g = c.getContext("2d")!;
    g.fillStyle = "#3b6ea5";
    g.fillRect(0, 0, 200, 100);
    g.fillStyle = "#f2c14e";
    g.fillRect(20, 20, 60, 60);
    const dt = new DataTransfer();
    dt.setData("text/html", `<html><body><!--StartFragment--><p>Max Beispiel</p><p><img src="${c.toDataURL("image/png")}" alt="Logo"></p><!--EndFragment--></body></html>`);
    dt.setData("text/plain", "Max Beispiel");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  const img = editor.locator("img");
  await expect(img).toHaveCount(1);
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(200);
  return img;
}

// Signatur-Dialog und Verfasser: Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
const inKlassisch = async (page: Page) => klassisch(page.context());

const size = (img: Locator) => img.evaluate((i: HTMLImageElement) => ({ w: i.getAttribute("width"), h: i.getAttribute("height"), box: [Math.round(i.getBoundingClientRect().width), Math.round(i.getBoundingClientRect().height)] }));

test("Signatur: Bild an der Ecke kleiner ziehen – bleibt nach Speichern und Neuladen, Mail trägt width/height", { tag: "@critical" }, async ({ page }) => {
  await inKlassisch(page);
  const reply = await openReply(page);
  await reply.getByRole("button", { name: "Signatur bearbeiten" }).click();
  const dialog = page.getByRole("dialog");
  const editor = dialog.getByRole("textbox", { name: /Signatur für/ });
  const img = await pasteImage(editor);

  // Anklicken: Rahmen mit vier Eckanfassern, kein Erklärtext
  await img.click();
  const frame = page.locator(".ir-frame");
  await expect(frame).toBeVisible();
  await expect(frame.locator(".ir-handle")).toHaveCount(4);
  await expect(frame).toHaveText("");
  // untere rechte Ecke 100 px nach links (und etwas nach oben): halbe Breite, Seitenverhältnis bleibt
  const handle = frame.locator(".ir-handle.is-se");
  const hb = (await handle.boundingBox())!;
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + hb.width / 2 - 50, hb.y + hb.height / 2 - 10, { steps: 4 });
  await page.mouse.move(hb.x + hb.width / 2 - 100, hb.y + hb.height / 2 - 20, { steps: 4 });
  await page.mouse.up();
  expect(await size(img)).toEqual({ w: "100", h: "50", box: [100, 50] });
  // Rahmen folgt dem Bild
  const fb = (await frame.boundingBox())!;
  expect([Math.round(fb.width), Math.round(fb.height)]).toEqual([100, 50]);
  // Bilddaten unverändert (nur die Anzeigegröße)
  expect(await img.evaluate((i: HTMLImageElement) => [i.naturalWidth, i.naturalHeight])).toEqual([200, 100]);
  // Esc hebt nur die Auswahl auf, der Dialog bleibt offen
  await page.keyboard.press("Escape");
  await expect(frame).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(frame).toHaveCount(0);

  // im offenen Entwurf: die Signatur mit der neuen Größe
  const text = reply.getByRole("textbox", { name: "Nachricht", exact: true });
  await expect(text.locator("img")).toHaveAttribute("width", "100");
  await expect(text.locator("img")).toHaveAttribute("height", "50");

  // Senden: HTML mit width/height als Attribut und im Stil
  await text.press("Control+Home");
  await text.pressSequentially("Danke!");
  await page.keyboard.press("Control+Enter");
  await expect(page.locator("[data-composer]")).toHaveCount(0);
  const html = await page.evaluate(async () => {
    const store = await window.__bergworkMod("store/store");
    const s = store.getState() as { mails: { subject: string; isDraft?: boolean; direction: string; html?: string }[] };
    return s.mails.filter((x) => x.direction === "out" && !x.isDraft && /Abstandsflächen/.test(x.subject)).at(-1)?.html ?? "";
  });
  const tag = /<img\b[^>]*src="cid:[^>]*>/.exec(html)?.[0] ?? "";
  expect(tag).toMatch(/\swidth="100"/);
  expect(tag).toMatch(/\sheight="50"/);
  expect(tag.replace(/\s/g, "")).toContain("width:100px;height:50px");

  // Neuladen (Neustart): die Signatur zeigt das Bild weiter in 100 × 50
  await page.reload();
  const again = await openReply(page);
  await again.getByRole("button", { name: "Signatur bearbeiten" }).click();
  const img2 = page.getByRole("dialog").getByRole("textbox", { name: /Signatur für/ }).locator("img");
  await expect(img2).toHaveAttribute("width", "100");
  await expect.poll(() => size(img2)).toEqual({ w: "100", h: "50", box: [100, 50] });
});

test("Mailtext: Rechtsklick-Größen, + / − per Tastatur, Esc; Größe bleibt im Entwurf nach dem Neuladen", async ({ page }) => {
  await inKlassisch(page);
  await page.goto("#/personal/mail");
  await page.locator(".tabbar").waitFor();
  await page.getByRole("button", { name: "Neu", exact: true }).first().click();
  await composer(page).getByRole("textbox", { name: "An", exact: true }).fill("daniel.roth@example.com");
  await composer(page).getByRole("textbox", { name: "Betreff", exact: true }).fill("Lageplan Bildgröße");
  const text = composer(page).getByRole("textbox", { name: "Nachricht", exact: true });
  const img = await pasteImage(text);

  // Rechtsklick: Größen wie Outlook
  await img.click({ button: "right" });
  const menu = page.getByRole("menu");
  for (const name of ["Klein (25 %)", "Mittel (50 %)", "Optimale Größe", "Originalgröße"]) await expect(menu.getByRole("menuitem", { name })).toBeVisible();
  await menu.getByRole("menuitem", { name: "Klein (25 %)" }).click();
  expect(await size(img)).toEqual({ w: "50", h: "25", box: [50, 25] });
  await img.click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Originalgröße" }).click();
  expect(await size(img)).toEqual({ w: "200", h: "100", box: [200, 100] });
  await img.click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Mittel (50 %)" }).click();
  expect(await size(img)).toEqual({ w: "100", h: "50", box: [100, 50] });

  // Tastatur: Bild ist ausgewählt, + vergrößert um 10 %, − verkleinert; das Bild bleibt (wird nicht ersetzt)
  await expect(page.locator(".ir-frame")).toBeVisible();
  await page.keyboard.press("+");
  expect(await size(img)).toEqual({ w: "110", h: "55", box: [110, 55] });
  await page.keyboard.press("+");
  await page.keyboard.press("-");
  expect((await size(img)).w).toBe("109");
  await page.keyboard.press("+");
  await expect(text.locator("img")).toHaveCount(1);
  await expect(text).not.toContainText("+");
  // Esc hebt die Auswahl auf, der Entwurf bleibt offen
  await page.keyboard.press("Escape");
  await expect(page.locator(".ir-frame")).toHaveCount(0);
  await expect(page.locator("[data-composer]")).toHaveCount(1);
  // Klick daneben (Betreff) nimmt den Rahmen ebenfalls weg
  await img.click();
  await expect(page.locator(".ir-frame")).toBeVisible();
  await composer(page).getByRole("textbox", { name: "Betreff", exact: true }).click();
  await expect(page.locator(".ir-frame")).toHaveCount(0);
  const final = await size(img);

  // Größe im gespeicherten Entwurf: nach dem Neuladen gleich
  await expect(composer(page).locator(".ml-saved")).toHaveText(/Gespeichert/);
  await page.reload();
  await page.locator(".tabbar").waitFor();
  await page.locator("button.ml-folder").filter({ hasText: /^Entwürfe/ }).first().click();
  await page.locator(".ml-row").filter({ hasText: "Lageplan Bildgröße" }).first().click();
  const reopened = page.locator("[data-composer]").first().getByRole("textbox", { name: "Nachricht", exact: true }).locator("img");
  await expect(reopened).toHaveAttribute("width", final.w!);
  await expect.poll(() => size(reopened)).toEqual(final);
  // Protokoll: Öffnen des Entwurfs ohne Verlust (Bild und Formatierung erhalten), ohne Betreff
  const log = () => page.evaluate(async () => ((await window.__bergworkMod("platform/applog")) as { recentLog(): string[] }).recentLog().filter((l) => l.includes("Entwurf geöffnet")));
  await expect.poll(log).toEqual([expect.stringMatching(/info \[mail\] Entwurf geöffnet: html [\d.]+ kB → Editor [\d.]+ kB, Bilder 1→1, Formatierung erhalten ja$/)]);
});

test("Verlauf: Antwortfeld – Rahmen mit Anfassern, Rechtsklick-Größe, Auswahl per Tastatur", async ({ page }) => {
  await page.goto("?seed=verlauf#/personal/mail?item=conv-v-halle");
  await geladen(page.locator(".vl-thread"));
  const input = page.locator(".vl-reply-input");
  await input.click();
  const img = await pasteImage(input);
  await img.click();
  await expect(page.locator(".ir-frame .ir-handle")).toHaveCount(4);
  await img.click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Mittel (50 %)" }).click();
  expect(await size(img)).toEqual({ w: "100", h: "50", box: [100, 50] });
  // Rahmen sitzt auf dem Bild (Seite, Spalte und Antwortfeld scrollen)
  const [fb, ib] = [(await page.locator(".ir-frame").boundingBox())!, (await img.boundingBox())!];
  expect([Math.round(fb.x), Math.round(fb.y), Math.round(fb.width)]).toEqual([Math.round(ib.x), Math.round(ib.y), Math.round(ib.width)]);
  // nur Tastatur: Esc, ans Ende, Umschalt+Pfeil links wählt das Bild, − verkleinert
  await page.keyboard.press("Escape");
  await expect(page.locator(".ir-frame")).toHaveCount(0);
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(page.locator(".ir-frame")).toBeVisible();
  await page.keyboard.press("-");
  expect(await size(img)).toEqual({ w: "90", h: "45", box: [90, 45] });
});
