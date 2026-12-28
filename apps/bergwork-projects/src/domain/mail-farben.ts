// Mail-Farben im Dunkelmodus (Rückmeldung 27.11.2026: fast alle Mails sind im dunklen Design weiß hinterlegt): wie
// Outlook und Apple Mail werden die Farben einer HTML-Mail beim Anzeigen angepasst, statt sie als weißes Blatt zu zeigen.
// Helle Hintergründe werden dunkel (Farbton bleibt, Helligkeit umgekehrt, fast Weiß = Grund der Karte), Schriftfarben
// halten gegen ihren tatsächlichen Hintergrund mindestens WCAG AA (4,5 : 1), Links in Stahlblau. Bilder bleiben, wie sie
// sind. Nur Anzeige: das Gesendete berührt das nie. Rein, ohne DOM (domain/mail-html.ts ruft es beim Bereinigen auf).

export type RGB = [number, number, number];

/** Farben der Fläche, auf der die Mail steht (berechnete Token-Werte, im srcdoc gibt es keine CSS-Variablen) */
export interface Farben {
  bg: string;
  fg: string;
  link: string;
}

/** Was das Bereinigen je Element fragt (domain/mail-html.ts) */
export interface FarbAnpassung {
  /** Grund der Mail */
  base: string;
  /** Hintergrund eines Elements; `parent` = wirksamer Hintergrund darüber */
  bg(value: string, parent: string): string;
  /** Schriftfarbe gegen den wirksamen Hintergrund */
  fg(value: string, bg: string): string;
  /** Linkfarbe */
  link(bg: string): string;
}

const NAMED: Record<string, RGB> = {
  black: [0, 0, 0], white: [255, 255, 255], red: [255, 0, 0], green: [0, 128, 0], blue: [0, 0, 255], navy: [0, 0, 128],
  gray: [128, 128, 128], grey: [128, 128, 128], silver: [192, 192, 192], maroon: [128, 0, 0], purple: [128, 0, 128],
  teal: [0, 128, 128], olive: [128, 128, 0], yellow: [255, 255, 0], orange: [255, 165, 0], darkblue: [0, 0, 139],
  darkred: [139, 0, 0], darkgreen: [0, 100, 0], darkgray: [169, 169, 169], darkgrey: [169, 169, 169], dimgray: [105, 105, 105],
  lightgray: [211, 211, 211], lightgrey: [211, 211, 211], whitesmoke: [245, 245, 245], gainsboro: [220, 220, 220],
  // Outlook: Systemfarben im Word-HTML
  windowtext: [0, 0, 0], window: [255, 255, 255], buttonface: [240, 240, 240],
};

/** Farbe lesen (Hex, rgb()/rgba(), Namen); unbekannt, transparent, inherit → null (bleibt, wie es ist) */
export function parseColor(raw: string): RGB | null {
  const v = raw.trim().toLowerCase().replace(/\s*!important$/, "");
  if (!v) return null;
  let m = /^#([0-9a-f]{3,8})$/.exec(v);
  if (m) {
    const h = m[1]!;
    if (h.length === 3 || h.length === 4) return [0, 1, 2].map((i) => parseInt(h[i]! + h[i]!, 16)) as RGB;
    if (h.length === 6 || h.length === 8) return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;
    return null;
  }
  m = /^rgba?\(\s*([\d.]+%?)[\s,]+([\d.]+%?)[\s,]+([\d.]+%?)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(v);
  if (m) {
    const ch = (x: string) => Math.max(0, Math.min(255, x.endsWith("%") ? (parseFloat(x) * 255) / 100 : parseFloat(x)));
    const alpha = m[4] ? (m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4])) : 1;
    if (alpha < 0.1) return null;
    return [ch(m[1]!), ch(m[2]!), ch(m[3]!)].map(Math.round) as RGB;
  }
  return NAMED[v] ?? null;
}

export const toHex = (c: RGB) => `#${c.map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, "0")).join("")}`;

/** relative Leuchtdichte (WCAG) */
export function luminance(c: RGB): number {
  const [r, g, b] = c.map((x) => {
    const s = x / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as RGB;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: RGB, b: RGB): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

function toHsl([r, g, b]: RGB): [number, number, number] {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return [h / 6, s, l];
}

function fromHsl([h, s, l]: [number, number, number]): RGB {
  if (s === 0) return [l * 255, l * 255, l * 255].map(Math.round) as RGB;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    const u = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    if (u < 1 / 6) return p + (q - p) * 6 * u;
    if (u < 1 / 2) return q;
    if (u < 2 / 3) return p + (q - p) * (2 / 3 - u) * 6;
    return p;
  };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)].map((x) => Math.round(x * 255)) as RGB;
}

const chroma = (c: RGB) => Math.max(...c) - Math.min(...c);

/**
 * Hintergrund für den Dunkelmodus: dunkle bleiben, fast neutrales Weiß/Hellgrau wird der Grund der Fläche (keine
 * „Löcher“ in der Karte), helle Töne (gelbe Hinweiskästen, hellblaue Tabellenköpfe) werden mit umgekehrter Helligkeit
 * dunkel – Farbton bleibt, die Markierung bleibt erkennbar
 */
