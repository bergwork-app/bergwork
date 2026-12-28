// Mail-Vorschau wie Outlook (Rückmeldung 20.11.: eingebettete Bilder fehlen in der Vorschau):
// HTML einer Mail für die Anzeige im abgeschotteten iframe aufbereiten. Positivliste statt Schwarzliste – alles, was
// nicht ausdrücklich erlaubt ist, fällt weg (Tags, Attribute, URL-Schemata, CSS-Konstrukte). Ohne DOM, damit es auch
// in den Tests (Node) läuft. Weitere Schutzschichten liegen im Aufrufer: iframe `sandbox` ohne `allow-scripts` und
// eine strenge Content-Security-Policy im Dokument (`mailDocument`).
//
// - Eingebettete Bilder (`cid:…`, Outlook `isInline`) werden durch data:-URLs ersetzt, sobald geladen.
// - Externe Bilder (http/https in <img>, `background`, CSS `url()`) sind standardmäßig blockiert und werden gezählt
//   („Bilder laden“ wie in Outlook, je Absender merkbar).

import { contentUrl } from "./external-url";
import { cssAnpassen, grundSchrift, type FarbAnpassung, type Farben } from "./mail-farben";

const decode = (s: string) =>
  s.replace(/&(#x?[0-9a-f]+|[a-z]+);?/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", colon: ":", tab: "\t", newline: "\n" } as Record<string, string>)[e.toLowerCase()] ?? m;
  });
const escAttr = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Tags, die samt Inhalt wegfallen (Code, eingebettete Fremdinhalte, Formulare, Kopf-Metadaten) */
const DROP_WITH_CONTENT = new Set(["script", "noscript", "iframe", "frame", "frameset", "object", "embed", "applet", "title", "template", "svg", "math", "xml", "textarea", "select", "option", "button"]);
/** Erlaubte Tags (übrige: Tag weg, Inhalt bleibt – z. B. Outlook `o:p`, html/head/body, form) */
const ALLOWED = new Set(
  "a abbr address b big blockquote br caption center cite code col colgroup dd del dfn div dl dt em font h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p pre q s samp small span strike strong sub sup table tbody td tfoot th thead tr tt u ul wbr".split(" "),
);
const VOID = new Set(["br", "hr", "img", "col", "wbr"]);
/** Erlaubte Attribute (alle Tags); href/src/background werden gesondert geprüft */
const ATTRS = new Set( // i18n-ignore (HTML-Attributnamen, kein UI-Text)
  "align valign width height bgcolor color face size border cellpadding cellspacing colspan rowspan dir lang title alt start type span nowrap abbr headers scope summary class role aria-label aria-hidden".split(" "),
);

export interface MailHtmlOptions {
  /** cid (klein, ohne <>) → data:-URL der geladenen eingebetteten Bilder */
  inline?: ReadonlyMap<string, string>;
  /** externe Bilder laden (Klick „Bilder laden“ bzw. gemerkter Absender) */
  allowRemote?: boolean;
  /** Dunkelmodus: Farben der Mail an die Fläche anpassen (domain/mail-farben.ts); fehlt = Farben wie in der Mail */
  farben?: FarbAnpassung;
  /** „[cid:…]“ im Text als eingebettetes Bild zeigen (Anzeige); aus = Text bleibt (Einfügen im Editor) */
  cidText?: boolean;
}

export interface MailHtmlResult {
  /** bereinigtes HTML (Inhalt von <body>, inkl. erlaubter <style>-Blöcke) */
  html: string;
  /** Anzahl blockierter externer Bilder (0 bei `allowRemote`) */
  blocked: number;
  /** referenzierte cid-Bilder, die (noch) nicht in `inline` stehen */
  missing: string[];
}

/** cid-Schlüssel normalisieren: „<image001.png@01DA…>“ → „image001.png@01da…“ */
export const cidKey = (cid: string) => cid.trim().replace(/^cid:/i, "").replace(/^<|>$/g, "").toLowerCase();

