// Abgeschnittener Text unter dem Zeiger oder im Fokus – gemeinsamer Baustein für alle Tooltip-Ebenen (berg:work PDF/Image
// `TooltipLayer` in src/Tooltip.tsx, Projects `TooltipHost` in apps/bergwork-projects/src/shell/Overlays.tsx).
// Rückmeldung 20.11.2026: Tooltips für lange Begriffe, die in Auswahllisten abgeschnitten werden – zentral
// statt Stelle für Stelle, und nur, wenn wirklich etwas abgeschnitten ist.
//
// Abgeschnitten heißt: Ellipse (`text-overflow: ellipsis`) oder Zeilenbegrenzung (`-webkit-line-clamp`) mit
// überlaufendem Inhalt, ein Eingabefeld mit längerem Wert als sichtbar, oder ein als abschneidbar markiertes Element
// (`data-tip-overflow`), das breiter/höher ist als sein Platz oder unten von einem Vorfahren mit `overflow: hidden`
// abgeschnitten wird (mehrzeiliger Titel in einem kurzen Kalender-Kästchen). Gesucht wird wenige Ebenen nach oben.

const MAX_UP = 4;

function clippedBy(el: HTMLElement): boolean {
  const own = el.getBoundingClientRect();
  let parent = el.parentElement;
  for (let i = 0; parent && i < 3; i += 1, parent = parent.parentElement) {
    const cs = getComputedStyle(parent);
    if (cs.overflowY === "hidden" || cs.overflowY === "clip" || cs.overflow === "hidden") {
      const box = parent.getBoundingClientRect();
      return own.bottom > box.bottom + 1 || own.right > box.right + 1;
    }
  }
  return false;
}

/**
 * Sichtbarer Text ohne Beiwerk: Teile mit eigener Beschriftung (Avatare mit Initialen, Symbole mit `aria-label`) oder
 * `aria-hidden` zählen nicht – sonst stünde „JHBestandsplan zeichnen“ im Tooltip statt „Bestandsplan zeichnen“.
 */
function textOf(el: HTMLElement): string | null {
  const parts: string[] = [];
  const walk = (node: Node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) parts.push(child.textContent ?? "");
      else if (child instanceof Element && !child.hasAttribute("aria-label") && child.getAttribute("aria-hidden") !== "true") walk(child);
      else if (child instanceof Element) parts.push(" ");
    }
  };
  walk(el);
  const text = parts.join("").replace(/\s+/g, " ").trim();
  return text || null;
}

/** Element und ganzer Text, wenn unter `target` (oder darüber) ein Text abgeschnitten ist; sonst null */
export function clippedAt(target: Element | null, maxUp = MAX_UP): { el: HTMLElement; text: string } | null {
  let el = target as HTMLElement | null;
  for (let i = 0; el && i < maxUp; i += 1, el = el.parentElement) {
    if (!(el instanceof HTMLElement)) continue;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      if (el instanceof HTMLInputElement && el.type === "password") return null;
      return el.value && el.scrollWidth > el.clientWidth + 1 ? { el, text: el.value } : null;
    }
    const wide = el.scrollWidth > el.clientWidth + 1;
    const tall = el.scrollHeight > el.clientHeight + 1;
    if (el.hasAttribute("data-tip-overflow")) {
      if (wide || tall || clippedBy(el)) {
        const text = textOf(el);
        return text ? { el, text } : null;
      }
      continue;
    }
    if (!wide && !tall) continue;
    const cs = getComputedStyle(el);
    const clamp = (cs as CSSStyleDeclaration & { webkitLineClamp?: string }).webkitLineClamp;
    if ((wide && cs.textOverflow === "ellipsis") || (tall && !!clamp && clamp !== "none")) {
      const text = textOf(el);
      return text ? { el, text } : null;
    }
  }
  return null;
}

/** Nur der Text (Kurzform) */
export const clippedText = (target: Element | null, maxUp = MAX_UP): string | null => clippedAt(target, maxUp)?.text ?? null;

/** Fokus per Tastatur (nicht per Klick) – dann zeigen Tooltips auch ohne Zeiger */
export function keyboardFocus(el: Element | null): boolean {
  try {
    return !!el && el.matches(":focus-visible");
  } catch {
    return false;
  }
}
