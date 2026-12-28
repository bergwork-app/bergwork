// @vitest-environment happy-dom
// #360 (Windows-Abnahme 0.1.83, echte Klicks): Aufgabenmenü › „Zuweisen“ (schliff MenuSub) öffnete beim Überfahren,
// der Klick schaltete dann um und klappte es wieder zu. Am Touchscreen (Tippen = pointerenter + click) ebenso.
// Jetzt wie in Windows/macOS: Klick öffnet; schließen per Klick nur, was ein Klick geöffnet hat; Finger/Stift
// öffnen nicht über pointerenter, das Tippen öffnet.
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Menu, MenuItem, MenuSub } from "@bergwork/schliff/library/Menu";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let chosen: string[];

beforeEach(async () => {
  chosen = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      h(Menu, { label: "Aufgabe", x: 20, y: 20, onClose: () => undefined, children: [
        h(MenuItem, { key: "o", onSelect: () => chosen.push("Öffnen"), children: "Öffnen" }),
        h(MenuSub, { key: "z", label: "Zuweisen", children: [
          h(MenuItem, { key: "a", onSelect: () => chosen.push("Anna"), children: "Anna" }),
          h(MenuItem, { key: "b", onSelect: () => chosen.push("Bert"), children: "Bert" }),
        ] }),
      ] }),
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

const row = () => [...document.querySelectorAll<HTMLButtonElement>("[role=menuitem]")].find((b) => b.textContent?.trim().startsWith("Zuweisen"))!;
const subOpen = () => document.querySelector(".ui-menu-sub") !== null && row().getAttribute("aria-expanded") === "true";
const person = (name: string) => [...document.querySelectorAll<HTMLButtonElement>(".ui-menu-sub [role=menuitem]")].find((b) => b.textContent?.includes(name));
const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

type Kind = "mouse" | "touch" | "pen";
const ptr = (el: Element, type: string, pointerType: Kind) =>
  act(async () => {
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerType, isPrimary: true, clientX: r.left + 5, clientY: r.top + 5 }));
  });
/** Klick wie vom Gerät: detail 1 (Zeiger), detail 0 = Enter/Leertaste */
const click = (el: Element, detail = 1) => act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail })));

/** Hinfahren mit der Maus (React: pointerover → onPointerEnter) */
const hover = (el: Element) => ptr(el, "pointerover", "mouse");

/** Tippen: Finger setzt auf, hält `holdMs`, hebt ab (pointerout/-leave nach pointerup), dann click */
async function tap(el: Element, kind: Kind = "touch", holdMs = 200) {
  await ptr(el, "pointerover", kind);
  await ptr(el, "pointerdown", kind);
  await wait(holdMs);
  await ptr(el, "pointerup", kind);
  await ptr(el, "pointerout", kind);
  await click(el);
}

describe("MenuSub: Klick öffnet, schaltet nicht um (#360)", () => {
  it("Maus: hinfahren (öffnet nach der Pause), dann klicken → bleibt offen, Person wählbar", async () => {
    await hover(row());
    await wait(200);
    expect(subOpen()).toBe(true);
    await click(row());
    expect(subOpen()).toBe(true);
    await wait(500);
    expect(subOpen()).toBe(true);
    await click(person("Bert")!);
    expect(chosen).toEqual(["Bert"]);
  });

  it("Maus: hinfahren und sofort klicken (vor der Pause) → offen, auch nach der Pause", async () => {
    await hover(row());
    await click(row());
    expect(subOpen()).toBe(true);
    await wait(200);
    expect(subOpen()).toBe(true);
  });

  it("Maus: was ein Klick geöffnet hat, schließt der nächste Klick", async () => {
    await hover(row());
    await click(row());
    expect(subOpen()).toBe(true);
    await click(row());
    expect(subOpen()).toBe(false);
    // offen nach Überfahren, dann zwei Klicks: der erste hält offen, der zweite schließt
    await ptr(row(), "pointerout", "mouse");
    await hover(row());
    await wait(200);
    expect(subOpen()).toBe(true);
    await click(row());
    expect(subOpen()).toBe(true);
    await click(row());
    expect(subOpen()).toBe(false);
  });

  it("Maus: Wegfahren schließt weiter mit Verzögerung (sicheres Dreieck)", async () => {
    await hover(row());
    await wait(200);
    expect(subOpen()).toBe(true);
    await ptr(row(), "pointerout", "mouse");
    expect(subOpen()).toBe(true);
    await wait(500);
    expect(subOpen()).toBe(false);
  });

  for (const kind of ["touch", "pen"] as const) {
    it(`${kind}: Tippen (gehalten wie ein normales Tippen) → offen und bleibt offen, Person wählbar`, async () => {
      await tap(row(), kind, 200);
      expect(subOpen()).toBe(true);
      await wait(500);
      expect(subOpen()).toBe(true);
      const anna = person("Anna")!;
      await ptr(anna, "pointerdown", kind);
      await click(anna);
      expect(chosen).toEqual(["Anna"]);
    });
  }

  it("touch: schnelles Tippen → offen; pointerenter allein öffnet nicht", async () => {
    await ptr(row(), "pointerover", "touch");
    await wait(200);
    expect(subOpen()).toBe(false);
    await tap(row(), "touch", 30);
    expect(subOpen()).toBe(true);
  });

  it("touch: erneutes Tippen auf die Zeile schließt, Tippen daneben schließt", async () => {
    await tap(row());
    expect(subOpen()).toBe(true);
    await tap(row());
    expect(subOpen()).toBe(false);
    await tap(row());
    expect(subOpen()).toBe(true);
    const other = [...document.querySelectorAll<HTMLButtonElement>("[role=menuitem]")].find((b) => b.textContent?.trim() === "Öffnen")!;
    await ptr(other, "pointerdown", "touch");
    expect(subOpen()).toBe(false);
  });

  it("Tastatur: Enter öffnet und führt in das Untermenü, → öffnet, ← schließt", async () => {
    row().focus();
    await click(row(), 0);
    expect(subOpen()).toBe(true);
    await wait(50);
    expect(document.activeElement?.textContent).toContain("Anna");
    await act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })));
    expect(subOpen()).toBe(false);
    expect(document.activeElement).toBe(row());
    await act(async () => void row().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
    expect(subOpen()).toBe(true);
    // Enter auf das schon offene (per Taste geöffnete) Untermenü klappt es nicht zu
    await click(row(), 0);
    expect(subOpen()).toBe(true);
  });
});
