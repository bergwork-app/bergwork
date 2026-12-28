// Lesemarke ohne gespeicherten Stand (readBaseline) passt zu den Beispieldaten zu jeder Uhrzeit, auch am Wochenende:
// chat.spec.ts erwartet im Projekt-Chat eine Neu-Linie. Vorher galt samstags ab 09:30 der Samstag als Lesemarke, die
// Beispiel-Nachrichten liegen aber auf dem letzten Werktag (Freitag) → nichts ungelesen, Spec rot.

import { afterEach, describe, expect, it, vi } from "vitest";
import { seed } from "../../domain/seed";
import { readBaseline } from "./local";

afterEach(() => void vi.useRealTimers());

const CLOCKS = [
  ["Samstag 09:00", "2026-11-21T09:00:00"],
  ["Samstag 09:45", "2026-11-21T09:45:00"],
  ["Sonntag 18:00", "2026-11-22T18:00:00"],
  ["Montag 08:00", "2026-11-23T08:00:00"],
  ["Montag 10:00", "2026-11-23T10:00:00"],
  ["Mittwoch 12:00", "2026-11-25T12:00:00"],
] as const;

describe("Lesemarke ohne gespeicherten Stand", () => {
  for (const [label, at] of CLOCKS) {
    it(`${label}: Projekt-Chat der Beispieldaten hat Ungelesenes`, () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(at));
      const s = seed();
      const base = readBaseline(new Date(at));
      const channel = s.channels.find((c) => c.projectId === "p-sonnenhain")!;
      const unread = s.chat.filter((m) => m.channelId === channel.id && m.authorId !== s.me && m.at > base);
      expect(unread.length, base).toBeGreaterThan(0);
    });
  }

  it("Samstag nach 09:30 und Montag früh: ab Freitag ungelesen", () => {
    expect(new Date(readBaseline(new Date("2026-11-21T09:45:00"))).getDay()).toBe(5);
    expect(new Date(readBaseline(new Date("2026-11-23T08:00:00"))).getDay()).toBe(5);
    expect(new Date(readBaseline(new Date("2026-11-23T10:00:00"))).getDay()).toBe(1);
  });
});
