// Bildgröße im Mail-Editor (#266, features/mail/imageResize.tsx): Namen wie Outlook. Teilkatalog, geladen mit dem
// Editor. Kein Gendern.

import { addCatalog, type Catalog } from "./index";

export const mailBildDe = {
  "bild.size": "Bildgröße",
  "bild.small": "Klein (25 %)",
  "bild.medium": "Mittel (50 %)",
  "bild.fit": "Optimale Größe",
  "bild.full": "Originalgröße",
} as const;

export const mailBildEn: Catalog<typeof mailBildDe> = {
  "bild.size": "Picture size",
  "bild.small": "Small (25%)",
  "bild.medium": "Medium (50%)",
  "bild.fit": "Best fit",
  "bild.full": "Full size",
};

addCatalog(mailBildDe, mailBildEn);
