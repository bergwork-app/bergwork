// Texte der Mehrfachauswahl (ui/selection.ts) in Aufgaben, Projekten, Kontakten und Anhängen. Generisches Maskulinum.

import { addCatalog, type Catalog } from "./index";

export const auswahlDe = {
  "auswahl.tasksCompleted": { one: "{count} Aufgabe erledigt", other: "{count} Aufgaben erledigt" },
  "auswahl.tasksDeleted": { one: "{count} Aufgabe gelöscht", other: "{count} Aufgaben gelöscht" },
  "auswahl.tasksChanged": { one: "{count} Aufgabe geändert", other: "{count} Aufgaben geändert" },
  "auswahl.tasksRestored": { one: "{count} Aufgabe wiederhergestellt", other: "{count} Aufgaben wiederhergestellt" },
  "auswahl.saveAll": { one: "{count} Anhang speichern", other: "{count} Anhänge speichern" },
  "auswahl.deleteTasksAsk": { one: "{count} Aufgabe löschen?", other: "{count} Aufgaben löschen?" },
  "auswahl.deleteMailsAsk": { one: "{count} Konversation löschen?", other: "{count} Konversationen löschen?" },
  "auswahl.renamedMany": { one: "{count} Element umbenannt", other: "{count} Elemente umbenannt" },
  "auswahl.severalTypes": "Verschiedene Typen",
  "auswahl.severalPlaces": "Verschiedene Ordner",
  "auswahl.openManyAsk": { one: "{count} Datei öffnen?", other: "{count} Dateien öffnen?" },
  "auswahl.cancelTransfer": "Abbrechen",
  "auswahl.canceled": "Abgebrochen",
  "auswahl.copyCanceled": "Kopieren abgebrochen",
} as const;

export const auswahlEn: Catalog<typeof auswahlDe> = {
  "auswahl.tasksCompleted": { one: "{count} task completed", other: "{count} tasks completed" },
  "auswahl.tasksDeleted": { one: "{count} task deleted", other: "{count} tasks deleted" },
  "auswahl.tasksChanged": { one: "{count} task changed", other: "{count} tasks changed" },
  "auswahl.tasksRestored": { one: "{count} task restored", other: "{count} tasks restored" },
  "auswahl.saveAll": { one: "Save {count} attachment", other: "Save {count} attachments" },
  "auswahl.deleteTasksAsk": { one: "Delete {count} task?", other: "Delete {count} tasks?" },
  "auswahl.deleteMailsAsk": { one: "Delete {count} conversation?", other: "Delete {count} conversations?" },
  "auswahl.renamedMany": { one: "{count} item renamed", other: "{count} items renamed" },
  "auswahl.severalTypes": "Several types",
  "auswahl.severalPlaces": "Several folders",
  "auswahl.openManyAsk": { one: "Open {count} file?", other: "Open {count} files?" },
  "auswahl.cancelTransfer": "Cancel",
  "auswahl.canceled": "Cancelled",
  "auswahl.copyCanceled": "Copying cancelled",
};

addCatalog(auswahlDe, auswahlEn);
