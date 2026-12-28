// OneNote-Seiten lesen und schreiben (#290, Rückmeldung 30.11.2026: Notizen sind unfertig, Bilder fehlen). Graph liefert eine Seite als HTML (Ausgabeformat von OneNote): Textblöcke mit Auszeichnung,
// Listen (auch verschachtelt), Tabellen, Kennzeichnungen (`data-tag`), Bilder und eingebettete Dateien als Verweis auf
// eine Ressource (`…/onenote/resources/{id}/$value`, lädt nur mit Anmeldung), frei gesetzte Blöcke
// (`data-absolute-enabled`, `position:absolute`). Freihand kommt nur mit `includeInkML=true` als zweiter Teil (InkML).
//
// Ohne DOM (läuft in Node-Tests und im Abgleich): ein kleiner, toleranter Baum-Leser, dann Blöcke für die Ansicht.
// Rückweg `blocksToOneNoteHtml` (neue bzw. duplizierte Seite) schreibt Bilder und Dateien als Teile einer
// multipart-Anfrage (`name:teilN`), sonst gingen sie beim Speichern verloren.

import type { Block, NoteCell, NoteFile, NoteImage, NoteInk, NoteTable, TextRun } from "../domain/types";
import { luminance, parseColor, toHex } from "../domain/mail-farben";

// ---------------------------------------------------------------- Baum

interface El {
  tag: string;
  a: Record<string, string>;
  c: Node[];
}
type Node = El | string;

// i18n-ignore-start (HTML-Namen und Entitäten, kein UI-Text)
const VOID = new Set(["br", "img", "hr", "meta", "link", "input", "col", "wbr", "source", "area", "base", "param", "embed"]);
const RAW = new Set(["script", "style", "title", "textarea"]);
const P_CLOSERS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "table", "div", "pre", "blockquote", "hr", "img", "object"]);
const ENT: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", auml: "ä", ouml: "ö", uuml: "ü", Auml: "Ä", Ouml: "Ö", Uuml: "Ü", szlig: "ß",
  ndash: "–", mdash: "—", hellip: "…", bdquo: "„", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", sbquo: "‚", laquo: "«", raquo: "»",
  euro: "€", copy: "©", reg: "®", trade: "™", middot: "·", bull: "•", deg: "°", sect: "§", times: "×", shy: "­",
};
// i18n-ignore-end

const decode = (s: string) =>
  s.indexOf("&") < 0
    ? s
    : s.replace(/&(#x?[0-9a-f]+|[a-z]+\d*);?/gi, (m, e: string) => {
        if (e[0] === "#") {
          const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
          return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
        }
        return ENT[e] ?? ENT[e.toLowerCase()] ?? m;
      });

const TAG_RE = /<!--[\s\S]*?(?:-->|$)|<![^>]*>|<\?[^>]*>|<\/([a-zA-Z][\w:-]*)[^>]*>|<([a-zA-Z][\w:-]*)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>/g;
const ATTR_RE = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

function attrsOf(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const m of raw.matchAll(ATTR_RE)) out[m[1]!.toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? "");
  return out;
}

/** HTML → Baum (verzeiht fehlende End-Tags wie ein Browser bei p/li/td/tr) */
export function parseTree(html: string): El {
  const root: El = { tag: "#root", a: {}, c: [] };
  const stack: El[] = [root];
  const top = () => stack[stack.length - 1]!;
  const popTo = (i: number) => void (stack.length = Math.max(1, i));
  /** offenes Element `tag` oberhalb der nächsten Grenze suchen */
  const openBelow = (tag: string, bounds: string[]) => {
    for (let i = stack.length - 1; i > 0; i--) {
      if (stack[i]!.tag === tag) return i;
      if (bounds.includes(stack[i]!.tag)) return -1;
    }
    return -1;
  };
  let at = 0;
  TAG_RE.lastIndex = 0;
  for (let m = TAG_RE.exec(html); m; m = TAG_RE.exec(html)) {
    if (m.index > at) top().c.push(decode(html.slice(at, m.index)));
    at = TAG_RE.lastIndex;
    if (m[1]) {
      const tag = m[1].toLowerCase();
      for (let i = stack.length - 1; i > 0; i--)
        if (stack[i]!.tag === tag) {
          popTo(i);
          break;
        }
      continue;
    }
    if (!m[2]) continue;
    const tag = m[2].toLowerCase();
    const el: El = { tag, a: attrsOf(m[3] ?? ""), c: [] };
    if (RAW.has(tag)) {
      const end = html.toLowerCase().indexOf(`</${tag}`, at);
      const stop = end < 0 ? html.length : end;
      el.c.push(decode(html.slice(at, stop)));
      top().c.push(el);
      const close = end < 0 ? html.length : html.indexOf(">", end) + 1 || html.length;
      at = close;
      TAG_RE.lastIndex = close;
      continue;
    }
    if (P_CLOSERS.has(tag) && top().tag === "p") stack.pop();
    if (tag === "li") {
      const i = openBelow("li", ["ul", "ol"]);
      if (i > 0) popTo(i);
    } else if (tag === "td" || tag === "th") {
      const i = Math.max(openBelow("td", ["tr", "table"]), openBelow("th", ["tr", "table"]));
      if (i > 0) popTo(i);
    } else if (tag === "tr") {
      const i = openBelow("tr", ["table"]);
      if (i > 0) popTo(i);
    }
    top().c.push(el);
    if (!m[4] && !VOID.has(tag)) stack.push(el);
  }
  if (at < html.length) top().c.push(decode(html.slice(at)));
  return root;
}

