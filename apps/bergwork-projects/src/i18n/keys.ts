// Tastenkürzel in Nutzersprache und je System: kbd("Mod C") → „Strg C“ / „Ctrl C“ / „⌘ C“.
// Namen: Mod (Strg/Ctrl/⌘), Shift, Del, Space, Click, DoubleClick, Drag, Home, End; alles andere bleibt, wie es ist (A, ⇧, ←, F2 …).

import { t } from "./index";

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export function kbd(spec: string): string {
  return spec
    .split(" ")
    .map((k) => {
      switch (k) {
        case "Mod":
          return isMac ? "⌘" : t("keys.mod");
        case "Shift":
          return isMac ? "⇧" : t("keys.shift");
        case "Del":
          return t("keys.del");
        case "Space":
          return t("keys.space");
        case "Click":
          return t("keys.click");
        case "DoubleClick":
          return t("keys.doubleClick");
        case "Drag":
          return t("keys.drag");
        // Mac-Tastaturen haben kein Pos1/Ende: Fn ←/→
        case "Home":
          return isMac ? "Fn ←" : t("keys.home");
        case "End":
          return isMac ? "Fn →" : t("keys.end");
        default:
          return k;
      }
    })
    .join(" ");
}
