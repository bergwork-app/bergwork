import { describe, expect, it } from "vitest";
import { konversationZu, merke, sitzVon } from "./kennung";

const m = (id: string, conversationId: string) => ({ id, conversationId });

describe("Auswahl folgt der Konversation, wenn der Abgleich ihre Kennung ersetzt", () => {
  it("neue Mail: eigene Kennung → Kennung von Exchange", () => {
    const vor = [m("a", "conv-1"), m("neu", "conv-lokal")];
    const gezeigt = merke(vor, "conv-lokal", konversationZu(vor, "conv-lokal", null));
    const nach = [m("a", "conv-1"), m("neu", "AAQkAD-neu")];
    expect(konversationZu(nach, "conv-lokal", gezeigt)).toBe("AAQkAD-neu");
  });

  it("Auswahl über die Mail und unveränderte Konversation: wie bisher", () => {
    const mails = [m("a", "conv-1"), m("b", "conv-1")];
    expect(konversationZu(mails, "b", null)).toBe("conv-1");
    expect(konversationZu(mails, "conv-1", null)).toBe("conv-1");
    expect(konversationZu(mails, null, null)).toBeNull();
  });

  it("bleibt eine Nachricht in der alten Konversation, bleibt die Auswahl dort", () => {
    const gezeigt = merke([m("a", "conv-1"), m("b", "conv-1")], "conv-1", "conv-1");
    expect(konversationZu([m("a", "conv-1"), m("b", "conv-2")], "conv-1", gezeigt)).toBe("conv-1");
  });

  it("gelöschte Konversation oder eine andere Auswahl: nichts", () => {
    const gezeigt = merke([m("a", "conv-1")], "conv-1", "conv-1");
    expect(konversationZu([m("z", "conv-9")], "conv-1", gezeigt)).toBeNull();
    expect(konversationZu([m("a", "conv-2")], "conv-7", gezeigt)).toBeNull();
  });

  it("Leseansicht bleibt beim Wechsel dieselbe, bei einer anderen Unterhaltung nicht", () => {
    const vor = [m("neu", "conv-lokal"), m("b", "conv-b")];
    const g1 = merke(vor, "conv-lokal", "conv-lokal")!;
    expect(sitzVon(g1, "conv-lokal", "AAQ")).toBe("conv-lokal");
    const g2 = merke([m("neu", "AAQ")], "conv-lokal", "AAQ", "conv-lokal")!;
    expect(sitzVon(g2, "AAQ", "AAQ")).toBe("conv-lokal");
    expect(sitzVon(g2, "conv-b", "conv-b")).toBe("conv-b");
    expect(sitzVon(g2, null, null)).toBeNull();
    expect(sitzVon(null, "conv-b", "conv-b")).toBe("conv-b");
  });

  it("nicht offen beim Wechsel: der gemerkte Wechsel führt hin, aber nur zu einer vorhandenen Unterhaltung", () => {
    const jetzt = (id: string) => (id === "conv-lokal" ? "AAQ" : id);
    expect(konversationZu([m("neu", "AAQ")], "conv-lokal", null, jetzt)).toBe("AAQ");
    expect(konversationZu([m("z", "conv-9")], "conv-lokal", null, jetzt)).toBeNull();
  });
});
