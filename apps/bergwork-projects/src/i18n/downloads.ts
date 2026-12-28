// Texte zu Downloads als offenen Punkten (domain/downloads.ts): Ziffer an der Downloads-Wurzel, Kontextmenü, Punkt in
// der Liste, Meine Einstellungen › Downloads; dazu die Datumsgruppen der Dateiliste (`fgroup.*`). Eigener Katalog wie
// anmeldung.ts, damit der Startpfad nicht wächst – geladen mit der Dateien-Ansicht bzw. den Einstellungen. Deutsch ist
// die Quelle, Englisch hat dieselben Schlüssel (Test in domain/downloads.test.ts).

import { addCatalog, type Catalog } from "./index";

export const downloadsDe = {
  "downloads.count": "Downloads zählen",
  "downloads.countHint": "Fertige Dateien und Ordner direkt im Downloads-Ordner zählen an deinem Namen, bis du sie in ein Projekt verschiebst, löschst oder als erledigt markierst. Halbe Downloads und versteckte Dateien zählen nie.",
  "downloads.since": "Seit Einrichtung",
  "downloads.all": "Alle",
  "downloads.off": "Aus",
  "downloads.countChanged": "Downloads zählen geändert",
  "downloads.folder": "Downloads-Ordner",
  "downloads.fromSystem": "erkannt aus dem {system}-Systemordner „Downloads“",
  "downloads.chosen": "selbst gewählt",
  "downloads.notFound": "nicht gefunden",
  "downloads.desktopOnly": "nur in der Desktop-App",
  "downloads.change": "Ändern",
  "downloads.choose": "Wählen",
  "downloads.useSystem": "Systemordner verwenden",
  "downloads.pickTitle": "Downloads-Ordner wählen",
  "downloads.folderChanged": "Downloads-Ordner geändert",
  "downloads.countTip": { one: "1 Download noch einzusortieren", other: "{count} Downloads noch einzusortieren" },
  "downloads.open": "Noch einzusortieren",
  "downloads.openTip": "Noch einzusortieren: zählt an deinem Namen, bis du die Datei in ein Projekt verschiebst, löschst oder als erledigt markierst.",
  "downloads.moveToProject": "In Projekt verschieben",
  "downloads.done": "Erledigt",
  "downloads.markedDone": { one: "Download als erledigt markiert", other: "{count} Downloads als erledigt markiert" },
  "downloads.reopened": { one: "Download zählt wieder als offen", other: "{count} Downloads zählen wieder als offen" },
  // Dateiliste nach Datum gruppiert (domain/files-groups.ts; Downloads standardmäßig) – Gruppen wie im Explorer
  "fgroup.groupBy": "Gruppieren nach",
  "fgroup.none": "(Keine)",
  "fgroup.today": "Heute",
  "fgroup.yesterday": "Gestern",
  "fgroup.thisWeek": "Anfang dieser Woche",
  "fgroup.lastWeek": "Letzte Woche",
  "fgroup.thisMonth": "Anfang dieses Monats",
  "fgroup.thisYear": "Früher in diesem Jahr",
  "fgroup.older": "Vor langer Zeit",
} as const;

export const downloadsEn: Catalog<typeof downloadsDe> = {
  "downloads.count": "Count downloads",
  "downloads.countHint": "Finished files and folders directly in the downloads folder count next to your name until you move them into a project, delete them or mark them as done. Partial downloads and hidden files never count.",
  "downloads.since": "Since setup",
  "downloads.all": "All",
  "downloads.off": "Off",
  "downloads.countChanged": "Download counting changed",
  "downloads.folder": "Downloads folder",
  "downloads.fromSystem": "detected from the {system} system folder “Downloads”",
  "downloads.chosen": "chosen by you",
  "downloads.notFound": "not found",
  "downloads.desktopOnly": "desktop app only",
  "downloads.change": "Change",
  "downloads.choose": "Choose",
  "downloads.useSystem": "Use system folder",
  "downloads.pickTitle": "Choose downloads folder",
  "downloads.folderChanged": "Downloads folder changed",
  "downloads.countTip": { one: "1 download still to sort", other: "{count} downloads still to sort" },
  "downloads.open": "Still to sort",
  "downloads.openTip": "Still to sort: counts next to your name until you move the file into a project, delete it or mark it as done.",
  "downloads.moveToProject": "Move to project",
  "downloads.done": "Done",
  "downloads.markedDone": { one: "Download marked as done", other: "{count} downloads marked as done" },
  "downloads.reopened": { one: "Download counts as open again", other: "{count} downloads count as open again" },
  "fgroup.groupBy": "Group by",
  "fgroup.none": "(None)",
  "fgroup.today": "Today",
  "fgroup.yesterday": "Yesterday",
  "fgroup.thisWeek": "Earlier this week",
  "fgroup.lastWeek": "Last week",
  "fgroup.thisMonth": "Earlier this month",
  "fgroup.thisYear": "Earlier this year",
  "fgroup.older": "A long time ago",
};

addCatalog(downloadsDe, downloadsEn);
