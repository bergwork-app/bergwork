// Anhänge nachgeladen (#264): Vorschau-Dialog, Projektdatei wählen, Download und Upload ziehen Vorschau, Dateiabgleich-
// Zugriffe und Profile mit (gut 120 kB roh). Die Mail-Startansicht (Verlauf und Klassisch) braucht davon nur den Chip
// (attachment-chip.tsx); der Rest lädt beim Bedienen und ist nach dem ersten Bild im Leerlauf vorgewärmt (MailView).
import { type ComponentProps } from "react";
import { nachladen } from "../../ui/nachladen";
import type * as Real from "./attachments";

type Mod = typeof import("./attachments");
let mod: Mod | null = null;

export const loadAttachments = (): Promise<Mod> => import("./attachments").then((m) => (mod = m));

const LazyPreview = nachladen("anhang-vorschau", () => loadAttachments().then((m) => ({ default: m.PreviewDialog })), { schonDa: () => mod && { default: mod.PreviewDialog } });
const LazyPicker = nachladen("projektdatei-wahl", () => loadAttachments().then((m) => ({ default: m.ProjectFilePicker })), { schonDa: () => mod && { default: mod.ProjectFilePicker } });

export function PreviewDialog(props: ComponentProps<typeof Real.PreviewDialog>) {
  return (
    <LazyPreview {...props} />
  );
}

export function ProjectFilePicker(props: ComponentProps<typeof Real.ProjectFilePicker>) {
  return (
    <LazyPicker {...props} />
  );
}

export const downloadAttachment = (...args: Parameters<Mod["downloadAttachment"]>) => loadAttachments().then((m) => m.downloadAttachment(...args));
export const fileToAttachment = (...args: Parameters<Mod["fileToAttachment"]>) => loadAttachments().then((m) => m.fileToAttachment(...args));
export const nodesToAttachments = (...args: Parameters<Mod["nodesToAttachments"]>) => loadAttachments().then((m) => m.nodesToAttachments(...args));

/** Dateiauswahl des Systems: sofort in der Klick-Geste, wenn geladen (vorgewärmt); sonst gleich nach dem Laden */
export function pickUpload(...args: Parameters<Mod["pickUpload"]>): void {
  if (mod) return mod.pickUpload(...args);
  void loadAttachments().then((m) => m.pickUpload(...args));
}