export function dunklerHintergrund(c: RGB, base: RGB): RGB {
  const L = luminance(c);
  if (L <= 0.18) return c;
  if (L >= 0.8 && chroma(c) < 24) return base;
  const [h, s, l] = toHsl(c);
  // etwas heller als der Grund der Fläche, damit der Kasten sich abhebt, höchstens mittleres Dunkel
  const floor = toHsl(base)[2] + 0.06;
  return fromHsl([h, Math.min(s, 0.6), Math.max(floor, Math.min(0.32, 1 - l))]);
}

/** Schriftfarbe mit mindestens AA gegen `bg`: passt sie schon, bleibt sie; sonst heller (Farbton bleibt), zur Not Weiß */
export function lesbar(c: RGB, bg: RGB, min = 4.5): RGB {
  if (contrast(c, bg) >= min) return c;
  const [h, s] = toHsl(c);
  const bgDark = luminance(bg) < 0.4;
  // dunkle Hintergründe: hell machen; helle (gefärbte Kästen, die hell blieben): dunkel machen
  for (let i = 0; i <= 20; i += 1) {
    const l = bgDark ? 0.55 + i * 0.0225 : 0.45 - i * 0.0225;
    const t = fromHsl([h, Math.min(s, 0.9), l]);
    if (contrast(t, bg) >= min) return t;
  }
  return bgDark ? [255, 255, 255] : [0, 0, 0];
}

/**
 * Schriftfarbe der Mail für den Dunkelmodus: was gegen den Grund schon AA hält, bleibt; fast neutrale dunkle Schrift
 * (Schwarz, windowtext, Dunkelgrau) wird die Schrift der Fläche; farbige wird mit umgekehrter Helligkeit hell (Farbton
 * bleibt, die dunkelblaue Outlook-Signatur wird hellblau) – danach immer mindestens AA
 */
export function dunkleSchrift(c: RGB, bg: RGB, fg: RGB): RGB {
  if (contrast(c, bg) >= 4.5) return c;
  if (luminance(bg) >= 0.4) return lesbar(c, bg);
  const [h, s, l] = toHsl(c);
  if (chroma(c) < 24 && l < 0.35) return lesbar(fg, bg);
  return lesbar(fromHsl([h, s, 1 - l]), bg);
}

/** Anpassung für das Bereinigen: Werte als CSS-Farben, unbekannte Werte bleiben unverändert */
export function farbAnpassung(f: Farben): FarbAnpassung {
  const base = parseColor(f.bg) ?? [37, 36, 34];
  const fg = parseColor(f.fg) ?? [242, 241, 237];
  const link = parseColor(f.link) ?? [140, 180, 245];
  return {
    base: toHex(base),
    bg: (value, parent) => {
      const c = parseColor(value);
      if (!c) return value;
      return toHex(dunklerHintergrund(c, parseColor(parent) ?? base));
    },
    fg: (value, bg) => {
      const c = parseColor(value);
      const b = parseColor(bg) ?? base;
      if (!c) return value;
      return toHex(dunkleSchrift(c, b, fg));
    },
    link: (bg) => toHex(lesbar(link, parseColor(bg) ?? base)),
  };
}

/** Grundfarben der Mail (Text des Dokuments) passend zum Grund */
export const grundSchrift = (f: Farben) => toHex(lesbar(parseColor(f.fg) ?? [242, 241, 237], parseColor(f.bg) ?? [37, 36, 34]));

/**
 * CSS-Deklarationen anpassen (style-Attribut oder <style>-Block): `color`, `background-color` und die Farbe in
 * `background`. `bg` = wirksamer Hintergrund (für die Schrift im selben Block gilt ein dort gesetzter Hintergrund).
 * Gibt das CSS und den Hintergrund zurück, den der Block setzt (null = keiner).
 */
export function cssAnpassen(css: string, a: FarbAnpassung, bg: string): { css: string; bg: string | null } {
  let ownBg: string | null = null;
  const COLOR = /#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|\b(?:black|white|red|green|blue|navy|gray|grey|silver|maroon|purple|teal|olive|yellow|orange|darkblue|darkred|darkgreen|darkgray|darkgrey|dimgray|lightgray|lightgrey|whitesmoke|gainsboro|windowtext|window|buttonface)\b/i;
  // erst Hintergründe (die Schrift im selben Block misst gegen sie), dann Schrift
  let out = css.replace(/(^|[;{\s])(background-color|background)(\s*:\s*)([^;}]*)/gi, (all, pre: string, prop: string, sep: string, val: string) => {
    const m = COLOR.exec(val);
    if (!m) return all;
    const next = a.bg(m[0], bg);
    ownBg = next;
    return `${pre}${prop}${sep}${val.slice(0, m.index)}${next}${val.slice(m.index + m[0].length)}`;
  });
  const against = ownBg ?? bg;
  out = out.replace(/(^|[;{\s])(color)(\s*:\s*)([^;}]*)/gi, (all, pre: string, prop: string, sep: string, val: string) => {
    const m = COLOR.exec(val);
    if (!m) return all;
    return `${pre}${prop}${sep}${val.slice(0, m.index)}${a.fg(m[0], against)}${val.slice(m.index + m[0].length)}`;
  });
  return { css: out, bg: ownBg };
}
