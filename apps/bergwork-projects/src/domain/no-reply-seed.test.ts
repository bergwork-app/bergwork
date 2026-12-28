// Wache 26.11.2026: tests/mail-ohne-antwort.spec.ts war donnerstags und freitags bis 14:02 rot – die Beispielmail
// „Antrag Übernahme … Kirchplatz 4“ lag drei Werktage zurück und war damit an diesen Tagen jünger als 3 × 24 h.
// Hier für jeden Wochentag und die Uhrzeiten rund um 14:02: Beispieldaten erfüllen die Prüfaussage des E2E-Tests.
import { afterEach, describe, expect, it, vi } from "vitest";
import { seed } from "./seed";
import { awaitingReply } from "./no-reply";

const KIRCHPLATZ = "Antrag Übernahme Gebäudeeinmessung Kirchplatz 4";
const SONNENHALDE = "Vermessung Sonnenhalde 7 – Auftrag";

afterEach(() => vi.useRealTimers());

describe("Beispieldaten „Ohne Antwort“ unabhängig von Wochentag und Uhrzeit", () => {
  // Montag 23.11.2026 … Sonntag 29.11.2026, jeweils früh, kurz vor und nach 14:02 und spät
  const days = [23, 24, 25, 26, 27, 28, 29];
  const times = ["06:00", "11:20", "14:01", "14:03", "23:30"];
  for (const day of days)
    for (const time of times)
      it(`2026-11-${day} ${time}`, () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        const now = new Date(`2026-11-${day}T${time}:00`);
        vi.setSystemTime(now);
        const s = seed("standard", "de");
        const boxes = s.mailboxes.filter((b) => b.kind === "personal" && b.ownerId === s.me).map((b) => b.id);
        const conversations = [...new Set(s.mails.map((m) => m.conversationId))];
        // wie die Liste im E2E-Test: Zeile enthält den Betreff (Antwort „AW: …“ zählt)
        const has = (days: number, subject: string) => conversations.some((id) => awaitingReply(s, id, { boxes, days, now, done: {} })?.subject.includes(subject));
        expect(has(3, KIRCHPLATZ)).toBe(true);
        expect(has(3, SONNENHALDE)).toBe(true);
        expect(has(14, SONNENHALDE)).toBe(true);
        expect(has(14, KIRCHPLATZ)).toBe(false);
      });
});
