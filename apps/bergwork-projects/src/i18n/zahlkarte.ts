// Karte an der Zahl (#275, shell/countCard.tsx): Präfix „cc.“, nachgeladen mit der Karte.

import { addCatalog, type Catalog } from "./index";

export const zahlkarteDe = {
  "cc.label": { one: "{count} offen", other: "{count} offen" },
  "cc.more": { one: "+{count} weiterer", other: "+{count} weitere" },
  "cc.files": { one: "{count} Datei einzusortieren", other: "{count} Dateien einzusortieren" },
  "cc.downloads": { one: "{count} offener Download", other: "{count} offene Downloads" },
  "cc.overdue": "überfällig",
} as const;

export const zahlkarteEn: Catalog<typeof zahlkarteDe> = {
  "cc.label": { one: "{count} open", other: "{count} open" },
  "cc.more": { one: "+{count} more", other: "+{count} more" },
  "cc.files": { one: "{count} file to sort", other: "{count} files to sort" },
  "cc.downloads": { one: "{count} open download", other: "{count} open downloads" },
  "cc.overdue": "overdue",
};

addCatalog(zahlkarteDe, zahlkarteEn);
