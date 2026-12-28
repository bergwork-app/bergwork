/** The texts of the system's file dialogs. They are built by the hosts, outside the editor's own translations (ui/i18n.ts). */

const GERMAN = {
  'Open': 'Datei öffnen', 'Save As': 'Speichern unter', 'Choose Folder': 'Ordner auswählen',
  'berg:work Image project or PSD': 'berg:work Image-Projekt oder PSD', 'Projects and images': 'Projekte und Bilder',
  'Images and projects': 'Bilder und Projekte', 'Images': 'Bilder', 'Placeable content': 'Platzierbare Inhalte',
  'Photoshop brushes': 'Photoshop-Pinsel', 'PNG image': 'PNG-Bild', 'JPEG image': 'JPEG-Bild', 'WebP image': 'WebP-Bild',
  'AVIF image': 'AVIF-Bild', 'TIFF image': 'TIFF-Bild', 'Exported images (ZIP)': 'Exportierte Bilder (ZIP)',
  'berg:work recipe': 'berg:work-Rezept',
} as const;

export type FileDialogText = keyof typeof GERMAN;

/** `locale` as the host page chose it for the editor. */
export function fileDialogText(locale: 'de' | 'en' = 'en'): (text: FileDialogText) => string {
  return (text) => (locale === 'de' ? GERMAN[text] : text);
}
