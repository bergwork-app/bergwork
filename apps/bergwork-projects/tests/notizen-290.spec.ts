// #290 (Rückmeldung 30.11.2026: Notizen sind unfertig, Bilder fehlen): eine
// OneNote-Seite mit Text, Bild, Tabelle, Liste, Aufgaben und Anlage erscheint im Reiter Notizen vollständig – das Bild
// lädt mit Anmeldung (Graph-Ressource), steht in Originalgröße (Platz vorab), Klick öffnet die Vorschau. Echter Modus
// gegen den Mock-Graph. Bilder für die Abnahme mit BERGWORK_SHOTS=<ordner>.
import { expect, test, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { freePort } from "./free-port";

test.use({ viewport: { width: 1360, height: 900 } });
test.describe.configure({ timeout: 180_000 });

const mocks: ChildProcess[] = [];
async function startMock(...extra: string[]) {
  const port = await freePort();
  const child = spawn("npx", ["vite-node", "mock-graph/serve.ts", "--", "--port", String(port), "--fresh", ...extra], { stdio: "ignore", detached: true });
  mocks.push(child);
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`Mock-Graph auf ${port} beendet (Code ${child.exitCode})`);
    if (await fetch(`http://127.0.0.1:${port}/v1.0/$bergwork-mock`).then((r) => r.ok).catch(() => false)) return `http://127.0.0.1:${port}`;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Mock-Graph auf ${port} startet nicht`);
}
test.afterAll(() => {
  for (const m of mocks) {
    try {
      process.kill(-m.pid!, "SIGTERM");
    } catch {
      m.kill();
    }
  }
});

const shots = process.env.BERGWORK_SHOTS;
/** Hinweise und Tipps des ersten Starts schließen (verdecken sonst die Seite) */
async function quiet(page: Page) {
  const close = page.locator(".app-toast button.is-close");
  for (let i = 0; i < 6 && (await close.count()); i++) await close.first().click({ timeout: 1000 }).catch(() => undefined);
  await page.getByRole("button", { name: "Verstanden" }).click({ timeout: 1500 }).catch(() => undefined);
}
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await quiet(page);
  await page.screenshot({ path: `${shots}/${name}.png` });
};

const TITLE = "Ortstermin Lindenweg – Rückruf";

/** künstliches Luftbild (980 × 652), im Browser gezeichnet – keine echten Daten */
async function luftbild(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const c = new OffscreenCanvas(980, 652);
    const g = c.getContext("2d")!;
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    g.fillStyle = "#5d7a3f";
    g.fillRect(0, 0, 980, 652);
    for (let i = 0; i < 2400; i++) {
      g.fillStyle = ["#4f6b35", "#6b8a48", "#3f5a2c", "#768f52"][i % 4]!;
      g.beginPath();
      g.arc(rnd() * 980, rnd() * 652, 3 + rnd() * 9, 0, Math.PI * 2);
      g.fill();
    }
    g.strokeStyle = "#8d8a82";
    g.lineWidth = 34;
    g.beginPath();
    g.moveTo(560, 0);
    g.bezierCurveTo(600, 260, 520, 420, 420, 652);
    g.stroke();
    g.beginPath();
    g.moveTo(0, 300);
    g.lineTo(560, 250);
    g.lineWidth = 22;
    g.stroke();
    const roofs: [number, number, number, number, string][] = [
      [90, 60, 190, 110, "#9a4b3c"], [330, 70, 140, 120, "#7d7b78"], [700, 40, 200, 150, "#5b5f66"], [120, 380, 160, 100, "#a65a43"],
      [660, 360, 170, 130, "#8b4536"], [330, 470, 210, 140, "#6e6c69"], [760, 520, 160, 110, "#9a4b3c"],
    ];
    for (const [x, y, w, h, col] of roofs) {
      g.save();
      g.translate(x + w / 2, y + h / 2);
      g.rotate(-0.18);
      g.fillStyle = "rgba(0,0,0,.35)";
      g.fillRect(-w / 2 + 8, -h / 2 + 8, w, h);
      g.fillStyle = col;
      g.fillRect(-w / 2, -h / 2, w, h);
      g.fillStyle = "rgba(255,255,255,.12)";
      g.fillRect(-w / 2, -h / 2, w, h / 2);
      g.restore();
    }
    g.strokeStyle = "#f2e14a";
    g.lineWidth = 1.5;
    for (const [x1, y1, x2, y2] of [[0, 220, 980, 160], [300, 0, 250, 652], [620, 0, 700, 652], [0, 470, 980, 420]]) {
      g.beginPath();
      g.moveTo(x1!, y1!);
      g.lineTo(x2!, y2!);
      g.stroke();
    }
    const blob = await c.convertToBlob({ type: "image/png" });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  });
}

const HTML = `<html><head><title>${TITLE}</title></head><body data-absolute-enabled="true" style="font-family:Calibri;font-size:11pt">
<div style="position:absolute;left:48px;top:115px;width:980px">
<p style="margin-top:0pt;margin-bottom:0pt">Telefonat am 30.11. mit Frau Beispiel (0151 000000): Grenze am Lindenweg 8 klären <span style="font-weight:bold">→ Termin vor Ort</span></p>
<img alt="Ein Bild, das draußen, Luftaufnahme enthält. Automatisch generierte Beschreibung" width="980" height="652" src="{{bild}}" />
<h2>Ablauf</h2>
<ol><li>Unterlagen anfordern</li><li>Termin vereinbaren<ol style="list-style-type:lower-alpha"><li>Nachbarn informieren</li><li>Zufahrt klären</li></ol></li><li>Vor Ort messen</li></ol>
<p data-tag="to-do:completed">Rückruf erledigt</p>
<p data-tag="to-do">Angebot schicken</p>
<p data-tag="important">Zufahrt nur über den <span style="background-color:yellow">Hof</span> – <span style="color:#C00000">Hund</span></p>
<table style="border:1px solid;border-collapse:collapse"><tr><td style="border:1px solid;width:180px;background-color:#DEEAF6"><b>Punkt</b></td><td style="border:1px solid;width:420px;background-color:#DEEAF6"><b>Stand</b></td></tr>
<tr><td style="border:1px solid;width:180px">Grenzpunkt 1</td><td style="border:1px solid;width:420px">gefunden</td></tr>
<tr><td style="border:1px solid;width:180px">Grenzpunkt 2</td><td style="border:1px solid;width:420px">fehlt, neu setzen</td></tr></table>
<p>Unterlagen: <a href="https://example.org/unterlagen">Portal</a></p>
<object data-attachment="Auftrag.pdf" type="application/pdf" data="{{datei}}" />
</div></body></html>`;

async function signIn(page: Page, mock: string) {
  await page.goto(`?seed=neu&graphMock=${encodeURIComponent(mock)}`);
  await page.getByRole("button", { name: "Los geht’s" }).click();
  await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
  await expect(page.locator(".fr-root")).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: "Später einrichten" }).click();
  await expect(page.locator(".fr-root")).toHaveCount(0);
  const offer = page.locator(".tour-offer");
  if (await offer.isVisible().catch(() => false)) await offer.getByRole("button", { name: /Später|Nein|Schließen/ }).first().click().catch(() => undefined);
}

/** Seite im Baum öffnen (Notizbuch/Abschnitt aufklappen) */
async function openPage(page: Page, title: string) {
  const row = page.locator(".nt-row", { hasText: title });
  for (let i = 0; i < 8 && !(await row.isVisible().catch(() => false)); i++) {
    const closed = page.locator('.nt-nav-body [aria-expanded="false"]').first();
    if (await closed.count()) await closed.click();
    else await page.waitForTimeout(1000);
  }
  await row.click();
}

test("Notizen: OneNote-Seite mit Bild, Tabelle, Liste, Aufgaben, Anlage – Bild lädt mit Anmeldung", { tag: "@critical" }, async ({ page }) => {
  const mock = await startMock();
  await page.goto("about:blank");
  const bild = await luftbild(page);
  const r = await fetch(`${mock}/$bergwork-onenote`, {
    method: "POST",
    body: JSON.stringify({ title: TITLE, html: HTML, resources: [{ key: "bild", mime: "image/png", b64: bild }, { key: "datei", mime: "application/pdf", b64: Buffer.from("%PDF-1.4\n%%EOF\n").toString("base64") }] }),
  });
  expect(r.ok).toBe(true);
  await signIn(page, mock);
  await page.evaluate(() => (location.hash = "#/personal/notes"));
  await expect.poll(async () => page.locator(".nt-row").count(), { timeout: 60_000 }).toBeGreaterThan(0);
  await openPage(page, TITLE);

  const art = page.locator("article.nt-page");
  await expect(art.locator(".nt-title")).toHaveText(TITLE);
  // Text sofort, Bild mit Platz in Originalgröße (Seitenverhältnis 980:652), danach geladen
  const box = art.locator(".nt-img").first();
  await expect(box).toBeVisible();
  const ratio = await box.evaluate((el) => el.getBoundingClientRect().width / el.getBoundingClientRect().height);
  expect(Math.abs(ratio - 980 / 652)).toBeLessThan(0.02);
  const img = art.locator(".nt-img.is-loaded img");
  await expect(img).toBeVisible({ timeout: 30_000 });
  expect(await img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(980);
  expect(await img.getAttribute("src")).toMatch(/^blob:/);
  // Generierte Bildbeschreibung ist keine Bildunterschrift
  await expect(art).not.toContainText("Automatisch generierte Beschreibung");

  // Tabelle, Liste (verschachtelt, a./b.), Aufgaben, Kennzeichnung, Anlage, Link
  await expect(art.locator(".nt-table.has-borders tr")).toHaveCount(3);
  await expect(art.locator(".nt-table")).toContainText("fehlt, neu setzen");
  await expect(art.locator(".nt-mark.is-number")).toHaveText(["1.", "2.", "a.", "b.", "3."]);
  await expect(art.locator(".nt-check")).toHaveCount(2);
  await expect(art.locator(".nt-check.is-on")).toHaveCount(1);
  await expect(art.locator(".nt-tag")).toHaveCount(1);
  await expect(art.locator(".nt-file")).toContainText("Auftrag.pdf");
  await expect(art.getByRole("link", { name: "Portal" })).toHaveAttribute("href", "https://example.org/unterlagen");
  await shot(page, "nachher-dunkel");
  await art.locator(".nt-table").scrollIntoViewIfNeeded();
  await shot(page, "nachher-dunkel-unten");

  // Klick aufs Bild: Vorschau der App
  await art.locator(".nt-img-btn").click();
  const dlg = page.locator(".ml-preview-dialog");
  await expect(dlg).toBeVisible();
  await expect(dlg.locator("img")).toBeVisible({ timeout: 20_000 });
  await expect(dlg).toContainText(`${TITLE}.png`);
  await shot(page, "nachher-vorschau");
  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);

  // Hell
  await page.getByRole("button", { name: "Konto" }).click();
  await page.getByRole("menuitem", { name: "Helles Design" }).click();
  await expect(page.locator("html")).toHaveClass(/hc-theme-light/);
  await art.locator(".nt-title").scrollIntoViewIfNeeded();
  await shot(page, "nachher-hell");
  await art.locator(".nt-table").scrollIntoViewIfNeeded();
  await shot(page, "nachher-hell-unten");

  // Handy: eine Spalte, Bild in voller Breite
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(art.locator(".nt-img.is-loaded img")).toBeVisible();
  const w = await art.locator(".nt-img").first().evaluate((el) => el.getBoundingClientRect().width);
  expect(w).toBeLessThanOrEqual(390);
  await art.locator(".nt-img").first().scrollIntoViewIfNeeded();
  await shot(page, "nachher-handy");
});

test("Notizen: nebeneinander gesetzte Blöcke, nicht ladbares Bild mit erneutem Versuch, Freihand-Platzhalter", async ({ page }) => {
  const mock = await startMock();
  const title = "Skizze und Notizen";
  const html = `<html><head><title>${title}</title></head><body data-absolute-enabled="true" style="font-family:Calibri;font-size:11pt">
<div style="position:absolute;left:48px;top:115px;width:420px"><h2>Links</h2><p>Erster Block mit <span style="color:#2E75B5">blauer Schrift</span> und einer Notiz.</p><ul><li>Punkt eins</li><li>Punkt zwei</li></ul></div>
<div style="position:absolute;left:520px;top:118px;width:420px"><h2>Rechts</h2><p>Zweiter Block, in OneNote rechts daneben.</p><p data-tag="question">Ist die Zufahrt frei?</p></div>
<div style="position:absolute;left:48px;top:420px;width:640px"><img alt="" width="640" height="320" src="https://graph.microsoft.com/v1.0/users('x')/onenote/resources/0-fehlt!1-x/$value" /></div>
</body></html>`;
  const inkml = `<inkml:ink xmlns:inkml="http://www.w3.org/2003/InkML"><inkml:trace>'10 20 "3 4</inkml:trace></inkml:ink>`;
  const r = await fetch(`${mock}/$bergwork-onenote`, { method: "POST", body: JSON.stringify({ title, html, inkml }) });
  expect(r.ok).toBe(true);
  await signIn(page, mock);
  await page.evaluate(() => (location.hash = "#/personal/notes"));
  await expect.poll(async () => page.locator(".nt-row").count(), { timeout: 60_000 }).toBeGreaterThan(0);
  await openPage(page, title);
  const art = page.locator("article.nt-page");
  // nebeneinander wie in OneNote
  const row = art.locator(".nt-boxes");
  await expect(row).toHaveCount(1);
  const [a, b] = await row.locator(":scope > .nt-box").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON() as DOMRect));
  expect(Math.abs(a!.top - b!.top)).toBeLessThan(4);
  expect(b!.left).toBeGreaterThan(a!.right);
  // Bild nicht ladbar: Platz bleibt, erneut laden
  await expect(art.locator(".nt-img-fail")).toBeVisible({ timeout: 30_000 });
  await expect(art.getByRole("button", { name: "Erneut laden" })).toBeVisible();
  // Freihand nicht lesbar: Platzhalter mit „In OneNote öffnen“
  await expect(art.locator(".nt-ink-empty")).toContainText("Freihandzeichnung");
  await expect(art.locator(".nt-ink-empty").getByRole("button", { name: "In OneNote öffnen" })).toBeVisible();
  await shot(page, "nachher-nebeneinander");
});

