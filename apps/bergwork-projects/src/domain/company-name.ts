// Firmenname (Rückmeldung 24.11.2026, Wortlaut im Archiv: t3code-2026-11-24-projects-firmenname-mein-unternehmen). Bis 0.1.21 blieb der Platzhalter der Anmeldung („Mein Unternehmen“, i18n `localMode.companyName`) stehen:
// der Organisationsname aus Microsoft 365 (`/organization` displayName) füllte nur einen leeren Namen, und die
// Einrichtung schrieb den Platzhalter in einrichtung.json, von wo er beim nächsten Lesen wieder gewann.
// Jetzt: steht nur der Platzhalter da, gilt der Name aus Microsoft 365 (Herkunft `nameSource: "microsoft"`, nur auf
// dem Gerät). In einrichtung.json steht ein Name nur, wenn der Verwalter ihn geändert hat (sonst leer, kein neuer
// Schlüssel); ein Platzhalter aus einer älteren einrichtung.json zählt nicht.

import type { State } from "./types";

/** Platzhalter der Anmeldung in allen Sprachen (i18n `localMode.companyName`, Test hält beide gleich) */
// i18n-ignore-start (Vergleichswerte, keine Anzeige)
export const PLACEHOLDER_COMPANY_NAMES = ["Mein Unternehmen", "My company"] as const;
// i18n-ignore-end

export const isPlaceholderCompanyName = (name: string | undefined | null): boolean => !name?.trim() || (PLACEHOLDER_COMPANY_NAMES as readonly string[]).includes(name.trim());

/** Organisationsname aus Microsoft 365 (Abgleich): gilt, solange der Verwalter keinen eigenen gesetzt hat */
export function applyOrganizationName(s: State, displayName: string | undefined): void {
  const name = displayName?.trim();
  if (!name) return;
  if (s.company.orgName !== name) s.company.orgName = name;
  if (isPlaceholderCompanyName(s.company.name) || s.company.nameSource === "microsoft") {
    if (s.company.name !== name) s.company.name = name;
    s.company.nameSource = "microsoft";
  }
}

/** Name aus einrichtung.json: nur ein echter (vom Verwalter gesetzter) Name ersetzt den aus Microsoft 365 */
export function applyDocCompanyName(s: State, docName: string | undefined): void {
  if (isPlaceholderCompanyName(docName)) return;
  s.company.name = docName!.trim();
  delete s.company.nameSource;
}

/** Wert für einrichtung.json: leer, solange der Name aus Microsoft 365 stammt bzw. nur der Platzhalter ist */
export const companyNameForDoc = (s: State): string => (s.company.nameSource === "microsoft" || isPlaceholderCompanyName(s.company.name) ? "" : s.company.name.trim());

/** Verwalter ändert den Namen (Einrichtung › Konto); leer = zurück zum Namen aus Microsoft 365 */
export function setCompanyName(s: State, name: string): void {
  const next = name.trim();
  if (!next || (s.company.orgName && next === s.company.orgName)) {
    if (s.company.orgName) {
      s.company.name = s.company.orgName;
      s.company.nameSource = "microsoft";
    }
    return;
  }
  s.company.name = next;
  delete s.company.nameSource;
}
