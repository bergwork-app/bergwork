// @vitest-environment happy-dom
// #217 (Wache 26.11.2026): Dass der Aktivitäten-Knopf nach KEEP_AFTER_MS wirklich verschwindet, hängt am Zeitgeber in
// TransfersButton (shell/Transfers.tsx) – die reine Regel prüft transfers-button.test.ts. Hier die Komponente selbst mit
// falscher Uhr: (a) weg nach 90 s + 50 ms ohne anderen Anlass zum Neuzeichnen, (b) neue Arbeit stellt den Zeitgeber neu,
// (c) „Liste leeren“ blendet sofort aus, (d) und die nächste kurze Arbeit öffnet die Liste nicht wieder (#367).

import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetActivities, startActivity } from "../platform/activity";
import { KEEP_AFTER_MS, TransfersButton } from "./Transfers";

const button = () => document.querySelector(".titlebar-transfers");

/** eine Arbeit, die sofort sichtbar ist (wie ein Abgleich nach `showAfter`) und gleich endet */
function work(key = "sync") {
  let h!: ReturnType<typeof startActivity>;
  act(() => void (h = startActivity({ key, kind: "sync", showAfter: 0 })));
  return { end: () => act(() => h.done()) };
}

const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe("Aktivitäten-Knopf: Zeitgeber der Komponente (#217)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-11-26T09:00:00Z") });
    resetActivities();
  });
  afterEach(() => {
    cleanup();
    resetActivities();
    vi.useRealTimers();
  });

  it("(a) Arbeit endet → nach 90 s + 50 ms weg, ohne anderen Anlass zum Neuzeichnen", () => {
    render(createElement(TransfersButton));
    expect(button()).toBeNull();
    const w = work();
    expect(button()).not.toBeNull();
    w.end();
    expect(button()).not.toBeNull();
    advance(KEEP_AFTER_MS - 1_000);
    expect(button(), "bleibt zwischen zwei Abgleichen stehen").not.toBeNull();
    advance(1_050);
    expect(button(), "nach 90 s + 50 ms von selbst weg").toBeNull();
  });

  it("(b) nach 60 s neue Arbeit → steht bis 90 s nach deren Ende (Zeitgeber neu gestellt)", () => {
    render(createElement(TransfersButton));
    work().end();
    advance(60_000);
    const second = work();
    advance(5_000);
    second.end();
    // der erste Zeitgeber (90 s nach dem ersten Ende) ist vorbei – der Knopf steht trotzdem
    advance(30_000);
    expect(button()).not.toBeNull();
    advance(KEEP_AFTER_MS - 30_000 - 1_000);
    expect(button(), "noch vor 90 s nach dem zweiten Ende").not.toBeNull();
    advance(1_050);
    expect(button(), "90 s + 50 ms nach dem zweiten Ende weg").toBeNull();
  });

  it("(c) „Liste leeren“ → sofort weg", () => {
    render(createElement(TransfersButton));
    work().end();
    advance(10_000);
    act(() => void fireEvent.click(button()!));
    act(() => void fireEvent.click(screen.getByRole("button", { name: "Liste leeren" })));
    expect(button()).toBeNull();
  });

  it("(d) nach „Liste leeren“ öffnet die nächste kurze Arbeit die Liste nicht von selbst wieder (#367)", () => {
    render(createElement(TransfersButton));
    work().end();
    advance(10_000);
    act(() => void fireEvent.click(button()!));
    act(() => void fireEvent.click(screen.getByRole("button", { name: "Liste leeren" })));
    expect(button()).toBeNull();
    // nächster Minutentakt: kurzer Abgleich, nie sichtbar (unter `showAfter`)
    let h!: ReturnType<typeof startActivity>;
    act(() => void (h = startActivity({ key: "sync", kind: "sync" })));
    advance(300);
    expect(document.querySelector(".tr-panel"), "Liste bleibt zu").toBeNull();
    expect(button(), "Knopf bleibt weg").toBeNull();
    act(() => h.done());
  });
});
