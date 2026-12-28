// Konversationen als Text/Link für die System-Zwischenablage: Betreff, Absender, Datum, Link.

import type { ID, State } from "../../domain/types";
import { stripPrefix } from "../../domain/mail-actions";
import { fmtDate, fmtTime } from "../../domain/dates";
import { linkHtml, objectLink, type ClipText } from "../../ui/clipboard";
import { t } from "../../i18n";

export function describeConversations(s: State, ids: ID[], mailboxIds: ID[], _projectId: ID | null): ClipText | null {
  const items = ids
    .map((id) => {
      const mails = s.mails.filter((m) => m.conversationId === id && !m.isDraft && (mailboxIds.includes(m.mailboxId) || !mailboxIds.length)).sort((a, b) => a.date.localeCompare(b.date));
      const latest = mails.at(-1) ?? s.mails.find((m) => m.conversationId === id);
      if (!latest) return null;
      const subject = stripPrefix(mails[0]?.subject ?? latest.subject) || t("common.noSubject");
      const from = latest.direction === "in" ? latest.from.name || latest.from.email : `an ${latest.to.map((a) => a.name || a.email).join(", ") || "—"}`;
      const link = objectLink(s, "mail", id);
      return { subject, meta: `${from}, ${fmtDate(latest.date, { year: true })} ${fmtTime(latest.date)}`, link };
    })
    .filter((x): x is { subject: string; meta: string; link: string } => !!x);
  if (!items.length) return null;
  return {
    label: t("mail.emails", { count: items.length }),
    text: items.map((i) => `${i.subject} – ${i.meta}\n${i.link}`).join("\n\n"),
    html: items.map((i) => `${linkHtml(i.link, i.subject)} – ${i.meta.replace(/</g, "&lt;")}`).join("<br>"),
  };
}
