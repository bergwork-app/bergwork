// Kopf-Baustein (Rückmeldung 24.11.2026: Schließen und Vergrößern gehören in jedem Fenster nach rechts): feste Reihenfolge wie bei Windows. Dass es keine eigenen Köpfe gibt, prüft Regel 9 in
// scripts/ui-regeln.test.mjs.

import { describe, expect, it } from "vitest";
import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { PopupHead } from "./primitives";
import { PeekHead } from "./centerPeek";

/** Beschriftungen der Knöpfe bzw. Texte in der Reihenfolge im Kopf */
const order = (html: string) => [...html.matchAll(/aria-label="([^"]+)"|data-k="([^"]+)"/g)].map((m) => m[1] ?? m[2]);

describe("PopupHead", () => {
  it("links Zurück und Titel, rechts Blättern, Aktionen, Vergrößern, ganz rechts Schließen", () => {
    const html = renderToString(
      h(PopupHead, {
        className: "app-peek-head",
        // absichtlich in anderer Reihenfolge übergeben: der Kopf ordnet selbst
        close: { onClick: () => {} },
        expand: { onClick: () => {} },
        actions: h("span", { "data-k": "Mehr" }),
        nav: h("span", { "data-k": "Weiter" }),
        title: h("span", { "data-k": "Titel" }),
        back: h("span", { "data-k": "Zurück" }),
      }),
    );
    expect(order(html)).toEqual(["Zurück", "Titel", "Weiter", "Mehr", "Vollbild", "Schließen"]);
    // Titel links außerhalb der rechten Gruppe, Schließen ist der letzte Knopf
    expect(html.indexOf('data-k="Titel"')).toBeLessThan(html.indexOf("app-head-end"));
    expect(html.slice(html.lastIndexOf("<button"))).toContain("app-head-close");
  });

  it("Schließen mit eigener Beschriftung und eigenem Symbol bleibt ganz rechts", () => {
    const html = renderToString(h(PopupHead, { className: "x", close: { label: "Vorschau schließen", onClick: () => {} }, actions: h("span", { "data-k": "Laden" }) }));
    expect(order(html)).toEqual(["Laden", "Vorschau schließen"]);
  });

  it("PeekHead außerhalb des Center Peek: kein Vollbild, kein Blättern", () => {
    const html = renderToString(h(PeekHead, { className: "app-peek-head", close: { onClick: () => {} }, actions: h("span", { "data-k": "Menü" }) }));
    expect(order(html)).toEqual(["Menü", "Schließen"]);
  });
});