/**
 * Was die geöffnete Seite je Titel jemals gezeigt hat (Ring, Ladezustand, leere Seite): die Ansicht öffnet eine Seite
 * auch von selbst, das Lesen kann vorbei sein, bevor der Test klickt – so zählt, was wirklich zu sehen war
 */
async function watchNotes(page: Page) {
  await page.addInitScript(() => {
    const seen: Record<string, { ring?: boolean; loading?: boolean; blank?: boolean; waiting?: boolean; notLoaded?: boolean }> = {};
    (window as unknown as { __notesSeen: typeof seen }).__notesSeen = seen;
    const look = () => {
      const art = document.querySelector("article.nt-page");
      const title = art?.querySelector(".nt-title")?.textContent ?? "";
      if (!art || !title) return;
      const x = (seen[title] ??= {});
      if (art.querySelector(".nt-reading")) x.ring = true;
      if (art.querySelector(".nt-loading")) x.loading = true;
      if (art.querySelector(".nt-blank")) x.blank = true;
      if (art.querySelector(".nt-unread.is-waiting")) x.waiting = true;
      if (art.querySelector(".nt-unread.is-failed")) x.notLoaded = true;
    };
    new MutationObserver(look).observe(document, { subtree: true, childList: true, attributes: true });
  });
}
const notesSeen = (page: Page, title: string) => page.evaluate((t) => (window as unknown as { __notesSeen: Record<string, { ring?: boolean; loading?: boolean; blank?: boolean; waiting?: boolean; notLoaded?: boolean }> }).__notesSeen[t] ?? {}, title);

