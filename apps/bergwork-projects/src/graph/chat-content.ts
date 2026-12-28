// Inhalt einer Teams-Nachricht so lesen, wie Teams ihn zeigt (Rückmeldung 20.11.2026: Vorschauen im Chat funktionieren
// noch nicht): eingebettete Bilder (hostedContents, beim Anzeigen nachgeladen), Emojis als Zeichen, Dateien
// (SharePoint/OneDrive-Verweise), Karten von Apps (Adaptive/Hero/Thumbnail/Connector) als lesbarer Text,
// Link-Vorschauen und Besprechungen mit „Teilnehmen“. Reine Funktionen (ohne Netz), getestet in chat-content.test.ts.

import type { ChatCard } from "../domain/types";
import type { GChatMessage } from "./pull";
import { decodeEntities, htmlToText } from "./util";
import { appLog } from "../platform/applog";
import { chatLink, linkLabels, safeLink } from "../domain/chat-links";
import { parseRef } from "../domain/chat-refs";
import { MEETING_LINK } from "../domain/mail-html";
import { codeHtmlToFences } from "../domain/chat-code";

export { MEETING_LINK };

export interface HostedImage {
  /** hostedContent-ID */
  id: string;
  /** Graph-Pfad ohne Basis, z. B. `/chats/{id}/messages/{id}/hostedContents/{id}/$value` */
  path: string;
  alt?: string;
}

export interface ChatContent {
  text: string;
  images: HostedImage[];
  cards: ChatCard[];
  /** Dateien (Verweise auf SharePoint/OneDrive) */
  files: { id: string; name: string; url: string }[];
}

const attr = (tag: string, name: string) => new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`, "i").exec(tag)?.[1] ?? new RegExp(`\\s${name}\\s*=\\s*'([^']*)'`, "i").exec(tag)?.[1];
// i18n-ignore (HTML-Attributname, kein Text für Nutzer)
const ALT = "alt";
const decode = (v: string) => v.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

