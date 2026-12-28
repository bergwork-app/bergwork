// READMEs der mitgelieferten Automationen (Rückmeldung 22.11.2026: jede Automation bekommt eine kurze Beschreibung, was
// sie tut). Markdown, kurz und sachlich: was sie tut, wann sie
// läuft, was die Einstellungen bedeuten, was sie nicht tut, Rückgängig. Eigener Katalog: geladen erst mit den
// mitgelieferten Automationen (builtins.ts), nie im Startpfad. Platzhalter in `{…}` füllt builtins.ts (Beschriftungen
// der Einstellungen und Knöpfe, Ordner-Platzhalter in Nutzersprache) – so bleiben Text und Oberfläche gleich benannt.
// Deutsch ist die Quelle, Englisch hat dieselben Schlüssel (Test in features/automations/readme.test.ts).

import { addCatalog, type Catalog } from "./index";

export const automationReadmesDe = {
  "automations.readme.configFile": `Kopiert beim Anlegen eines Projekts eine Vorlagendatei ins Projekt und trägt dort Projektnummer oder -name an einer Stelle im XML ein, z. B. in der Projektdatei eines Fachprogramms.

### Wann sie läuft
Einmal, wenn ein Projekt angelegt wird.

### Einstellungen
- **{lTemplate}**: Pfad der Vorlage in der Unternehmensablage.
- **{lTarget}**: Pfad der Kopie im Projekt.
- **{lEntry}**: Stelle im XML als XPath, z. B. \`//Project/Name\`.
- **{lValue}**: Text, der dort eingetragen wird. Platzhalter \`{number}\`, \`{name}\`, \`{title}\`.

### Was sie nicht tut
Liegt am Ziel schon eine Datei, wird sie nicht ersetzt; nur der Eintrag wird gesetzt. Der Rest der Datei bleibt Byte für Byte gleich. Ändert sich der Projektname später, wird er nicht nachgetragen.

### Rückgängig
„{lUndo}“ im Protokoll nimmt Kopie und Eintrag zurück.`,
  "automations.readme.projectFolders": `Legt in jedem neuen Projekt zusätzliche Ordner an.

### Wann sie läuft
Einmal, wenn ein Projekt angelegt wird.

### Einstellungen
- **{lFolders}**: Ordnernamen, mit Semikolon getrennt; Unterordner mit \`/\`, z. B. \`Pläne/Eingang\`.

### Was sie nicht tut
Vorhandene Ordner bleiben, wie sie sind; nichts wird umbenannt oder gelöscht. Bestehende Projekte bekommen die Ordner nicht von selbst, dafür „{lRun}“ mit dem Projekt.

### Rückgängig
„{lUndo}“ im Protokoll entfernt die angelegten Ordner wieder.`,
  "automations.readme.projectTasks": `Legt in jedem neuen Projekt Aufgaben für die Projektleitung an.

### Wann sie läuft
Einmal, wenn ein Projekt angelegt wird.

### Einstellungen
- **{lTasks}**: Titel der Aufgaben, mit Semikolon getrennt.
- **{lDays}**: Fälligkeit, gezählt ab dem Anlegen.

### Was sie nicht tut
Hat das Projekt keine Projektleitung, bleiben die Aufgaben ohne Zuständigen. Bestehende Projekte bekommen keine Aufgaben, außer über „{lRun}“.

### Rückgängig
„{lUndo}“ im Protokoll löscht die angelegten Aufgaben wieder.`,
  "automations.readme.mailAttachments": `Legt die Anhänge jeder Mail, die einem Projekt zugeordnet wird, im Projektordner ab, genau einmal je Mail. Auf Wunsch auch die Mail selbst als .eml.

### Wann sie läuft
Wenn eine Mail einem Projekt zugeordnet wird: von Hand oder weil ihre Unterhaltung schon zugeordnet ist. Auch jede gesendete Mail einer zugeordneten Unterhaltung, aus berg:work wie aus Outlook gesendet (aus „Gesendete Elemente“). Mails deiner Postfächer laufen mit deinem Konto.

### Einstellungen
- **{lPath}**: Zielordner im Projekt. Platzhalter \`{date}\`, \`{year}\`, \`{month}\`, \`{sender}\`, \`{subject}\`; vorn ein Muster wie \`{pattern}\` oder \`{incoming}\` = Eingangsordner des Projekts. Gesendete Mails kommen in den Ausgangsordner (gleicher Ordner je Mail, der Empfänger steht für \`{sender}\`). Endet der Pfad mit einem Platzhalter, bekommt jede Mail einen eigenen Ordner. Vorgabe: \`{pattern}/{date} - {sender}\`.
- **{lSkip}**: Logos und kleine Bilder aus Signaturen bleiben weg.
- **{lEmpty}**: Auch Mails ohne Anhang bekommen ihren Ordner. Wirkt nur mit einem eigenen Ordner je Mail.
- **{lMail}**: Legt die Mail selbst als .eml (Original aus Outlook) in denselben Ordner. Vorgabe: aus.

### Gilt für
Im Unternehmen eingerichtet gilt sie für alle Projekte. Eine Vorlage oder ein Projekt kann sie abschalten oder eigene Werte setzen; dort steht dann „{lOwn}“. „{lReset}“ übernimmt wieder die Werte von oben.

### Was sie nicht tut
Die Mail bleibt im Postfach, nichts wird verschoben oder gelöscht. Schon abgelegte Anhänge werden nicht doppelt abgelegt. Wird der Ordner geändert, bleiben früher abgelegte Dateien, wo sie sind.

### Rückgängig
„{lUndo}“ im Protokoll nimmt die Dateien eines Laufs wieder heraus.`,
  "automations.readme.weeklyList": `Legt montags um 7 Uhr einen Mail-Entwurf an dich an: alle offenen Aufgaben, die dir zugewiesen sind, mit Projekt und Fälligkeit.

### Wann sie läuft
Nach Zeitplan, Ortszeit. Die Zeit lässt sich beim Auslöser ändern.

### Was sie nicht tut
Sie verschickt nichts: Der Entwurf liegt in deinen Entwürfen. Aufgaben anderer stehen nicht darin; mehr als 200 Aufgaben werden abgeschnitten.

### Rückgängig
Entwurf löschen oder „{lUndo}“ im Protokoll.`,
} as const;

