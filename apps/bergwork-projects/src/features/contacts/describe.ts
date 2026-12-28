// Kontakte und Mitarbeiter als Text (Visitenkarte) für die System-Zwischenablage.

import type { ID, State } from "../../domain/types";
import { type ClipText } from "../../ui/clipboard";
import { t } from "../../i18n";
import "../../i18n/ansichten";

const esc = (v: string) => v.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

export function describeContacts(s: State, ids: ID[]): ClipText | null {
  const cards = ids
    .map((id) => {
      const c = s.contacts.find((x) => x.id === id);
      if (c) return [c.name, [c.jobTitle, c.organization].filter(Boolean).join(", "), ...c.emails, ...c.phones, c.address].filter((v): v is string => !!v && !!v.trim());
      const p = s.people.find((x) => x.id === id);
      if (p) return [p.name, [p.title, s.company.name].filter(Boolean).join(", "), p.email, p.phone].filter((v): v is string => !!v && !!v.trim());
      return null;
    })
    .filter((c): c is string[] => !!c);
  if (!cards.length) return null;
  return {
    label: cards.length === 1 ? t("common.contact") : t("contacts.contacts2", { count: cards.length }),
    text: cards.map((c) => c.join("\n")).join("\n\n"),
    html: cards.map((c) => c.map((line, i) => (line.includes("@") && !line.includes(" ") ? `<a href="mailto:${esc(line)}">${esc(line)}</a>` : i === 0 ? `<b>${esc(line)}</b>` : esc(line))).join("<br>")).join("<br><br>"),
  };
}