const URL_RE = /https?:\/\/[^\s"'<>)\]]+[^\s"'<>)\].,;:!?]/gi;

/** Graph-Pfad aus einer hostedContents-Adresse (`https://graph.microsoft.com/v1.0/chats/…/$value`) */
export function hostedPath(src: string): string | undefined {
  const m = /\/v1\.0(\/(?:chats|teams)\/[^"?#]+\/hostedContents\/([^/"?#]+)\/\$value)/i.exec(decode(src));
  return m?.[1];
}

const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** schon gemeldete nicht erlaubte Linkziele (je Schema eine Protokollzeile je Sitzung) */
const refused = new Set<string>();

/**
 * Link im Text: Ziel bleibt (#282) – mit eigenem Text als `[Text](Ziel)` (domain/chat-links.ts), berg:work-Verweise nackt
 * (werden zur Karte), nicht erlaubte Ziele nur als Text
 */
function anchorText(attrs: string, inner: string): string {
  const label = inner.replace(/<[^>]+>/g, "");
  const href = decode(attr(attrs, "href") ?? "").trim();
  if (!href) return label;
  if (parseRef(href) || /^(?:bergwork|tauri):\/\//i.test(href)) return escHtml(href);
  if (!safeLink(href)) {
    const scheme = /^[a-z][\w+.-]*:/i.exec(href)?.[0].toLowerCase() ?? "?";
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (!refused.has(scheme)) appLog("info", "chat", `Linkziel ${scheme} nicht erlaubt, nur Text`);
    refused.add(scheme);
    return label;
  }
  return escHtml(chatLink(decodeEntities(label), href));
}

/** Text und eingebettete Bilder aus dem HTML-Körper */
function readBody(g: GChatMessage): { text: string; images: HostedImage[] } {
  if (g.body.contentType !== "html") return { text: g.body.content, images: [] };
  const images: HostedImage[] = [];
  const html = codeHtmlToFences(g.body.content)
    // Emojis (Teams: <emoji alt="😀"> bzw. <img itemtype="…/Emoji" alt="😀">) als Zeichen
    .replace(/<emoji\b[^>]*>(?:<\/emoji>)?/gi, (tag) => decode(attr(tag, ALT) ?? ""))
    .replace(/<img\b[^>]*>/gi, (tag) => {
      const alt = attr(tag, ALT);
      if (/schema\.skype\.com\/Emoji/i.test(tag)) return decode(alt ?? "");
      const path = hostedPath(attr(tag, "src") ?? "");
      if (path) {
        const id = /hostedContents\/([^/]+)\/\$value/.exec(path)![1]!;
        if (!images.some((x) => x.id === id)) images.push({ id, path, alt: alt ? decode(alt) : undefined });
        return "";
      }
      return alt ? decode(alt) : "";
    })
    // Platzhalter der Anhänge im Text
    .replace(/<attachment\b[^>]*>(?:<\/attachment>)?/gi, "")
    .replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_, attrs: string, inner: string) => anchorText(attrs, inner));
  return { text: htmlToText(html), images };
}

type Json = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const plain = (v: unknown) => {
  const s = str(v);
  return s ? htmlToText(s) : undefined;
};

function openUrls(list: unknown): { title: string; url: string }[] {
  if (!Array.isArray(list)) return [];
  const out: { title: string; url: string }[] = [];
  for (const a of list as Json[]) {
    const url = str(a.url) ?? (str(a.type) === "openUrl" ? str(a.value) : undefined) ?? str((a.targets as Json[] | undefined)?.[0]?.uri);
    const title = str(a.title) ?? str(a.name);
    if (url && /^https?:\/\//i.test(url) && title) out.push({ title, url });
  }
  return out;
}

/** Adaptive Card → lesbarer Text: TextBlocks, Faktenlisten, Knöpfe „Link öffnen“ (verschachtelte Container) */
export function adaptiveText(card: Json): ChatCard {
  const lines: string[] = [];
  const actions: { title: string; url: string }[] = [];
  const walk = (items: unknown) => {
    if (!Array.isArray(items)) return;
    for (const it of items as Json[]) {
      const type = str(it.type);
      if (type === "TextBlock" || type === "RichTextBlock") {
        const text = str(it.text) ?? (Array.isArray(it.inlines) ? (it.inlines as Json[]).map((x) => str(x.text) ?? "").join("") : undefined);
        if (text) lines.push(text);
      } else if (type === "FactSet" && Array.isArray(it.facts)) for (const f of it.facts as Json[]) lines.push(`${str(f.title) ?? ""}: ${str(f.value) ?? ""}`);
      else if (type === "ActionSet") actions.push(...openUrls(it.actions));
      walk(it.items);
      walk(it.columns);
      walk(it.body);
    }
  };
  walk(card.body);
  actions.push(...openUrls(card.actions));
  const [title, ...rest] = lines;
  return { kind: "card", title, text: rest.join("\n") || undefined, actions: actions.length ? actions : undefined };
}

/** Karte eines Anhangs (Apps, Bots, Connectoren); unbekannte Arten: nichts */
export function cardOf(contentType: string, content: string | null | undefined): ChatCard | undefined {
  let c: Json = {};
  try {
    c = content ? (JSON.parse(content) as Json) : {};
  } catch {
    return undefined;
  }
  const type = contentType.toLowerCase();
  if (type === "application/vnd.microsoft.card.adaptive") return adaptiveText(c);
  if (type === "application/vnd.microsoft.card.hero" || type === "application/vnd.microsoft.card.thumbnail") {
    const text = [plain(c.subtitle), plain(c.text)].filter(Boolean).join("\n");
    return { kind: "card", title: plain(c.title), text: text || undefined, url: str((c.tap as Json | undefined)?.value), actions: openUrls(c.buttons).length ? openUrls(c.buttons) : undefined };
  }
  if (type.endsWith(".card.o365connector")) {
    const sections = Array.isArray(c.sections) ? (c.sections as Json[]) : [];
    const text = [plain(c.text), ...sections.flatMap((x) => [plain(x.activityTitle), plain(x.activityText), plain(x.text)])].filter(Boolean).join("\n");
    return { kind: "card", title: plain(c.title) ?? plain(c.summary), text: text || undefined, actions: openUrls(c.potentialAction).length ? openUrls(c.potentialAction) : undefined };
  }
  return undefined;
}

/** Alles, was die Nachricht zeigt (ohne Netz); Besprechungs- und Weblinks als Karten (höchstens 3 Links) */
export function readChatContent(g: GChatMessage): ChatContent {
  const { text, images } = readBody(g);
  const cards: ChatCard[] = [];
  const files: ChatContent["files"] = [];
  for (const a of g.attachments ?? []) {
    if (a.contentType === "reference" && a.contentUrl) files.push({ id: a.id, name: a.name || a.contentUrl.split("/").pop() || "", url: a.contentUrl });
    else if (a.contentType !== "messageReference") {
      const card = cardOf(a.contentType, a.content);
      if (card && (card.title || card.text || card.actions)) cards.push(card);
    }
  }
  const source = `${g.body.content} ${(g.attachments ?? []).map((a) => a.content ?? "").join(" ")}`;
  const join = MEETING_LINK.exec(decode(source))?.[0];
  if (join) cards.push({ kind: "meeting", url: join });
  const seen = new Set<string>(files.map((f) => f.url));
  // Links mit eigenem Text bleiben Links im Text, ohne Vorschaukarte (wie bisher)
  for (const url of decode(linkLabels(text)).match(URL_RE) ?? []) {
    if (seen.has(url) || MEETING_LINK.test(url) || cards.filter((c) => c.kind === "link").length >= 3) continue;
    seen.add(url);
    let host = url;
    try {
      host = new URL(url).hostname.replace(/^www\./, "");
    } catch {
      continue;
    }
    cards.push({ kind: "link", title: host, text: url, url });
  }
  return { text, images, cards, files };
}

/** Systemereignis, das Teams im Verlauf zeigt (sonst undefined = nicht anzeigen) */
export function systemOf(g: GChatMessage): "callStarted" | "callEnded" | undefined {
  const type = g.eventDetail?.["@odata.type"] ?? "";
  if (/callStartedEventMessageDetail$/i.test(type)) return "callStarted";
  if (/callEndedEventMessageDetail$/i.test(type)) return "callEnded";
  return undefined;
}
