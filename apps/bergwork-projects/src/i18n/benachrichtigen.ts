// Benachrichtigungen (#174/#184, domain/notices.ts): Knopf „Benachrichtigen“, Liste oben, ! in der Projektleiste.
// Eigener Katalog mit Präfix „notices.“, nachgeladen mit features/notices.

import { addCatalog, type Catalog } from "./index";

export const benachrichtigenDe = {
  "notices.title": "Benachrichtigungen",
  "notices.notify": "Benachrichtigen",
  "notices.notified": "{name} benachrichtigt",
  "notices.ack": "Zur Kenntnis genommen",
  "notices.ackAll": "Alle zur Kenntnis genommen",
  "notices.empty": "Keine neuen Benachrichtigungen",
  "notices.gone": "Nicht mehr vorhanden",
  "notices.others": "Weitere Kollegen",
  "notices.needsProject": "Nur an Einträgen in einem Projekt",
  "notices.nobody": "Keine Kollegen",
  "notices.fromKind": "{name} · {kind}",
  "notices.newMail": "Neue Mail",
  "notices.unsure": "Nicht sicher, ob gesendet",
  "notices.newMessages": { one: "{count} neue Nachricht", other: "{count} neue Nachrichten" },
  "notices.kind.task": "Aufgabe",
  "notices.kind.mail": "Mail",
  "notices.kind.event": "Termin",
  "notices.kind.file": "Datei",
  "notices.kind.note": "Notiz",
  "notices.kind.chat": "Nachricht",
  "notices.kind.contact": "Kontakt",
  "notices.kind.project": "Projekt",
} as const;

export const benachrichtigenEn: Catalog<typeof benachrichtigenDe> = {
  "notices.title": "Notifications",
  "notices.notify": "Notify",
  "notices.notified": "{name} notified",
  "notices.ack": "Mark as seen",
  "notices.ackAll": "Mark all as seen",
  "notices.empty": "No new notifications",
  "notices.gone": "No longer available",
  "notices.others": "Other colleagues",
  "notices.needsProject": "Only for items in a project",
  "notices.nobody": "No colleagues",
  "notices.fromKind": "{name} · {kind}",
  "notices.newMail": "New email",
  "notices.unsure": "Not sure if sent",
  "notices.newMessages": { one: "{count} new message", other: "{count} new messages" },
  "notices.kind.task": "Task",
  "notices.kind.mail": "Email",
  "notices.kind.event": "Event",
  "notices.kind.file": "File",
  "notices.kind.note": "Note",
  "notices.kind.chat": "Message",
  "notices.kind.contact": "Contact",
  "notices.kind.project": "Project",
};

addCatalog(benachrichtigenDe, benachrichtigenEn);