const find = (el: El, tag: string): El | undefined => {
  for (const n of el.c) {
    if (typeof n === "string") continue;
    if (n.tag === tag) return n;
    const hit = find(n, tag);
    if (hit) return hit;
  }
  return undefined;
};

// ---------------------------------------------------------------- Stil

function styleOf(el: El): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (el.a.style ?? "").split(";")) {
    const i = part.indexOf(":");
    if (i > 0) out[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim();
  }
  return out;
}

/** CSS-Länge → px (OneNote schreibt px, pt, in) */
export function px(v: string | undefined): number | undefined {
  const m = /^(-?[\d.]+)\s*(px|pt|in|cm|mm|em)?$/i.exec((v ?? "").trim());
  if (!m) return undefined;
  const n = parseFloat(m[1]!);
  if (!Number.isFinite(n)) return undefined;
  const f = { px: 1, pt: 96 / 72, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, em: 16 }[(m[2] ?? "px").toLowerCase() as "px"];
  return Math.round(n * f * 100) / 100;
}

/** pt einer Schriftgröße */
function pt(v: string | undefined): number | undefined {
  const p = px(v);
  return p === undefined ? undefined : Math.round(((p * 72) / 96) * 10) / 10;
}

/** Farbe als #rrggbb; Grundschrift (fast Schwarz) fällt weg, damit sie im Dunkelmodus der Fläche folgt */
function colorOf(v: string | undefined, text: boolean): string | undefined {
  const c = v ? parseColor(v) : null;
  if (!c) return undefined;
  if (text && luminance(c) < 0.02) return undefined;
  if (!text && luminance(c) > 0.94) return undefined;
  return toHex(c);
}

// ---------------------------------------------------------------- Text mit Auszeichnung

type Style = Omit<TextRun, "text">;

const SAFE_HREF = /^(https?:|mailto:|tel:|(ms-)?onenote:)/i;

function styled(el: El, base: Style): Style {
  const st = styleOf(el);
  const out: Style = { ...base };
  const tag = el.tag;
  if (tag === "b" || tag === "strong") out.b = true;
  if (tag === "i" || tag === "em") out.i = true;
  if (tag === "u" || tag === "ins") out.u = true;
  if (tag === "s" || tag === "strike" || tag === "del") out.s = true;
  if (tag === "sup") out.sup = true;
  if (tag === "sub") out.sub = true;
  if (tag === "a" && el.a.href && SAFE_HREF.test(el.a.href.trim())) out.href = el.a.href.trim();
  const w = st["font-weight"];
  if (w) out.b = w === "bold" || w === "bolder" || parseInt(w, 10) >= 600;
  if (st["font-style"]) out.i = /italic|oblique/i.test(st["font-style"]);
  const deco = st["text-decoration"] ?? st["text-decoration-line"];
  if (deco) {
    if (/underline/i.test(deco)) out.u = true;
    if (/line-through/i.test(deco)) out.s = true;
    if (/none/i.test(deco)) out.u = out.s = undefined;
  }
  if (st["vertical-align"] === "super") out.sup = true;
  if (st["vertical-align"] === "sub") out.sub = true;
  if (st.color !== undefined) out.color = colorOf(st.color, true);
  if (el.a.color !== undefined && tag === "font") out.color = colorOf(el.a.color, true);
  const bg = st["background-color"] ?? st.background;
  if (bg !== undefined) out.bg = colorOf(bg, false);
  if (st["font-size"]) out.size = pt(st["font-size"]);
  return out;
}

const sameStyle = (a: TextRun, b: Style) =>
  a.b === b.b && a.i === b.i && a.u === b.u && a.s === b.s && a.sup === b.sup && a.sub === b.sub && a.color === b.color && a.bg === b.bg && a.size === b.size && a.href === b.href;

function clean(st: Style): Style {
  const out: Style = {};
  for (const [k, v] of Object.entries(st)) if (v !== undefined && v !== false) (out as Record<string, unknown>)[k] = v;
  return out;
}

function runsOf(nodes: Node[], st: Style, out: TextRun[]) {
  for (const n of nodes) {
    if (typeof n === "string") {
      const text = n.replace(/[\t\n\r ]+/g, " ");
      if (!text) continue;
      const last = out[out.length - 1];
      if (last && sameStyle(last, st)) last.text += text;
      else out.push({ text, ...clean(st) });
      continue;
    }
    if (n.tag === "br") {
      out.push({ text: "\n", ...clean(st) });
      continue;
    }
    if (RAW.has(n.tag) || n.tag === "head") continue;
    runsOf(n.c, styled(n, st), out);
  }
}

/** Leerraum an den Rändern und um Zeilenumbrüche wie im Browser */
function tidy(runs: TextRun[]): TextRun[] {
  const out = runs.map((r) => ({ ...r, text: r.text.replace(/ ?\n ?/g, "\n") }));
  while (out.length && !out[0]!.text.replace(/^[ \n]+/, "")) out.shift();
  while (out.length && !out[out.length - 1]!.text.replace(/[ \n]+$/, "")) out.pop();
  if (out.length) {
    out[0]!.text = out[0]!.text.replace(/^[ \n]+/, "");
    out[out.length - 1]!.text = out[out.length - 1]!.text.replace(/[ \n]+$/, "");
  }
  // zwei Leerzeichen über Stückgrenzen
  for (let i = 1; i < out.length; i++) if (out[i - 1]!.text.endsWith(" ") && out[i]!.text.startsWith(" ")) out[i]!.text = out[i]!.text.slice(1);
  return out.filter((r) => r.text);
}

/** Auszeichnung, die die Ansicht braucht (nur schlichter Text → keine Stücke) */
const plain = (runs: TextRun[]) => runs.every((r) => Object.keys(r).length === 1);