/** cid-Verweise im HTML (für das Nachladen nur der wirklich gebrauchten eingebetteten Bilder), auch als „[cid:…]“ im Text */
export function cidRefs(html: string): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(/cid:([^"'\s)>\]]+)/gi)) out.add(cidKey(decode(m[1]!)));
  return [...out];
}

/** „[cid:…]“ im Text eines HTML (Mail, die unterwegs schon einmal Text war) als eingebettetes Bild; Tags bleiben unberührt */
const cidTextAlsBild = (html: string) => html.replace(/(<!--[\s\S]*?-->|<[^>]*>)|\[cid:([^\]\s<>"']{1,200})\]/gi, (m, tag: string | undefined, cid: string | undefined) => (tag ? m : `<img src="cid:${escAttr(cid!)}" alt="">`));

const isRemote = (url: string) => /^(https?:)?\/\//i.test(url);
const SAFE_DATA_IMAGE = /^data:image\/(png|gif|jpe?g|webp|bmp);base64,[a-z0-9+/=\s]+$/i;

/** Bild-URL prüfen: cid → data, data:image ok, extern nur mit Erlaubnis, sonst weg */
function imageUrl(raw: string, opts: MailHtmlOptions, out: { blocked: number; missing: Set<string> }): string | null {
  const url = decode(raw).trim().replace(/[\u0000-\u001f]/g, "");
  if (/^cid:/i.test(url)) {
    const key = cidKey(url);
    const data = opts.inline?.get(key);
    if (data) return data;
    out.missing.add(key);
    return null;
  }
  if (SAFE_DATA_IMAGE.test(url)) return url;
  if (isRemote(url)) {
    if (opts.allowRemote) return url.startsWith("//") ? `https:${url}` : url;
    out.blocked += 1;
    return null;
  }
  return null;
}

function linkUrl(raw: string): string | null {
  // byte-gleich bis auf Steuerzeichen/Umbrüche (#297: vorher wurde ein Leerzeichen zu %20 – OneNote-Seitenlinks kamen
  // verändert an)
  const url = decode(raw).trim().replace(/[\u0000-\u001f\u007f]/g, "");
  // bergwork: Links auf berg:work-Objekte (domain/object-link.ts) – öffnet die App selbst, nie der Browser
  // sonst die enge Liste für fremden Inhalt (domain/external-url.ts): Web, Mail, Telefon, OneNote – ein fremder Absender
  // startet nie per Klick Word/Excel/PowerPoint mit fremder Datei, Teams oder den OneDrive-Abgleich
  if (contentUrl(url) === url || /^bergwork:\/\/o\//i.test(url) || url.startsWith("#")) return url;
  return null;
}

/** CSS (style-Attribut oder <style>-Block) entschärfen; externe url() wie Bilder behandeln */
export function sanitizeCss(css: string, opts: MailHtmlOptions, out: { blocked: number; missing: Set<string> } = { blocked: 0, missing: new Set() }): string {
  let text = css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    // Escapes in CSS (\6a avascript) nicht erst im Browser auflösen lassen
    .replace(/\\[0-9a-f]{1,6}\s?/gi, "")
    .replace(/\\/g, "");
  text = text.replace(/@import[^;]*;?/gi, "").replace(/@font-face\s*\{[^}]*\}/gi, "");
  text = text.replace(/expression\s*\(|behavior\s*:|-moz-binding\s*:|javascript\s*:|vbscript\s*:/gi, "x-blocked:");
  text = text.replace(/url\s*\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (_m, _q: string, u: string) => {
    const ok = imageUrl(u, opts, out);
    return ok ? `url("${ok.replace(/["\\\n]/g, "")}")` : "none";
  });
  return text.replace(/<\/?style/gi, "");
}

/**
 * HTML bereinigen. Ergebnis enthält nur erlaubte Tags und Attribute; Text bleibt als Text (verirrte „<“ werden
 * maskiert). Aufbau neu aus Tokens – kaputtes Markup kann so keine Attribute oder Tags „durchschmuggeln“.
 */
export function sanitizeMailHtml(source: string, opts: MailHtmlOptions = {}): MailHtmlResult {
  const counters = { blocked: 0, missing: new Set<string>() };
  const body = /<body\b[^>]*>([\s\S]*?)(?:<\/body\s*>|$)/i.exec(source);
  // <style> aus dem Kopf mitnehmen (Outlook legt dort Klassen an), Rest des Kopfs nicht
  const headStyles = body ? [...source.slice(0, body.index).matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)].map((m) => m[1]!) : [];
  const html = opts.cidText === false ? (body ? body[1]! : source) : cidTextAlsBild(body ? body[1]! : source);
  const block = (css: string) => {
    const clean = sanitizeCss(css, opts, counters);
    // je Regel für sich anpassen: ein Hintergrund gilt nur für die Schrift derselben Regel
    return opts.farben ? clean.replace(/\{([^{}]*)\}/g, (_m, decl: string) => `{${cssAnpassen(decl, opts.farben!, opts.farben!.base).css}}`) : clean;
  };
  const out: string[] = headStyles.map((css) => `<style>${block(css)}</style>`);
  const stack: string[] = [];
  /** wirksamer Hintergrund je offenem Element (nur mit `farben`) */
  const bgs: string[] = [];
  const curBg = () => bgs.at(-1) ?? opts.farben?.base ?? "";
  let i = 0;
  let dropDepth: string | null = null;
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/y;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      if (!dropDepth) out.push(html.slice(i).replace(/>/g, "&gt;"));
      break;
    }
    if (lt > i && !dropDepth) out.push(html.slice(i, lt).replace(/>/g, "&gt;"));
    i = lt;
    // Kommentare und Bedingungs-Kommentare von Outlook (<!--[if mso]> … <![endif]-->) fallen weg
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith("<!", i) || html.startsWith("<?", i)) {
      const end = html.indexOf(">", i);
      i = end < 0 ? html.length : end + 1;
      continue;
    }
    tagRe.lastIndex = i;
    const m = tagRe.exec(html);
    if (!m) {
      if (!dropDepth) out.push("&lt;");
      i += 1;
      continue;
    }
    i = tagRe.lastIndex;
    const closing = m[1] === "/";
    const name = m[2]!.toLowerCase();
    if (dropDepth) {
      if (closing && name === dropDepth) dropDepth = null;
      continue;
    }
    if (name === "style") {
      if (closing) continue;
      const end = html.toLowerCase().indexOf("</style", i);
      const css = html.slice(i, end < 0 ? html.length : end);
      out.push(`<style>${block(css)}</style>`);
      const close = end < 0 ? -1 : html.indexOf(">", end);
      i = close < 0 ? html.length : close + 1;
      continue;
    }
    if (DROP_WITH_CONTENT.has(name)) {
      if (!closing && !m[4] && !VOID.has(name)) dropDepth = name;
      continue;
    }
    if (!ALLOWED.has(name)) continue;
    if (closing) {
      if (VOID.has(name)) continue;
      const at = stack.lastIndexOf(name);
      if (at < 0) continue;
      while (stack.length > at) {
        out.push(`</${stack.pop()}>`);
        bgs.pop();
      }
      continue;
    }
    const attrs: string[] = [];
    const f = opts.farben;
    // Dunkelmodus: Hintergrund des Elements zuerst (bgcolor bzw. style), die Schrift misst gegen ihn
    const parentBg = curBg();
    let elBg = parentBg;
    const raw = [...(m[3] ?? "").matchAll(/([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)];
    if (f) {
      const bgAttr = raw.find((a) => a[1]!.toLowerCase() === "bgcolor");
      if (bgAttr) elBg = f.bg(decode(bgAttr[2] ?? bgAttr[3] ?? bgAttr[4] ?? ""), parentBg);
    }
    let styled = false;
    for (const a of raw) {
      const key = a[1]!.toLowerCase();
      const value = a[2] ?? a[3] ?? a[4] ?? "";
      if (key === "style") {
        let css = sanitizeCss(decode(value), opts, counters).trim();
        if (f) {
          const r = cssAnpassen(css, f, elBg);
          css = r.css;
          if (r.bg) elBg = r.bg;
          // Links in Stahlblau (eigene Linkfarben der Mail sind oft dunkelblau auf Weiß); ein Knopf mit eigenem Grund
          // behält seine (angepasste) Schrift
          if (name === "a" && !(elBg !== f.base && /(^|[;\s])color\s*:/i.test(css))) css = /(^|[;\s])color\s*:/i.test(css) ? css.replace(/(^|[;\s])color(\s*:\s*)[^;]*/i, `$1color$2${f.link(elBg)}`) : `${css}${css && !css.endsWith(";") ? ";" : ""}color:${f.link(elBg)}`;
          styled = true;
        }
        if (css) attrs.push(`style="${escAttr(css)}"`);
      } else if (key === "href" && name === "a") {
        const url = linkUrl(value);
        if (url) attrs.push(`href="${escAttr(url)}"`);
      } else if ((key === "src" && name === "img") || key === "background") {
        const url = imageUrl(value, opts, counters);
        if (url) attrs.push(`${key}="${escAttr(url)}"`);
        // eingebettetes Bild noch nicht geladen: Platz merken, der Aufrufer setzt es nachträglich ein (MailBody)
        else if (key === "src" && /^cid:/i.test(decode(value).trim())) attrs.push(`data-cid="${escAttr(cidKey(decode(value)))}"`);
      } else if (f && key === "bgcolor") {
        attrs.push(`bgcolor="${escAttr(elBg)}"`);
      } else if (f && key === "color") {
        attrs.push(`color="${escAttr(f.fg(decode(value), elBg))}"`);
      } else if (ATTRS.has(key) && !key.startsWith("on")) attrs.push(value === "" && !a[0]!.includes("=") ? key : `${key}="${escAttr(decode(value))}"`);
    }
    if (f && name === "a" && !styled) attrs.push(`style="color:${escAttr(f.link(elBg))}"`);
    if (name === "a") attrs.push('target="_blank"', 'rel="noopener noreferrer"');
    out.push(`<${name}${attrs.length ? ` ${attrs.join(" ")}` : ""}>`);
    if (!VOID.has(name) && !m[4]) {
      stack.push(name);
      bgs.push(elBg);
    }
  }
  while (stack.length) out.push(`</${stack.pop()}>`);
  return { html: out.join(""), blocked: counters.blocked, missing: [...counters.missing] };
}

/**
 * Vollständiges Dokument für `<iframe srcdoc>`: strenge CSP (keine Skripte, keine Verbindungen; Bilder nur data: bzw.
 * mit Erlaubnis https:), heller Grund wie Outlook, Links öffnen außerhalb (der Aufrufer fängt Klicks ab).
 */
export function mailDocument(clean: MailHtmlResult, opts: { allowRemote?: boolean; farben?: Farben } = {}): string {
  // Dunkelmodus (angepasste Mail): Grund und Schrift der Fläche statt des weißen Blatts; sonst hell wie Outlook
  if (opts.farben) {
    const f = opts.farben;
    const csp = `default-src 'none'; img-src ${opts.allowRemote ? "data: https:" : "data:"}; style-src 'unsafe-inline'; font-src data:; script-src 'none'; form-action 'none'; base-uri 'none'`;
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer"><meta name="color-scheme" content="dark"><style>html,body{margin:0;padding:0;background:${f.bg};color:${grundSchrift(f)};color-scheme:dark;}body{font:14px/1.5 -apple-system,"Segoe UI",system-ui,sans-serif;padding:12px 16px 14px;overflow-wrap:anywhere;}img{max-width:100%;}img:not([height]){height:auto;}table{max-width:100%;}pre{white-space:pre-wrap;}a{color:${f.link};-webkit-user-drag:none;}</style></head><body>${clean.html}</body></html>`;
  }
  const img = opts.allowRemote ? "data: https:" : "data:";
  const csp = `default-src 'none'; img-src ${img}; style-src 'unsafe-inline'; font-src data:; script-src 'none'; form-action 'none'; base-uri 'none'`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer"><style>html,body{margin:0;padding:0;background:#fff;color:#1f1f1f;}body{font:14px/1.5 -apple-system,"Segoe UI",system-ui,sans-serif;padding:12px 16px 14px;overflow-wrap:anywhere;}img{max-width:100%;}img:not([height]){height:auto;}table{max-width:100%;}pre{white-space:pre-wrap;}a{color:#0b5cad;-webkit-user-drag:none;}</style></head><body>${clean.html}</body></html>`;
}

/** Teams-Besprechungslink (Einladung, Termin, Chat „Jetzt besprechen“) – eine Erkennung für Mail, Kalender und Chat */
export const MEETING_LINK = /https:\/\/teams\.(?:microsoft|live)\.com\/(?:l\/meetup-join|meet)\/[^\s"'<>)]+/i;

/** Teams-Besprechungslink in HTML oder Text (Einladungen, Termine ohne `onlineMeeting`) */
export function teamsJoinUrl(...sources: (string | undefined | null)[]): string | undefined {
  for (const s of sources) {
    if (!s) continue;
    const m = MEETING_LINK.exec(decode(s));
    if (m) return m[0];
  }
  return undefined;
}
