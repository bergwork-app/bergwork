// Eingebaute Client-ID in einer Firma, in der die IT Apps freigeben muss. Die App weiß das selbst (zweistufige
// Anmeldung, src-tauri/src/auth): Web-Vorschau `?consentRequired` = Stufe 1 (Konto, Mandant) klappt, die stille Stufe 2
// scheitert an AADSTS65001; `=blocked` = nicht einmal Stufe 1 (Microsoft kehrt mit access_denied&error_subcode=cancel
// zurück); `&consentGranted` = die IT hat inzwischen zugestimmt (stille Prüfung wird grün).
// Bilder mit BERGWORK_SHOTS=<ordner>.
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

const shots = process.env.BERGWORK_SHOTS;
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
};

const TENANT = "3f6a9c2e-5b1d-4e8a-9c7f-2d4b6e8a1c3f";
const LINK = `https://login.microsoftonline.com/${TENANT}/v2.0/adminconsent?client_id=2dfbee8d-69e4-42d8-8d73-f3a5b8e0fdb3&scope=https%3A%2F%2Fgraph.microsoft.com%2F.default&redirect_uri=https%3A%2F%2Fbergwork.app%2Ffreigabe`;

async function fresh(page: Page, query: string) {
  await page.goto(`./?seed=neu&${query}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`./?seed=neu&${query}`);
}

async function signIn(page: Page, lang: "de" | "en") {
  await page.getByRole("button", { name: lang === "de" ? "Los geht’s" : "Get started" }).click();
  await page.getByRole("button", { name: lang === "de" ? /Mit Microsoft 365 anmelden/ : /Sign in with Microsoft 365/ }).click();
}

test("Freigabe fehlt: App kennt Konto und Mandant, Link für genau diesen Mandanten, prüft still weiter", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await fresh(page, "consentRequired&lang=de");
  await signIn(page, "de");

  await expect(page.getByRole("heading", { name: "Ein Schritt fehlt noch: die Freigabe deiner IT" })).toBeVisible();
  await expect(page.getByText(/Angemeldet als alex\.muster@firma\.example/)).toBeVisible();
  // „kein berg:work-Server“ steht da, ruhig, mit dem Weg zur Seite für die IT
  await expect(page.locator(".cn-trust")).toContainText("berg:work hat keinen eigenen Server");
  // kein Adressfeld, kein Code: der Mandant ist bekannt
  await expect(page.getByPlaceholder("name@firma.de")).toHaveCount(0);
  // Hauptweg sofort sichtbar; Mandant, PDF und eigene Registrierung eingeklappt unter „Mehr für die IT“
  await expect(page.getByText(`Mandant ${TENANT}`)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Link kopieren" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Mail an die IT" })).toBeVisible();
  await expect(page.getByRole("button", { name: "PDF speichern" })).toHaveCount(0);
  await page.getByRole("button", { name: "Mehr für die IT" }).click();
  await expect(page.getByText(`Mandant ${TENANT}`)).toBeVisible();
  await expect(page.getByRole("button", { name: "PDF speichern" })).toBeVisible();
  await page.getByRole("button", { name: "Mehr für die IT" }).click();
  await expect(page.locator(".cn-link code")).toHaveText(LINK);
  await expect(page.getByText(/Wartet auf die Freigabe – wird alle 2 Minuten geprüft/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Erneut prüfen" })).toBeVisible();
  await expect(page.getByText(/Noch nicht freigegeben \(geprüft/)).toBeVisible();
  await expect(page.getByText("AADSTS65001")).toHaveCount(0);
  await expect(page.getByText("Client-ID", { exact: true })).toHaveCount(0);
  // rechts: was die IT bekommt – nur Zustimmung, kein Skript
  const paper = page.locator(".cn-paper");
  await expect(paper).toContainText("berg:work Projects freigeben (Administratorzustimmung)");
  await expect(paper).not.toContainText("Connect-MgGraph");
  await page.getByPlaceholder("E-Mail-Adresse der IT").fill("it@firma.example");
  await shot(page, "1-it-seite-nach-stufe-1-de");

  await page.getByRole("button", { name: "Link kopieren" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(LINK);
  await expect(page.getByRole("heading", { name: "Wartet auf die Freigabe deiner IT" })).toBeVisible();

  // „Ich bin Administrator“ ohne Adminrechte: Microsoft verlangt einen Administrator → Hinweis, Seite bleibt
  await page.getByRole("button", { name: "Ich bin Administrator – für die ganze Firma zustimmen" }).click();
  await expect(page.getByText("Microsoft verlangt die Zustimmung eines Administrators.", { exact: false })).toBeVisible();

  // nächster Start: gleich wieder auf der IT-Seite, prüft weiter
  await page.goto("./?seed=neu&consentRequired&lang=de");
  await expect(page.getByRole("heading", { name: "Wartet auf die Freigabe deiner IT" })).toBeVisible();
  await expect(page.locator(".cn-link code")).toHaveText(LINK);

  // Nebenweg: eigene App-Registrierung der IT (unter „Mehr für die IT“)
  await page.getByRole("button", { name: "Mehr für die IT" }).click();
  await page.getByRole("button", { name: "Eigene App-Registrierung der IT verwenden" }).click();
  await expect(page.getByText("Client-ID", { exact: true })).toBeVisible();
});

test("Firma sperrt schon Stufe 1 (access_denied, error_subcode=cancel): nicht verschluckt, Mandant aus der Adresse", async ({ page }) => {
  await fresh(page, "consentRequired=blocked&lang=de");
  await signIn(page, "de");
  await expect(page.getByRole("heading", { name: "Ein Schritt fehlt noch: die Freigabe deiner IT" })).toBeVisible();
  await expect(page.getByText(/Microsoft wartet auf die Freigabe deiner IT/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Nur abgebrochen? Erneut anmelden" })).toBeVisible();
  await expect(page.getByText(/Ohne Firmenadresse wählt die IT/)).toBeVisible();
  await page.getByPlaceholder("name@firma.de").fill("alex@firma.example");
  // Mandant ohne Anmeldung aufgelöst (OpenID-Discovery der Domain)
  await expect(page.locator(".cn-link code")).toHaveText(LINK);
  await shot(page, "2-stufe-1-gesperrt-de");
  // erneut anmelden scheitert in der Simulation wieder → bleibt, keine Fehlermeldung mit Code
  await page.getByRole("button", { name: "Nur abgebrochen? Erneut anmelden" }).click();
  await expect(page.getByRole("heading", { name: /Freigabe deiner IT/ })).toBeVisible();
  await expect(page.getByText("error_subcode")).toHaveCount(0);
});

test("Freigabe kommt später: stille Prüfung wird grün – „Freigabe ist da – verbunden“", async ({ page }) => {
  await fresh(page, "consentRequired&lang=de");
  await signIn(page, "de");
  await page.goto("./?seed=neu&consentRequired&consentGranted&lang=de");
  await expect(page.getByRole("heading", { name: "Freigabe ist da – verbunden" })).toBeVisible();
  await expect(page.locator(".cn-granted")).toContainText("alex.muster@firma.example");
  await shot(page, "3-freigabe-ist-da-de");
});

test("englisch: IT-Seite und Freigabe", async ({ page }) => {
  await fresh(page, "consentRequired&lang=en");
  await signIn(page, "en");
  await expect(page.getByRole("heading", { name: "One step left: your IT’s approval" })).toBeVisible();
  await expect(page.locator(".cn-trust")).toContainText("berg:work has no server of its own");
  await expect(page.getByText(/Signed in as alex\.smith@company\.example/)).toBeVisible();
  await page.getByRole("button", { name: "More for IT" }).click();
  await expect(page.getByText(`Tenant ${TENANT}`)).toBeVisible();
  await expect(page.locator(".cn-paper")).toContainText("Approve berg:work Projects (admin consent)");
  await shot(page, "4-it-page-after-stage-1-en");
  await page.goto("./?seed=neu&consentRequired&consentGranted&lang=en");
  await expect(page.getByRole("heading", { name: "Approved – connected" })).toBeVisible();
  await shot(page, "5-approved-en");
});

test("Anmeldung scheitert ohne Zustimmungsbezug (0.1.5 Windows: Schlüsselbund): Meldung bleibt sichtbar unter dem Knopf", async ({ page }) => {
  const msg = "Schlüsselbund: Attribute 'password' is longer than platform limit of 2560 chars";
  await fresh(page, `lang=de&signInError=${encodeURIComponent(msg)}`);
  await signIn(page, "de");
  await expect(page.getByRole("heading", { name: "Wie möchtest du starten?" })).toBeVisible();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("Anmeldung fehlgeschlagen");
  await expect(alert).toContainText(msg);
  await shot(page, "3-anmeldefehler-de");
  // englisch genauso
  await fresh(page, `lang=en&signInError=${encodeURIComponent("Keychain: too long")}`);
  await signIn(page, "en");
  await expect(page.getByRole("alert")).toContainText("Sign-in failed");
  await expect(page.getByRole("alert")).toContainText("Keychain: too long");
});

test("Meldungen der IT-Seite erscheinen auch vor der Anmeldung (Toasts auf der Anmeldeseite)", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await fresh(page, "consentRequired&lang=de");
  await signIn(page, "de");
  await page.getByRole("button", { name: "Link kopieren" }).click();
  await expect(page.locator(".app-toast")).toBeVisible();
});

for (const theme of ["light", "dark"] as const) {
  test(`„Für deine IT“: jedes Recht mit Grund, kein Server, Herausgeber – Text zum Kopieren (${theme})`, async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.addInitScript((th) => {
      try {
        localStorage.setItem("bergwork-projects:theme", th);
      } catch {
        /* ohne Speicher: Standard */
      }
    }, theme);
    await fresh(page, "consentRequired&lang=de");
    await signIn(page, "de");
    const heading = page.getByRole("heading", { name: "Ein Schritt fehlt noch: die Freigabe deiner IT" });
    await expect(heading).toBeVisible();
    // erst nach dem Einblenden (app-rise, 200 ms): Spalte voll deckend, nichts gedimmt oder inert, Überschrift kräftig
    const settled = () => page.evaluate(() => Promise.all(document.getAnimations().filter((x) => Number.isFinite(x.effect?.getComputedTiming().iterations ?? 1)).map((x) => x.finished)));
    await settled();
    const look = await heading.evaluate((h) => {
      let o = 1;
      for (let el: Element | null = h; el; el = el.parentElement) o *= Number(getComputedStyle(el).opacity);
      const rgb = (c: string) => (c.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
      const lum = (c: string) => {
        const [r, g, b] = rgb(c).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      let bg = "rgb(255, 255, 255)";
      for (let el: Element | null = h; el; el = el.parentElement) {
        const c = getComputedStyle(el).backgroundColor;
        if (c && !/rgba\(.*, 0\)$|transparent/.test(c)) {
          bg = c;
          break;
        }
      }
      const [a, b] = [lum(getComputedStyle(h).color), lum(bg)].sort((x, y) => y - x);
      return { opacity: o, contrast: (a! + 0.05) / (b! + 0.05), inert: !!h.closest("[inert]") };
    });
    expect(look.opacity).toBe(1);
    expect(look.inert).toBe(false);
    expect(look.contrast).toBeGreaterThan(7);
    await shot(page, `6-ein-schritt-fehlt-${theme}`);
    await page.getByRole("button", { name: "Für deine IT: was berg:work darf und warum" }).click();
    const dlg = page.locator(".it-info");
    await expect(dlg).toBeVisible();
    // fünf Gruppen, 24 Rechte, jedes mit einem Satz
    await expect(dlg.locator(".fa-item")).toHaveCount(5);
    await expect(dlg.locator(".it-info-scopes li")).toHaveCount(24);
    for (const sc of ["TeamMember.ReadWrite.All", "Channel.Delete.All", "Sites.Manage.All"]) await expect(dlg.locator(".it-info-scopes li", { hasText: sc }).locator("span")).not.toHaveText(sc);
    await expect(dlg).toContainText("Kein berg:work-Server");
    await expect(dlg).toContainText("delegiert");
    await expect(dlg).toContainText("info@bergwork.app");
    await expect(dlg).toContainText("Business Source License");
    await settled();
    await shot(page, `7-fuer-deine-it-${theme}`);
    await dlg.getByRole("button", { name: "Text kopieren" }).click();
    const text = await page.evaluate(() => navigator.clipboard.readText());
    expect(text).toContain("Sites.Manage.All – ");
    expect(text).toContain("Kein berg:work-Server");
    expect(text).toContain("/v2.0/adminconsent?");
  });
}
