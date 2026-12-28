// Hinweise bei gleichzeitigen Änderungen (#417, #419): was die Person liest und welche Knöpfe sie hat. Zustand und Hinweise werden
// gesetzt, wie die Aufträge sie hinterlassen (Wege selbst: graph/entwurf-*, termin-alltag-419, ordner-zusammenfuehren). Dazu
// Abnahmebilder je Darstellung hell, dunkel und auf dem Handy.
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { klassisch } from "./darstellung";

const ARTEN = [
  ["hell", "light", { viewport: { width: 1360, height: 860 } }],
  ["dunkel", "dark", { viewport: { width: 1360, height: 860 } }],
  ["handy", "light", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }],
] as const;
const CONV = "conv-v-termin";
const bild = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });

async function thema(context: BrowserContext, theme: string) {
  await context.addInitScript((t) => {
    try {
      localStorage.setItem("bergwork-projects:theme", t);
    } catch {
      // ohne Speicher: Standard
    }
  }, theme);
}

/** Entwurf, an dem in Outlook ein Anhang und ein Empfänger dazukamen; Senden hat angehalten */
const entwurf = (page: Page) =>
  page.evaluate(async (conv) => {
    const { applyExternal } = (await window.__bergworkMod("store/store")) as typeof import("../src/store/store");
    applyExternal((d) => {
      const vorlage = d.mails.find((m) => m.conversationId === conv && m.direction === "in")!;
      d.mails.push({
        ...JSON.parse(JSON.stringify(vorlage)), id: "m-420", direction: "out", isDraft: true, done: false, read: true, folderId: `${vorlage.mailboxId}:drafts`,
        from: vorlage.to[0] ?? vorlage.from, to: [vorlage.from], cc: [{ name: "Erika Muster", email: "erika.muster@extern.example" }], bcc: [], subject: `AW: ${vorlage.subject}`,
        body: "Guten Tag,\n\nder Termin passt.", inReplyTo: vorlage.id, date: new Date().toISOString(), internetMessageId: undefined, html: undefined, quoted: undefined, graph: { id: "g-420" },
        attachments: [{ id: "a-420", name: "Lageplan.pdf", mime: "application/pdf", size: 48_200, graph: { id: "p-1" } }, { id: "b-420", name: "Nachtrag aus Outlook.pdf", mime: "application/pdf", size: 21_400, graph: { id: "p-2" } }],
        sendError: { at: new Date().toISOString(), text: "In Outlook geändert: Anhänge, Empfänger", pruefen: true },
      });
    });
  }, CONV);

