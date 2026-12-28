// Kleiner, linearer HTML-Leser ohne DOM: ein Durchlauf liefert den Klartext (Blöcke als Zeilen, Leerraum
// zusammengefasst wie im Browser), zu jedem Textzeichen die Stelle in der Quelle (für Schnitte im HTML) und die
// Elemente, an denen Mail-Programme Zitate und Signaturen markieren (div, blockquote, hr, table …).
// Jede Suche nach „>“ bzw. Anführungszeichen läuft über einen gemerkten indexOf und nur vorwärts – auch kaputtes oder
// bösartiges Markup bleibt so linear in der Eingabelänge.

export interface El {
  tag: string;
  /** Start des Start-Tags */
  start: number;
  /** Ende des Start-Tags */
  openEnd: number;
  /** Start des End-Tags (bzw. Stelle, an der es implizit endet) */
  closeStart: number;
  /** Ende des End-Tags */
  end: number;
  id: string;
  cls: string;
  style: string;
  type: string;
  name: string;
  marker: string;
  /** nächstes aufgezeichnetes Elternelement (Index in `els`), -1 = keins */
  parent: number;
}

export interface Dok {
  src: string;
  text: string;
  /** je Textzeichen die Stelle in der Quelle (monoton steigend) */
  map: Int32Array;
  els: El[];
  /** Stellen von Kommentaren mit „originalMessage“ (Samsung) */
  kommentare: number[];
  /** Inhalt von <body> in der Quelle */
  bodyStart: number;
  bodyEnd: number;
}

// i18n-ignore-start (HTML-Namen und Entitäten, kein UI-Text)
const BLOCK = new Set(
  "address article aside blockquote body center dd details dialog dir div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr html li main menu nav ol p pre section summary table tbody thead tfoot tr ul caption legend".split(" "),
);
const VOID = new Set("area base br col embed hr img input link meta param source track wbr basefont frame keygen".split(" "));
/** Inhalt ist roher Text bis zum End-Tag */
const RAW = new Set(["script", "style", "title", "textarea", "xmp", "noscript", "noframes", "plaintext"]);
/** Inhalt wird nicht angezeigt (wie sanitizeMailHtml): bis zum gleichnamigen End-Tag überspringen */
const DROP = new Set(["head", "template", "iframe", "frame", "frameset", "object", "embed", "applet", "svg", "math", "xml", "select", "option", "button"]);
/** diese Elemente werden aufgezeichnet */
const RECORD = new Set(["div", "blockquote", "hr", "table", "body", "p", "span", "font", "section", "article", "td", "pre"]);
const P_CLOSERS = new Set("address article aside blockquote center details dialog dir div dl fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr main menu nav ol p pre section table ul".split(" "));

const ENT: Record<string, string> = {
  nbsp: "\u00a0", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", auml: "ä", ouml: "ö", uuml: "ü", Auml: "Ä", Ouml: "Ö", Uuml: "Ü", szlig: "ß",
  eacute: "é", egrave: "è", ecirc: "ê", euml: "ë", Eacute: "É", Egrave: "È", aacute: "á", agrave: "à", acirc: "â", atilde: "ã", aring: "å", Agrave: "À", Aacute: "Á",
  iacute: "í", igrave: "ì", icirc: "î", iuml: "ï", oacute: "ó", ograve: "ò", ocirc: "ô", otilde: "õ", oslash: "ø", Oslash: "Ø", uacute: "ú", ugrave: "ù", ucirc: "û",
  ccedil: "ç", Ccedil: "Ç", ntilde: "ñ", Ntilde: "Ñ", yacute: "ý", yuml: "ÿ", aelig: "æ", AElig: "Æ", oelig: "œ", OElig: "Œ", scaron: "š", Scaron: "Š", zcaron: "ž",
  ndash: "–", mdash: "—", hellip: "…", laquo: "«", raquo: "»", lsaquo: "‹", rsaquo: "›", bdquo: "„", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", sbquo: "‚",
  euro: "€", pound: "£", yen: "¥", cent: "¢", copy: "©", reg: "®", trade: "™", middot: "·", bull: "•", deg: "°", para: "¶", sect: "§", shy: "\u00ad",
  zwnj: "\u200c", zwj: "\u200d", lrm: "\u200e", rlm: "\u200f", ensp: "\u2002", emsp: "\u2003", thinsp: "\u2009", iexcl: "¡", iquest: "¿", times: "×", divide: "÷",
  plusmn: "±", frac12: "½", frac14: "¼", frac34: "¾", sup2: "²", sup3: "³", micro: "µ", ordf: "ª", ordm: "º", not: "¬", macr: "¯", acute: "´", cedil: "¸", uml: "¨",
  rarr: "→", larr: "←", uarr: "↑", darr: "↓", harr: "↔", hearts: "♥", check: "✓", dagger: "†", Dagger: "‡", permil: "‰", prime: "′", Prime: "″", circ: "ˆ", tilde: "˜",
};
// i18n-ignore-end

