// Emoji (OpenMoji, CC BY-SA 4.0) – Studie 8, Rückmeldung 18.12.2026: Farbe tragen nur die Emoji. Reiter, Bereiche und
// Projekte zeigen eins; ein Projekt hat sein selbst gewähltes (`Project.emoji`) oder das seiner Art (`icon`) als
// Vorschlag. Die fest eingebauten liegen in openmoji-builtin.ts (erzeugt von scripts/openmoji.ts); alle übrigen lädt
// die Auswahl einmal aus `openmoji/openmoji.json` neben der App (Vite-Plugin `openmojiSet`).
//
// Sicherheit: Ins DOM kommt nur der SVG-Inhalt aus diesen beiden eigenen Quellen. Der Name aus projekt.json (geteilt)
// ist nur ein Schlüssel; unbekannte Namen zeigen nichts.

import { useEffect, useState } from "react";
import type { Project } from "../domain/types";
import { afterFirstFrame } from "../platform/after-paint";
import { PROJECT_TYPE_EMOJI } from "./openmoji-maps";

export { AREA_EMOJI, TAB_EMOJI } from "./openmoji-maps";

export interface EmojiSet {
  readonly v: string;
  readonly groups: readonly { readonly id: string; readonly icon: string; readonly items: readonly (readonly [name: string, body: string])[] }[];
}

const bodies = new Map<string, string>();
const waiting = new Set<() => void>();
let loading: Promise<EmojiSet> | null = null;
const notify = () => {
  for (const f of waiting) f();
};

// Die eingebauten Emoji (26 kB gzip) kommen erst nach dem ersten Bild: bis dahin stehen leere Felder in ihrer Größe
// (Startpfad, tests/startpfad-netz.spec.ts `netJs`). Angestoßen vom ersten gezeichneten Emoji (Effekt, also nach dem
// Rendern); was zuerst kommt: die Marke `bw:first-frame` oder „Bild gemalt und Hauptfaden frei“ (ohne Marken, etwa unter
// einer festen Testuhr, käme die Marke nie). Danach zeichnet jedes Emoji einmal neu.
let builtin: Promise<void> | null = null;
/** ab jetzt (Effekt nach dem Rendern): nächstes Bild gemalt und eine Viertelsekunde vergangen */
const paintedSoon = () =>
  new Promise<void>((resolve) => {
    const later = () => setTimeout(resolve, 250);
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(later);
    else later();
  });
const loadBuiltin = () =>
  (builtin ??= Promise.race([afterFirstFrame(), paintedSoon()])
    .then(() => import("./openmoji-builtin"))
    .then((m) => {
      for (const [name, body] of Object.entries(m.OPENMOJI_BUILTIN)) if (!bodies.has(name)) bodies.set(name, body);
      notify();
    })
    .catch(() => undefined));

/** Die ganze Auswahl, einmal geladen (ein Fehlschlag darf beim nächsten Öffnen neu versuchen) */
export function loadEmojiSet(): Promise<EmojiSet> {
  loading ??= fetch(`${import.meta.env.BASE_URL}openmoji/openmoji.json`)
    .then((r) => {
      if (!r.ok) throw new Error(`openmoji.json: HTTP ${r.status}`);
      return r.json() as Promise<EmojiSet>;
    })
    .then((set) => {
      for (const g of set.groups) for (const [name, body] of g.items) bodies.set(name, body);
      notify();
      return set;
    })
    .catch((e: unknown) => {
      loading = null;
      throw e;
    });
  return loading;
}

/** SVG-Inhalt eines Emoji; ein nicht eingebautes lädt die Auswahl nach und zeichnet dann neu */
export function useEmojiBody(name: string | undefined): string | undefined {
  const [, redraw] = useState(0);
  const body = name ? bodies.get(name) : undefined;
  useEffect(() => {
    if (!name || bodies.has(name)) return undefined;
    const f = () => redraw((n) => n + 1);
    waiting.add(f);
    // erst die eingebauten abwarten; ist es keins davon (eigene Wahl), die ganze Auswahl laden
    void loadBuiltin().then(() => {
      if (!bodies.has(name)) void loadEmojiSet().catch(() => undefined);
      else f();
    });
    return () => void waiting.delete(f);
  }, [name]);
  return body;
}

/** Ein Emoji in `size` Pixeln; der Rand des OpenMoji-Rasters (72er Raster mit Innenabstand) ist knapp beschnitten */
export function Emoji({ name, size = 16, label, className }: { name: string | undefined; size?: number; label?: string; className?: string }) {
  const body = useEmojiBody(name);
  return (
    <svg
      className={className ? `app-emoji ${className}` : "app-emoji"}
      width={size}
      height={size}
      viewBox="7 7 58 58"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      dangerouslySetInnerHTML={{ __html: body ?? "" }}
    />
  );
}

/** Emoji der Projektart (lucide-Name in `icon`): der Vorschlag, solange niemand selbst eins gewählt hat */
export const typeEmoji = (icon: string) => PROJECT_TYPE_EMOJI[icon] ?? "card-file-box";

/** Emoji eines Projekts: selbst gewählt, sonst das der Art */
export const projectEmoji = (p: Pick<Project, "icon" | "emoji">) => p.emoji || typeEmoji(p.icon);

/** Lesbarer Name („house-with-garden“ → „house with garden“) für Tooltip und Vorlesen */
export const emojiLabel = (name: string) => name.replace(/-/g, " ");

/** Alle Projektarten-Emoji ohne Doppelte, für den Vorschlagsbereich der Auswahl */
export const TYPE_EMOJI_LIST = [...new Set(Object.values(PROJECT_TYPE_EMOJI))];
