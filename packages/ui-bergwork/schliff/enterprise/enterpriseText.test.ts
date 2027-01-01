// Vertrag der Firmenlizenz-Anfrage (enterpriseText.ts): Adresse, vorausgefüllter Betreff und Text, Länge für Windows,
// Rechtslinks auf bergwork.app. Läuft mit `npm test -w @bergwork/ui` (node --test, ohne Browser).
import assert from "node:assert/strict";
import { test } from "node:test";
import { ENTERPRISE_EMAIL, ENTERPRISE_TEXT, enterpriseLocale, enterpriseMailto, legalLinks, licenseUrl } from "./enterpriseText.ts";

const parse = (mailto: string) => {
  const [address, query] = mailto.slice("mailto:".length).split("?");
  const params = new URLSearchParams(query!.replace(/\+/g, "%2B"));
  return { address, subject: params.get("subject")!, body: params.get("body")! };
};

test("the request goes to info@bergwork.app with product, version and blanks for company and people", () => {
  const mail = parse(enterpriseMailto("de", { product: "PDF", version: "0.4.1", platform: "Windows" }));
  assert.equal(mail.address, ENTERPRISE_EMAIL);
  assert.equal(ENTERPRISE_EMAIL, "info@bergwork.app");
  assert.equal(mail.subject, "Firmenlizenz berg:work PDF");
  assert.match(mail.body, /\r\nFirma: \r\n/);
  assert.match(mail.body, /\r\nAnzahl Personen: \r\n/);
  assert.match(mail.body, /Produkt: berg:work PDF/);
  assert.match(mail.body, /Version: 0\.4\.1, Windows/);
  assert.doesNotMatch(mail.body, /(?<!\r)\n/, "line breaks are CRLF for Outlook on Windows");
});

test("English text, company in the subject, and a long name stays under the Windows URL limit", () => {
  const company = "Ä".repeat(500);
  const url = enterpriseMailto("en", { product: "Projects", company, people: "12" });
  const mail = parse(url);
  assert.ok(mail.subject.startsWith("Enterprise licence berg:work Projects – Ä"));
  assert.match(mail.body, /Number of people: 12/);
  assert.ok(url.length < 2083, `mailto is ${url.length} characters`);
});

test("both languages state the three free cases, the 3-person limit, 90 days and price on request", () => {
  for (const t of Object.values(ENTERPRISE_TEXT)) {
    assert.equal(t.free.length, 3);
    assert.match(t.paid, /3/);
    assert.match(t.paid, /90/);
    assert.ok(t.price.length > 0);
    assert.ok(t.button.split(/\s+/).length <= 4, "the button is a name, not a sentence");
  }
});

test("legal links and the licence page point to bergwork.app in the reader's language", () => {
  assert.equal(licenseUrl("de"), "https://bergwork.app/de/license/");
  assert.equal(licenseUrl("en"), "https://bergwork.app/license/");
  assert.deepEqual(legalLinks("en").map((l) => l.url), ["https://bergwork.app/license/", "https://bergwork.app/terms/", "https://bergwork.app/privacy/", "https://bergwork.app/legal/"]);
  assert.ok(legalLinks("de").every((l) => l.url.startsWith("https://bergwork.app/de/")));
  assert.equal(enterpriseLocale("de-AT"), "de");
  assert.equal(enterpriseLocale("fr"), "en");
  assert.equal(enterpriseLocale(undefined), "en");
});
