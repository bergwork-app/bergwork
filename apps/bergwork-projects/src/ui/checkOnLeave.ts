// Feldprüfung wie in üblichen Formularen: rot erst, wenn man das Feld einmal verlassen hat (nicht schon beim ersten
// Buchstaben einer E-Mail-Adresse), danach live, damit man sieht, wann es passt.

import { useState } from "react";

export function useCheckOnLeave() {
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  return {
    /** Feld `key` als ungültig zeigen? */
    shown: (key: string, bad: boolean) => bad && left.has(key),
    /** `onBlur` des Felds */
    leave: (key: string) => () => setLeft((x) => (x.has(key) ? x : new Set(x).add(key))),
  };
}
