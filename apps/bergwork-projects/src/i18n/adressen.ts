// Adressen als Objekt (#301): Empfänger-Chips und Absender kopieren, ziehen, zu Kontakten. Präfix „adr.“.

import { addCatalog, type Catalog } from "./index";

export const adressenDe = {
  "adr.copy": { one: "Adresse kopieren", other: "Adressen kopieren" },
  "adr.addToContacts": "Zu Kontakten hinzufügen",
  "adr.asContact": "Als Kontakt anlegen",
  "adr.alreadyContact": "Schon als Kontakt gespeichert",
  "adr.copied": { one: "Adresse kopiert", other: "{count} Adressen kopiert" },
} as const;

export const adressenEn: Catalog<typeof adressenDe> = {
  "adr.copy": { one: "Copy address", other: "Copy addresses" },
  "adr.addToContacts": "Add to contacts",
  "adr.asContact": "Create as contact",
  "adr.alreadyContact": "Already saved as a contact",
  "adr.copied": { one: "Address copied", other: "{count} addresses copied" },
};

addCatalog(adressenDe, adressenEn);