// #307 (Rückmeldung 04.12.2026: zeigen, dass gerade nachgesehen wird): OneNote wird erst beim Öffnen gelesen; solange
// das dauert, zeigt die Liste bzw. die Seite einen Ring (`.nt-reading`). Der Mock antwortet für OneNote 1,5 s später.
test("Notizen: Ladeanzeige, solange OneNote gelesen wird – Liste und Seite", async ({ page }) => {
  const mock = await startMock("--onenote-delay", "1500");
  await page.goto("about:blank");
  const r = await fetch(`${mock}/$bergwork-onenote`, {
    method: "POST",
    body: JSON.stringify({ title: "Langsame Seite", html: "<html><head><title>Langsame Seite</title></head><body><p>Inhalt der langsamen Seite</p></body></html>" }),
  });
  expect(r.ok).toBe(true);
  await watchNotes(page);
  await signIn(page, mock);
  await page.evaluate(() => (location.hash = "#/personal/notes"));
  const listRing = page.locator(".nt-nav-head .nt-reading");
  await expect(listRing).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => page.locator(".nt-row").count(), { timeout: 60_000 }).toBeGreaterThan(0);
  await expect(listRing).toHaveCount(0, { timeout: 30_000 });
  await openPage(page, "Langsame Seite");
  await expect(page.locator("article.nt-page")).toContainText("Inhalt der langsamen Seite", { timeout: 30_000 });
  await expect(page.locator("article.nt-page .nt-reading")).toHaveCount(0, { timeout: 15_000 });
  expect((await notesSeen(page, "Langsame Seite")).ring).toBe(true);
});