// ---------------------------------------------------------------- Blöcke

/** Elemente, die einen eigenen Block bilden */
const BLOCKISH = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "table", "img", "object", "iframe", "hr", "pre", "blockquote"]);
const hasBlock = (el: El): boolean => el.c.some((n) => typeof n !== "string" && (BLOCKISH.has(n.tag) || hasBlock(n)));

/** OneNote-Kennzeichnungen mit Kästchen (abhakbar) */
const CHECKBOX_TAGS = new Set(["to-do", "to-do-priority-1", "to-do-priority-2", "discuss-with-person-a", "discuss-with-person-b", "discuss-with-manager", "send-in-email", "schedule-meeting", "call-back", "client-request"]);
const DONE = ":completed";

interface Ctx {
  /** Graph-Basis der Seite (`/me/onenote` bzw. `/groups/{id}/onenote`): Ressourcen relativ dazu */
  base?: string;
  id: () => string;
  /** Grundgröße der Seite in pt */
  font: number;
}

/** Ressource einer OneNote-Seite → Pfad unter der Basis der Seite; sonst die Adresse, wie sie ist */
export function resourcePath(url: string | undefined, base: string | undefined): string | undefined {
  if (!url) return undefined;
  const m = /\/onenote\/resources\/([^/?#]+)\/(?:\$value|content)/i.exec(url);
  if (m && base) return `${base}/resources/${m[1]}/$value`;
  return url;
}

/** Graph-Ressource (lädt nur mit Anmeldung) */
export const isGraphResource = (src: string | undefined) => !!src && /^\/(me|groups\/[^/]+|users\/[^/]+|sites\/[^/]+)\/onenote\/resources\/[^/]+\/\$value$/.test(src);

function tagsOf(el: El): { todo?: boolean; checked?: boolean; tags?: string[] } {
  const raw = el.a["data-tag"];
  if (!raw) return {};
  const out: { todo?: boolean; checked?: boolean; tags?: string[] } = {};
  const tags: string[] = [];
  for (const t0 of raw.split(",")) {
    const t = t0.trim().toLowerCase();
    if (!t) continue;
    const done = t.endsWith(DONE);
    const name = done ? t.slice(0, -DONE.length) : t;
    if (CHECKBOX_TAGS.has(name) && !out.todo) {
      out.todo = true;
      out.checked = done;
    } else tags.push(name);
  }
  if (tags.length) out.tags = tags;
  return out;
}

function blockMeta(el: El, b: Block) {
  const st = styleOf(el);
  const left = px(st["margin-left"]) ?? px(st["padding-left"]);
  if (left && left > 12) b.indent = Math.min(8, (b.indent ?? 0) + Math.max(1, Math.round(left / 40)));
  const align = (st["text-align"] ?? el.a.align ?? "").toLowerCase();
  if (align === "center" || align === "right") b.align = align;
}

function textBlock(ctx: Ctx, type: Block["type"], nodes: Node[], st: Style, extra: Partial<Block> = {}): Block | null {
  const runs: TextRun[] = [];
  runsOf(nodes, st, runs);
  // Grundgröße der Seite ist keine Auszeichnung (OneNote schreibt sie an jeden Absatz)
  for (const x of runs) if (x.size !== undefined && Math.abs(x.size - ctx.font) < 0.6) delete x.size;
  const r = tidy(runs);
  let text = r.map((x) => x.text).join("");
  // nur Leerraum (OneNote: <p>&nbsp;</p>) = leere Zeile
  if (!text.trim()) text = "";
  const b: Block = { id: ctx.id(), type, text, ...extra };
  if (text && r.length && !plain(r)) b.runs = r;
  return b;
}

const HEADINGS: Record<string, Block["type"]> = { h1: "h1", h2: "h2", h3: "h3", h4: "h3", h5: "h3", h6: "h3" };

/** Fließ-Inhalt (Kinder eines Containers) → Blöcke */
function flow(ctx: Ctx, nodes: Node[], indent: number, out: Block[], inherit: Style = {}) {
  let pending: Node[] = [];
  const flush = () => {
    if (!pending.length) return;
    const b = textBlock(ctx, "p", pending, inherit);
    pending = [];
    if (b && b.text) {
      if (indent) b.indent = indent;
      out.push(b);
    }
  };
  for (const n of nodes) {
    if (typeof n === "string") {
      pending.push(n);
      continue;
    }
    const tag = n.tag;
    if (RAW.has(tag) || tag === "head" || tag === "meta" || tag === "link") continue;
    if (!BLOCKISH.has(tag) && !hasBlock(n)) {
      pending.push(n);
      continue;
    }
    flush();
    element(ctx, n, indent, out, inherit);
  }
  flush();
}

function element(ctx: Ctx, el: El, indent: number, out: Block[], inherit: Style) {
  const tag = el.tag;
  switch (tag) {
    case "ul":
    case "ol":
      list(ctx, el, indent, out);
      return;
    case "li":
      list(ctx, { tag: "ul", a: {}, c: [el] }, indent, out);
      return;
    case "table":
      out.push(table(ctx, el, indent));
      return;
    case "img": {
      const b = image(ctx, el);
      if (b) {
        if (indent) b.indent = indent;
        out.push(b);
      }
      return;
    }
    case "object": {
      const b = file(ctx, el);
      if (b) out.push(b);
      return;
    }
    case "iframe": {
      const src = el.a["data-original-src"] || el.a.src;
      if (src && /^https?:/i.test(src)) out.push({ id: ctx.id(), type: "p", text: src, runs: [{ text: src, href: src }] });
      return;
    }
    case "hr":
      out.push({ id: ctx.id(), type: "divider", text: "" });
      return;
  }
  // Textblock: p, h1–h6, pre, blockquote, div ohne Blockkinder; mit Blockkindern werden die Kinder geteilt
  const st = HEADINGS[tag] ? {} : styled({ ...el, tag: "span" }, inherit);
  const meta = tagsOf(el);
  const type: Block["type"] = meta.todo ? "todo" : (HEADINGS[tag] ?? (tag === "pre" ? "code" : tag === "blockquote" ? "quote" : "p"));
  if (hasBlock(el)) {
    // Inhalt mit Bild/Tabelle/Liste: Textstücke als eigener Block dieses Typs, der Rest in Reihenfolge
    let pending: Node[] = [];
    const flushText = () => {
      if (!pending.length) return;
      const b = textBlock(ctx, type, pending, st, meta.todo ? { checked: meta.checked } : {});
      pending = [];
      if (b && (b.text || meta.todo)) {
        if (meta.tags) b.tags = meta.tags;
        if (indent) b.indent = indent;
        blockMeta(el, b);
        out.push(b);
      }
    };
    for (const n of el.c) {
      if (typeof n === "string" || (!BLOCKISH.has(n.tag) && !hasBlock(n))) pending.push(n);
      else {
        flushText();
        element(ctx, n, indent + (tag === "blockquote" ? 1 : 0), out, st);
      }
    }
    flushText();
    return;
  }
  const b = textBlock(ctx, type, tag === "pre" ? preNodes(el) : el.c, st, meta.todo ? { checked: meta.checked } : {});
  if (!b) return;
  if (tag === "pre") {
    b.text = textOfPre(el);
    delete b.runs;
  }
  if (meta.tags) b.tags = meta.tags;
  if (indent) b.indent = indent;
  blockMeta(el, b);
  out.push(b);
}

const preNodes = (el: El) => el.c;
function textOfPre(el: El): string {
  const parts: string[] = [];
  const walk = (ns: Node[]) => {
    for (const n of ns) {
      if (typeof n === "string") parts.push(n);
      else if (n.tag === "br") parts.push("\n");
      else walk(n.c);
    }
  };
  walk(el.c);
  return parts.join("").replace(/^\n|\n$/g, "");
}

// ---------------------------------------------------------------- Listen

const ALPHA = (n: number) => {
  let s = "";
  for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(97 + ((x - 1) % 26)) + s;
  return s;
};
function roman(n: number): string {
  const map: [number, string][] = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
  let out = "";
  for (let x = n, i = 0; x > 0; ) {
    const [v, s] = map[i]!;
    if (x >= v) {
      out += s;
      x -= v;
    } else i++;
  }
  return out;
}
function marker(n: number, kind: string): string {
  switch (kind) {
    case "lower-alpha":
    case "lower-latin":
      return `${ALPHA(n)}.`;
    case "upper-alpha":
    case "upper-latin":
      return `${ALPHA(n).toUpperCase()}.`;
    case "lower-roman":
      return `${roman(n)}.`;
    case "upper-roman":
      return `${roman(n).toUpperCase()}.`;
    default:
      return `${n}.`;
  }
}

function list(ctx: Ctx, el: El, indent: number, out: Block[]) {
  const ordered = el.tag === "ol";
  const listKind = (styleOf(el)["list-style-type"] ?? el.a.type ?? "").toLowerCase();
  const typeMap: Record<string, string> = { a: "lower-alpha", A: "upper-alpha", i: "lower-roman", I: "upper-roman" };
  const kind = typeMap[el.a.type ?? ""] ?? listKind;
  let n = Math.max(1, parseInt(el.a.start ?? "1", 10) || 1) - 1;
  for (const child of el.c) {
    if (typeof child === "string") {
      if (child.trim()) out.push({ id: ctx.id(), type: "p", text: child.trim(), ...(indent ? { indent } : {}) });
      continue;
    }
    if (child.tag === "ul" || child.tag === "ol") {
      list(ctx, child, indent + 1, out);
      continue;
    }
    if (child.tag !== "li") {
      element(ctx, child, indent + 1, out, {});
      continue;
    }
    n = child.a.value ? parseInt(child.a.value, 10) || n + 1 : n + 1;
    const itemKind = (styleOf(child)["list-style-type"] ?? "").toLowerCase() || kind;
    // Inhalt des Eintrags: Text (auch in <p>/<span>) bis zur ersten Unterliste bzw. zum ersten Bild
    const inline: Node[] = [];
    const rest: El[] = [];
    for (const c of child.c) {
      if (rest.length || (typeof c !== "string" && (c.tag === "ul" || c.tag === "ol" || c.tag === "img" || c.tag === "object" || c.tag === "table"))) {
        if (typeof c !== "string") rest.push(c);
        continue;
      }
      if (typeof c !== "string" && (c.tag === "p" || c.tag === "div") && !hasBlock(c)) {
        if (inline.length) inline.push({ tag: "br", a: {}, c: [] });
        inline.push(...c.c);
      } else inline.push(c);
    }
    const meta = tagsOf(child);
    const type: Block["type"] = meta.todo ? "todo" : ordered ? "number" : "bullet";
    const b = textBlock(ctx, type, inline, styled({ ...child, tag: "span" }, {}), meta.todo ? { checked: meta.checked } : {});
    if (b) {
      if (indent) b.indent = indent;
      if (ordered && !meta.todo) b.num = marker(n, itemKind);
      if (meta.tags) b.tags = meta.tags;
      out.push(b);
    }
    for (const r of rest) {
      if (r.tag === "ul" || r.tag === "ol") list(ctx, r, indent + 1, out);
      else element(ctx, r, indent + 1, out, {});
    }
  }
}

// ---------------------------------------------------------------- Tabellen, Bilder, Dateien

function table(ctx: Ctx, el: El, indent: number): Block {
  const rows: NoteCell[][] = [];
  const st = styleOf(el);
  let borders = borderOn(st);
  let widths: number[] | undefined;
  const walk = (e: El) => {
    for (const n of e.c) {
      if (typeof n === "string") continue;
      if (n.tag === "thead" || n.tag === "tbody" || n.tag === "tfoot") walk(n);
      else if (n.tag === "tr") {
        const row: NoteCell[] = [];
        const w: number[] = [];
        for (const c of n.c) {
          if (typeof c === "string" || (c.tag !== "td" && c.tag !== "th")) continue;
          const cs = styleOf(c);
          if (borderOn(cs)) borders = true;
          const blocks: Block[] = [];
          flow(ctx, c.c, 0, blocks, c.tag === "th" ? { b: true } : {});
          const cell: NoteCell = { blocks: trimGaps(blocks) };
          const bg = colorOf(cs["background-color"] ?? cs.background ?? c.a.bgcolor, false);
          if (bg) cell.bg = bg;
          const colspan = parseInt(c.a.colspan ?? "1", 10);
          const rowspan = parseInt(c.a.rowspan ?? "1", 10);
          if (colspan > 1) cell.colspan = colspan;
          if (rowspan > 1) cell.rowspan = rowspan;
          w.push(px(cs.width ?? c.a.width) ?? 0);
          row.push(cell);
        }
        if (!widths && w.length && w.every((x) => x > 0) && row.every((c) => !c.colspan)) widths = w;
        rows.push(row);
      } else if (n.tag === "colgroup") {
        const cols = n.c.filter((x): x is El => typeof x !== "string" && x.tag === "col").map((x) => px(styleOf(x).width ?? x.a.width) ?? 0);
        if (cols.length && cols.every((x) => x > 0)) widths = cols;
      }
    }
  };
  walk(el);
  const t: NoteTable = { rows, borders };
  if (widths) t.widths = widths;
  const b: Block = { id: ctx.id(), type: "table", text: "", table: t };
  if (indent) b.indent = indent;
  return b;
}

function borderOn(st: Record<string, string>): boolean {
  const v = st.border ?? st["border-width"] ?? st["border-top"] ?? "";
  if (!v || /none|hidden/i.test(v)) return false;
  const w = /([\d.]+)\s*(px|pt)/i.exec(v);
  return w ? parseFloat(w[1]!) > 0 : /solid|thin|medium|thick/i.test(v);
}

function image(ctx: Ctx, el: El): Block | null {
  const src = resourcePath(el.a.src, ctx.base);
  if (!src) return { id: ctx.id(), type: "image", text: el.a.alt ?? "" };
  const st = styleOf(el);
  const img: NoteImage = { src };
  const full = resourcePath(el.a["data-fullres-src"], ctx.base);
  if (full && full !== src) img.full = full;
  const mime = el.a["data-src-type"] || el.a["data-fullres-src-type"];
  if (mime) img.mime = mime;
  const w = px(el.a.width) ?? px(st.width);
  const h = px(el.a.height) ?? px(st.height);
  if (w) img.w = w;
  if (h) img.h = h;
  return { id: ctx.id(), type: "image", text: el.a.alt ?? "", img };
}

function file(ctx: Ctx, el: El): Block | null {
  const src = resourcePath(el.a.data, ctx.base);
  const name = el.a["data-attachment"] || el.a.name || "";
  if (!src && !name) return null;
  const f: NoteFile = { name, src: src ?? "" };
  if (el.a.type) f.mime = el.a.type;
  return { id: ctx.id(), type: "file", text: f.name, file: f };
}

/** leere Absätze: höchstens einer am Stück, keiner am Anfang/Ende */
function trimGaps(blocks: Block[]): Block[] {
  const out: Block[] = [];
  for (const b of blocks) {
    const gap = b.type === "p" && !b.text;
    if (gap && (!out.length || (out[out.length - 1]!.type === "p" && !out[out.length - 1]!.text))) continue;
    out.push(b);
  }
  while (out.length && out[out.length - 1]!.type === "p" && !out[out.length - 1]!.text) out.pop();
  return out;
}

// ---------------------------------------------------------------- Seite

interface Box {
  pos?: { x: number; y: number; w?: number };
  blocks: Block[];
}

export interface PageParse {
  title: string;
  blocks: Block[];
}

/**
 * OneNote-Seiten-HTML → Blöcke. `base` = Graph-Basis der Seite (Bilder/Dateien werden Pfade darunter); `inkml` =
 * zweiter Teil der Antwort mit `includeInkML=true` (Freihand).
 */
export function oneNotePage(html: string, idPrefix: string, base?: string, inkml?: string): PageParse {
  const tree = parseTree(html);
  const title = textOf(find(tree, "title"));
  const body = find(tree, "body") ?? tree;
  let n = 0;
  const bst = styleOf(body);
  const ctx: Ctx = { base, id: () => `${idPrefix}-${n++}`, font: pt(bst["font-size"]) ?? 11 };
  const boxes: Box[] = [];
  let loose: Node[] = [];
  const flushLoose = () => {
    if (!loose.length) return;
    const blocks: Block[] = [];
    flow(ctx, loose, 0, blocks);
    loose = [];
    if (blocks.length) boxes.push({ blocks });
  };
  for (const c of body.c) {
    if (typeof c === "string" || c.tag === "head" || c.tag === "title") {
      if (typeof c === "string") loose.push(c);
      continue;
    }
    const st = styleOf(c);
    if (/absolute/i.test(st.position ?? "")) {
      flushLoose();
      const blocks: Block[] = [];
      if (c.tag === "div") flow(ctx, c.c, 0, blocks, styled({ ...c, tag: "span" }, {}));
      else element(ctx, c, 0, blocks, {});
      const x = px(st.left) ?? 0;
      const y = px(st.top) ?? 0;
      const w = px(st.width);
      if (blocks.length) boxes.push({ pos: { x, y, ...(w ? { w } : {}) }, blocks: trimGaps(blocks) });
    } else if (c.tag === "div" && !styleOf(c).position) {
      flushLoose();
      const blocks: Block[] = [];
      flow(ctx, c.c, 0, blocks, styled({ ...c, tag: "span" }, {}));
      if (blocks.length) boxes.push({ blocks: trimGaps(blocks) });
    } else loose.push(c);
  }
  flushLoose();
  const ink = inkml ? inkFromInkML(inkml) : null;
  if (ink) boxes.push({ ...(ink.pos ? { pos: ink.pos } : {}), blocks: [{ id: ctx.id(), type: "ink", text: "", ink: ink.ink }] });
  // Lesereihenfolge: frei gesetzte Blöcke nach oben, dann links; ungesetzte bleiben, wo sie im Dokument stehen
  let lastY = -Infinity;
  const keyed = boxes.map((b, i) => {
    // Freihand ohne lesbare Lage (Platzhalter) ans Ende
    const y = b.pos ? b.pos.y : b.blocks[0]?.type === "ink" ? Infinity : lastY;
    if (b.pos) lastY = b.pos.y;
    return { b, y, x: b.pos?.x ?? 0, i };
  });
  keyed.sort((p, q) => p.y - q.y || p.x - q.x || p.i - q.i);
  const sorted = keyed.map((k) => k.b);
  if (sorted.length <= 1) return { title, blocks: trimGaps(sorted[0]?.blocks ?? []) };
  return {
    title,
    blocks: sorted.map((b) => ({ id: ctx.id(), type: "box", text: "", children: trimGaps(b.blocks), ...(b.pos ? { pos: b.pos } : {}) })),
  };
}

function textOf(el: El | undefined): string {
  if (!el) return "";
  return el.c.map((n) => (typeof n === "string" ? n : textOf(n))).join("").replace(/\s+/g, " ").trim();
}

/** Bilder und Dateien einer Seite (auch in Tabellen und Kästen) */
export function mediaOf(blocks: Block[]): { images: Block[]; files: Block[]; ink: Block[] } {
  const out = { images: [] as Block[], files: [] as Block[], ink: [] as Block[] };
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      if (b.type === "image" && b.img) out.images.push(b);
      if (b.type === "file" && b.file) out.files.push(b);
      if (b.type === "ink") out.ink.push(b);
      if (b.children) walk(b.children);
      for (const row of b.table?.rows ?? []) for (const c of row) walk(c.blocks);
    }
  };
  walk(blocks);
  return out;
}

