// Code in Chatnachrichten (#191, Rückmeldung 25.11.2026: im Chat Code formatieren und eingefügten Code als
// einklappbaren Block zeigen). Wie Teams: ```-Zäune sind ein Codeblock, `…` ist Code im Satz. Gespeichert
// bleibt der Text mit Zäunen; nach Teams geht HTML (`<pre>` bzw. `<code>`), das Teams als Code zeigt; aus Teams kommt
// `<codeblock>`/`<pre>`/`<code>` als Zäune zurück. Reine Funktionen (chat-code.test.ts).

import { splitChatLinks } from "./chat-links";

export type ChatSegment = { kind: "text"; text: string } | { kind: "code"; text: string; lang?: string };

const FENCE = /```(?:([\w+#.-]*)[ \t]*\n)?([\s\S]*?)(?:\n?```|$)/g;

/** Text in Absätze und Codeblöcke zerlegen; ein offener Zaun reicht bis zum Ende */
export function splitCode(text: string): ChatSegment[] {
  const out: ChatSegment[] = [];
  let at = 0;
  for (const m of text.matchAll(FENCE)) {
    if (m.index! > at) out.push({ kind: "text", text: text.slice(at, m.index).replace(/\n+$/, "") });
    const lang = m[1]?.trim();
    out.push({ kind: "code", text: m[2]!, ...(lang ? { lang } : {}) });
    at = m.index! + m[0].length;
    if (text[at] === "\n") at += 1;
  }
  if (at < text.length) out.push({ kind: "text", text: text.slice(at) });
  return out.filter((x) => x.kind === "code" || x.text);
}

/** Code im Satz: `…` (ohne Zeilenumbruch) */
export function splitInline(text: string): { text: string; code: boolean }[] {
  return text
    .split(/(`[^`\n]+`)/g)
    .filter(Boolean)
    .map((p) => (/^`[^`\n]+`$/.test(p) ? { text: p.slice(1, -1), code: true } : { text: p, code: false }));
}

/** Steht die Stelle in einem offenen Codeblock? (Eingabe: Enter macht dort eine neue Zeile wie in Teams) */
export const insideFence = (text: string, caret: number) => (text.slice(0, caret).match(/```/g)?.length ?? 0) % 2 === 1;

/** Sieht eingefügter Text wie Code/Protokoll aus? (mehrere Zeilen mit Einrückung, Klammern, Zuweisungen …) */
export function looksLikeCode(text: string): boolean {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 3 || text.includes("```")) return false;
  const codey = lines.filter((l) => /^(\t| {2,})\S/.test(l) || /[{};]\s*$/.test(l) || /^\s*(<\/?[a-z][\w:-]*[\s>]|#include|import |from |def |function |const |let |var |class |public |private |SELECT |INSERT |UPDATE |if\s*\(|for\s*\(|return\b|\/\/|#\s)/i.test(l) || /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d/.test(l)).length;
  return codey / lines.length >= 0.4;
}

/** Ab so vielen Zeilen klappt ein Block bzw. eine Nachricht in der Ansicht ein */
export const FOLD_LINES = 12;
export const lineCount = (text: string) => text.split("\n").length;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Fließtext mit Links `[Text](Ziel)` (domain/chat-links.ts) als `<a href>` */
const proseHtml = (text: string) => splitChatLinks(text).map((p) => ("text" in p ? esc(p.text) : `<a href="${esc(p.url)}">${esc(p.label)}</a>`)).join("");

/** Nachrichtentext → HTML für Teams: Absätze, Codeblöcke als `<pre>`, Code im Satz als `<code>`, Links als `<a>` */
export function chatTextToHtml(text: string): string {
  return splitCode(text)
    .map((seg) =>
      seg.kind === "code"
        ? `<pre>${esc(seg.text)}</pre>`
        : seg.text
            .split(/\n{2,}/)
            .map((p) => `<p>${splitInline(p).map((x) => (x.code ? `<code>${esc(x.text)}</code>` : proseHtml(x.text))).join("").replace(/\n/g, "<br>")}</p>`)
            .join(""),
    )
    .join("");
}

/** Codeblöcke und Code im Satz einer Teams-Nachricht (HTML) zu Zäunen, bevor der Rest zu Text wird */
export function codeHtmlToFences(html: string): string {
  const inner = (s: string) =>
    s
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div)>\s*/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/\n+$/, "");
  return html
    // nach einem Absatz (`</p>` = Zeilenende) kein zusätzlicher Umbruch, sonst bekäme jeder Rundweg eine Leerzeile
    .replace(/(<\/(?:p|div)>\s*)?<(codeblock|pre)\b[^>]*>([\s\S]*?)<\/\2>/gi, (_, close: string | undefined, _tag: string, body: string) => `${close ?? "<br>"}\`\`\`<br>${inner(body).replace(/\n/g, "<br>")}<br>\`\`\`<br>`)
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, body: string) => `\`${inner(body)}\``);
}
