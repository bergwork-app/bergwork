// @vitest-environment happy-dom
// #257: Der große Titel wird je Ansicht gehalten (Zähler), nicht über einen globalen Schalter – zwei Dateiansichten mit
// und ohne Auswahl stören sich nicht, und schließt die Ansicht mit Auswahl, klappt der Titel sauber zurück.
import { act, createElement, Fragment, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { holdLargeTitle, largeTitleHeld } from "./LargeTitle";

/** Wie FilesView: hält den Titel, solange `selecting` */
function View({ selecting }: { selecting: boolean }) {
  useEffect(() => (selecting ? holdLargeTitle() : undefined), [selecting]);
  return null;
}

describe("holdLargeTitle (#257)", () => {
  it("zählt je Halt, doppeltes Loslassen zählt einmal", () => {
    const a = holdLargeTitle();
    const b = holdLargeTitle();
    expect(largeTitleHeld()).toBe(true);
    a();
    a();
    expect(largeTitleHeld()).toBe(true);
    b();
    expect(largeTitleHeld()).toBe(false);
  });

  it("zwei Ansichten, nur eine mit Auswahl; Schließen der Ansicht mit Auswahl gibt frei", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    let setSel: (v: boolean) => void = () => undefined;
    let setOpen: (v: boolean) => void = () => undefined;
    function Two() {
      const [sel, s] = useState(false);
      const [open, o] = useState(true);
      setSel = s;
      setOpen = o;
      return createElement(Fragment, null, open ? createElement(View, { selecting: sel }) : null, createElement(View, { selecting: false }));
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Two)));
    expect(largeTitleHeld()).toBe(false);
    await act(async () => setSel(true));
    expect(largeTitleHeld()).toBe(true);
    // Ansicht mit Auswahl schließt: kein hängender Halt, die andere (ohne Auswahl) hält nichts
    await act(async () => setOpen(false));
    expect(largeTitleHeld()).toBe(false);
    await act(async () => setOpen(true));
    await act(async () => setSel(true));
    expect(largeTitleHeld()).toBe(true);
    await act(async () => setSel(false));
    expect(largeTitleHeld()).toBe(false);
    await act(async () => root.unmount());
  });

  it("zwei Ansichten mit Auswahl: eine schließt, der Titel bleibt gehalten", async () => {
    let setOpen: (v: boolean) => void = () => undefined;
    function Two() {
      const [open, o] = useState(true);
      setOpen = o;
      return createElement(Fragment, null, open ? createElement(View, { selecting: true }) : null, createElement(View, { selecting: true }));
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Two)));
    expect(largeTitleHeld()).toBe(true);
    await act(async () => setOpen(false));
    expect(largeTitleHeld()).toBe(true);
    await act(async () => root.unmount());
    expect(largeTitleHeld()).toBe(false);
  });
});