// ---------------------------------------------------------------- Freihand (InkML)

const INK_UNIT: Record<string, number> = { himetric: 96 / 2540, cm: 96 / 2.54, mm: 96 / 25.4, in: 96, px: 1, dev: 1 };

/** InkML (OneNote) → Striche in px; null = keine Striche; Striche ohne lesbare Punkte → leerer Platzhalter */
export function inkFromInkML(xml: string): { ink: NoteInk; pos?: { x: number; y: number; w: number } } | null {
  const traces = [...xml.matchAll(/<(?:inkml:)?trace\b([^>]*)>([\s\S]*?)<\/(?:inkml:)?trace>/gi)];
  if (!traces.length) return null;
  const unitAttr = /<(?:inkml:)?channel\b[^>]*name="X"[^>]*units="([^"]+)"/i.exec(xml)?.[1] ?? /<(?:inkml:)?channel\b[^>]*units="([^"]+)"[^>]*name="X"/i.exec(xml)?.[1] ?? "himetric";
  const f = INK_UNIT[unitAttr.toLowerCase()] ?? INK_UNIT.himetric!;
  const brushes = new Map<string, { color?: string; width?: number }>();
  for (const m of xml.matchAll(/<(?:inkml:)?brush\b[^>]*xml:id="([^"]+)"[^>]*>([\s\S]*?)<\/(?:inkml:)?brush>/gi)) {
    const props = m[2]!;
    const color = /name="color"[^>]*value="([^"]+)"/i.exec(props)?.[1] ?? /value="([^"]+)"[^>]*name="color"/i.exec(props)?.[1];
    const wm = /name="width"[^>]*value="([^"]+)"(?:[^>]*units="([^"]+)")?/i.exec(props);
    const width = wm ? parseFloat(wm[1]!) * (INK_UNIT[(wm[2] ?? "himetric").toLowerCase()] ?? INK_UNIT.himetric!) : undefined;
    brushes.set(m[1]!, { color: color ? (colorOf(color, false) ?? toHex(parseColor(color) ?? [0, 0, 0])) : undefined, width });
  }
  const strokes: { pts: [number, number][]; color?: string; width?: number }[] = [];
  let unreadable = 0;
  for (const m of traces) {
    const body = m[2]!.trim();
    // Differenz-Schreibweise (', ", !) liest diese Ansicht nicht: als nicht lesbar zählen
    if (/['"!?*]/.test(body)) {
      unreadable += 1;
      continue;
    }
    const pts = body
      .split(",")
      .map((p) => p.trim().split(/\s+/).map(Number))
      .filter((p) => p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]))
      .map((p) => [p[0]! * f, p[1]! * f] as [number, number]);
    if (!pts.length) {
      unreadable += 1;
      continue;
    }
    const brush = brushes.get((/brushRef="#?([^"]+)"/i.exec(m[1]!)?.[1] ?? "").trim());
    strokes.push({ pts, color: brush?.color, width: brush?.width });
  }
  if (!strokes.length) return unreadable ? { ink: { w: 320, h: 120, strokes: [] } } : null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const s of strokes)
    for (const [x, y] of s.pts) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  const pad = 4;
  const r = (v: number) => Math.round(v * 10) / 10;
  const ink: NoteInk = {
    w: Math.max(8, Math.ceil(x1 - x0 + pad * 2)),
    h: Math.max(8, Math.ceil(y1 - y0 + pad * 2)),
    strokes: strokes.map((s) => ({
      d: s.pts.map(([x, y], i) => `${i ? "L" : "M"}${r(x - x0 + pad)} ${r(y - y0 + pad)}`).join(""),
      ...(s.color ? { color: s.color } : {}),
      ...(s.width ? { width: r(Math.max(0.5, s.width)) } : {}),
    })),
  };
  return { ink, pos: { x: Math.round(x0), y: Math.round(y0), w: ink.w } };
}

