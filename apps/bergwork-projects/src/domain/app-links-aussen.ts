// App-Links (`bergwork://…`) in Mails an Empfänger außerhalb des Unternehmens (#283): dort öffnet sie nichts, sie tragen
// aber interne Kennungen (Projektordner, Planner-ID, Microsoft-365-Adresse) nach außen. Hineingezogene bzw. eingefügte
// Verweise (`Titel: bergwork://o/…`, features/dnd/targets.tsx `linkText`; als HTML `<a href="bergwork://…">Titel</a>`)
// werden für solche Mails zum Titel. An Kollegen bleiben sie, wie sie sind.

import type { Address, ChatChannel, MailMessage, State } from "./types";
import { withRefs } from "./chat-refs";

const domainOf = (email: string) => email.trim().toLowerCase().split("@")[1] ?? "";

/** Domains des Unternehmens: Firmendomain und die der eigenen Postfächer */
function ownDomains(s: Pick<State, "company" | "mailboxes">): Set<string> {
  const out = new Set<string>();
  const main = s.company?.domain?.trim().toLowerCase();
  if (main) out.add(main);
  for (const b of s.mailboxes ?? []) if (b.address) out.add(domainOf(b.address));
  out.delete("");
  return out;
}

/** Empfänger (An, CC, BCC) außerhalb des Unternehmens; ohne bekannte Domain zählt jeder als außerhalb */
export function outsideRecipients(s: Pick<State, "company" | "mailboxes">, m: Pick<MailMessage, "to" | "cc" | "bcc">): Address[] {
  const own = ownDomains(s);
  return [...m.to, ...m.cc, ...(m.bcc ?? [])].filter((a) => !own.has(domainOf(a.email)));
}

/** `Titel: bergwork://…` → `Titel`; ein einzeln stehender App-Link fällt weg */
export function withoutAppLinksText(text: string): string {
  return text.replace(/[ \t]*:[ \t]*bergwork:\/\/[^\s<>"']+/gi, "").replace(/bergwork:\/\/[^\s<>"']+/gi, "");
}

/** HTML: `<a href="bergwork://…">Titel</a>` → `Titel`, dazu dieselben Textformen wie oben */
export function withoutAppLinksHtml(html: string): string {
  const anchors = html.replace(/<a\b[^>]*\bhref\s*=\s*(["'])\s*bergwork:[^"']*\1[^>]*>([\s\S]*?)<\/a\s*>/gi, "$2");
  return withoutAppLinksText(anchors);
}

export const hasAppLink = (x: string | undefined) => !!x && /bergwork:\/\//i.test(x);

const flat = (t: string) => t.replace(/\s+/g, " ").trim();

/**
 * Beschreibung aus Outlook zurück (#283): Ist sie genau die gekürzte Fassung der lokalen (ohne App-Links, an Teilnehmer
 * außerhalb gegangen), bleibt die lokale mit Links – nur im Zustand dieses Geräts, nichts davon in Exchange. Sonst hat
 * jemand in Outlook geändert, dann gilt Outlook
 */
export function keepLocalLinks(fromOutlook: string | undefined, local: string | undefined): string | undefined {
  if (!local || !hasAppLink(local) || fromOutlook === undefined) return fromOutlook;
  return flat(withoutAppLinksText(local)) === flat(fromOutlook) ? local : fromOutlook;
}

/** Mail ohne App-Links, sobald ein Empfänger außerhalb des Unternehmens ist; sonst unverändert (dasselbe Objekt) */
export function forOutside<M extends MailMessage>(s: Pick<State, "company" | "mailboxes">, m: M): M {
  if (!hasAppLink(m.body) && !hasAppLink(m.html)) return m;
  if (!outsideRecipients(s, m).length) return m;
  return { ...m, body: withoutAppLinksText(m.body), ...(m.html !== undefined ? { html: withoutAppLinksHtml(m.html) } : {}) };
}

/**
 * Mitglieder eines Chats außerhalb des Unternehmens (Gäste); wer keine bekannte Person mit Adresse ist (Gast aus einem
 * anderen Mandanten), zählt als außerhalb
 */
export function chatOutsiders(s: Pick<State, "company" | "mailboxes" | "people" | "me">, ch: Pick<ChatChannel, "memberIds">): Address[] {
  const to = ch.memberIds
    .filter((id) => id !== s.me)
    .map((id) => {
      const p = s.people.find((x) => x.id === id);
      return { name: p?.name ?? "", email: p?.email ?? "" };
    });
  return outsideRecipients(s, { to, cc: [] });
}

/**
 * Chatnachricht mit angehängten Verweisen: an Kollegen je Verweis eine Zeile mit Link; in einem Chat mit Gästen nur der
 * Titel, App-Links im Text fallen weg (wie bei Mails und Terminen)
 */
export function chatBodyFor(s: Pick<State, "company" | "mailboxes" | "people" | "me">, ch: Pick<ChatChannel, "memberIds">, text: string, refs: { title: string; link: string }[]): string {
  if (!chatOutsiders(s, ch).length) return withRefs(text, refs.map((r) => r.link).filter(Boolean));
  return withoutAppLinksText(withRefs(text, refs.map((r) => (r.link ? `${r.title}: ${r.link}` : r.title)).filter(Boolean))).trim();
}

/** Text für einen Chat (Weiterleiten): mit Gästen ohne App-Links, sonst unverändert */
export function chatTextFor(s: Pick<State, "company" | "mailboxes" | "people" | "me">, ch: Pick<ChatChannel, "memberIds">, text: string): string {
  return /bergwork:\/\//i.test(text) && chatOutsiders(s, ch).length ? withoutAppLinksText(text).trim() : text;
}
