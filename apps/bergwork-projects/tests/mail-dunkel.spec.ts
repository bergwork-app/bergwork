// Mails im Dunkelmodus (Rückmeldung 27.11.2026: fast alle Mails sind im dunklen Design weiß hinterlegt): eine
// Outlook-HTML-Mail ohne eigenen Hintergrund steht im Dunkelmodus nicht als weißes Blatt, sondern auf dem Grund der
// Fläche, jede Schrift mit mindestens AA; die Sonne „Original hell anzeigen“ zeigt sie je Mail hell und wieder angepasst.
// Klassisch (iframe) und Verlauf (Karte). Im Hellmodus bleibt alles wie bisher (weißes Blatt, keine Sonne).
// Echter Modus gegen den Mock-Graph.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { freePort } from "./free-port";
import { spawn, type ChildProcess } from "node:child_process";
import { klassischVorab } from "./darstellung";
// beginnt in der klassischen Darstellung; der Verlauf wird im Test gewählt
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1360, height: 860 } });
test.describe.configure({ timeout: 180_000 });

const mocks: ChildProcess[] = [];
async function startMock() {
  const port = await freePort();
  const child = spawn("npx", ["vite-node", "mock-graph/serve.ts", "--", "--port", String(port), "--fresh"], { stdio: "ignore", detached: true });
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
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
};

// Outlook (Word-HTML): Klassen im Kopf, windowtext/Schwarz, dunkelblaue Signatur, grauer Rechtshinweis, Link #0563C1,
// kein eigener Hintergrund (Outlook zeigt sie auf Weiß)
const SUBJECT = "Statik Halle 3 – Unterlagen";
const OUTLOOK = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"><style>p.MsoNormal, li.MsoNormal, div.MsoNormal{margin:0cm;font-size:11.0pt;font-family:"Aptos",sans-serif;color:windowtext;}a:link, span.MsoHyperlink{color:#0563C1;text-decoration:underline;}span.EmailStyle17{font-family:"Aptos",sans-serif;color:#1F497D;}</style></head><body lang="DE" link="#0563C1" vlink="#954F72" style="word-wrap:break-word"><div class="WordSection1"><p class="MsoNormal">Hallo Florian,</p><p class="MsoNormal">&nbsp;</p><p class="MsoNormal">anbei die geprüften Pläne für Halle 3. Die Lastannahmen für das Dach haben wir angepasst, Details siehe <a href="https://statik-ruf.example/halle3">Projektseite</a>.</p><p class="MsoNormal">&nbsp;</p><p class="MsoNormal"><span class="EmailStyle17">Mit freundlichen Grüßen<br>Jonas Ruf</span></p><p class="MsoNormal"><span style="font-size:9.0pt;color:#1F497D">Ingenieurbüro Ruf · Tragwerksplanung<br>Tel. +49 89 1234567</span></p><p class="MsoNormal"><span style="font-size:7.5pt;color:#7F7F7F">Diese E-Mail kann vertrauliche Informationen enthalten. Wenn Sie nicht der richtige Adressat sind, informieren Sie bitte sofort den Absender und löschen Sie diese E-Mail.</span></p></div></body></html>`;

const lum = `(c) => { const m = c.match(/[\\d.]+/g).map(Number); const [r, g, b] = m.slice(0, 3).map((x) => { const s = x / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; }`;

/** Schrift gegen ihren tatsächlichen Grund: kleinster Kontrast aller Textelemente in `root` (Elemente bis `stop`) */
async function minContrast(scope: Locator, sel: "frame" | "shadow"): Promise<{ min: number; bg: string }> {
  return scope.evaluate(
    (el, { sel, lum }) => {
      // eslint-disable-next-line no-eval
      const L = (0, eval)(lum) as (c: string) => number;
      const root: Document | ShadowRoot = sel === "frame" ? (el as HTMLIFrameElement).contentDocument! : (el as HTMLElement).shadowRoot!;
      const win = sel === "frame" ? (el as HTMLIFrameElement).contentWindow! : window;
      const opaque = (c: string) => c && c !== "transparent" && !/rgba\([^)]*,\s*0\)$/.test(c);
      // erster nicht durchsichtiger Grund nach oben, aus dem Shadow-Root weiter über den Host
      const groundOf = (n: Element | null): string => {
        for (let x: Element | null = n; x; ) {
          const c = (x.ownerDocument.defaultView ?? win).getComputedStyle(x).backgroundColor;
          if (opaque(c)) return c;
          const r = x.getRootNode();
          x = x.parentElement ?? ("host" in r ? (r as ShadowRoot).host : null);
        }
        return "rgb(0, 0, 0)";
      };
      let min = 99;
      const texts = [...root.querySelectorAll("p, span, a, div, td")].filter((n) => [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent!.trim()));
      for (const n of texts) {
        const fg = (n.ownerDocument.defaultView ?? win).getComputedStyle(n).color;
        const bg = groundOf(n);
        const [a, b] = [L(fg), L(bg)].sort((p, q) => q - p);
        min = Math.min(min, (a! + 0.05) / (b! + 0.05));
      }
      return { min, bg: groundOf(texts[0] ?? null) };
    },
    { sel, lum },
  );
}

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

async function darstellung(page: Page, name: "Klassisch" | "Verlauf") {
  await page.locator(".ml-toolbar").getByRole("button", { name: "Weitere Aktionen" }).click();
  await page.getByRole("menuitem", { name: "Darstellung" }).hover();
  await page.getByRole("menuitemradio", { name }).click();
}