// #312: beim ersten Öffnen einer noch nicht gelesenen Seite ein ruhiger Ladezustand (Skelett-Zeilen) statt der leeren
// Seite mit „In OneNote schreiben“; die leere Seite erst, wenn der Inhalt wirklich leer ist. OneNote 1,5 s langsamer.
test("Notizen: erste Lesung einer Seite zeigt Ladezustand, leere Seite erst bei leerem Inhalt", async ({ page }) => {
  const mock = await startMock("--onenote-delay", "1500");
  await page.goto("about:blank");
  for (const [title, body] of [["Seite mit Inhalt", "<p>Erster Absatz der Seite</p>"], ["Wirklich leere Seite", ""]]) {
    const r = await fetch(`${mock}/$bergwork-onenote`, { method: "POST", body: JSON.stringify({ title, html: `<html><head><title>${title}</title></head><body>${body}</body></html>` }) });
    expect(r.ok).toBe(true);
  }
  await watchNotes(page);
  await signIn(page, mock);
  await page.evaluate(() => (location.hash = "#/personal/notes"));
  await expect.poll(async () => page.locator(".nt-row").count(), { timeout: 60_000 }).toBeGreaterThan(0);
  const art = page.locator("article.nt-page");

  await openPage(page, "Seite mit Inhalt");
  await expect(art).toContainText("Erster Absatz der Seite", { timeout: 30_000 });
  await expect(art.locator(".nt-loading")).toHaveCount(0);
  expect(await notesSeen(page, "Seite mit Inhalt")).toEqual({ ring: true, loading: true });

  await openPage(page, "Wirklich leere Seite");
  await expect(art.locator(".nt-blank")).toBeVisible({ timeout: 30_000 });
  await expect(art.locator(".nt-loading")).toHaveCount(0);
  expect(await notesSeen(page, "Wirklich leere Seite")).toMatchObject({ loading: true, blank: true });
});

