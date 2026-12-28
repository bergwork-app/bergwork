// Links auf berg:work-Objekte (domain/object-link.ts, features/locate/openLink.ts): Hinweise, wenn ein Link nicht
// gleich trifft, und der Ausweg in Microsoft 365 beim Kopieren. Eigener Katalog mit Präfix „link.“.

import { addCatalog, type Catalog } from "./index";

export const linksDe = {
  "link.searching": "{kind} aus dem Link wird gesucht …",
  "link.notFound": "{kind} aus dem Link nicht gefunden",
  "link.projectNotFound": "Projekt aus dem Link nicht gefunden",
  "link.why.notSynced": "noch nicht abgeglichen oder kein Zugriff",
  "link.why.legacy": "alter Link aus berg:work vor 0.1.22, gilt nur auf dem Gerät, auf dem er kopiert wurde",
  "link.why.noKey": "beim Kopieren war es noch nicht in Microsoft 365",
  "link.openProject": "Projekt öffnen",
  "link.alsoIn": "in {app} öffnen",
  "link.kind.mail": "Mail",
} as const;

export const linksEn: Catalog<typeof linksDe> = {
  "link.searching": "Looking for the {kind} from the link …",
  "link.notFound": "{kind} from the link not found",
  "link.projectNotFound": "Project from the link not found",
  "link.why.notSynced": "not synced yet or no access",
  "link.why.legacy": "old link from berg:work before 0.1.22, only valid on the device it was copied on",
  "link.why.noKey": "it was not in Microsoft 365 yet when the link was copied",
  "link.openProject": "Open project",
  "link.alsoIn": "open in {app}",
  "link.kind.mail": "Email",
};

addCatalog(linksDe, linksEn);
