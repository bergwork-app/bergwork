// Koordinatensuche (#181, Rückmeldung 25.11.2026): Eingaben wie „32512345 5403015“, „3513304 5404737“ oder „48.78, 9.18“
// suchen Dateien, in deren Inhalt Koordinaten an dieser Stelle stehen (Boxen beim Indizieren, src-tauri/src/coords.rs).
// Das geratene System steht sichtbar am Abschnitt; eine andere Deutung schreibt die Eingabe in die eindeutige Form um
// („33U 513225 5403017“), so steht die Wahl in der Suchzeile (Ableitungen sichtbar und wählbar, 20.11.2026).

import { useEffect, useState } from "react";
import type { CoordFound, CoordReading } from "../../../platform/types";
import { fileIndex, indexedRoots } from "../../../platform/fileindex";
import { t } from "../../../i18n";
import "../../../i18n/suche";

/** Grob: zwei Zahlen, von denen eine wie ein Rechts-/Hochwert oder eine Breite/Länge mit Nachkommastellen aussieht */
export function looksLikeCoordinate(q: string): boolean {
  const nums = q.match(/[+-]?\d+(?:[.,]\d+)?/g) ?? [];
  return nums.length >= 2 && nums.length <= 4 && nums.some((n) => /^\D?\d{6,}/.test(n) || /^\d{1,2}[.,]\d{4,}$/.test(n));
}

/** „UTM 32“, „GK 3“, „WGS84“ */
export function systemLabel(code: string): string {
  if (code === "wgs") return "WGS84";
  const utm = /^utm(\d+)$/.exec(code);
  if (utm) return `UTM ${utm[1]}`;
  if (code === "utm") return "UTM";
  const gk = /^gk(\d)$/.exec(code);
  return gk ? `GK ${gk[1]}` : code;
}

const num = (v: number, digits: number) => String(Number(v.toFixed(digits)));

/** Eindeutige Schreibweise einer Deutung (wird zur neuen Eingabe, wenn man eine andere Deutung wählt) */
export function explicitQuery(r: CoordReading): string {
  const utm = /^utm(\d+)$/.exec(r.system);
  if (utm) return `${utm[1]}U ${num(r.x, 3)} ${num(r.y, 3)}`;
  if (r.system === "wgs") return `${num(r.lat, 6)}, ${num(r.lon, 6)}`;
  return `${num(r.x, 3)} ${num(r.y, 3)}`;
}

/** Was am Abschnitt steht: „UTM 32, geraten“ bzw. „GK 3“ */
export function readingLabel(r: CoordReading): string {
  return r.guessed ? t("suche.coordGuessed", { system: systemLabel(r.system) }) : systemLabel(r.system);
}

/** Suche, sobald die Eingabe nach einer Koordinate aussieht (kurze Tipp-Pause); null = keine Koordinate/kein Index */
export function useCoordSearch(query: string, rootIds: string[]): CoordFound | null {
  const q = query.trim();
  const api = fileIndex();
  const roots = indexedRoots(rootIds);
  const active = !!api?.coordSearch && looksLikeCoordinate(q) && roots.length > 0;
  const key = active ? `${q}|${roots.join(",")}` : "";
  const [state, setState] = useState<{ key: string; value: CoordFound } | null>(null);
  useEffect(() => {
    if (!active) return;
    let stale = false;
    const timer = setTimeout(() => {
      // still: Index nicht bereit: es bleiben die Namenstreffer
      api!.coordSearch!(q, roots, 50).then((value) => !stale && setState({ key, value }), () => undefined);
    }, 150);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return active && state?.key === key && state.value.readings.length ? state.value : null;
}
