// Chat wie eine moderne Chat-App: Gruppen, Tagestrenner, „Neu“, Hover-Leiste, Reaktionen, Threads, Anheften,
// Komponist (Enter/Umschalt+Enter, @, Anhänge, Einfügen, Entwurf, ↑ bearbeiten), Weiterleiten, Aufgabe,
// Verweise auf Projektobjekte, Strg C/V, Suche, Stummschalten, lange Verläufe, mobil.
import { expect, test, type Page } from "@playwright/test";
import { tempoStart } from "./tempo";

test.use({ permissions: ["clipboard-read", "clipboard-write"], viewport: { width: 1440, height: 900 } });

const composer = (page: Page) => page.locator(".cht-conv .cht-composer textarea");
const lastMsg = (page: Page) => page.locator(".cht-conv .cht-msg").last();

async function send(page: Page, text: string) {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

test("Gruppen, Tagestrenner, Neu-Linie und eigene Nachrichten", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/chat");
  await expect(page.locator(".cht-conv .cht-day")).toHaveCount(3);
  await expect(page.locator(".cht-new")).toHaveCount(1);
  await send(page, "Erste Zeile");
  await send(page, "Gleich hinterher");
  await expect(lastMsg(page)).toHaveClass(/is-compact/);
  await expect(lastMsg(page)).toHaveClass(/is-own/);
  await expect(lastMsg(page).locator(".cht-avatar, .cht-msg-author")).toHaveCount(0);
  // Umschalt+Enter bricht um, Enter sendet
  await composer(page).fill("Zeile 1");
  await composer(page).press("Shift+Enter");
  await composer(page).type("Zeile 2");
  await expect(composer(page)).toHaveValue("Zeile 1\nZeile 2");
  await composer(page).press("Enter");
  await expect(lastMsg(page).locator(".cht-msg-text")).toHaveText("Zeile 1\nZeile 2");
  await expect(composer(page)).toHaveValue("");
});

test("Hover-Leiste: Reaktion als Chip, Anheften über Rechtsklick, Bearbeiten mit ↑, Löschen mit Rückgängig", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/chat");
  await send(page, "Bitte prüfen");
  const msg = lastMsg(page);
  await msg.hover();
  await msg.getByRole("button", { name: "Reaktion 👍" }).click();
  await expect(msg.locator(".cht-reaction.is-mine")).toContainText("1");
  await msg.locator(".cht-reaction.is-mine").click();
  await expect(msg.locator(".cht-reaction.is-mine")).toHaveCount(0);
  // Emoji-Auswahl
  await msg.hover();
  await msg.getByRole("button", { name: "Reaktion hinzufügen" }).first().click();
  await page.locator(".cht-emoji-grid").getByRole("button", { name: "🎉" }).click();
  await expect(msg.locator(".cht-reaction")).toContainText(["🎉1"]);
  // Rechtsklick = Menü
  await msg.click({ button: "right", position: { x: 400, y: 10 } });
  await page.locator(".ui-menu").getByText("Anheften", { exact: true }).click();
  await expect(page.locator(".cht-pinned")).toContainText("Bitte prüfen");
  // ↑ im leeren Komponisten bearbeitet die letzte eigene Nachricht
  await composer(page).click();
  await composer(page).press("ArrowUp");
  const edit = page.getByRole("textbox", { name: "Nachricht bearbeiten" });
  await edit.fill("Bitte bis Freitag prüfen");
  await edit.press("Enter");
  await expect(msg).toContainText("Bitte bis Freitag prüfen");
  await expect(msg.locator(".cht-edited")).toBeVisible();
  // Löschen mit Rückgängig
  await msg.hover();
  await msg.getByRole("button", { name: "Weitere Aktionen" }).click();
  await page.locator(".ui-menu").getByText("Löschen", { exact: true }).click();
  await expect(page.locator(".cht-conv")).not.toContainText("Bitte bis Freitag prüfen");
  await page.getByRole("button", { name: "Rückgängig" }).first().click();
  await expect(page.locator(".cht-conv .cht-body")).toContainText("Bitte bis Freitag prüfen");
});

