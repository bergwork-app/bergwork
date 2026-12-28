// Hinweise unten (#298, Rückmeldung 03.12.2026): höchstens drei; ein Download-Hinweis verdrängt nie einen Hinweis mit
// Aktion (Rückgängig …), er weicht selbst als erster; `replace` fasst zusammen.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dismissToast, getUI, showToast, toast } from "./ui";

const texts = () => getUI().toasts.map((t) => t.text);
const undo = { label: "Rückgängig", run: () => undefined };

describe("Hinweise: Download-Hinweise verdrängen keine Rückgängig-Hinweise", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    for (const t of getUI().toasts) dismissToast(t.id);
    vi.useRealTimers();
  });

  it("ein Rückgängig-Hinweis bleibt, auch wenn viele Downloads fertig werden", () => {
    toast("Verschoben · überschneidet sich mit „Probe A“", undo);
    for (const name of ["a.pdf", "b.pdf", "c.pdf", "d.pdf", "e.pdf"]) showToast(name, undefined, undefined, { kind: "download" });
    expect(texts()).toContain("Verschoben · überschneidet sich mit „Probe A“");
    expect(texts()).toHaveLength(3);
  });

  it("drei Hinweise mit Aktion: ein Download-Hinweis findet keinen Platz und entfällt", () => {
    toast("A", undo);
    toast("B", undo);
    toast("C", undo);
    expect(showToast("plan.pdf", undefined, undefined, { kind: "download" })).toBe(0);
    expect(texts()).toEqual(["A", "B", "C"]);
  });

  it("andere Hinweise verdrängen zuerst Download-Hinweise, dann solche ohne Aktion", () => {
    showToast("plan.pdf", undefined, undefined, { kind: "download" });
    toast("A", undo);
    toast("ohne Aktion");
    toast("B", undo);
    expect(texts()).toEqual(["A", "ohne Aktion", "B"]);
    toast("C", undo);
    expect(texts()).toEqual(["A", "B", "C"]);
  });

  it("zusammenfassen: `replace` ersetzt den stehenden Download-Hinweis (zählt nicht doppelt)", () => {
    const first = showToast("a.pdf", undefined, undefined, { kind: "download" });
    toast("A", undo);
    showToast("2 Dateien gespeichert", undefined, undefined, { kind: "download", replace: first });
    expect(texts()).toEqual(["A", "2 Dateien gespeichert"]);
  });

  it("Download-Hinweise stehen etwa 6 s", () => {
    showToast("plan.pdf", undefined, undefined, { kind: "download" });
    vi.advanceTimersByTime(5000);
    expect(texts()).toEqual(["plan.pdf"]);
    vi.advanceTimersByTime(1500);
    expect(texts()).toEqual([]);
  });
});
