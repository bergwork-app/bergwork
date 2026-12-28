// Zustand wie nach dem Start (platform/sections.ts, #392): große Bereiche stehen noch als Text aus, die Zahlen kommen aus
// dem gespeicherten Auszug (domain/digest.ts). Ein Abo, das einen solchen Bereich direkt nennt statt über `peekSection`,
// parst ihn beim ersten Bild der Ansicht. Nur für Prüfungen.
import { createElement, type ReactElement } from "react";
import { act, cleanup, render } from "@testing-library/react";
import type { State } from "../domain/types";
import { setBootDigest } from "../domain/digest";
import { computeDigest } from "../domain/digest-compute";
import { adoptLeaderState } from "../store/store";
import { LAZY_SECTIONS, decodeLines, isPending, pendingSections, sectionLineStart } from "../platform/sections";

/** Bereiche, die `ansicht` beim ersten Bild parst */
export function geparstBeimStart(ansicht: () => ReactElement, s: State): string[] {
  cleanup();
  const kern = Object.fromEntries(Object.entries(s).filter(([k]) => !(LAZY_SECTIONS as readonly string[]).includes(k)));
  const zeilen = [JSON.stringify({ state: kern }), ...LAZY_SECTIONS.map((k) => `${sectionLineStart(k)}${s[k].map((x) => JSON.stringify(x)).join(",")}]}`)];
  const { state } = decodeLines<{ state: State }>(zeilen);
  setBootDigest(state, computeDigest(s), (k) => isPending(state, k));
  act(() => adoptLeaderState(state));
  render(createElement("div", null, ansicht()));
  const offen = new Set<string>(pendingSections(state));
  cleanup();
  setBootDigest({}, null, () => false);
  return LAZY_SECTIONS.filter((k) => !offen.has(k));
}
