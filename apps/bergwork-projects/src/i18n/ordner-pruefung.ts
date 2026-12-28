// Prüfung „Doppelte und verwaiste Ordner“ (#346, platform/ordner-pruefung.ts; Ansicht „Ablagen“)

import { addCatalog, type Catalog } from "./index";

export const ordnerPruefungDe = {
  "op.title": "Doppelte und verwaiste Ordner",
  "op.check": "Prüfen",
  "op.none": "Nichts gefunden",
  "op.doppelt": "doppelt in Microsoft 365",
  "op.verwaist": "nur auf diesem PC, nicht synchronisiert",
  "op.neben": "neben „{name}“",
  "op.entries": { one: "{count} Eintrag", other: "{count} Einträge" },
  "op.merge": "Zusammenführen …",
  "op.mergeInto": "In „{name}“ zusammenführen",
  "op.upload": "Verwaisten Ordner hochladen …",
  "op.uploadInto": "In „{name}“ hochladen",
  "op.merged": { one: "{count} Eintrag nach „{name}“ verschoben", other: "{count} Einträge nach „{name}“ verschoben" },
  "op.uploaded": { one: "{count} Datei hochgeladen", other: "{count} Dateien hochgeladen" },
} as const;

export const ordnerPruefungEn: Catalog<typeof ordnerPruefungDe> = {
  "op.title": "Duplicate and orphaned folders",
  "op.check": "Check",
  "op.none": "Nothing found",
  "op.doppelt": "duplicate in Microsoft 365",
  "op.verwaist": "only on this PC, not synced",
  "op.neben": "next to “{name}”",
  "op.entries": { one: "{count} item", other: "{count} items" },
  "op.merge": "Merge …",
  "op.mergeInto": "Merge into “{name}”",
  "op.upload": "Upload orphaned folder …",
  "op.uploadInto": "Upload to “{name}”",
  "op.merged": { one: "{count} item moved to “{name}”", other: "{count} items moved to “{name}”" },
  "op.uploaded": { one: "{count} file uploaded", other: "{count} files uploaded" },
};

addCatalog(ordnerPruefungDe, ordnerPruefungEn);