test("Dunkelmodus: Outlook-HTML-Mail ohne weißes Blatt, lesbar, Sonne zeigt das Original hell; Hellmodus unverändert", { tag: "@critical" }, async ({ page }) => {
  const mock = await startMock();
  const r = await fetch(`${mock}/$bergwork-mail`, { method: "POST", body: JSON.stringify({ subject: SUBJECT, from: "jonas.ruf@statik-ruf.example", html: OUTLOOK }) });
  expect(r.ok).toBe(true);
  await signIn(page, mock);
  await expect(page.locator("html")).toHaveClass(/hc-theme-dark/);
  await page.evaluate(() => (location.hash = "#/personal/mail"));

  // ---------------------------------------------------------------- Klassisch
  await page.locator(".ml-row", { hasText: SUBJECT }).click({ timeout: 60_000 });
  const frame = page.locator(".ml-msg:not(.is-collapsed) iframe.ml-html-frame").last();
  await expect(frame).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => frame.evaluate((f: HTMLIFrameElement) => f.contentDocument?.body?.textContent ?? ""), { timeout: 15_000 }).toContain("geprüften Pläne");
  // kein weißes Blatt: Rahmen durchsichtig, Dokument auf dem Grund der Fläche
  expect(await frame.evaluate((f) => getComputedStyle(f).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
  const dark = await minContrast(frame, "frame");
  expect(dark.bg).not.toBe("rgb(255, 255, 255)");
  expect(dark.min).toBeGreaterThanOrEqual(4.5);
  await shot(page, "dunkel-klassisch");

  const sun = page.getByRole("button", { name: "Original hell anzeigen" });
  await expect(sun).toHaveCount(1);
  await expect(sun).toHaveAttribute("aria-pressed", "false");
  await sun.click();
  await expect(sun).toHaveAttribute("aria-pressed", "true");
  // die Sonne lädt den Rahmen neu: kurz steht darin ein Dokument ohne Inhalt, dann weiter warten
  const ground = () => frame.evaluate((f: HTMLIFrameElement) => (f.contentDocument?.body?.textContent ? getComputedStyle(f.contentDocument.body).backgroundColor : "loading"));
  await expect.poll(ground, { timeout: 10_000 }).toBe("rgb(255, 255, 255)");
  await shot(page, "dunkel-klassisch-original");
  await sun.click();
  await expect.poll(ground, { timeout: 10_000 }).not.toMatch(/^(loading|rgb\(255, 255, 255\))$/);

  // ---------------------------------------------------------------- Verlauf: dieselbe Mail als Karte
  await darstellung(page, "Verlauf");
  await page.locator(".vl-row", { hasText: SUBJECT }).click();
  const card = page.locator(".vl-card.is-open").last();
  const own = card.locator(".vl-html.vl-own");
  await expect(own).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => own.evaluate((h) => h.shadowRoot?.textContent ?? "")).toContain("geprüften Pläne");
  const cardDark = await minContrast(own, "shadow");
  expect(cardDark.bg).not.toBe("rgb(255, 255, 255)");
  expect(cardDark.min).toBeGreaterThanOrEqual(4.5);
  // die Signatur bleibt erkennbar farbig (hellblau statt dunkelblau), nicht gleichgemacht
  const sig = card.locator(".vl-html.vl-sig");
  if (await sig.count()) expect((await minContrast(sig, "shadow")).min).toBeGreaterThanOrEqual(4.5);
  await shot(page, "dunkel-verlauf");
  // in der Leiste der Karte (erscheint beim Überfahren, wie Antworten und Weiterleiten)
  const cardSun = card.getByRole("button", { name: "Original hell anzeigen" });
  await card.hover();
  await cardSun.click();
  await expect(own).toHaveClass(/is-light/);
  expect(await own.evaluate((h) => getComputedStyle(h).backgroundColor)).toBe("rgb(255, 255, 255)");
  await shot(page, "dunkel-verlauf-original");
  await card.hover();
  await cardSun.click();
  await expect(own).not.toHaveClass(/is-light/);

  // ---------------------------------------------------------------- Hellmodus: wie bisher
  await page.getByRole("button", { name: "Konto" }).click();
  await page.getByRole("menuitem", { name: "Helles Design" }).click();
  await expect(page.locator("html")).toHaveClass(/hc-theme-light/);
  await expect(card.getByRole("button", { name: "Original hell anzeigen" })).toHaveCount(0);
  await darstellung(page, "Klassisch");
  await page.locator(".ml-row", { hasText: SUBJECT }).click();
  const lightFrame = page.locator(".ml-msg:not(.is-collapsed) iframe.ml-html-frame").last();
  await expect.poll(() => lightFrame.evaluate((f: HTMLIFrameElement) => f.contentDocument?.body?.textContent ?? ""), { timeout: 15_000 }).toContain("geprüften Pläne");
  expect(await lightFrame.evaluate((f: HTMLIFrameElement) => getComputedStyle(f.contentDocument!.body).backgroundColor)).toBe("rgb(255, 255, 255)");
  // Schrift wie im Original (windowtext = Schwarz), nicht angepasst
  expect(await lightFrame.evaluate((f: HTMLIFrameElement) => f.contentWindow!.getComputedStyle(f.contentDocument!.querySelector("p.MsoNormal")!).color)).toMatch(/^rgb\((0|1?\d), (0|1?\d), (0|1?\d)\)$/);
  await expect(page.getByRole("button", { name: "Original hell anzeigen" })).toHaveCount(0);
});