const KEIN = Number.MAX_SAFE_INTEGER;

/** gemerkter indexOf einer Zeichenfolge: Antworten bleiben gültig, solange nur vorwärts gefragt wird */
class Finder {
  private from = KEIN;
  private at = -1;
  constructor(
    private s: string,
    private needle: string,
  ) {}
  next(from: number): number {
    if (from >= this.from && (this.at < 0 || this.at >= from)) return this.at;
    this.from = from;
    return (this.at = this.s.indexOf(this.needle, from));
  }
}

/** wie Finder, aber Buchstaben ohne Rücksicht auf Groß-/Kleinschreibung (`needle` kleingeschrieben, beginnt mit „<“) */
class FinderKlein {
  private from = KEIN;
  private at = -1;
  /** Anfang ohne Buchstaben („</“ bzw. „<“): danach sucht indexOf */
  private kopf: string;
  constructor(
    private s: string,
    private needle: string,
  ) {
    let k = 1;
    while (k < needle.length && !(needle.charCodeAt(k) >= 97 && needle.charCodeAt(k) <= 122)) k++;
    this.kopf = needle.slice(0, k);
  }
  next(from: number): number {
    if (from >= this.from && (this.at < 0 || this.at >= from)) return this.at;
    this.from = from;
    const s = this.s;
    const nd = this.needle;
    const kl = this.kopf.length;
    let k = from;
    for (;;) {
      k = s.indexOf(this.kopf, k);
      if (k < 0) return (this.at = -1);
      let m = kl;
      for (; m < nd.length; m++) {
        const c = s.charCodeAt(k + m);
        const w = nd.charCodeAt(m);
        if (c !== w && !(w >= 97 && w <= 122 && c === w - 32)) break;
      }
      if (m === nd.length) return (this.at = k);
      k += 1;
    }
  }
}

const isWs = (c: number) => c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11;
const isNameStart = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isNameChar = (c: number) => isNameStart(c) || (c >= 48 && c <= 57) || c === 58 || c === 45 || c === 95 || c === 46;

/** Attribute eines Start-Tags (nur die, die der Zerleger braucht) */
function attrs(s: string, from: number, to: number): { id: string; cls: string; style: string; type: string; name: string; marker: string } {
  const out = { id: "", cls: "", style: "", type: "", name: "", marker: "" };
  let i = from;
  while (i < to) {
    while (i < to && (isWs(s.charCodeAt(i)) || s.charCodeAt(i) === 47)) i++;
    const ns = i;
    while (i < to && !isWs(s.charCodeAt(i)) && s.charCodeAt(i) !== 61 && s.charCodeAt(i) !== 62 && s.charCodeAt(i) !== 47) i++;
    const key = s.slice(ns, i).toLowerCase();
    while (i < to && isWs(s.charCodeAt(i))) i++;
    let val = "";
    if (s.charCodeAt(i) === 61) {
      i++;
      while (i < to && isWs(s.charCodeAt(i))) i++;
      const q = s.charCodeAt(i);
      if (q === 34 || q === 39) {
        let j = i + 1;
        while (j < to && s.charCodeAt(j) !== q) j++;
        val = s.slice(i + 1, j);
        i = j + 1;
      } else {
        const vs = i;
        while (i < to && !isWs(s.charCodeAt(i)) && s.charCodeAt(i) !== 62) i++;
        val = s.slice(vs, i);
      }
    }
    if (!key) {
      i++;
      continue;
    }
    if (key === "id") out.id = val;
    else if (key === "class") out.cls = val;
    else if (key === "style") out.style = val;
    else if (key === "type") out.type = val.toLowerCase();
    else if (key === "name") out.name = val;
    else if (key === "data-marker") out.marker = val;
  }
  return out;
}

