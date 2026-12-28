// Seitensymbole: Emoji oder bekannter Icon-Name aus OneNote-Seiten.

import { CalendarCheck, FileText, ListChecks, type LucideIcon } from "../../ui/icons";

const NAMED: Record<string, LucideIcon> = { "calendar-check": CalendarCheck, "list-checks": ListChecks, "file-text": FileText };

/** Seitensymbol: Emoji oder bekannter Name; ohne Symbol ein Seitensymbol */
export function PageIcon({ icon, size = 16 }: { icon?: string; size?: number }) {
  if (!icon) return <FileText size={size} strokeWidth={1.6} className="nt-page-icon is-default" aria-hidden />;
  const Cmp = NAMED[icon];
  if (Cmp) return <Cmp size={size} strokeWidth={1.6} className="nt-page-icon" aria-hidden />;
  return (
    <span className="nt-page-icon is-emoji" style={{ fontSize: size, lineHeight: 1 }} aria-hidden>
      {icon}
    </span>
  );
}
