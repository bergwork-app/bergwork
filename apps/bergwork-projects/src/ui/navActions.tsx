// Symbole rechts in der NavBar des Details (Handy-Etappe 2): die Ansicht hängt sie per Portal in den Platz der
// NavBar (App.tsx rendert sie im Detail-Modus), statt eine zweite Leiste darunter zu zeichnen – Outlook/Apple Mail
// haben oben eine Zeile „‹ Posteingang  ↑ ↓ …“. Liegt nicht im Startpfad; die NavBar selbst bleibt unverändert.
// `slot`: anderer Platz, z. B. die Kopfleiste der App (Chat unter Android: eine Leiste wie WhatsApp).

import { useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useDetail } from "./detailMode";

const SLOT = ".app > .bw-navbar:not(.is-floating) .bw-navbar-actions, .bw-navbar.is-floating .bw-navbar-actions";

export const TITLEBAR_SLOT = ".app > .titlebar";

export function NavActions(props: { children: ReactNode; slot?: string }) {
  const [slot, setSlot] = useState<Element | null>(null);
  // Wechselt die Hülle zwischen Kopfleiste und NavBar (Detail auf/zu), ist der alte Platz weg – neu suchen
  const detail = useDetail();
  useLayoutEffect(() => {
    // Die NavBar erscheint erst, wenn das Detail angemeldet ist (Effekt der Ansicht) – kurz nachsehen
    let frames = 0;
    let raf = 0;
    const find = () => {
      const el = document.querySelector(props.slot ?? SLOT);
      if (el) return setSlot(el);
      if (++frames < 30) raf = requestAnimationFrame(find);
    };
    find();
    return () => cancelAnimationFrame(raf);
  }, [props.slot, detail]);
  return slot && document.contains(slot) ? createPortal(props.children, slot) : null;
}