/** Hinweis im Kontobanner; wiederholt, bis die Seite ihren Stand geladen hat und ihn nicht mehr überschreibt */
async function kontohinweis(page: Page, n: { kind: "draft" | "event" | "contact"; items: string[]; detail?: string }) {
  await expect(async () => {
    await page.evaluate(async (x) => {
      const { applyExternal } = (await window.__bergworkMod("store/store")) as typeof import("../src/store/store");
      applyExternal((d) => void (d.graph = { ...(d.graph ?? { pending: 0 }), notices: [{ id: `${x.kind}-420`, at: new Date().toISOString(), ...x }] }));
    }, n);
    await expect(page.locator(".acct-banner")).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  await page.waitForTimeout(400);
}

/** kein Knopf ragt aus dem Hinweis bzw. aus dem Fenster */
async function ganzZuSehen(page: Page) {
  const masse = await page.locator(".acct-banner").evaluate((b) => ({ rahmen: b.getBoundingClientRect().toJSON() as DOMRect, knoepfe: [...b.querySelectorAll("button")].map((k) => k.getBoundingClientRect().toJSON() as DOMRect), breite: innerWidth }));
  expect(masse.knoepfe.length).toBeGreaterThan(0);
  for (const k of masse.knoepfe) {
    expect(k.left).toBeGreaterThanOrEqual(masse.rahmen.left);
    expect(k.right).toBeLessThanOrEqual(masse.rahmen.right);
  }
  expect(masse.rahmen.left).toBeGreaterThanOrEqual(0);
  expect(masse.rahmen.right).toBeLessThanOrEqual(masse.breite);
}

for (const [name, theme, geraet] of ARTEN)
  test.describe(name, () => {
    test.use({ ...geraet, permissions: ["clipboard-read", "clipboard-write"] });
    test.beforeEach(({ context }) => thema(context, theme));

    test("Verlauf: „Nicht gesendet · In Outlook geändert“, nur Bearbeiten; dort stehen Anhang und Empfänger aus Outlook", async ({ page }) => {
      await page.goto(`?seed=verlauf#/project/p-uferbogen/mail?item=${CONV}`);
      await expect(page.locator(".vl-thread")).toBeVisible();
      await entwurf(page);
      const zeile = page.locator(".vl-failed");
      await expect(zeile).toContainText("Nicht gesendet · In Outlook geändert: Anhänge, Empfänger");
      await expect(zeile.getByRole("button", { name: "Erneut senden" })).toHaveCount(0);
      await zeile.scrollIntoViewIfNeeded();
      await bild(page, `verlauf-${name}`);
      await zeile.getByRole("button", { name: "Bearbeiten" }).click();
      await expect(page.getByText("Nachtrag aus Outlook.pdf").last()).toBeVisible();
      await expect(page.getByText("Erika Muster").last()).toBeVisible();
      await bild(page, `verlauf-bearbeiten-${name}`);
    });

    test("Klassisch: „Nicht gesendet“ am Entwurf, der Grund ist erreichbar", async ({ page, context }) => {
      await klassisch(context);
      await page.goto(`?seed=verlauf#/project/p-uferbogen/mail?item=${CONV}`);
      await expect(page.locator(".ml-reader, .ml-read").first()).toBeVisible();
      await entwurf(page);
      const marke = page.locator(".ml-send-error-tag");
      await expect(marke).toHaveText("Nicht gesendet");
      await bild(page, `klassisch-${name}`);
      await expect(marke).toHaveAttribute("data-tip", "In Outlook geändert: Anhänge, Empfänger");
      if (name === "handy") return;
      await marke.hover();
      await page.waitForTimeout(700);
      await bild(page, `klassisch-grund-${name}`);
    });

    test("Kontobanner: zweiter Entwurf", async ({ page }) => {
      await page.goto("?seed=verlauf#/personal/mail");
      await kontohinweis(page, { kind: "draft", items: ["AW: Grenztermin Uferbogen"] });
      const banner = page.locator(".acct-banner");
      await expect(banner).toContainText("In Outlook geändert, deine Fassung ist ein eigener Entwurf: AW: Grenztermin Uferbogen");
      await ganzZuSehen(page);
      await bild(page, `banner-entwurf-${name}`);
    });

    test("Kontobanner: Beschreibung einer Online-Besprechung, anzeigen und kopieren", async ({ page }) => {
      await page.goto("?seed=verlauf#/personal/calendar");
      const detail = "Baubesprechung Los 1\nBitte Lagepläne mitbringen.\nTreffpunkt ist Tor 2.";
      await kontohinweis(page, { kind: "event", items: ["Baubesprechung Los 1"], detail });
      const banner = page.locator(".acct-banner");
      await expect(banner).toContainText("Beschreibung nicht gespeichert, in Outlook ändern: Baubesprechung Los 1");
      await ganzZuSehen(page);
      await bild(page, `banner-termin-${name}`);
      await banner.getByRole("button", { name: "Anzeigen" }).click();
      await expect(banner).toContainText("Treffpunkt ist Tor 2.");
      await ganzZuSehen(page);
      await bild(page, `banner-termin-offen-${name}`);
      await banner.getByRole("button", { name: "Kopieren" }).click();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("Bitte Lagepläne mitbringen.");
    });

    test("Kontobanner: Kontakt, alle Knöpfe ganz zu sehen", async ({ page }) => {
      await page.goto("?seed=verlauf#/personal/contacts");
      await kontohinweis(page, { kind: "contact", items: ["Erika Muster (Position, Notizen)"], detail: "Erika Muster\nPosition: Bauleitung\nNotizen: Rückruf ab 14 Uhr" });
      const banner = page.locator(".acct-banner");
      await banner.getByRole("button", { name: "Anzeigen" }).click();
      await ganzZuSehen(page);
      await bild(page, `banner-kontakt-${name}`);
    });

    test("Aktivitäten: ersetzte Datei liegt im Papierkorb", async ({ page }) => {
      await page.goto("?seed=verlauf#/project/p-uferbogen/files");
      await expect(page.locator(".titlebar")).toBeVisible();
      await page.evaluate(async () => {
        const { getState } = (await window.__bergworkMod("store/store")) as typeof import("../src/store/store");
        const { meldeAuftrag } = (await window.__bergworkMod("graph/auftrag-hinweis")) as typeof import("../src/graph/auftrag-hinweis");
        const f = getState().files.find((x) => x.kind === "file" && !x.trashedAt)!;
        const hinweis = { was: "Nicht verschoben", warum: "„Lageplan.pdf“ liegt im Papierkorb" };
        meldeAuftrag(getState(), { key: `file.patch:${f.id}`, kind: "file.patch", ref: f.id, id: "q-420", createdAt: Date.now(), attempts: 0, waits: 0, nextAt: 0 } as never, "conflict", `${hinweis.was} · ${hinweis.warum}`, { ops: [] } as never, { hinweis });
      });
      await page.locator(".titlebar-transfers").click();
      const liste = page.locator(".tr-popover");
      await expect(liste).toContainText("Nicht verschoben · „Lageplan.pdf“ liegt im Papierkorb");
      await expect(liste).not.toContainText("gleichzeitig anders geändert");
      await bild(page, `papierkorb-${name}`);
    });
  });
