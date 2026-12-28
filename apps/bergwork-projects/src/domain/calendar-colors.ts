// Kalenderfarbe je Person (Rückmeldung 20.11.: im Kalender bekommt jede Person eine eigene Farbe).
// Reihenfolge: selbst gewählt (persönlich, einstellungen.json) → Farbe des Outlook-Kalenders (falls nicht schon
// vergeben) → feste Zuordnung je Person (unabhängig von Reihenfolge und Sichtbarkeit, möglichst ohne Doppelte).

import type { ID, State, TaskColor } from "./types";
import { personalSetupOf, updatePersonalSetup } from "./onboarding";
import { resolvePersonId } from "./person-ref";

/** Unterscheidbare Personenfarben (Schliff-Palette; Grau bleibt „mehrere Personen“) */
export const PERSON_PALETTE: TaskColor[] = ["blue", "orange", "green", "purple", "pink", "yellow", "red", "brown"];

export type ColorSource = "chosen" | "outlook" | "auto";

const hash = (x: string) => {
  let h = 2166136261;
  for (let i = 0; i < x.length; i++) h = Math.imul(h ^ x.charCodeAt(i), 16777619);
  return h >>> 0;
};

/** Farben aller Personen mit Herkunft (Herkunft zeigt die Kalenderleiste, Grundsatz 7) */
export function calendarColors(s: Pick<State, "me" | "people" | "personalSetup">): Map<ID, { color: TaskColor; source: ColorSource }> {
  // Schlüssel eines anderen Geräts (Adress-ID) auf die gemeinsame ID (domain/person-ref.ts); die gemeinsame gewinnt
  const raw = s.personalSetup?.[s.me]?.personColors ?? {};
  const chosen: Record<ID, TaskColor> = {};
  for (const [id, c] of Object.entries(raw)) {
    const to = resolvePersonId(s, id);
    if (to === id || !(to in raw)) chosen[to] = c;
  }
  const out = new Map<ID, { color: TaskColor; source: ColorSource }>();
  const used = new Set<TaskColor>();
  // stabile Reihenfolge: ich zuerst, dann nach ID (nicht nach Anzeige-Reihenfolge)
  const people = [...s.people].sort((a, b) => (a.id === s.me ? -1 : b.id === s.me ? 1 : a.id.localeCompare(b.id)));
  for (const p of people)
    if (chosen[p.id]) {
      out.set(p.id, { color: chosen[p.id]!, source: "chosen" });
      used.add(chosen[p.id]!);
    }
  for (const p of people)
    if (!out.has(p.id) && p.calendarColor && PERSON_PALETTE.includes(p.calendarColor) && !used.has(p.calendarColor)) {
      out.set(p.id, { color: p.calendarColor, source: "outlook" });
      used.add(p.calendarColor);
    }
  for (const p of people) {
    if (out.has(p.id)) continue;
    const start = p.id === s.me ? 0 : hash(p.id) % PERSON_PALETTE.length;
    let color = PERSON_PALETTE[start]!;
    for (let k = 0; k < PERSON_PALETTE.length; k++) {
      const c = PERSON_PALETTE[(start + k) % PERSON_PALETTE.length]!;
      if (!used.has(c)) {
        color = c;
        break;
      }
    }
    out.set(p.id, { color, source: "auto" });
    used.add(color);
  }
  return out;
}

type ColorMap = Map<ID, { color: TaskColor; source: ColorSource }>;
const cache = new WeakMap<object, WeakMap<object, ColorMap>>();
const NONE = {};

/** Kalenderfarbe einer Person (zwischengespeichert je Personenliste und eigener Einrichtung; Zustand ist unveränderlich) */
export function personCalendarColor(s: Pick<State, "me" | "people" | "personalSetup">, id: ID | undefined): TaskColor {
  if (!id) return "grey";
  const inner = cache.get(s.people) ?? cache.set(s.people, new WeakMap()).get(s.people)!;
  const key = (s.personalSetup?.[s.me] as object | undefined) ?? NONE;
  let m = inner.get(key);
  if (!m) inner.set(key, (m = calendarColors(s)));
  return m.get(id)?.color ?? "grey";
}

/** Farbe selbst wählen (undefined = wieder automatisch bzw. aus Outlook); gespeichert in der persönlichen Einrichtung */
export function setPersonColor(s: State, personId: ID, color: TaskColor | undefined) {
  const next = { ...(personalSetupOf(s).personColors ?? {}) };
  for (const id of Object.keys(next)) if (id !== personId && resolvePersonId(s, id) === personId) delete next[id];
  if (color) next[personId] = color;
  else delete next[personId];
  updatePersonalSetup(s, { personColors: Object.keys(next).length ? next : undefined });
  if (!s.personalSetup![s.me]!.personColors) delete s.personalSetup![s.me]!.personColors;
}

// i18n-ignore-start – Outlook-Farbnamen (Graph `calendarColor`)
const OUTLOOK: Record<string, TaskColor | undefined> = { lightBlue: "blue", lightGreen: "green", lightOrange: "orange", lightYellow: "yellow", lightTeal: "green", lightPink: "pink", lightBrown: "brown", lightRed: "red" };
// i18n-ignore-end

/** Outlook-Kalenderfarbe → Palette; `auto`/Grau/unbekannt = keine (dann feste Zuordnung) */
export function fromOutlookColor(color?: string | null, hex?: string | null): TaskColor | undefined {
  if (color && OUTLOOK[color]) return OUTLOOK[color];
  const m = hex ? /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex) : null;
  if (!m) return undefined;
  const [r, g, b] = [1, 2, 3].map((i) => parseInt(m[i]!, 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max - min < 0.12) return undefined; // grau
  const d = max - min;
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  if (max < 0.45 && h < 50) return "brown";
  if (h < 15 || h >= 345) return "red";
  if (h < 40) return "orange";
  if (h < 70) return "yellow";
  if (h < 170) return "green";
  if (h < 250) return "blue";
  if (h < 290) return "purple";
  return "pink";
}