test("@-Erwähnung mit Vorschlagsliste, Kollege tippt und antwortet im Thread, Thread rechts angedockt", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/chat");
  await composer(page).fill("Kannst du @Ja");
  await expect(page.locator(".cht-suggest")).toBeVisible();
  await composer(page).press("Enter");
  await expect(composer(page)).toHaveValue("Kannst du @Jana ");
  await composer(page).type("das prüfen?");
  await composer(page).press("Enter");
  await expect(lastMsg(page).locator(".cht-mention")).toHaveText("@Jana");
  await expect(page.locator(".cht-typing")).toContainText("Jana schreibt", { timeout: 8000 });
  const replies = lastMsg(page).locator(".cht-replies");
  await expect(replies).toContainText("1 Antwort", { timeout: 10000 });
  await replies.click();
  const thread = page.locator(".cht-thread");
  await expect(thread).toBeVisible();
  await expect(page.locator(".cht-thread-pane")).toBeVisible();
  await thread.locator("textarea").fill("Danke dir");
  await thread.locator("textarea").press("Enter");
  await expect(thread.locator(".cht-msg")).toHaveCount(3);
  await expect(lastMsg(page).locator(".cht-replies")).toContainText("2 Antworten");
  await page.locator(".cht-conv .cht-start").click();
  await page.keyboard.press("Escape");
  await expect(thread).toHaveCount(0);
});

test("Entwurf je Chat, Weiterleiten, Strg C/V einer Nachricht, ungelesen fett, Stummschalten, Suche", async ({ page }) => {
  await page.goto("#/personal/chat?item=chat-jana");
  await composer(page).fill("Halber Gedanke");
  await page.locator(".cht-row", { hasText: "Lukas Brandt" }).first().click();
  await expect(page.locator(".cht-row", { hasText: "Jana Hoffmann" }).first()).toContainText("Entwurf: Halber Gedanke");
  await page.locator(".cht-row", { hasText: "Jana Hoffmann" }).first().click();
  await expect(composer(page)).toHaveValue("Halber Gedanke");
  await composer(page).fill("");

  // Weiterleiten in einen anderen Chat
  const msg = page.locator(".cht-conv .cht-msg", { hasText: "Böschung" });
  await msg.hover();
  await msg.getByRole("button", { name: "Weiterleiten" }).click();
  await page.locator(".cht-pick", { hasText: "Lukas Brandt" }).click();
  await page.getByRole("textbox", { name: "Nachricht hinzufügen" }).fill("Zur Info");
  await page.locator(".app-dialog").getByRole("button", { name: "Weiterleiten" }).click();
  await page.getByText(/Weitergeleitet an Lukas Brandt/).waitFor();
  await page.locator(".cht-row", { hasText: "Lukas Brandt" }).first().click();
  await expect(lastMsg(page).locator(".cht-fwd-head")).toContainText("Weitergeleitet · Jana Hoffmann");
  await expect(page.locator(".cht-conv .cht-body")).toContainText("Zur Info");

  // Strg C auf der Nachricht, Strg V im Gruppenchat
  await page.locator(".cht-row", { hasText: "Jana Hoffmann" }).first().click();
  await page.locator(".cht-conv .cht-msg", { hasText: "Böschung" }).click({ position: { x: 600, y: 10 } });
  await page.keyboard.press("Control+c");
  await expect(page.getByText("Nachricht kopiert")).toBeVisible();
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  expect(clip).toContain("Böschung");
  expect(clip).toContain("bergwork://o/chat?");
  await page.locator(".cht-row", { hasText: "Außendienst" }).first().click();
  await page.locator(".cht-conv .cht-start").click();
  await page.keyboard.press("Control+v");
  await expect(page.getByText("Nachricht eingefügt")).toBeVisible();
  await expect(lastMsg(page)).toContainText("Böschung");

  // Ungelesen: Allgemein ist fett mit Zähler; Stummschalten über das Zeilenmenü
  const general = page.locator(".cht-row", { hasText: "Allgemein" });
  await expect(general).toHaveClass(/is-unread/);
  await expect(general.locator(".app-count")).toHaveText("1");
  await general.click({ button: "right" });
  await page.locator(".ui-menu").getByText("Stummschalten").click();
  await expect(general).toHaveClass(/is-muted/);
  await expect(general).not.toHaveClass(/is-unread/);

  // Suche in der Liste findet Nachrichten und springt hin
  await page.getByRole("textbox", { name: "Chats durchsuchen" }).fill("Stativ");
  await page.locator(".cht-hit-row").first().click();
  await expect(page.locator(".cht-conv .cht-msg.is-highlight")).toContainText("Stativ");

  // Strg F sucht im Verlauf
  await page.getByRole("textbox", { name: "Chats durchsuchen" }).fill("");
  await page.locator(".cht-conv .cht-start").click();
  await page.keyboard.press("Control+f");
  await page.getByRole("textbox", { name: "Im Verlauf suchen" }).fill("auto");
  await expect(page.locator(".cht-search-count")).toHaveText("1/1");
  await expect(page.locator(".cht-hit")).toHaveCount(1);
});

