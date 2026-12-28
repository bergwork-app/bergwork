// Federn beim Ziehen (Rückmeldung 20.11.: erst wechseln, wenn man lange genug darüber gehalten hat): erst nach SPRING_MS ruhigem Verweilen, Überfahren öffnet nie, nach dem Federn kein Weiterfallen im Stillstand.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CALM_PX, SPRING_MS, springNative, springTest } from "./dnd";

/** Ziel-Element mit den Attributen, die der Baustein setzt */
function target() {
  const attrs = new Set<string>();
  return {
    attrs,
    offsetWidth: 100,
    setAttribute: (k: string) => void attrs.add(k),
    removeAttribute: (k: string) => void attrs.delete(k),
  } as unknown as HTMLElement & { attrs: Set<string> };
}

/** dragover über einem Ordner an Position (x, y) – wie FileList/Tree es im onDragOver aufrufen */
const over = (key: string, el: HTMLElement, open: () => void, x: number, y = 10) =>
  springNative(new (class extends Event { clientX = x; clientY = y; })("dragover"), key, el, open);

beforeEach(() => {
  vi.useFakeTimers();
  springTest.clear();
});
afterEach(() => {
  springTest.clear();
  vi.useRealTimers();
});

describe("Federn erst nach ruhigem Verweilen", () => {
  it("ruhig über dem Ordner: öffnet nach SPRING_MS und zeigt die Wartezeit am Ziel", () => {
    const el = target();
    const open = vi.fn();
    over("folder:a", el, open, 10);
    expect(el.attrs.has("data-drop-arming")).toBe(true);
    vi.advanceTimersByTime(SPRING_MS - 50);
    over("folder:a", el, open, 12); // kleines Zittern zählt als ruhig
    vi.advanceTimersByTime(60);
    expect(open).toHaveBeenCalledTimes(1);
    expect(el.attrs.has("data-drop-arming")).toBe(false);
  });

  it("langsames Überfahren (Zeiger bewegt sich weiter) öffnet nie", () => {
    const el = target();
    const open = vi.fn();
    for (let x = 0; x < 400; x += CALM_PX + 2) {
      over("folder:a", el, open, x);
      vi.advanceTimersByTime(SPRING_MS / 4);
    }
    expect(open).not.toHaveBeenCalled();
    // erst wenn er stehen bleibt
    vi.advanceTimersByTime(SPRING_MS);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("kurzes Überfahren und weiter zum nächsten Ordner: der erste öffnet nicht", () => {
    const a = target();
    const b = target();
    const openA = vi.fn();
    const openB = vi.fn();
    over("folder:a", a, openA, 10);
    vi.advanceTimersByTime(SPRING_MS * 0.6);
    over("folder:b", b, openB, 10, 40);
    expect(a.attrs.has("data-drop-arming")).toBe(false);
    vi.advanceTimersByTime(SPRING_MS * 0.6);
    expect(openA).not.toHaveBeenCalled();
    expect(openB).not.toHaveBeenCalled();
  });

  it("nach dem Federn: im Stillstand nicht gleich in den nächsten Ordner darunter, erst nach einer Bewegung", () => {
    const outer = target();
    const inner = target();
    const openOuter = vi.fn();
    const openInner = vi.fn();
    over("folder:outer", outer, openOuter, 50);
    vi.advanceTimersByTime(SPRING_MS);
    expect(openOuter).toHaveBeenCalledTimes(1);
    // die Ansicht wechselt, unter dem ruhenden Zeiger liegt jetzt ein Unterordner
    over("folder:inner", inner, openInner, 50);
    vi.advanceTimersByTime(SPRING_MS * 3);
    expect(openInner).not.toHaveBeenCalled();
    expect(inner.attrs.has("data-drop-arming")).toBe(false);
    // bewegt und wieder ruhig → federt
    over("folder:inner", inner, openInner, 50 + CALM_PX + 5);
    expect(inner.attrs.has("data-drop-arming")).toBe(true);
    vi.advanceTimersByTime(SPRING_MS);
    expect(openInner).toHaveBeenCalledTimes(1);
  });
});