/** Antwort von `…/content?includeInkML=true`: HTML und (falls Freihand da ist) InkML aus multipart/related */
export function splitPageContent(body: string, contentType = ""): { html: string; inkml?: string } {
  const boundary = /boundary="?([^";]+)"?/i.exec(contentType)?.[1] ?? (/^\s*--([^\r\n]+)\r?\n/.exec(body)?.[1] ?? null);
  if (!boundary || !body.includes(`--${boundary}`)) return { html: body };
  let html = "";
  let inkml: string | undefined;
  for (const part of body.split(`--${boundary}`)) {
    const sep = /\r?\n\r?\n/.exec(part);
    if (!sep) continue;
    const head = part.slice(0, sep.index).toLowerCase();
    const content = part.slice(sep.index + sep[0].length).replace(/\r?\n$/, "");
    if (/content-type:\s*text\/html/.test(head)) html = content;
    else if (/inkml/.test(head)) inkml = content;
  }
  return { html: html || body, inkml };
}

// ---------------------------------------------------------------- Rückweg: Blöcke → OneNote-HTML

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function runsHtml(b: Block): string {
  if (!b.runs?.length) return esc(b.text).replace(/\n/g, "<br/>");
  return b.runs
    .map((r) => {
      let h = esc(r.text).replace(/\n/g, "<br/>");
      const css = [r.color && `color:${r.color}`, r.bg && `background-color:${r.bg}`, r.size && `font-size:${r.size}pt`].filter(Boolean).join(";");
      if (css) h = `<span style="${css}">${h}</span>`;
      if (r.b) h = `<b>${h}</b>`;
      if (r.i) h = `<i>${h}</i>`;
      if (r.u) h = `<u>${h}</u>`;
      if (r.s) h = `<del>${h}</del>`;
      if (r.sup) h = `<sup>${h}</sup>`;
      if (r.sub) h = `<sub>${h}</sub>`;
      if (r.href && SAFE_HREF.test(r.href)) h = `<a href="${esc(r.href)}">${h}</a>`;
      return h;
    })
    .join("");
}