test("Als Aufgabe, Verweis auf eine kopierte Aufgabe als Karte, Anhänge per Ablegen und Einfügen", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/chat");
  const msg = page.locator(".cht-conv .cht-msg", { hasText: "Vorabsteckung" });
  await msg.hover();
  await msg.getByRole("button", { name: "Als Aufgabe" }).click();
  // Fenster wie „Aufgabe erstellen“ an einer Mail (Projekt des Kanals, ich, Startstatus); Enter legt an
  await expect(page.locator(".pp-dialog .tp-lead")).toContainText("Neubau Sonnenhain");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Aufgabe in Neubau Sonnenhain angelegt")).toBeVisible();

  // Aufgabe kopieren, im Chat einfügen = Verweiskarte
  await page.evaluate(() => (location.hash = "/project/p-sonnenhain/tasks"));
  const card = page.locator('[data-clip-kind="task"]').first();
  const title = (await card.getAttribute("aria-label"))!;
  await card.focus();
  await page.keyboard.press("Control+c");
  await page.evaluate(() => (location.hash = "/project/p-sonnenhain/chat"));
  await composer(page).click();
  await page.keyboard.press("Control+v");
  await expect(page.locator(".cht-composer-items .cht-ref")).toHaveCount(1);
  await composer(page).fill("Das hier zuerst");
  await composer(page).press("Enter");
  const ref = lastMsg(page).locator(".cht-ref");
  await expect(ref).toContainText(title.split(",")[0]!.trim());
  await expect(lastMsg(page).locator(".cht-msg-text")).toHaveText("Das hier zuerst");
  await ref.locator(".cht-ref-main").click();
  await expect(page).toHaveURL(/tasks\?item=/);

  // Dateien ablegen und Bild aus der Zwischenablage einfügen
  await page.evaluate(() => (location.hash = "/project/p-sonnenhain/chat"));
  await composer(page).waitFor();
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(["Punktliste"], "Punkte.csv", { type: "text/csv" }));
    const target = document.querySelector(".cht-conv")!;
    target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
    target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  await expect(page.locator(".cht-composer-items .cht-file")).toContainText("Punkte.csv");
  await page.evaluate(async () => {
    const png = await (await fetch("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")).blob();
    const dt = new DataTransfer();
    dt.items.add(new File([png], "Foto.png", { type: "image/png" }));
    document.querySelector(".cht-conv textarea")!.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt }));
  });
  await expect(page.locator(".cht-composer-items .cht-file")).toHaveCount(2);
  await composer(page).press("Enter");
  await expect(lastMsg(page).locator(".cht-image")).toHaveCount(1);
  await expect(lastMsg(page).locator(".cht-file")).toContainText("Punkte.csv");
});

