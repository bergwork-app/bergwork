// Aufgabe anlegen in einem Schritt: Projekt, Zuständige, Bucket (Rückmeldung 24.11.2026). Eigener Katalog mit Präfix „tp.“,
// nachgeladen mit der Projektwahl (ui/projectPick.tsx). Generisches Maskulinum, keine Erklärtexte.

import { addCatalog, type Catalog } from "./index";

export const aufgabeAnlegenDe = {
  "tp.assignees": "Zuständig",
  "tp.me": "Ich",
  "tp.nobody": "Niemand",
  "tp.more": "{name} +{count}",
  "tp.bucket": "Bucket",
  "tp.searchBucket": "Bucket suchen",
  "tp.noneFound": "Kein Bucket gefunden",
  "tp.noBucket": "Buckets noch nicht abgeglichen",
  "tp.create": "Anlegen",
  "tp.outside": "Nicht im Firmenteam: {names}",
  "tp.outsideHint": "{name} ist nicht im Firmenteam und sieht die Aufgabe in Planner erst nach der Aufnahme",
  "tp.createdForMany": "Aufgabe für {names} in {project} erstellt",
  "tp.createdNobody": "Aufgabe ohne Zuständigen in {project} erstellt",
} as const;

export const aufgabeAnlegenEn: Catalog<typeof aufgabeAnlegenDe> = {
  "tp.assignees": "Assigned to",
  "tp.me": "Me",
  "tp.nobody": "Nobody",
  "tp.more": "{name} +{count}",
  "tp.bucket": "Bucket",
  "tp.searchBucket": "Search buckets",
  "tp.noneFound": "No bucket found",
  "tp.noBucket": "Buckets not synced yet",
  "tp.create": "Create",
  "tp.outside": "Not in the company team: {names}",
  "tp.outsideHint": "{name} is not in the company team and sees the task in Planner only after being added",
  "tp.createdForMany": "Task for {names} created in {project}",
  "tp.createdNobody": "Unassigned task created in {project}",
};

addCatalog(aufgabeAnlegenDe, aufgabeAnlegenEn);