export const automationReadmesEn: Catalog<typeof automationReadmesDe> = {
  "automations.readme.configFile": `When a project is created, copies a template file into it and writes the project number or name at one spot in the XML, e.g. in a specialist program's project file.

### When it runs
Once, when a project is created.

### Settings
- **{lTemplate}**: path of the template in the company storage.
- **{lTarget}**: path of the copy in the project.
- **{lEntry}**: spot in the XML as XPath, e.g. \`//Project/Name\`.
- **{lValue}**: text written there. Placeholders \`{number}\`, \`{name}\`, \`{title}\`.

### What it does not do
If a file already exists at the target, it is not replaced; only the entry is set. The rest of the file stays byte-identical. A project name changed later is not written again.

### Undo
“{lUndo}” in the log takes back the copy and the entry.`,
  "automations.readme.projectFolders": `Creates extra folders in every new project.

### When it runs
Once, when a project is created.

### Settings
- **{lFolders}**: folder names separated by semicolons; subfolders with \`/\`, e.g. \`Plans/Incoming\`.

### What it does not do
Existing folders stay as they are; nothing is renamed or deleted. Existing projects do not get the folders on their own; use “{lRun}” with the project.

### Undo
“{lUndo}” in the log removes the created folders.`,
  "automations.readme.projectTasks": `Creates tasks for the project lead in every new project.

### When it runs
Once, when a project is created.

### Settings
- **{lTasks}**: task titles separated by semicolons.
- **{lDays}**: due date, counted from creation.

### What it does not do
If the project has no lead, the tasks stay unassigned. Existing projects get no tasks, except through “{lRun}”.

### Undo
“{lUndo}” in the log deletes the created tasks.`,
  "automations.readme.mailAttachments": `Files the attachments of every email assigned to a project in the project folder, once per email. Optionally the email itself as .eml too.

### When it runs
When an email is assigned to a project: by hand or because its conversation is already assigned. Also every sent email of an assigned conversation, sent from berg:work or from Outlook (from “Sent Items”). Emails of your mailboxes run with your account.

### Settings
- **{lPath}**: target folder in the project. Placeholders \`{date}\`, \`{year}\`, \`{month}\`, \`{sender}\`, \`{subject}\`; first a pattern like \`{pattern}\` or \`{incoming}\` = the project's incoming folder. Sent emails go to the outgoing folder (same folder per email, the recipient stands for \`{sender}\`). If the path ends with a placeholder, every email gets its own folder. Default: \`{pattern}/{date} - {sender}\`.
- **{lSkip}**: logos and small images from signatures are left out.
- **{lEmpty}**: emails without attachments get their folder too. Only with a folder per email.
- **{lMail}**: files the email itself as .eml (original from Outlook) in the same folder. Default: off.

### Applies to
Set up for the company, it applies to all projects. A template or a project can switch it off or set its own values; it then shows “{lOwn}”. “{lReset}” takes the values from above again.

### What it does not do
The email stays in the mailbox; nothing is moved or deleted. Attachments already filed are not filed twice. If the folder is changed, files filed earlier stay where they are.

### Undo
“{lUndo}” in the log takes the files of a run back out.`,
  "automations.readme.weeklyList": `Creates an email draft to you on Mondays at 7:00: all open tasks assigned to you, with project and due date.

### When it runs
On a schedule, local time. The time can be changed at the trigger.

### What it does not do
It sends nothing: the draft is in your drafts. Tasks of others are not included; more than 200 tasks are cut off.

### Undo
Delete the draft or “{lUndo}” in the log.`,
};

addCatalog(automationReadmesDe, automationReadmesEn);
