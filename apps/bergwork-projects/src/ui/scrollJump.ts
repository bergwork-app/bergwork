// Springen in langen Listen: der gemeinsame Baustein (@bergwork/schliff/scroll/scrollJump) mit den Texten der App.
// Knopf „Nach oben“ nach zwei Bildschirmhöhen, Pos1/Ende, Tippen auf die Kopfleiste am Handy.
//   const toTop = useListJump();  <div className="…" ref={mergeRefs(…, toTop.ref)}>…{toTop.button}</div>

import { useScrollJump, type ScrollJumpOptions } from "@bergwork/schliff/scroll/scrollJump";
import { t } from "../i18n";
import { kbd } from "../i18n/keys";
import { useMobile } from "./primitives";

export { JumpButton, scrollToTop, jump as scrollToEdge } from "@bergwork/schliff/scroll/scrollJump";

export function useListJump<T extends HTMLElement = HTMLElement>(opts: Omit<ScrollJumpOptions, "label" | "shortcut"> & { button?: boolean } = {}) {
  // Handy: mittig, unten rechts liegt der Plus-Knopf (Mail, Dateien)
  const center = useMobile();
  return useScrollJump<T>({ ...opts, center, label: opts.button === false ? undefined : t("common.toTop"), shortcut: kbd("Home") });
}
