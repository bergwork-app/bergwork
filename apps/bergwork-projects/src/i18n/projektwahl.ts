// Texte der gemeinsamen Projektwahl (ui/projectPick.tsx) und von „Zuletzt“ in Strg K – eigener Katalog wie mobil.ts,
// damit der Startpfad nicht wächst: geladen mit der Projektwahl bzw. Strg K. Vorschlag, „Zuletzt verwendet“, Suche und
// die „Warum“-Sätze der Mail teilt sie mit dem Zielwähler am Handy (i18n/mobil.ts). Generisches Maskulinum.

import { addCatalog, type Catalog } from "./index";

export const projektwahlDe = {
  "projektwahl.recentProjects": "Zuletzt besuchte Projekte",
  "projektwahl.recentFiles": "Zuletzt geöffnete Dateien",
  "projektwahl.whyEventNow": "Termin „{title}“ läuft gerade",
  "projektwahl.whyRunning": "die Zeiterfassung läuft darauf",
  "projektwahl.whySameName": "der Ordner heißt wie das Projekt",
} as const;

export const projektwahlEn: Catalog<typeof projektwahlDe> = {
  "projektwahl.recentProjects": "Recently visited projects",
  "projektwahl.recentFiles": "Recently opened files",
  "projektwahl.whyEventNow": "event “{title}” is on now",
  "projektwahl.whyRunning": "time tracking is running on it",
  "projektwahl.whySameName": "the folder has the project's name",
};

addCatalog(projektwahlDe, projektwahlEn);