/** Entität ab `i` (s[i] === "&"): Text und Länge, sonst null */
const NBSP = { t: "\u00a0", n: 6 };
function entity(s: string, i: number): { t: string; n: number } | null {
  if (s.startsWith("&nbsp;", i)) return NBSP;
  let semi = -1;
  for (let k = i + 1, e = Math.min(s.length, i + 34); k < e; k++) {
    const c = s.charCodeAt(k);
    if (c === 59) {
      semi = k;
      break;
    }
    if (!isNameChar(c) && c !== 35) return null;
  }
  if (semi < 0) return null;
  const body = s.slice(i + 1, semi);
  if (body.charCodeAt(0) === 35 /* # */) {
    const hex = body.charCodeAt(1) === 120 || body.charCodeAt(1) === 88;
    const num = hex ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    if (!Number.isFinite(num) || num <= 0 || num > 0x10ffff || (num >= 0xd800 && num <= 0xdfff)) return null;
    if (!(hex ? /^[0-9a-f]+$/i : /^[0-9]+$/).test(body.slice(hex ? 2 : 1))) return null;
    return { t: String.fromCodePoint(num === 0xa0 ? 0xa0 : num), n: semi - i + 1 };
  }
  const t = ENT[body] ?? ENT[body.toLowerCase()];
  return t === undefined ? null : { t, n: semi - i + 1 };
}

// Eigenschaften je Tag-Name (eine Abfrage statt mehrerer Mengen)
const T_BLOCK = 1;
const T_VOID = 2;
const T_RAW = 4;
const T_DROP = 8;
const T_RECORD = 16;
const T_PCLOSE = 32;
const T_ZELLE = 64;
const T_IMMER = 128;
const TAG = new Map<string, number>();
const setze = (namen: Iterable<string>, bit: number) => {
  for (const nm of namen) TAG.set(nm, (TAG.get(nm) ?? 0) | bit);
};
setze(BLOCK, T_BLOCK);
setze(VOID, T_VOID);
setze(RAW, T_RAW);
setze(DROP, T_DROP);
setze(RECORD, T_RECORD);
setze(P_CLOSERS, T_PCLOSE);
setze(["td", "th"], T_ZELLE);
setze(["div", "blockquote", "hr", "table", "body"], T_IMMER);

interface TagInfo {
  name: string;
  f: number;
  offen: number;
}
type Attrs = ReturnType<typeof attrs>;
/** ausgewertete Attribute eines Start-Tags: `absatz` gilt nur für <p>, `merkmal` macht jedes Element interessant */
interface TagAttr {
  a: Attrs;
  absatz: boolean;
  merkmal: boolean;
}
const werteAus = (a: Attrs): TagAttr => ({
  a,
  absatz: !/mso/i.test(a.cls) && !/margin(?:-bottom)?\s*:\s*0(?:[a-z%]*)?\s*(?:;|$)/i.test(a.style) && !/margin\s*:\s*0\S*\s+\S+\s+0/i.test(a.style),
  merkmal: a.id !== "" || a.style.includes("border") || /signature|quote|cite|attr|reference|outlook|moz-|yahoo|gmail|separator/i.test(a.cls),
});

