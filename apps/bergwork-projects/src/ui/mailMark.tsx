// #362: Eine Wahl, nach der Planner einem Kollegen eine Mail schickt (Zuweisen), trägt ein kleines Mail-Zeichen am
// Eintrag – sichtbar ohne Hover, also auch am Handy und Touchscreen. Kein Text; der Satz („Planner schickt … eine
// Mail“) steht als Tooltip am Desktop und als aria-description am Eintrag für Screenreader. Die Rückfrage bleibt.

import { Mail } from "./icons";

export function MailMark() {
  return <Mail size={14} className="app-mail-mark" aria-hidden data-mail-mark="" />;
}

/** Menüeintrag, nach dem Planner der Person eine Mail schickt: Zeichen, Tooltip (Desktop) und Screenreader-Satz */
export const mailAnnounce = (text: string) => ({ tip: text, note: text, mark: <MailMark /> });
