// Strg K und sofort weitertippen: bis das Eingabefeld der (nachgeladenen) Palette den Fokus hat, gehören die Tasten
// der Palette, nicht der Ansicht dahinter (Mail: R, E, Entf). Palette.tsx übernimmt Text und ein früh gedrücktes Enter.

import { setPalette } from "../store/ui";

let active = false;
let text = "";
let enter = false;
let timer = 0;

const inPalette = (el: Element | null) => !!el?.closest(".palette-input");

function onKey(e: KeyboardEvent) {
  if (!active || inPalette(document.activeElement)) return;
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
  if (e.key === "Escape") {
    stopTyped();
    setPalette(false);
  } else if (e.key === "Enter") enter = true;
  else if (e.key === "Backspace") text = text.slice(0, -1);
  else if (e.key.length === 1) text += e.key;
  e.preventDefault();
  e.stopImmediatePropagation();
}

/** Ab Strg K puffern; spätestens nach 5 s wieder frei (Palette nicht ladbar) */
export function startTyped() {
  if (active) return;
  active = true;
  text = "";
  enter = false;
  window.addEventListener("keydown", onKey, true);
  timer = window.setTimeout(stopTyped, 5000);
}

export function stopTyped() {
  if (!active) return;
  active = false;
  window.removeEventListener("keydown", onKey, true);
  clearTimeout(timer);
}

/** Bisher Getipptes, ohne den Puffer zu beenden */
export const peekTyped = () => (active ? text : "");

/** Eingabefeld hat den Fokus: Puffer beenden, Getipptes und ob Enter schon gedrückt wurde (null: nichts gepuffert) */
export function takeTyped(): { text: string; enter: boolean } | null {
  const out = active ? { text, enter } : null;
  stopTyped();
  return out;
}