export function parseHtml(src: string): Dok {
  const n = src.length;
  const fLt = new Finder(src, "<");
  const fGt = new Finder(src, ">");
  const fDq = new Finder(src, '"');
  const fSq = new Finder(src, "'");
  const fKommEnde = new Finder(src, "-->");
  const klein = new Map<string, FinderKlein>();
  const kleinNext = (needle: string, from: number) => {
    let f = klein.get(needle);
    if (!f) klein.set(needle, (f = new FinderKlein(src, needle)));
    return f.next(from);
  };
  const rawEnd = (name: string, from: number) => kleinNext(`</${name}`, from);
  /** wiederkehrende Start-Tags (Outlook: tausendmal <p class="MsoNormal">) nur einmal auswerten */
  const attrCache = new Map<string, TagAttr>();
  /** je Tag-Name Eigenschaften und Zahl offener Elemente (eine Abfrage je Tag) */
  const infos = new Map<string, TagInfo>();
  const infoVon = (name: string) => {
    let t = infos.get(name);
    if (!t) infos.set(name, (t = { name, f: TAG.get(name) ?? 0, offen: 0 }));
    return t;
  };

  const map = new Int32Array(n + 1);
  const chunks: string[] = [];
  let tlen = 0;
  let last = 10; // letztes ausgegebenes Zeichen (Zeilenumbruch am Anfang)
  let pendNl = 0;
  let pendNlSrc = -1;
  let pendSp = false;
  let pendSpSrc = -1;
  let pre = 0;

  const flush = () => {
    if (pendNl > 0) {
      if (tlen > 0) {
        for (let k = 0; k < pendNl; k++) {
          chunks.push("\n");
          map[tlen++] = pendNlSrc;
        }
        last = 10;
      }
      pendNl = 0;
      pendNlSrc = -1;
      pendSp = false;
    } else if (pendSp) {
      if (tlen > 0 && last !== 10) {
        chunks.push(" ");
        map[tlen++] = pendSpSrc;
        last = 32;
      }
      pendSp = false;
    }
  };
  const block = (at: number) => {
    if (pendNl < 1) pendNl = 1;
    if (pendNlSrc < 0) pendNlSrc = at;
    pendSp = false;
  };
  const br = (at: number) => {
    pendNl += 1;
    if (pendNlSrc < 0) pendNlSrc = at;
    pendSp = false;
  };
  const space = (at: number) => {
    if (!pendSp && pendNl === 0) {
      pendSp = true;
      pendSpSrc = at;
    }
  };
  const emit = (str: string, at: number) => {
    flush();
    chunks.push(str);
    for (let k = 0; k < str.length; k++) map[tlen++] = at;
    last = str.charCodeAt(str.length - 1);
  };
  /** Textstück [a, b) der Quelle ausgeben (Leerraum zusammenfassen, Entitäten auflösen) */
  const text = (a: number, b: number) => {
    let i = a;
    while (i < b) {
      const c = src.charCodeAt(i);
      if (c === 38 /* & */) {
        const e = entity(src, i);
        if (e && i + e.n <= b) {
          if (e.t === "\u00a0") {
            // geschütztes Leerzeichen zählt wie ein Zeichen: <p>&nbsp;</p> ist eine (leere) Zeile wie im Browser
            emit(" ", i);
          } else if (!pre && /^[\u200b-\u200f\u00ad]$/.test(e.t)) {
            /* unsichtbar */
          } else emit(e.t, i);
          i += e.n;
          continue;
        }
        emit("&", i);
        i++;
        continue;
      }
      if (c === 0xa0) {
        emit(" ", i);
        i++;
        continue;
      }
      if (isWs(c)) {
        if (pre) {
          if (c === 10) br(i);
          else if (c !== 13) emit(" ", i);
        } else space(i);
        i++;
        continue;
      }
      // Lauf ohne & und ohne Leerraum außer einzelnen Leerzeichen zwischen sichtbaren Zeichen (bleiben, wie sie sind)
      let j = i + 1;
      while (j < b) {
        const d = src.charCodeAt(j);
        if (d === 38 || d === 0xa0) break;
        if (isWs(d)) {
          if (d !== 32 || j + 1 >= b) break;
          const d2 = src.charCodeAt(j + 1);
          if (d2 === 38 || d2 === 0xa0 || isWs(d2)) break;
          j += 2;
          continue;
        }
        j++;
      }
      flush();
      chunks.push(src.slice(i, j));
      for (let k = i; k < j; k++) map[tlen++] = k;
      last = src.charCodeAt(j - 1);
      i = j;
    }
  };

  const els: El[] = [];
  const kommentare: number[] = [];
  // Stapel offener Elemente: Tag, Index des aufgezeichneten Elements (oder -1), Elternelement davor
  const stackTag: TagInfo[] = [];
  const stackRec: number[] = [];
  const stackParent: number[] = [];
  /** <p> mit Abstand (nicht Outlooks MsoNormal, nicht margin:0): nach dem Absatz eine Leerzeile wie im Browser */
  const stackAbsatz: boolean[] = [];
  let recParent = -1;
  let bodyStart = 0;
  let bodyEnd = n;
  const pop = (at: number, closeEnd: number) => {
    const t = stackTag.pop()!;
    const rec = stackRec.pop()!;
    recParent = stackParent.pop()!;
    if (stackAbsatz.pop()) {
      if (pendNl < 2) pendNl = 2;
      if (pendNlSrc < 0) pendNlSrc = closeEnd;
      pendSp = false;
    }
    t.offen--;
    if (rec >= 0) {
      els[rec]!.closeStart = at;
      els[rec]!.end = closeEnd;
    }
    if (t.name === "pre") pre = Math.max(0, pre - 1);
  };
  const oben = () => (stackTag.length ? stackTag[stackTag.length - 1]!.name : "");

  let i = 0;
  while (i < n) {
    const lt = fLt.next(i);
    if (lt < 0) {
      text(i, n);
      break;
    }
    if (lt > i) text(i, lt);
    i = lt;
    const c1 = src.charCodeAt(i + 1);
    // Kommentare, <!DOCTYPE>, <![if …]>, <?xml?>
    if (c1 === 33 /* ! */) {
      if (src.startsWith("<!--", i)) {
        const end = fKommEnde.next(i + 4);
        if (src.slice(i + 4, Math.min(i + 60, end < 0 ? n : end)).includes("originalMessage")) kommentare.push(i);
        i = end < 0 ? n : end + 3;
        continue;
      }
      const end = fGt.next(i + 2);
      i = end < 0 ? n : end + 1;
      continue;
    }
    if (c1 === 63 /* ? */) {
      const end = fGt.next(i + 2);
      i = end < 0 ? n : end + 1;
      continue;
    }
    const closing = c1 === 47;
    const ns = closing ? i + 2 : i + 1;
    if (!isNameStart(src.charCodeAt(ns))) {
      emit("<", i);
      i++;
      continue;
    }
    let ne = ns + 1;
    let gross = src.charCodeAt(ns) <= 90;
    for (let c = src.charCodeAt(ne); ne < n && isNameChar(c); c = src.charCodeAt(++ne)) if (c >= 65 && c <= 90) gross = true;
    // „<jane@example.com>“ unmaskiert im Text (iOS, Yahoo): Adresse, kein Tag
    if (!closing && src.charCodeAt(ne) === 64 /* @ */) {
      const gt = fGt.next(ne);
      if (gt > 0 && gt - ns < 200 && !/[\s<"']/.test(src.slice(ns, gt))) {
        text(i, gt + 1);
        i = gt + 1;
        continue;
      }
    }
    // Ende des Tags: erstes „>“ außerhalb eines Attributwerts in Anführungszeichen
    let j = ne;
    let tagEnd = -1;
    for (;;) {
      const gt = fGt.next(j);
      if (gt < 0) break;
      const dq = fDq.next(j);
      const sq = fSq.next(j);
      let q = -1;
      if (dq >= 0 && dq < gt) q = dq;
      if (sq >= 0 && sq < gt && (q < 0 || sq < q)) q = sq;
      if (q < 0) {
        tagEnd = gt;
        break;
      }
      // Anführungszeichen nach „=“ öffnet einen Wert
      let b = q - 1;
      while (b > j && isWs(src.charCodeAt(b))) b--;
      if (src.charCodeAt(b) === 61) {
        const close = (q === dq ? fDq : fSq).next(q + 1);
        if (close < 0) {
          tagEnd = gt;
          break;
        }
        j = close + 1;
      } else j = q + 1;
    }
    if (tagEnd < 0) {
      // kein Tag-Ende mehr: Rest ist Text
      text(i, n);
      break;
    }
    const nameRoh = src.slice(ns, ne);
    const info = infoVon(gross ? nameRoh.toLowerCase() : nameRoh);
    const name = info.name;
    const tf = info.f;
    const selfClose = src.charCodeAt(tagEnd - 1) === 47;
    const after = tagEnd + 1;
    if (closing) {
      if (name === "br") br(after);
      else if (tf & T_BLOCK) block(after);
      else if (tf & T_ZELLE) space(after);
      if (info.offen > 0 && !(tf & T_VOID)) {
        while (stackTag.length) {
          const top = stackTag[stackTag.length - 1]!;
          pop(i, top === info ? after : i);
          if (top === info) break;
        }
      }
      if (name === "body") bodyEnd = i;
      i = after;
      continue;
    }
    // Start-Tag
    if (tf & T_PCLOSE && oben() === "p") pop(i, i);
    if (name === "li" && oben() === "li") pop(i, i);
    if (tf & T_ZELLE && (oben() === "td" || oben() === "th")) pop(i, i);
    if (name === "tr" && oben() === "tr") pop(i, i);
    if (name === "br") {
      br(after);
      i = after;
      continue;
    }
    if (tf & T_BLOCK) block(i);
    else if (tf & T_ZELLE) space(i);
    if (tf & T_RAW && !selfClose) {
      const end = rawEnd(name, after);
      // textarea/xmp/plaintext: Inhalt nicht anzeigen (wie die Bereinigung)
      const close = end < 0 ? -1 : fGt.next(end);
      i = close < 0 ? n : close + 1;
      continue;
    }
    if (tf & T_DROP && !selfClose) {
      const end = rawEnd(name, after);
      if (name === "head") {
        // Kopf ohne </head>: der Text beginnt spätestens mit <body>
        const body = kleinNext("<body", after);
        if (end < 0 || (body >= 0 && body < end)) {
          i = body >= 0 ? body : after;
          continue;
        }
      }
      const close = end < 0 ? -1 : fGt.next(end);
      i = close < 0 ? n : close + 1;
      continue;
    }
    let rec = -1;
    let absatz = false;
    if (tf & T_RECORD) {
      const aEnde = selfClose ? tagEnd - 1 : tagEnd;
      let ta: TagAttr | undefined;
      if (aEnde - ne <= 200) {
        const roh = src.slice(ne, aEnde);
        ta = attrCache.get(roh);
        if (!ta) {
          ta = werteAus(attrs(src, ne, aEnde));
          if (attrCache.size < 4000) attrCache.set(roh, ta);
        }
      } else ta = werteAus(attrs(src, ne, aEnde));
      if (name === "p") absatz = ta.absatz;
      if (tf & T_IMMER || ta.merkmal) {
        rec = els.length;
        els.push({ tag: name, start: i, openEnd: after, closeStart: n, end: n, ...ta.a, parent: recParent });
        if (name === "body") bodyStart = after;
      }
    }
    if (tf & T_VOID || selfClose) {
      if (rec >= 0) {
        els[rec]!.closeStart = after;
        els[rec]!.end = after;
      }
      if (name === "hr") block(after);
      i = after;
      continue;
    }
    stackTag.push(info);
    stackRec.push(rec);
    stackParent.push(recParent);
    stackAbsatz.push(absatz);
    info.offen++;
    if (rec >= 0) recParent = rec;
    if (name === "pre") pre++;
    i = after;
  }
  while (stackTag.length) pop(n, n);
  flush();
  map[tlen] = n;
  return { src, text: chunks.join(""), map: map.subarray(0, tlen + 1), els, kommentare, bodyStart, bodyEnd };
}

/** erste Textstelle, deren Quelle ≥ `off` ist (binäre Suche, `map` ist monoton) */
export function textPos(d: Dok, off: number): number {
  let lo = 0;
  let hi = d.text.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (d.map[mid]! < off) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Quelle für einen Schnitt vor der Textstelle `t` (am Zeilenanfang: nach dem Block-Tag der Vorzeile) */
export function srcVor(d: Dok, t: number): number {
  if (t <= 0) return 0;
  if (t >= d.text.length) return d.src.length;
  if (d.text.charCodeAt(t - 1) === 10) return d.map[t - 1]!;
  return d.map[t]!;
}