// #312 Nachtrag: schlägt das erste Lesen fehl, ist die Seite nicht leer. Bei 429 „wartet auf OneNote“ (Pause mindestens
// 30 s, #307), danach liest die Seite einmal von selbst neu und zeigt den Inhalt – ohne Klick.
test("Notizen: Lesen gedrosselt – wartet auf OneNote, nach der Pause liest die Seite von selbst", async ({ page }) => {
  test.setTimeout(180_000);
  const mock = await startMock();
  await page.goto("about:blank");
  const r = await fetch(`${mock}/$bergwork-onenote`, { method: "POST", body: JSON.stringify({ title: "Seite hinter der Drossel", html: "<html><head><title>Seite hinter der Drossel</title></head><body><p>Inhalt nach der Drossel</p></body></html>" }) });
  expect(r.ok).toBe(true);
  await watchNotes(page);
  await signIn(page, mock);
  await page.evaluate(() => (location.hash = "#/personal/notes"));
  await expect.poll(async () => page.locator(".nt-row").count(), { timeout: 60_000 }).toBeGreaterThan(0);
  await expect(page.locator(".nt-nav-head .nt-reading")).toHaveCount(0, { timeout: 30_000 });
  const inj = await fetch(`${mock}/$bergwork-inject`, { method: "POST", body: JSON.stringify({ method: "GET", path: "/onenote/pages/[^/]+/content", status: 429, times: 1, retryAfter: 3 }) });
  expect(inj.ok).toBe(true);
  const art = page.locator("article.nt-page");
  await openPage(page, "Seite hinter der Drossel");
  await expect(art.locator(".nt-unread.is-waiting")).toHaveText("wartet auf OneNote", { timeout: 30_000 });
  await expect(art).toContainText("Inhalt nach der Drossel", { timeout: 60_000 });
  await expect(art.locator(".nt-unread")).toHaveCount(0);
  const seen = await notesSeen(page, "Seite hinter der Drossel");
  expect(seen).toMatchObject({ waiting: true });
  expect(seen.blank).toBeUndefined();
  expect(seen.notLoaded).toBeUndefined();
});