/** Teil einer multipart-Anfrage für ein Bild bzw. eine Datei (Quelle → Teilname); fehlt = nur als Adresse */
export type PartNames = ReadonlyMap<string, string>;

function attrsHtml(b: Block, tagAttr?: string): string {
  const style = [b.indent ? `margin-left:${b.indent * 36}px` : "", b.align ? `text-align:${b.align}` : ""].filter(Boolean).join(";");
  return `${tagAttr ? ` data-tag="${esc(tagAttr)}"` : ""}${style ? ` style="${style}"` : ""}`;
}

function blockHtml(b: Block, parts: PartNames | undefined): string {
  const tags = (b.tags ?? []).join(",");
  switch (b.type) {
    case "h1":
    case "h2":
    case "h3":
      return `<${b.type}${attrsHtml(b, tags)}>${runsHtml(b)}</${b.type}>`;
    case "todo":
      return `<p${attrsHtml(b, [`to-do${b.checked ? DONE : ""}`, tags].filter(Boolean).join(","))}>${runsHtml(b)}</p>`;
    case "divider":
      return "<hr/>";
    case "image": {
      const img = b.img;
      const src = img ? (parts?.get(img.full ?? img.src) ?? parts?.get(img.src) ?? (/^(https?:|data:image\/)/i.test(img.src) ? img.src : undefined)) : undefined;
      const size = `${img?.w ? ` width="${Math.round(img.w)}"` : ""}${img?.h ? ` height="${Math.round(img.h)}"` : ""}`;
      return `<img${src ? ` src="${esc(src)}"` : ""} alt="${esc(b.text)}"${size} />`;
    }
    case "file": {
      const f = b.file;
      const part = f && parts?.get(f.src);
      if (!f || !part) return `<p>${esc(b.text)}</p>`;
      return `<object data-attachment="${esc(f.name)}" data="${esc(part)}" type="${esc(f.mime ?? "application/octet-stream")}" />`;
    }
    case "table": {
      const t = b.table;
      if (!t) return "";
      const border = t.borders ? "border:1px solid;" : "";
      const rows = t.rows
        .map(
          (row) =>
            `<tr>${row
              .map((c, i) => {
                const w = t.widths?.[i];
                const css = `${border}${c.bg ? `background-color:${c.bg};` : ""}${w ? `width:${Math.round(w)}px` : ""}`;
                const span = `${c.colspan ? ` colspan="${c.colspan}"` : ""}${c.rowspan ? ` rowspan="${c.rowspan}"` : ""}`;
                return `<td${span}${css ? ` style="${css}"` : ""}>${blocksHtml(c.blocks, parts)}</td>`;
              })
              .join("")}</tr>`,
        )
        .join("");
      return `<table style="${border}border-collapse:collapse">${rows}</table>`;
    }
    case "code":
      return `<pre>${esc(b.text)}</pre>`;
    case "quote":
      return `<blockquote>${runsHtml(b)}</blockquote>`;
    case "ink":
      // Freihand lässt sich über Graph nicht anlegen
      return "";
    case "box":
      return blocksHtml(b.children ?? [], parts);
    case "toggle":
      return `<p>${runsHtml(b)}</p>${blocksHtml(b.children ?? [], parts)}`;
    default:
      return `<p${attrsHtml(b, tags)}>${runsHtml(b)}</p>`;
  }
}

