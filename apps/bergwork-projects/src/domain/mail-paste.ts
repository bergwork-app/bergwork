// Einfügen aus Outlook/Word in den Editor mit Bildern (#158, #177; Rückmeldung 24.11.2026: Kopieren und Einfügen
// übernimmt Links und Bilder der Signatur nicht). Ohne DOM, damit es in Node-Tests läuft.
//
// Bilder in der Zwischenablage kommen als data:-URL (neues Outlook, Outlook im Web, Browser), als Office-Adresse (https),
// oder – Outlook klassisch und Word unter Windows – als lokale Datei (`file:///…/msohtmlclip1/…`), die der Browser nicht
// lesen darf. Diese Bilder liegen als PNG/JPEG im RTF-Teil derselben Zwischenablage (`\pict` mit `\pngblip`/
// `\jpegblip`), in gleicher Reihenfolge wie die <img> im HTML (Words VML-Ersatz in Kommentaren zählt nicht).

export type ImageSourceKind = "data" | "remote" | "cid" | "local";

const IMG = /<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const SRC = /\bsrc\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i;
const unescapeAttr = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
/** Kommentare (auch Words `<!--[if gte vml 1]>…<![endif]-->`) und bedingte Marken `<![if !vml]>` weg */
const withoutComments = (html: string) => html.replace(/<!--[\s\S]*?-->/g, "").replace(/<!\[(?:if|endif)[^\]]*\]>/gi, "");

export function sourceKind(src: string): ImageSourceKind {
  const s = src.trim();
  if (/^data:image\//i.test(s)) return "data";
  if (/^(https?:)?\/\//i.test(s)) return "remote";
  if (/^cid:/i.test(s)) return "cid";
  return "local";
}

/** Nur der kopierte Ausschnitt (Windows-Zwischenablage liefert ein ganzes Dokument mit Start-/End-Marke) */
export function fragmentOf(html: string): string {
  const m = /<!--StartFragment-->([\s\S]*?)<!--EndFragment-->/i.exec(html);
  return m ? m[1]! : html;
}

/** Bilder im HTML in Reihenfolge (ohne die in Kommentaren) */
export function imageSources(html: string): { src: string; kind: ImageSourceKind }[] {
  return [...withoutComments(html).matchAll(IMG)].map((m) => {
    const s = SRC.exec(m[0]);
    const src = unescapeAttr(s ? s[2] ?? s[3] ?? s[4] ?? "" : "");
    return { src, kind: sourceKind(src) };
  });
}

/** `src` der Bilder ersetzen (Index wie `imageSources`); `null` = Bild fällt weg. Kommentare fallen dabei weg. */
export function replaceImageSources(html: string, next: (index: number, src: string) => string | null): string {
  let i = 0;
  return withoutComments(html).replace(IMG, (tag) => {
    const s = SRC.exec(tag);
    const src = unescapeAttr(s ? s[2] ?? s[3] ?? s[4] ?? "" : "");
    const out = next(i++, src);
    if (out === null) return "";
    const attr = `src="${out.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`;
    return s ? tag.replace(SRC, () => attr) : tag.replace(/^<img/i, `<img ${attr}`);
  });
}

/**
 * Bilder aus RTF: je Bild eine data:-URL in Reihenfolge; `null` für Formate ohne Anzeige im Browser (EMF/WMF).
 * Ersatzfassungen in `\nonshppict` zählen nicht.
 */
export function rtfImages(rtf: string): (string | null)[] {
  const out: (string | null)[] = [];
  let from = 0;
  for (;;) {
    const at = rtf.indexOf("\\pict", from);
    if (at < 0) break;
    from = at + 5;
    if (/[a-z]/i.test(rtf[at + 5] ?? "")) continue; // \pictscaled… o. Ä.
    const before = rtf.slice(0, at);
    if (before.lastIndexOf("\\nonshppict") > before.lastIndexOf("\\shppict")) continue;
    // Steuerwörter und eingebettete Gruppen ({\*\blipuid …}) überspringen, dann Hex-Daten bis zur schließenden Klammer
    let i = at + 5;
    let type: "png" | "jpeg" | null = null;
    let other = false;
    for (;;) {
      const ch = rtf[i];
      if (ch === undefined) break;
      if (ch === "{") {
        let depth = 0;
        for (; i < rtf.length; i += 1) {
          if (rtf[i] === "{") depth += 1;
          else if (rtf[i] === "}" && --depth === 0) break;
        }
        i += 1;
        continue;
      }
      if (ch === "\\") {
        const word = /^\\([a-z]+)(-?\d+)? ?/i.exec(rtf.slice(i, i + 40));
        if (!word) {
          i += 2;
          continue;
        }
        if (word[1] === "pngblip") type = "png";
        else if (word[1] === "jpegblip") type = "jpeg";
        else if (/^(emfblip|wmetafile|macpict|dibitmap|wbitmap|pmmetafile|bin)$/.test(word[1]!)) other = true;
        i += word[0].length;
        continue;
      }
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      break;
    }
    const end = rtf.indexOf("}", i);
    const hex = rtf.slice(i, end < 0 ? rtf.length : end).replace(/[^0-9a-f]/gi, "");
    from = end < 0 ? rtf.length : end;
    if (!type || other || hex.length < 16) {
      out.push(null);
      continue;
    }
    let bin = "";
    for (let k = 0; k + 1 < hex.length; k += 2) bin += String.fromCharCode(parseInt(hex.slice(k, k + 2), 16));
    out.push(`data:image/${type};base64,${btoa(bin)}`);
  }
  return out;
}

/**
 * Lokale Bilder (Outlook klassisch/Word) durch die Bilder aus dem RTF-Teil ersetzen: gleiche Anzahl → Stelle für Stelle,
 * sonst der Reihe nach für die lokalen. Lokale ohne Ersatz fallen weg (sonst ein leerer Rahmen). Liefert das HTML und
 * die Zahl der weggefallenen Bilder.
 */
export function resolveLocalImages(html: string, rtf: string): { html: string; dropped: number } {
  const sources = imageSources(html);
  if (!sources.some((s) => s.kind === "local")) return { html, dropped: 0 };
  const pics = rtf ? rtfImages(rtf) : [];
  const aligned = pics.length === sources.length;
  const spare = aligned ? [] : pics.filter((p): p is string => !!p);
  let dropped = 0;
  const out = replaceImageSources(html, (i, src) => {
    if (sourceKind(src) !== "local") return src;
    const got = (aligned ? pics[i] : spare.shift()) ?? null;
    if (!got) dropped += 1;
    return got;
  });
  return { html: out, dropped };
}