// #312 Nachtrag: echter Fehlschlag (OneNote antwortet mit Fehler, keine Drossel): „Nicht geladen“ mit „Erneut versuchen“
// statt der leeren Seite; erneutes Öffnen liest wieder (keine Minutensperre nach einem Fehlschlag), der Inhalt erscheint.
test("Notizen: Lesen fehlgeschlagen ist keine leere Seite, erneutes Öffnen liest wieder", async ({ page }) => {
  const mock = await startMock();
  await page.goto("about:blank");
  for (const [title, body] of [["Seite mit Lesefehler", "<p>Inhalt nach dem Fehler</p>"], ["Andere Seite", "<p>Etwas anderes</p>"]]) {
    const r = await fetch(`${mock}/$bergwork-onenote`, { method: "POST", body: JSON.stringify({ title, html: `<html><head><title>${title}</title></head><body>${body}</body></html>` }) });
    expect(r.ok).toBe(true);
  }
  await watchNotes(page);
  await signIn(page, mock);
  await page.evaluate(() => (location.hash = "#/personal/notes"));
  await expect.poll(async () => page.locator(".nt-row").count(), { timeout: 60_000 }).toBeGreaterThan(0);
  await expect(page.locator(".nt-nav-head .nt-reading")).toHaveCount(0, { timeout: 30_000 });
  const inj = await fetch(`${mock}/$bergwork-inject`, { method: "POST", body: JSON.stringify({ method: "GET", path: "/onenote/pages/[^/]+/content", status: 400, times: 1 }) });
  expect(inj.ok).toBe(true);
  const art = page.locator("article.nt-page");

  await openPage(page, "Seite mit Lesefehler");
  await expect(art.locator(".nt-unread.is-failed")).toContainText("Nicht geladen", { timeout: 30_000 });
  await expect(art.locator(".nt-unread.is-failed button")).toHaveText("Erneut versuchen");
  await expect(art.locator(".nt-blank")).toHaveCount(0);
  expect((await notesSeen(page, "Seite mit Lesefehler")).blank).toBeUndefined();

  await openPage(page, "Andere Seite");
  await expect(art).toContainText("Etwas anderes", { timeout: 30_000 });
  await openPage(page, "Seite mit Lesefehler");
  await expect(art).toContainText("Inhalt nach dem Fehler", { timeout: 30_000 });
  await expect(art.locator(".nt-unread")).toHaveCount(0);
  expect((await notesSeen(page, "Seite mit Lesefehler")).blank).toBeUndefined();
});