/** Listen wieder verschachteln (Einrückung → Unterliste) */
function blocksHtml(blocks: Block[], parts: PartNames | undefined): string {
  const out: string[] = [];
  for (let i = 0; i < blocks.length; ) {
    const b = blocks[i]!;
    if (b.type !== "bullet" && b.type !== "number") {
      out.push(blockHtml(b, parts));
      i++;
      continue;
    }
    // zusammenhängende Listeneinträge
    const run: Block[] = [];
    while (i < blocks.length && (blocks[i]!.type === "bullet" || blocks[i]!.type === "number")) run.push(blocks[i++]!);
    out.push(listHtml(run, Math.min(...run.map((x) => x.indent ?? 0))));
  }
  return out.join("");
}

function listHtml(items: Block[], level: number): string {
  let html = "";
  let open: "ul" | "ol" | null = null;
  for (let i = 0; i < items.length; ) {
    const b = items[i]!;
    if ((b.indent ?? 0) > level) {
      // Unterliste bis zum nächsten Eintrag auf dieser Ebene
      let j = i;
      while (j < items.length && (items[j]!.indent ?? 0) > level) j++;
      html += listHtml(items.slice(i, j), level + 1);
      i = j;
      continue;
    }
    const tag = b.type === "number" ? "ol" : "ul";
    if (open !== tag) {
      if (open) html += `</${open}>`;
      html += `<${tag}>`;
      open = tag;
    }
    html += `<li${b.tags?.length ? ` data-tag="${esc(b.tags.join(","))}"` : ""}>${runsHtml(b)}</li>`;
    i++;
  }
  return open ? `${html}</${open}>` : html;
}

