// Demo-Antwort nach dem Senden nur im Demo-Modus (0.1.8 erfand sie auch im echten Betrieb).

import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyState } from "../../graph/map";
import { getState, resetDemo, startReal } from "../../store/store";
import { onCompose, requestCompose, scheduleReply, takeCompose, type ComposeRequest } from "./outbox";

afterEach(() => vi.useRealTimers());

describe("scheduleReply", () => {
  it("plant im echten Modus nichts und erfindet keine Mail", () => {
    vi.useFakeTimers();
    startReal(emptyState());
    const before = getState().mails.length;
    expect(scheduleReply("m-irgendwas", 10)).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(getState().mails.length).toBe(before);
  });

  it("plant in der Demo, verwirft aber, wenn inzwischen der echte Modus läuft", () => {
    vi.useFakeTimers();
    resetDemo();
    const sent = getState().mails.find((m) => m.direction === "out" && !m.isDraft)!;
    expect(scheduleReply(sent.id, 10)).toBe(true);
    startReal(emptyState());
    vi.advanceTimersByTime(1000);
    expect(getState().mails).toEqual([]);
  });
});

// Composer-Aufträge, die erst nach dem Öffnen der Mailansicht fertig werden (Dateien „Per Mail senden“ lädt erst die
// Anhänge), gingen verloren (Rückmeldung 26.11.2026). Offene Ansicht übernimmt sofort, sonst bleibt der Auftrag vorgemerkt.
describe("Composer-Aufträge", () => {
  it("Ansicht offen: Auftrag kommt sofort an, nichts bleibt vorgemerkt", () => {
    const got: ComposeRequest[] = [];
    const off = onCompose((r) => got.push(r));
    requestCompose({ subject: "Plan.pdf" });
    expect(got.map((r) => r.subject)).toEqual(["Plan.pdf"]);
    expect(takeCompose()).toBeNull();
    off();
  });
  it("Ansicht zu: vorgemerkt, beim Öffnen genau einmal", () => {
    requestCompose({ subject: "Lageplan.dxf" });
    expect(takeCompose()?.subject).toBe("Lageplan.dxf");
    expect(takeCompose()).toBeNull();
  });
  it("abgemeldete Ansicht bekommt nichts mehr", () => {
    const got: ComposeRequest[] = [];
    onCompose((r) => got.push(r))();
    requestCompose({ subject: "x" });
    expect(got).toEqual([]);
    expect(takeCompose()?.subject).toBe("x");
  });
});
