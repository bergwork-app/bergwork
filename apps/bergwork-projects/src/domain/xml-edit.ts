// Gezielte Änderungen in XML-Dateien (Konfigurationen fremder Programme, z. B. eine Projektdatei, in die bei
// Projektstart der Projektname gehört). Bewusst kein DOM: Der Text wird nur an der getroffenen Stelle ersetzt, alles
// andere (Einrückung, Kommentare, Kodierungszeile, Entitäten, Reihenfolge der Attribute) bleibt Byte für Byte gleich –
// so wie ein Mensch die Datei im Editor ändern würde. Läuft ohne Browser (Tests, Automationen in der Sandbox).
//
// Pfad: vereinfachtes XPath
//   /Projekt/Einstellungen/Name        Elemente von der Wurzel
//   //Name                             irgendwo im Dokument
//   /a/b[2]                            zweites b (ab 1)
//   //Eintrag[@key='Projektname']      mit Attributwert (auch "…")
//   //Eintrag[@key='Projektname']/@value   Attribut statt Text
// Namen mit Präfix (ns:Name) treffen auch über den lokalen Namen („Name“).

export interface XmlAttr {
  name: string;
  value: string;
  /** Position des Werts (ohne Anführungszeichen) */
  start: number;
  end: number;
}

export interface XmlElement {
  name: string;
  attrs: XmlAttr[];
  /** `<` des Starttags */
  start: number;
  /** nach `>` des Starttags */
  openEnd: number;
  /** `<` des Endtags (bei `<x/>` = openEnd) */
  closeStart: number;
  /** nach `>` des Endtags */
  end: number;
  selfClosing: boolean;
  children: XmlElement[];
}

export class XmlError extends Error {}

const NAME = /[A-Za-z_:][-A-Za-z0-9_:.]*/y;

/** Elementbaum mit Positionen (wirft bei kaputtem XML mit Zeilenangabe) */
export function parseXml(text: string): XmlElement {
  const root: XmlElement = { name: "#document", attrs: [], start: 0, openEnd: 0, closeStart: text.length, end: text.length, selfClosing: false, children: [] };
  const stack: XmlElement[] = [root];
  const line = (pos: number) => text.slice(0, pos).split("\n").length;
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf("<", i);
    if (lt < 0) break;
    if (text.startsWith("<!--", lt)) {
      const e = text.indexOf("-->", lt + 4);
      if (e < 0) throw new XmlError(`Unterminated comment (line ${line(lt)})`);
      i = e + 3;
      continue;
    }
    if (text.startsWith("<![CDATA[", lt)) {
      const e = text.indexOf("]]>", lt + 9);
      if (e < 0) throw new XmlError(`Unterminated CDATA (line ${line(lt)})`);
      i = e + 3;
      continue;
    }
    if (text.startsWith("<?", lt)) {
      const e = text.indexOf("?>", lt + 2);
      if (e < 0) throw new XmlError(`Unterminated processing instruction (line ${line(lt)})`);
      i = e + 2;
      continue;
    }
    if (text.startsWith("<!", lt)) {
      // DOCTYPE (mit internem Teil in [ ])
      let depth = 0;
      let j = lt + 2;
      for (; j < text.length; j++) {
        const c = text[j];
        if (c === "[") depth++;
        else if (c === "]") depth--;
        else if (c === ">" && depth <= 0) break;
      }
      i = j + 1;
      continue;
    }
    if (text[lt + 1] === "/") {
      NAME.lastIndex = lt + 2;
      const m = NAME.exec(text);
      const gt = text.indexOf(">", lt);
      if (!m || gt < 0) throw new XmlError(`Invalid end tag (line ${line(lt)})`);
      const open = stack.pop();
      if (!open || open === root || open.name !== m[0]) throw new XmlError(`End tag </${m[0]}> does not match <${open?.name ?? "?"}> (line ${line(lt)})`);
      open.closeStart = lt;
      open.end = gt + 1;
      i = gt + 1;
      continue;
    }
    NAME.lastIndex = lt + 1;
    const m = NAME.exec(text);
    if (!m) throw new XmlError(`Invalid tag (line ${line(lt)})`);
    const el: XmlElement = { name: m[0], attrs: [], start: lt, openEnd: 0, closeStart: 0, end: 0, selfClosing: false, children: [] };
    let j = NAME.lastIndex;
    for (;;) {
      while (/\s/.test(text[j] ?? "")) j++;
      const c = text[j];
      if (c === undefined) throw new XmlError(`Unterminated tag <${el.name}> (line ${line(lt)})`);
      if (c === ">") {
        j++;
        break;
      }
      if (c === "/" && text[j + 1] === ">") {
        el.selfClosing = true;
        j += 2;
        break;
      }
      NAME.lastIndex = j;
      const a = NAME.exec(text);
      if (!a) throw new XmlError(`Invalid attribute in <${el.name}> (line ${line(j)})`);
      j = NAME.lastIndex;
      while (/\s/.test(text[j] ?? "")) j++;
      if (text[j] !== "=") throw new XmlError(`Attribute ${a[0]} has no value (line ${line(j)})`);
      j++;
      while (/\s/.test(text[j] ?? "")) j++;
      const q = text[j];
      if (q !== '"' && q !== "'") throw new XmlError(`Attribute ${a[0]} is not quoted (line ${line(j)})`);
      const close = text.indexOf(q, j + 1);
      if (close < 0) throw new XmlError(`Unterminated attribute ${a[0]} (line ${line(j)})`);
      el.attrs.push({ name: a[0], value: unescapeXml(text.slice(j + 1, close)), start: j + 1, end: close });
      j = close + 1;
    }
    el.openEnd = j;
    stack[stack.length - 1]!.children.push(el);
    if (el.selfClosing) {
      el.closeStart = j;
      el.end = j;
    } else stack.push(el);
    i = j;
  }
  if (stack.length > 1) throw new XmlError(`<${stack[stack.length - 1]!.name}> is never closed`);
  return root;
}

