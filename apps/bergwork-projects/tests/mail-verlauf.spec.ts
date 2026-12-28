// Darstellung „Verlauf“ (Rückmeldung 27.11.2026: Mail-Threads „als chat darstellen … als optionale darstellung“,
// docs/MAIL-VERLAUF.md): umschalten, Thread öffnen, aufklappen, Zitat strukturiert, Zwischenmails, Hop und zurück,
// Antwort auf eine ältere Karte mit Cc, Weiterleiten, Personen-Ansicht, Handy. Beispieldaten `?seed=verlauf`.
import { expect, test, type Page } from "@playwright/test";
import { geladen } from "./laden";

test.use({ viewport: { width: 1440, height: 900 } });
// feste Uhr: „Heute“ der Beispieldaten endet um 09:30 (domain/dates.ts pastBase)
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-11-27T10:00:00+01:00"));
});

const cards = (page: Page) => page.locator(".vl-thread .vl-card");
const card = (page: Page, mailId: string) => page.locator(`.vl-card[data-mail="${mailId}"]`);
const head = (page: Page) => page.locator(".vl-head-title");

async function open(page: Page, conv: string) {
  await page.goto(`?seed=verlauf#/personal/mail?item=${conv}`);
  await geladen(page.locator(".vl-thread"));
}

