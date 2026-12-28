// #176 Text aus der Vorschau kopieren: Strg C gehört dem markierten Text, nicht der Dateiauswahl
import { describe, expect, it } from "vitest";
import { keyBelongsToText, textSelected } from "./textSelection";

/** Element mit `closest` über eine Liste von Selektoren, auf die es (bzw. ein Vorfahr) passt */
const el = (...matches: string[]) => ({ nodeType: 1, closest: (sel: string) => (sel.split(",").some((s) => matches.includes(s.trim())) ? {} : null), parentElement: null });
const doc = (text: string, anchor: unknown) => ({ getSelection: () => ({ isCollapsed: !text, rangeCount: text ? 1 : 0, toString: () => text, anchorNode: anchor }) }) as unknown as Document;
const key = (k: string, target: unknown, ctrl = true) => ({ key: k, ctrlKey: ctrl, metaKey: false, target: target as EventTarget });

describe("#176 Text in der Vorschau", () => {
  it("markierter Text in der Vorschau zählt, in der Dateiliste nicht", () => {
    expect(textSelected(doc("Punkt 7 Höhe 312,40", el(".fx-peek-content")))).toBe(true);
    expect(textSelected(doc("", el(".fx-peek-content")))).toBe(false);
    expect(textSelected(doc("Plan.pdf", el('[role="grid"]')))).toBe(false);
    // Textknoten: über das Elternelement
    expect(textSelected(doc("abc", { nodeType: 3, parentElement: el(".pv-text") }))).toBe(true);
  });

  it("Strg C mit Markierung kopiert den Text; ohne Markierung oder mit Fokus in der Liste die Dateien", () => {
    const body = el();
    expect(keyBelongsToText(key("c", body), doc("Höhe 312,40", el(".pv-text")))).toBe(true);
    expect(keyBelongsToText(key("C", body), doc("Höhe 312,40", el(".pv-text")))).toBe(true);
    expect(keyBelongsToText(key("c", body), doc("", null))).toBe(false);
    expect(keyBelongsToText(key("c", el('[role="grid"]')), doc("Höhe", el(".pv-text")))).toBe(false);
    expect(keyBelongsToText(key("c", body, false), doc("Höhe", el(".pv-text")))).toBe(false);
    expect(keyBelongsToText(key("v", body), doc("Höhe", el(".pv-text")))).toBe(false);
  });

  it("Strg A im Vorschaubereich markiert dort den Text", () => {
    expect(keyBelongsToText(key("a", el(".fx-peek-content")), doc("", null))).toBe(true);
    expect(keyBelongsToText(key("a", el()), doc("x", el(".pv-text")))).toBe(false);
  });
});
