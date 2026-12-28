// Klick auf eine Zeile, während die Liste nachrückt (#273): Der Browser schickt den Klick an die Liste, wenn zwischen
// Drücken und Loslassen eine andere Zeile unter den Zeiger rückt (Index wächst, Abgleich legt Dateien an). Wie im
// Explorer gilt die Zeile, auf der gedrückt wurde – solange der Zeiger nicht gezogen wurde.

/** Zeile beim Drücken der Maus */
export interface Pressed {
  /** Schlüssel der Zeile (FileList `rowKey`, sonst die ID) */
  id: string;
  /** performance.now() beim Drücken */
  at: number;
  x: number;
  y: number;
}

/** höchstens so weit bewegt (sonst Ziehen bzw. Rahmen) */
export const PRESSED_MAX_PX = 6;
/** höchstens so lange gedrückt */
export const PRESSED_MAX_MS = 1500;

/**
 * Klick landete auf der Liste statt auf einer Zeile: gilt er der gedrückten Zeile? Leert den Merker immer (höchstens
 * einmal je Griff). Liefert Zeile, Abstand und Dauer, sonst null.
 */
export function takePressed(ref: { current: Pressed | null }, click: { x: number; y: number; now: number; onRow: boolean; button: number }): { id: string; px: number; ms: number } | null {
  const p = ref.current;
  ref.current = null;
  if (!p || click.onRow || click.button !== 0) return null;
  const px = Math.round(Math.hypot(click.x - p.x, click.y - p.y));
  const ms = Math.round(click.now - p.at);
  if (ms > PRESSED_MAX_MS || px > PRESSED_MAX_PX) return null;
  return { id: p.id, px, ms };
}

/** Protokollzeile (ohne Namen): die App hat den Fall erkannt und die gedrückte Zeile übernommen */
// i18n-ignore (Protokoll, nicht für Nutzer)
export const pressedLogText = (r: { px: number; ms: number }) => `Klick: Liste rückte während des Klicks, gedrückte Zeile übernommen (${r.px} px, ${r.ms} ms)`;

/** Protokollzeile (ohne Namen): gedrückte Zeile steht nicht mehr in der Liste, der Klick bleibt ohne Wirkung */
// i18n-ignore (Protokoll, nicht für Nutzer)
export const pressedGoneText = (r: { px: number; ms: number }) => `Klick: gedrückte Zeile nicht mehr in der Liste, Klick ohne Wirkung (${r.px} px, ${r.ms} ms)`;

/** Protokollzeile (ohne Namen): gedrücktes Element verschwand vor dem Loslassen, kein Klick kam – Loslassen übernommen */
// i18n-ignore (Protokoll, nicht für Nutzer)
export const pressedReleaseText = (r: { px: number; ms: number }) => `Klick: gedrücktes Element verschwand vor dem Loslassen, Loslassen als Klick übernommen (${r.px} px, ${r.ms} ms)`;