/** Blöcke → OneNote-HTML (neue bzw. duplizierte Seite); `parts` = Bilder/Dateien als multipart-Teile */
export function blocksToOneNoteHtml(title: string, blocks: Block[], parts?: PartNames, now = new Date()): string {
  const boxes = blocks.some((b) => b.type === "box" && b.pos);
  const body = boxes
    ? blocks
        .map((b) => {
          if (b.type !== "box" || !b.pos) return blockHtml(b, parts);
          const w = b.pos.w ? `;width:${Math.round(b.pos.w)}px` : "";
          return `<div style="position:absolute;left:${Math.round(b.pos.x)}px;top:${Math.round(b.pos.y)}px${w}">${blocksHtml(b.children ?? [], parts)}</div>`;
        })
        .join("\n")
    : blocksHtml(blocks, parts);
  return `<!DOCTYPE html><html><head><title>${esc(title)}</title><meta name="created" content="${now.toISOString()}" /></head><body${boxes ? ' data-absolute-enabled="true"' : ""}>${body}</body></html>`;
}

/** Graph-Ressourcen (Bilder in voller Auflösung, Dateien), die eine neue Seite als Teile mitschicken muss */
export function resourcesOf(blocks: Block[]): { src: string; mime?: string; name?: string }[] {
  const seen = new Map<string, { src: string; mime?: string; name?: string }>();
  const { images, files } = mediaOf(blocks);
  for (const b of images) {
    const src = b.img!.full ?? b.img!.src;
    if (isGraphResource(src) && !seen.has(src)) seen.set(src, { src, mime: b.img!.mime });
  }
  for (const b of files) if (isGraphResource(b.file!.src) && !seen.has(b.file!.src)) seen.set(b.file!.src, { src: b.file!.src, mime: b.file!.mime, name: b.file!.name });
  return [...seen.values()];
}

const bytesToB64 = (bytes: Uint8Array) => {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
const b64ToBytes = (b64: string) => Uint8Array.from(atob(b64.replace(/\s/g, "")), (c) => c.charCodeAt(0));

/** multipart/form-data für `POST …/pages`: „Presentation“ (HTML) + Binärteile; Ergebnis als Base64 */
export function pageMultipart(html: string, parts: { name: string; mime: string; base64: string }[], boundary = `bw-${Math.random().toString(36).slice(2)}`): { contentType: string; bodyBase64: string } {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const add = (s: string) => chunks.push(enc.encode(s));
  add(`--${boundary}\r\nContent-Disposition: form-data; name="Presentation"\r\nContent-Type: text/html\r\n\r\n${html}\r\n`);
  for (const p of parts) {
    add(`--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"\r\nContent-Type: ${p.mime}\r\n\r\n`);
    chunks.push(b64ToBytes(p.base64));
    add("\r\n");
  }
  add(`--${boundary}--\r\n`);
  const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.length;
  }
  return { contentType: `multipart/form-data; boundary=${boundary}`, bodyBase64: bytesToB64(all) };
}