export function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (_, e: string) => {
    if (e === "lt") return "<";
    if (e === "gt") return ">";
    if (e === "amp") return "&";
    if (e === "quot") return '"';
    if (e === "apos") return "'";
    return String.fromCodePoint(e.startsWith("#x") ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  });
}

export function escapeXml(s: string, attr = false): string {
  const out = s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return attr ? out.replace(/"/g, "&quot;").replace(/'/g, "&apos;") : out;
}

interface Step {
  descendant: boolean;
  name: string;
  attr?: { name: string; value: string };
  index?: number;
}

function parsePath(path: string): { steps: Step[]; attribute?: string } {
  const src = path.trim();
  if (!src) throw new XmlError("Empty path");
  const steps: Step[] = [];
  let attribute: string | undefined;
  let i = 0;
  while (i < src.length) {
    let descendant = false;
    if (src.startsWith("//", i)) {
      descendant = true;
      i += 2;
    } else if (src[i] === "/") i += 1;
    else if (i === 0) descendant = true; // „Name“ ohne Schrägstrich = irgendwo
    if (src[i] === "@") {
      NAME.lastIndex = i + 1;
      const m = NAME.exec(src);
      if (!m) throw new XmlError(`Invalid path: ${path}`);
      attribute = m[0];
      i = NAME.lastIndex;
      if (i !== src.length) throw new XmlError(`Attribute only allowed at the end of the path: ${path}`);
      break;
    }
    NAME.lastIndex = i;
    const m = NAME.exec(src);
    if (!m && src[i] !== "*") throw new XmlError(`Invalid path: ${path}`);
    const step: Step = { descendant, name: m ? m[0] : "*" };
    i = m ? NAME.lastIndex : i + 1;
    while (src[i] === "[") {
      const close = src.indexOf("]", i);
      if (close < 0) throw new XmlError(`Invalid path: ${path}`);
      const pred = src.slice(i + 1, close).trim();
      const am = /^@([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*(['"])(.*)\2$/.exec(pred);
      if (am) step.attr = { name: am[1]!, value: am[3]! };
      else if (/^\d+$/.test(pred) && Number(pred) >= 1) step.index = Number(pred);
      else throw new XmlError(`Unsupported condition: [${pred}]`);
      i = close + 1;
    }
    steps.push(step);
  }
  if (!steps.length) throw new XmlError(`Path names no element: ${path}`);
  return { steps, attribute };
}

const local = (n: string) => n.slice(n.indexOf(":") + 1);
const nameMatches = (el: XmlElement, name: string) => name === "*" || el.name === name || local(el.name) === name;

function descendants(el: XmlElement, out: XmlElement[] = []): XmlElement[] {
  for (const c of el.children) {
    out.push(c);
    descendants(c, out);
  }
  return out;
}

/** Alle Elemente zum Pfad (Dokumentreihenfolge) */
export function selectXml(root: XmlElement, path: string): { elements: XmlElement[]; attribute?: string } {
  const { steps, attribute } = parsePath(path);
  let current: XmlElement[] = [root];
  for (const step of steps) {
    const next: XmlElement[] = [];
    for (const ctx of current) {
      let found = (step.descendant ? descendants(ctx) : ctx.children).filter((c) => nameMatches(c, step.name));
      if (step.attr) found = found.filter((c) => c.attrs.some((a) => a.name === step.attr!.name && a.value === step.attr!.value));
      if (step.index !== undefined) found = found[step.index - 1] ? [found[step.index - 1]!] : [];
      for (const f of found) if (!next.includes(f)) next.push(f);
    }
    current = next;
  }
  return { elements: current, attribute };
}

/** Text eines Elements (ohne Kind-Tags, Entitäten und CDATA aufgelöst) */
function textOf(text: string, el: XmlElement): string {
  if (el.selfClosing) return "";
  const inner = text.slice(el.openEnd, el.closeStart);
  return inner
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, c: string) => `\u0000${c.replace(/</g, "\u0001")}\u0000`)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]*>/g, "")
    .split("\u0000")
    .map((part, i) => (i % 2 ? part.replace(/\u0001/g, "<") : unescapeXml(part)))
    .join("");
}

/** Wert am Pfad (erster Treffer) oder null */
export function xmlGet(text: string, path: string): string | null {
  const { elements, attribute } = selectXml(parseXml(text), path);
  const el = elements[0];
  if (!el) return null;
  if (attribute) return el.attrs.find((a) => a.name === attribute)?.value ?? null;
  return textOf(text, el);
}

/** Alle Werte am Pfad */
export function xmlGetAll(text: string, path: string): string[] {
  const { elements, attribute } = selectXml(parseXml(text), path);
  return elements.map((el) => (attribute ? el.attrs.find((a) => a.name === attribute)?.value : textOf(text, el))).filter((v): v is string => v !== undefined);
}

export interface XmlSetOptions {
  /** alle Treffer statt nur den ersten */
  all?: boolean;
  /** fehlt der Treffer: Fehler (Standard) oder Text unverändert lassen */
  missing?: "error" | "ignore";
}

/**
 * Setzt Text bzw. Attribut am Pfad und liefert den neuen Dateitext. Hat das Element Kind-Elemente, wird der ganze
 * Inhalt ersetzt (Fehler wäre hier unpraktischer als ein klarer Ersatz). Fehlendes Attribut wird angehängt.
 */
export function xmlSet(text: string, path: string, value: string | number | boolean, options: XmlSetOptions = {}): string {
  const { elements, attribute } = selectXml(parseXml(text), path);
  const targets = options.all ? elements : elements.slice(0, 1);
  if (!targets.length) {
    if (options.missing === "ignore") return text;
    throw new XmlError(`Nothing found for ${path}`);
  }
  const v = String(value);
  const edits: { start: number; end: number; insert: string }[] = [];
  for (const el of targets) {
    if (attribute) {
      const a = el.attrs.find((x) => x.name === attribute);
      if (a) {
        const quote = text[a.start - 1];
        const escaped = escapeXml(v, true);
        edits.push({ start: a.start, end: a.end, insert: quote === "'" ? escaped.replace(/&quot;/g, '"') : escaped.replace(/&apos;/g, "'") });
      } else {
        const at = el.selfClosing ? text.lastIndexOf("/", el.openEnd - 1) : el.openEnd - 1;
        const pad = /\s/.test(text[at - 1] ?? "") ? "" : " ";
        edits.push({ start: at, end: at, insert: `${pad}${attribute}="${escapeXml(v, true)}"${el.selfClosing ? " " : ""}` });
      }
    } else if (el.selfClosing) {
      const slash = text.lastIndexOf("/", el.openEnd - 1);
      let head = slash;
      while (head > el.start && /\s/.test(text[head - 1]!)) head--;
      edits.push({ start: head, end: el.openEnd, insert: `>${escapeXml(v)}</${el.name}>` });
    } else {
      edits.push({ start: el.openEnd, end: el.closeStart, insert: escapeXml(v) });
    }
  }
  let out = text;
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.insert + out.slice(e.end);
  return out;
}
