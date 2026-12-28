// Anhänge von Aufgaben in Planner bzw. To Do (Auftrag #132, 23.11.2026). Eigener Katalog mit Präfix „taskAtt.“,
// nachgeladen mit dem Abgleich und den Aufgaben-Dateien. Generisches Maskulinum, kein Erklärtext.

import { addCatalog, type Catalog } from "./index";

export const aufgabenAnhaengeDe = {
  "taskAtt.wait.task": "Aufgabe wird noch angelegt",
  "taskAtt.wait.upload": "noch nicht in OneDrive/SharePoint, wird erneut versucht",
  "taskAtt.err.fileGone": "Datei nicht mehr in der Ablage",
  "taskAtt.err.notInCloud": "liegt nicht in OneDrive/SharePoint, erst in die Projektablage legen",
  "taskAtt.err.plannerMax": "Planner nimmt höchstens {max} Anhänge je Aufgabe, einen anderen entfernen",
  "taskAtt.err.share": "Freigabe für die Projektmitglieder abgelehnt, im Web selbst freigeben",
  "taskAtt.err.failed": "Nicht in {where} angekommen: {reason}",
  "taskAtt.hw.was": "„{name}“ nicht in {where} angehängt",
  "taskAtt.hw.wait": "„{name}“ wartet auf {where}",
  "taskAtt.hw.share": "„{name}“ für Kollegen nicht freigegeben",
  "taskAtt.remove": "Anhang entfernen",
  "taskAtt.retrying": "Anhang wird erneut übertragen",
  "taskAtt.openFailed": "„{name}“ nicht ladbar – später erneut öffnen",
  "taskAtt.log.planner": "Anhänge in Planner: {title}",
  "taskAtt.log.todo": "Anhänge in To Do: {title}",
  "taskAtt.log.failed": "Anhänge nicht übertragen: {title}",
} as const;

export const aufgabenAnhaengeEn: Catalog<typeof aufgabenAnhaengeDe> = {
  "taskAtt.wait.task": "Task is still being created",
  "taskAtt.wait.upload": "not in OneDrive/SharePoint yet, will retry",
  "taskAtt.err.fileGone": "File no longer in storage",
  "taskAtt.err.notInCloud": "not in OneDrive/SharePoint, put it in the project storage first",
  "taskAtt.err.plannerMax": "Planner takes at most {max} attachments per task, remove another one",
  "taskAtt.err.share": "sharing with the project members was refused, share it yourself on the web",
  "taskAtt.err.failed": "Didn’t reach {where}: {reason}",
  "taskAtt.hw.was": "“{name}” not attached in {where}",
  "taskAtt.hw.wait": "“{name}” waiting for {where}",
  "taskAtt.hw.share": "“{name}” not shared with colleagues",
  "taskAtt.remove": "Remove attachment",
  "taskAtt.retrying": "Sending attachment again",
  "taskAtt.openFailed": "Couldn’t load “{name}” – try opening it again later",
  "taskAtt.log.planner": "Attachments in Planner: {title}",
  "taskAtt.log.todo": "Attachments in To Do: {title}",
  "taskAtt.log.failed": "Attachments not sent: {title}",
};

addCatalog(aufgabenAnhaengeDe, aufgabenAnhaengeEn);