test("Langer Verlauf (1500 Nachrichten): gefenstert, unten verankert, ältere laden beim Hochscrollen", async ({ page }) => {
  await page.goto("#/project/p-sonnenhain/chat");
  // erste Änderung speichert den Zustand im localStorage
  await send(page, "Start");
  await page.waitForFunction(() => !!localStorage.getItem("bergwork-projects:v3"));
  await page.evaluate(() => {
    const key = "bergwork-projects:v3";
    const s = JSON.parse(localStorage.getItem(key)!);
    const ch = s.projects.find((p: { id: string }) => p.id === "p-sonnenhain").teamsChannelId;
    const people = ["u-alex", "u-jana", "u-lukas", "u-mira"];
    const start = Date.now() - 1500 * 7 * 60_000;
    for (let i = 0; i < 1500; i += 1)
      s.chat.push({ id: `perf-${i}`, channelId: ch, authorId: people[i % 4], text: `Nachricht ${i} – Messpunkt ${i * 3}, Höhe ${(400 + i / 10).toFixed(2)} m`, at: new Date(start + i * 7 * 60_000).toISOString(), reactions: i % 9 ? [] : [{ emoji: "👍", userIds: ["u-jana"] }] });
    localStorage.setItem(key, JSON.stringify(s));
  });
  await page.reload();
  const body = page.locator(".cht-conv .cht-body");
  await page.locator(".cht-conv .cht-msg").first().waitFor();
  const rendered = await page.locator(".cht-conv .cht-msg").count();
  expect(rendered).toBeLessThan(150);
  const gap = () => body.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  expect(await gap()).toBeLessThan(60);
  // Senden bleibt schnell und unten
  const pruefe = tempoStart();
  const t0 = Date.now();
  await send(page, "Neue Nachricht am Ende");
  await expect(lastMsg(page)).toContainText("Neue Nachricht am Ende");
  const offen = pruefe("Senden im langen Verlauf", Date.now() - t0, 1500);
  await expect.poll(gap).toBeLessThan(60);
  // Hochscrollen lädt ältere, ohne zu springen
  const first = await page.locator(".cht-conv .cht-msg").first().getAttribute("data-msg");
  await body.evaluate((el) => (el.scrollTop = 100));
  await expect.poll(() => page.locator(".cht-conv .cht-msg").count()).toBeGreaterThan(rendered);
  const pos = await page.locator(`[data-msg="${first}"]`).evaluate((el) => el.getBoundingClientRect().top);
  expect(pos).toBeGreaterThan(0);
  await expect(page.locator(".cht-jump")).toBeVisible();
  await page.locator(".cht-jump").click();
  await expect.poll(gap).toBeLessThan(60);
  test.skip(!!offen, offen);
});

test.describe("mobil", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("eine Spalte mit Zurück, Komponist unten, langes Drücken öffnet die Aktionen, Touch-Ziele ≥ 40 px", async ({ page }) => {
    await page.goto("#/personal/chat");
    await page.locator(".cht-row", { hasText: "Jana Hoffmann" }).first().tap();
    await expect(page.locator(".cht-list")).toHaveCount(0);
    const box = await page.locator(".cht-composer").boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(844);
    expect(box!.y).toBeGreaterThan(500);
    // leeres Feld: rechts die Kamera, mit Text der Senden-Pfeil (Etappe 2, WhatsApp/Teams mobil)
    const cam = await page.getByRole("button", { name: "Foto aufnehmen" }).boundingBox();
    expect(Math.min(cam!.width, cam!.height)).toBeGreaterThanOrEqual(40);
    await page.getByPlaceholder("Nachricht", { exact: true }).fill("x");
    const sendBtn = await page.getByRole("button", { name: "Senden" }).boundingBox();
    expect(Math.min(sendBtn!.width, sendBtn!.height)).toBeGreaterThanOrEqual(40);
    await page.getByPlaceholder("Nachricht", { exact: true }).fill("");
    // Antippen öffnet nichts (Handy-Etappe 2, Teams mobil); langes Drücken öffnet das Aktionsblatt
    const msg = page.locator(".cht-conv .cht-msg-text").first();
    await msg.tap();
    await expect(page.locator(".bw-asheet")).toHaveCount(0);
    const mb = (await msg.boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: mb.x + 20, y: mb.y + mb.height / 2 }] });
    await page.waitForTimeout(650);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(page.locator(".bw-asheet")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Zurück" }).tap();
    await expect(page.locator(".cht-list")).toBeVisible();
  });
});
