// Bilder an Aufgaben (#300, 03.12.2026). Eigener Katalog mit Präfix „taskImg.“. Generisches Maskulinum, kein Erklärtext.

import { addCatalog, type Catalog } from "./index";

export const aufgabenBilderDe = {
  "taskImg.added": "Bild angehängt",
  "taskImg.fallbackName": "Bild",
  "taskImg.images": "Bilder",
  "taskImg.uploading": "Wird hochgeladen",
  "taskImg.failed": "Nicht hochgeladen",
  "taskImg.showInFiles": "In der Ablage zeigen",
  "taskImg.count": "{n} von {total}",
  "taskImg.err.notUploaded": "Nicht in OneDrive/SharePoint angekommen",
} as const;

export const aufgabenBilderEn: Catalog<typeof aufgabenBilderDe> = {
  "taskImg.added": "Image attached",
  "taskImg.fallbackName": "Image",
  "taskImg.images": "Images",
  "taskImg.uploading": "Uploading",
  "taskImg.failed": "Not uploaded",
  "taskImg.showInFiles": "Show in files",
  "taskImg.count": "{n} of {total}",
  "taskImg.err.notUploaded": "Didn’t reach OneDrive/SharePoint",
};

addCatalog(aufgabenBilderDe, aufgabenBilderEn);
