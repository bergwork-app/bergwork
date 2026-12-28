// Umbrüche der Darstellung – die eine Stelle dafür (#320). CSS schreibt `@media (--phone)` bzw. `@media (--rail)`,
// `phoneMedia()` (vite.config.ts) setzt beim Bauen die Abfragen von hier ein; TypeScript fragt `PHONE_MEDIA`/`RAIL_MEDIA`.
//
// Handy-Darstellung nach Gerät getrennt: mit dem Finger (grober Zeiger) bis 760 px wie bisher, am Desktop (Maus) erst
// unter 560 px. Ein halbes Büro-Fenster (1920 × 1080 bei 125 %, 754 px) bleibt so Desktop wie Outlook und Teams; dort
// klappt nur die Seitenleiste zur Symbolleiste ein (`RAIL_MEDIA`).

/** Handy-Darstellung bis einschließlich dieser Breite – Touch-Geräte */
export const PHONE_MAX_TOUCH = 760;
/** Handy-Darstellung bis einschließlich dieser Breite – Desktop mit Maus */
export const PHONE_MAX_DESKTOP = 559;
/** Seitenleiste als Symbolleiste bis einschließlich dieser Breite (darüber die volle Leiste) */
export const RAIL_MAX = 1023;

/** Teilabfragen der Handy-Darstellung (eine trifft = Handy) */
const PHONE_PARTS = [`(max-width: ${PHONE_MAX_TOUCH}px) and (pointer: coarse)`, `(max-width: ${PHONE_MAX_DESKTOP}px)`];
export const PHONE_MEDIA = PHONE_PARTS.join(", ");
export const RAIL_MEDIA = `(max-width: ${RAIL_MAX}px)`;

const matches = (q: string) => typeof matchMedia !== "undefined" && matchMedia(q).matches;
/** Handy-Darstellung jetzt (außerhalb von React; in Komponenten `useMobile`) */
export const isPhoneLayout = (): boolean => matches(PHONE_MEDIA);

const CUSTOM: Record<string, string[]> = { "--phone": PHONE_PARTS, "--rail": [RAIL_MEDIA] };

/**
 * `@media`-Parameter mit `(--phone)`/`(--rail)` ausschreiben. Eine Liste wird ausmultipliziert:
 * `(--phone) and (pointer: coarse)` → `(max-width: 760px) and (pointer: coarse) and (pointer: coarse), (max-width: 559px) and (pointer: coarse)`.
 */
export function expandMedia(params: string): string {
  if (!/\(--[\w-]+\)/.test(params)) return params;
  return params
    .split(",")
    .flatMap((part) => {
      let out = [part.trim()];
      // „not (--phone)“ ließe sich nicht ausmultiplizieren (nicht A und nicht B) – Gegenstück im Block selbst schreiben
      if (/^not\b/.test(out[0]!) && /\(--[\w-]+\)/.test(out[0]!)) throw new Error(`@media ${params}: „not“ mit Umbruch geht nicht`);
      for (const [name, alts] of Object.entries(CUSTOM)) {
        const token = `(${name})`;
        out = out.flatMap((q) => (q.includes(token) ? alts.map((a) => q.split(token).join(a)) : [q]));
      }
      const unknown = out.find((q) => /\(--[\w-]+\)/.test(q));
      if (unknown) throw new Error(`Unbekannter Umbruch in @media ${params}`);
      return out;
    })
    .join(", ");
}

/** PostCSS-Baustein für vite.config.ts: setzt die Umbrüche in jede `@media`-Regel ein */
export function phoneMedia() {
  return {
    postcssPlugin: "bergwork-breakpoints",
    AtRule: {
      media(at: { params: string }) {
        at.params = expandMedia(at.params);
      },
    },
  };
}
phoneMedia.postcss = true;
