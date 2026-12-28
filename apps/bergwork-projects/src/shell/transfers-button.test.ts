// #217 (Spur L 26.11.2026): der Aktivitäten-Knopf verschwand nach jedem Abgleich und kam beim nächsten wieder.
import { describe, expect, it } from "vitest";
import { KEEP_AFTER_MS, showTransfersButton } from "./Transfers";

describe("Aktivitäten-Knopf bleibt ruhig", () => {
  const base = { wanted: false, busyEndedAt: null as number | null, clearedAt: null as number | null, now: 1_000_000 };
  it("solange etwas da ist: sichtbar", () => expect(showTransfersButton({ ...base, wanted: true })).toBe(true));
  it("nie Arbeit gewesen: unsichtbar", () => expect(showTransfersButton(base)).toBe(false));
  it("zwischen zwei Abgleichen (60 s) bleibt er stehen", () => expect(showTransfersButton({ ...base, busyEndedAt: base.now - 60_000 })).toBe(true));
  it("nach längerer Ruhe verschwindet er", () => expect(showTransfersButton({ ...base, busyEndedAt: base.now - KEEP_AFTER_MS - 1 })).toBe(false));
  it("„Liste leeren“ beendet das Stehenbleiben sofort", () => expect(showTransfersButton({ ...base, busyEndedAt: base.now - 10_000, clearedAt: base.now - 5_000 })).toBe(false));
});