test("Standard ohne Wahl: Verlauf; Klassisch im „…“-Menü wählbar, Wahl bleibt (Reiterwechsel, Neuladen)", { tag: "@critical" }, async ({ page }) => {
  // Rückmeldung 27.11.2026 10:15: Verlauf ist der Standard für alle, die nichts gewählt haben
  await page.goto("#/personal/mail");
  await geladen(page.locator(".vl-view"));
  // Ordnerspalte weg, Ordner als Auswahlmenü über der Liste; Personen-Umschalter auf persönlicher Ebene
  await expect(page.locator(".ml-folders-pane")).toHaveCount(0);
  await expect(page.getByRole("radio", { name: "Personen" })).toBeVisible();
  await page.locator(".vl-row").first().click();
  await expect(page.locator(".vl-thread")).toBeVisible();
  // Klassisch bleibt wählbar
  await page.locator(".ml-toolbar").getByRole("button", { name: "Weitere Aktionen" }).click();
  await page.getByRole("menuitem", { name: "Darstellung" }).hover();
  await expect(page.getByRole("menuitemradio", { name: "Verlauf" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitemradio", { name: "Klassisch" }).click();
  await expect(page.locator(".ml-row").first()).toBeVisible();
  await expect(page.locator(".vl-view")).toHaveCount(0);
  // Reiterwechsel und zurück, Neuladen: weiter klassisch
  await page.locator(".tabbar").getByText("Aufgaben").first().click();
  await page.locator(".tabbar").getByText("Mail").first().click();
  await expect(page.locator(".ml-row").first()).toBeVisible();
  await page.reload();
  await geladen(page.locator(".ml-row").first());
  await expect(page.locator(".vl-view")).toHaveCount(0);
  // und zurück zum Verlauf
  await page.locator(".ml-toolbar").getByRole("button", { name: "Weitere Aktionen" }).click();
  await page.getByRole("menuitem", { name: "Darstellung" }).hover();
  await page.getByRole("menuitemradio", { name: "Verlauf" }).click();
  await expect(page.locator(".vl-view")).toBeVisible();
});

test("Thread: älteste oben, nur die neueste offen, eigene rechts, Tagestrenner, Ungelesen-Linie, Karte aufklappen", { tag: "@critical" }, async ({ page }) => {
  await open(page, "conv-v-halle");
  await expect(head(page)).toHaveText("Neue Halle – wo genau abstecken?");
  await expect(cards(page)).toHaveCount(5);
  await expect(cards(page).first()).toHaveAttribute("data-mail", "m-v-h1");
  await expect(cards(page).last()).toHaveAttribute("data-mail", "m-v-h5");
  await expect(page.locator(".vl-thread .vl-card.is-open")).toHaveCount(1);
  await expect(card(page, "m-v-h5")).toHaveClass(/is-open/);
  await expect(card(page, "m-v-h2")).toHaveClass(/is-own/);
  await expect(page.locator(".vl-day")).toHaveCount(4);
  await expect(page.locator(".vl-day").last()).toHaveText("Heute");
  // Ungelesen-Linie vor der ersten ungelesenen (Jonas, gestern)
  const line = page.locator(".vl-unread-line");
  await expect(line).toHaveCount(1);
  await expect(page.locator("[data-vl-entry], .vl-unread-line").filter({ has: card(page, "m-v-h4") }).or(line)).toHaveCount(2);
  // zugeklappt: Kopf (an/cc) und Anfang des eigenen Texts, kein Zitat
  await expect(card(page, "m-v-h3")).toContainText("an dich · cc Jonas Ruf");
  await expect(card(page, "m-v-h3").locator(".vl-card-snippet")).toContainText("Der Bagger ist für Mittwoch");
  await expect(card(page, "m-v-h3")).not.toContainText("Von:");
  // Klick klappt auf, nochmal zu; die neueste bleibt offen
  await card(page, "m-v-h3").locator(".vl-card-head").click();
  await expect(card(page, "m-v-h3")).toHaveClass(/is-open/);
  await card(page, "m-v-h3").locator(".vl-card-head").click();
  await expect(card(page, "m-v-h3")).not.toHaveClass(/is-open/);
  await card(page, "m-v-h5").locator(".vl-card-head").click();
  await expect(card(page, "m-v-h5")).toHaveClass(/is-open/);
});

test("Zitat in der offenen Karte: zugeklappt, aufgeklappt strukturiert; ↑ springt zur Karte", async ({ page }) => {
  await open(page, "conv-v-halle");
  const newest = card(page, "m-v-h5");
  await expect(newest.locator(".vl-quote")).toHaveCount(0);
  await newest.locator(".ml-quote-toggle").first().click();
  const emb = newest.locator(".vl-quote .vl-emb");
  await expect(emb.first()).toBeVisible();
  expect(await emb.count()).toBeGreaterThanOrEqual(3);
  // eingebettete Nachrichten mit eigenem Kopf; die als Karte bekannten mit „↑“
  await expect(emb.first().locator(".vl-emb-from")).toHaveText("Jonas Ruf");
  await emb.first().getByRole("button", { name: "Im Verlauf" }).click();
  await expect(page.locator('[data-vl-key="m-v-h4"] .vl-card')).toHaveClass(/is-flash/);
});

test("Florians Beispiel: zwei gestrichelte Zwischenmails zwischen meiner Mail und der Weiterleitung", { tag: "@critical" }, async ({ page }) => {
  await open(page, "conv-v-keller");
  const entries = page.locator(".vl-thread .vl-card");
  await expect(entries).toHaveCount(4);
  await expect(entries.nth(0)).toHaveClass(/is-own/);
  await expect(entries.nth(1)).toHaveClass(/is-between/);
  await expect(entries.nth(2)).toHaveClass(/is-between/);
  await expect(entries.nth(3)).not.toHaveClass(/is-between/);
  await expect(entries.nth(1)).toContainText("Clara Lenz");
  await expect(entries.nth(1)).toContainText("Nina Sauter");
  await expect(entries.nth(2).locator(".vl-card-from")).toHaveText("Nina Sauter");
  await expect(entries.nth(1)).toHaveAttribute("aria-description", /Zitat/);
  // gestrichelt ohne Aktionen
  await expect(entries.nth(1).locator(".vl-card-actions")).toHaveCount(0);
});

test("Weiterleitung vom iPhone: das Weitergeleitete als gestrichelte Karte mit Absender, keine leere Karte; Kopf des Originals in der Weiterleitung", async ({ page }) => {
  await open(page, "conv-v-ios");
  const between = page.locator(".vl-thread .vl-card.is-between");
  await expect(between).toHaveCount(1);
  await expect(between.locator(".vl-card-from")).toHaveText("Stefan Huber");
  for (const c of await between.all()) await expect(c.locator(".vl-card-from")).not.toHaveText("");
  const fwd = card(page, "m-v-i2").locator(".vl-fwd .vl-emb-head");
  await expect(fwd).toContainText("Stefan Huber");
  await expect(fwd).toContainText("Lukas Brandt");
  await expect(fwd).not.toContainText("Anfang der weitergeleiteten Nachricht");
});

test("Hop: Abzweig nach der ersten Karte, Ziel mit Herkunft und „←“ zurück (auch Alt+←)", { tag: "@critical" }, async ({ page }) => {
  await open(page, "conv-v-halle");
  const hop = page.locator(".vl-hop-link").first();
  await hop.scrollIntoViewIfNeeded();
  await expect(hop).toContainText("Halle Maier – Fundamentpunkte");
  await hop.click();
  await expect(head(page)).toHaveText("Halle Maier – Fundamentpunkte");
  await expect(page.locator(".vl-hop-link").first()).toContainText("aus „Neue Halle – wo genau abstecken?“");
  await page.getByRole("button", { name: /Zurück zu „Neue Halle/ }).click();
  await expect(head(page)).toHaveText("Neue Halle – wo genau abstecken?");
  await page.locator(".vl-hop-link").first().click();
  await expect(head(page)).toHaveText("Halle Maier – Fundamentpunkte");
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(head(page)).toHaveText("Neue Halle – wo genau abstecken?");
});

test("Antwort auf eine ältere Karte mit Cc: Grundlage, sichtbare Empfänger, Senden legt die eigene Karte an", { tag: "@critical" }, async ({ page }) => {
  await open(page, "conv-v-halle");
  const reply = page.locator(".vl-reply");
  // Standard: Antworten auf die neueste
  await expect(reply.locator(".vl-reply-art")).toContainText("Antworten");
  await expect(reply.locator(".vl-reply-base")).toContainText("auf: Georg Maier");
  await card(page, "m-v-h3").hover();
  await card(page, "m-v-h3").getByRole("button", { name: "Allen antworten", exact: true }).click();
  await expect(reply.locator(".vl-reply-art")).toContainText("Allen antworten");
  await expect(reply.locator(".vl-reply-base.is-older")).toBeVisible();
  // Cc vorbelegt → Zeile offen, Empfänger als Chips
  await expect(reply.locator(".vl-reply-to .ml-chip")).toHaveText(["Georg Maier×"]);
  await expect(reply.locator(".vl-reply-cc .ml-chip").first()).toContainText("Jonas Ruf");
  // in die Schreibzeile über der Signatur (#287)
  await reply.locator(".vl-reply-input > div").first().click();
  await page.keyboard.type("Donnerstag 8 Uhr");
  // stilles Speichern nach der Tipp-Pause: Feld bleibt, Cursor bleibt, Weitertippen hängt an
  await expect(page.locator(".vl-row.is-selected .vl-draft-prefix")).toBeVisible();
  await page.keyboard.type(" passt.");
  // eigener Text in der ersten Zeile, darunter die Signatur (#287)
  await expect(reply.locator(".vl-reply-input > div").first()).toHaveText("Donnerstag 8 Uhr passt.");
  await expect(reply.locator(".vl-reply-input #Signature")).toBeVisible();
  await page.keyboard.press("Control+Enter");
  const mine = page.locator(".vl-thread .vl-card.is-own").last();
  await expect(mine).toContainText("Donnerstag 8 Uhr passt.");
  await expect(mine).toContainText("an Georg Maier · cc Jonas Ruf");
  await expect(mine).toHaveClass(/is-open/);
  // Feld wieder leer, Grundlage wieder die neueste
  await expect(reply.locator(".vl-reply-art")).toContainText("Antworten");
});

test("Weiterleiten: Art wechselt, „an“ leer mit Fokus, gesendet mit WG:", async ({ page }) => {
  await open(page, "conv-v-halle");
  await card(page, "m-v-h4").hover();
  await card(page, "m-v-h4").getByRole("button", { name: "Weiterleiten", exact: true }).click();
  const reply = page.locator(".vl-reply");
  await expect(reply.locator(".vl-reply-art")).toContainText("Weiterleiten");
  await expect(reply.locator(".vl-reply-to .ml-chip")).toHaveCount(0);
  await expect(reply.locator(".vl-reply-to input")).toBeFocused();
  await page.keyboard.type("bauamt@seefelden.example");
  await page.keyboard.press("Enter");
  // Anhang des Originals geht mit
  await expect(reply.locator(".vl-reply-atts")).toContainText("Fundamentplan_F-02.pdf");
  await reply.locator(".vl-reply-input").click();
  await page.keyboard.type("Zur Info.");
  await reply.getByRole("button", { name: "Senden" }).click();
  const mine = page.locator(".vl-thread .vl-card.is-own").last();
  await expect(mine).toContainText("Zur Info.");
  // Betreff ohne WG: unverändert → keine Betreffzeile; Weiterleitung am Symbol, Weitergeleitetes eingebettet
  await expect(mine.locator(".vl-card-subject")).toHaveCount(0);
  await expect(mine.getByLabel("Weitergeleitet").first()).toBeVisible();
  await expect(mine.locator(".vl-fwd")).toContainText("Jonas Ruf");
});

test("Personen-Ansicht: Person über mehrere Threads mit Thread-Chips, Gruppenmail bei jeder Person, Hop und zurück", { tag: "@critical" }, async ({ page }) => {
  await open(page, "conv-v-halle");
  await page.getByRole("radio", { name: "Personen" }).click();
  await page.locator("[data-person]").filter({ hasText: "Clara Lenz" }).click();
  await expect(head(page)).toHaveText("Clara Lenz");
  // Gruppenmail von Markus steht bei Clara (und bei Stefan), Stefans „nur an mich“ nicht bei Clara
  await expect(card(page, "m-v-w1")).toHaveCount(1);
  await expect(card(page, "m-v-w3")).toHaveCount(0);
  const chips = page.locator(".vl-thread .vl-thread-chip");
  expect(new Set(await chips.allInnerTexts()).size).toBeGreaterThanOrEqual(3);
  // Antwortfeld: neue Mail an die Person mit Betreff
  await expect(page.locator(".vl-reply-art")).toContainText("Neue Mail");
  await expect(page.locator(".vl-reply-subject")).toBeVisible();
  // Thread-Chip: Hop in die Unterhaltung, „←“ zurück zur Person
  await card(page, "m-v-w1").locator(".vl-thread-chip").click();
  await expect(page.getByRole("radio", { name: "Unterhaltungen" })).toHaveAttribute("aria-checked", "true");
  await expect(head(page)).toHaveText("Waldterrassen BA 2 – Baubesprechung Freitag");
  await page.getByRole("button", { name: /Zurück zu „Clara Lenz“/ }).click();
  await expect(head(page)).toHaveText("Clara Lenz");
  await page.locator("[data-person]").filter({ hasText: "Stefan Huber" }).click();
  await expect(card(page, "m-v-w1")).toHaveCount(1);
  await expect(card(page, "m-v-w3")).toHaveCount(1);
});

test("Tastatur: ↑/↓ über die Karten, Enter klappt auf, A antwortet allen auf die fokussierte Karte, Esc zurück zur Liste", async ({ page }) => {
  await open(page, "conv-v-halle");
  await card(page, "m-v-h3").focus();
  await page.keyboard.press("ArrowUp");
  await expect(card(page, "m-v-h2")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(card(page, "m-v-h2")).toHaveClass(/is-open/);
  await page.keyboard.press("a");
  await expect(page.locator(".vl-reply-art")).toContainText("Allen antworten");
  await expect(page.locator(".vl-reply-base")).toContainText("deine Nachricht");
  await card(page, "m-v-h1").focus();
  await page.keyboard.press("Escape");
  await expect(page.locator(".vl-thread")).toHaveCount(0);
});

test("Termin-Einladung im Thread: Termin-Teil in der Karte, Lesebestätigung als Einzeile", async ({ page }) => {
  await page.goto("?seed=verlauf#/project/p-uferbogen/mail?item=conv-v-termin");
  await card(page, "m-v-t1").locator(".vl-card-head").click();
  await expect(card(page, "m-v-t1").locator(".vl-ics")).toContainText("Ortstermin Flst. 455 Seefelden");
  await expect(page.locator(".vl-receipt")).toContainText("Gelesen von Petra Vogt");
});

test("Projekt: kein Personen-Umschalter, Threads des Projekts", async ({ page }) => {
  await page.goto("?seed=verlauf#/project/p-sonnenhain/mail?item=conv-v-keller");
  await geladen(page.locator(".vl-thread"));
  await expect(page.getByRole("radio", { name: "Personen" })).toHaveCount(0);
  await expect(page.locator(".vl-row")).not.toHaveCount(0);
});

// Antwort-Anfrage (R) gilt einmal: zurück im Thread geht die Antwort nicht von selbst wieder auf (features/mail/antwortAnfrage.ts)
test("R antwortet einmal: anderer Thread und zurück – das Antwortfeld nimmt nicht von selbst den Fokus", async ({ page }) => {
  await open(page, "conv-v-halle");
  await page.locator(".vl-thread").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("r");
  await expect(page.locator(".vl-reply-input")).toBeFocused();
  await page.locator(".vl-row", { hasText: "TS16 zur Kalibrierung" }).click();
  await expect(head(page)).toHaveText("TS16 zur Kalibrierung");
  await page.locator(".vl-row", { hasText: "Neue Halle" }).first().click();
  await expect(head(page)).toHaveText("Neue Halle – wo genau abstecken?");
  await page.waitForTimeout(600);
  await expect(page.locator(".vl-reply-input")).not.toBeFocused();
});

// wie die klassische Darstellung (Spur P, #238): der Verlauf steht an fester Stelle im Baum, beim Ziehen über die
// Handy-Grenze (760 px) hängt nichts neu ein – eine angefangene, noch nicht gespeicherte Antwort bleibt mit Fokus
test("Antwortfeld: angefangene Antwort bleibt beim Ziehen über 760 px und zurück", async ({ page }) => {
  await open(page, "conv-v-halle");
  const input = page.locator(".vl-reply-input");
  await input.click();
  await page.keyboard.type("Noch nicht gespeichert");
  await input.evaluate((el) => ((el as HTMLElement & { __mark?: number }).__mark = 1));
  for (const w of [1100, 900, 800, 761, 760, 740, 700, 740, 760, 761, 900, 1440]) {
    await page.setViewportSize({ width: w, height: 900 });
    await expect(page.locator(".vl-reply-input"), `Text bei ${w} px`).toContainText("Noch nicht gespeichert");
  }
  // dasselbe Eingabefeld (nicht neu aufgebaut)
  expect(await page.locator(".vl-reply-input").evaluate((el) => (el as HTMLElement & { __mark?: number }).__mark)).toBe(1);
});

test.describe("Handy", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("Liste auf voller Breite, Tippen öffnet den Verlauf, Zurück zur Liste", async ({ page }) => {
    await page.goto("?seed=verlauf#/personal/mail");
    const row = page.locator(".vl-row").filter({ hasText: "Neue Halle" }).first();
    await row.click();
    await expect(page.locator(".vl-thread")).toBeVisible();
    await expect(page.locator(".vl-row")).toHaveCount(0);
    await expect(page.locator(".vl-thread .vl-card.is-open")).toHaveCount(1);
    await expect(page.locator(".vl-reply")).toBeVisible();
    await page.goBack();
    await expect(page.locator(".vl-row").first()).toBeVisible();
  });
});
