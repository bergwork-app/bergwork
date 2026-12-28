// Ort einer Mail in Outlook im Mail-Reader (domain/mail-ort.ts): Postfach › Ordner, „Zurück in den Posteingang“, nicht
// verschobene Mail (Projektordner nicht anlegbar). Eigener Katalog mit Präfix „mailort.“. Kurz, ohne Erklärtext.

import { addCatalog, type Catalog } from "./index";

export const mailortDe = {
  "mailort.inOutlook": "In Outlook: {path}",
  "mailort.pending": "Ordner wird in Outlook angelegt",
  "mailort.hiddenTip": "Liegt im Projektordner des gemeinsamen Postfachs, nicht im Posteingang",
  "mailort.backToInbox": "Zurück in den Posteingang",
  "mailort.movedBack": "Zurück im Posteingang, bleibt im Projekt",
  "mailort.blocked": "Nicht verschoben: „{folder}“ ließ sich nicht anlegen ({text}). Liegt im Posteingang.",
  "mailort.retry": "Erneut versuchen",
  "mailort.keep": "Im Posteingang lassen",
  "mailort.retried": "Wird in den Projektordner verschoben",
} as const;

export const mailortEn: Catalog<typeof mailortDe> = {
  "mailort.inOutlook": "In Outlook: {path}",
  "mailort.pending": "Folder is being created in Outlook",
  "mailort.hiddenTip": "In the project folder of the shared mailbox, not in the inbox",
  "mailort.backToInbox": "Back to inbox",
  "mailort.movedBack": "Back in the inbox, stays in the project",
  "mailort.blocked": "Not moved: “{folder}” could not be created ({text}). Still in the inbox.",
  "mailort.retry": "Try again",
  "mailort.keep": "Keep in inbox",
  "mailort.retried": "Moving to the project folder",
};

addCatalog(mailortDe, mailortEn);
