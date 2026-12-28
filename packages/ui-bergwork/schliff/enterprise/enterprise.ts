// „For enterprise“ – Texte und E-Mail der Firmenlizenz-Anfrage, rein (ohne React), für alle drei berg:work-Apps.
// Inhalt = Zusatzerlaubnis der Lizenz (LICENSE „Additional Use Grant“, LICENSING.md) in einfachen Worten; Preis auf
// Anfrage (interne Notiz bw-gear-41-commercial-licence-price). Es gibt keinen berg:work-Server: die Anfrage
// ist ein vorbereitetes Mail an info@bergwork.app (mailto), dazu „Adresse kopieren“ ohne Mailprogramm.

export type EnterpriseLocale = "de" | "en";
export type EnterpriseProduct = "Projects" | "PDF" | "Image";

/** Kontakt für Firmenlizenzen (Cloudflare Email Routing → Postfach des Anbieters) */
export const ENTERPRISE_EMAIL = "info@bergwork.app";

/** Die Lizenz in einfachen Worten auf bergwork.app (Deutsch unter /de/) */
export const licenseUrl = (locale: EnterpriseLocale): string =>
  locale === "de" ? "https://bergwork.app/de/license/" : "https://bergwork.app/license/";

export interface EnterpriseRequest {
  product: EnterpriseProduct;
  /** App-Version, z. B. „0.1.92“ */
  version?: string | undefined;
  /** Betriebssystem bzw. Plattform, z. B. „Windows“, „Android“ */
  platform?: string | undefined;
  company?: string | undefined;
  /** Anzahl Personen wie eingegeben (Freitext, z. B. „8“ oder „ca. 12“) */
  people?: string | undefined;
}

export const ENTERPRISE_TEXT = {
  de: {
    button: "Für Firmen",
    buttonTip: "Firmenlizenz",
    title: "berg:work für Firmen",
    freeHead: "Kostenlos nutzen dürfen",
    free: [
      "Privatpersonen für private Zwecke",
      "Büros und Firmen mit höchstens 3 Personen, auch für bezahlte Aufträge",
      "Schulen und Hochschulen, Schüler, Studenten und Lehrer",
    ],
    tryAll: "Ausprobieren und testen darf jede Firma, egal wie groß.",
    paidHead: "Firmenlizenz",
    paid: "Arbeiten mehr als 3 Personen damit, braucht ihr eine Firmenlizenz. Gezählt werden alle, die bei euch mitarbeiten, auch in Teilzeit. Wächst ihr über 3, habt ihr 90 Tage Zeit.",
    price: "Preis auf Anfrage.",
    company: "Firma",
    companyPlaceholder: "Name der Firma",
    people: "Personen",
    peoplePlaceholder: "z. B. 8",
    write: "Anfrage per E-Mail",
    copy: "Adresse kopieren",
    copied: "Kopiert",
    copyFailed: "Bitte von Hand kopieren",
    noMail: "Kein Mailprogramm? Schreib an",
    license: "Lizenz in einfachen Worten",
    close: "Schließen",
    subject: (r: EnterpriseRequest) => `Firmenlizenz berg:work ${r.product}${r.company?.trim() ? ` – ${r.company.trim()}` : ""}`,
    body: (r: EnterpriseRequest) =>
      [
        "Hallo,",
        "",
        "wir möchten berg:work mit mehr als 3 Personen nutzen und bitten um ein Angebot für eine Firmenlizenz.",
        "",
        `Firma: ${r.company?.trim() ?? ""}`,
        `Anzahl Personen: ${r.people?.trim() ?? ""}`,
        `Produkt: berg:work ${r.product}`,
        `Version: ${[r.version, r.platform].filter(Boolean).join(", ")}`,
        "Weitere Produkte (Projects, PDF, Image): ",
        "",
        "Ansprechperson und Telefon:",
        "",
      ].join("\n"),
  },
  en: {
    button: "For enterprise",
    buttonTip: "Enterprise licence",
    title: "berg:work for enterprise",
    freeHead: "Free to use for",
    free: [
      "Private individuals, for personal use",
      "Offices and companies with up to 3 people, also for paid client work",
      "Schools, universities, students and teachers",
    ],
    tryAll: "Any company, whatever its size, may try and test it.",
    paidHead: "Enterprise licence",
    paid: "If more than 3 people work with it, you need an enterprise licence. Everyone who works for you counts, part-time too. If you grow past 3, you have 90 days.",
    price: "Price on request.",
    company: "Company",
    companyPlaceholder: "Company name",
    people: "People",
    peoplePlaceholder: "e.g. 8",
    write: "Request by email",
    copy: "Copy address",
    copied: "Copied",
    copyFailed: "Please copy it by hand",
    noMail: "No email app? Write to",
    license: "The licence in plain words",
    close: "Close",
    subject: (r: EnterpriseRequest) => `Enterprise licence berg:work ${r.product}${r.company?.trim() ? ` – ${r.company.trim()}` : ""}`,
    body: (r: EnterpriseRequest) =>
      [
        "Hello,",
        "",
        "we would like to use berg:work with more than 3 people and ask for a quote for an enterprise licence.",
        "",
        `Company: ${r.company?.trim() ?? ""}`,
        `Number of people: ${r.people?.trim() ?? ""}`,
        `Product: berg:work ${r.product}`,
        `Version: ${[r.version, r.platform].filter(Boolean).join(", ")}`,
        "Other products (Projects, PDF, Image): ",
        "",
        "Contact person and phone:",
        "",
      ].join("\n"),
  },
} as const;

/**
 * mailto-Adresse der Anfrage. Zeilenumbrüche als CRLF (Outlook unter Windows), `@` der Adresse unkodiert; die Länge
 * bleibt weit unter der Grenze von Windows (2083 Zeichen, ShellExecute), auch mit langem Firmennamen (auf 120 Zeichen
 * gekürzt).
 */
export function enterpriseMailto(locale: EnterpriseLocale, request: EnterpriseRequest): string {
  const t = ENTERPRISE_TEXT[locale];
  const r = { ...request, company: request.company?.slice(0, 120), people: request.people?.slice(0, 40) };
  const body = t.body(r).replace(/\n/g, "\r\n");
  return `mailto:${ENTERPRISE_EMAIL}?subject=${encodeURIComponent(t.subject(r))}&body=${encodeURIComponent(body)}`;
}

/** Sprache aus einer BCP-47-Kennung (`navigator.language`) */
export const enterpriseLocale = (language: string | undefined): EnterpriseLocale =>
  language?.toLowerCase().startsWith("de") ? "de" : "en";

export interface LegalLink {
  key: "license" | "terms" | "privacy" | "legal";
  label: string;
  url: string;
}

/** Lizenz, Nutzungsbedingungen, Datenschutz und Impressum auf bergwork.app – für „Über“ bzw. Einstellungen jeder App */
export function legalLinks(locale: EnterpriseLocale): LegalLink[] {
  const base = locale === "de" ? "https://bergwork.app/de" : "https://bergwork.app";
  const de = locale === "de";
  return [
    { key: "license", label: de ? "Lizenz" : "Licence", url: `${base}/license/` },
    { key: "terms", label: de ? "Nutzungsbedingungen" : "Terms of use", url: `${base}/terms/` },
    { key: "privacy", label: de ? "Datenschutz" : "Privacy", url: `${base}/privacy/` },
    { key: "legal", label: de ? "Impressum" : "Legal notice", url: `${base}/legal/` },
  ];
}
