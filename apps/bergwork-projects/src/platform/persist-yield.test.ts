import { describe, expect, it, vi } from "vitest";
import { yieldToMain } from "./persist";

describe("yieldToMain", () => {
  // 24.11.2026: je Aufruf ein neuer MessageChannel – die Speicherbereinigung sammelte ihn unter Druck samt Nachricht
  // ein, das Versprechen löste nie auf (Speicherkette hing, absturz.test.ts lief unter Last in den Timeout). Der Verlust
  // ist selten (einige Tausend Abgaben) und hier nicht sicher erzwingbar: geprüft wird, dass ein Kanal dauerhaft bleibt.
  it("ein dauerhafter Kanal für alle Abgaben, Wartende der Reihe nach", async () => {
    const made = vi.fn();
    const Original = globalThis.MessageChannel;
    globalThis.MessageChannel = class extends Original {
      constructor() {
        super();
        made();
      }
    };
    try {
      const order: number[] = [];
      for (let round = 0; round < 50; round++) await Promise.all([0, 1, 2].map((i) => yieldToMain().then(() => order.push(round * 3 + i))));
      expect(order).toEqual(Array.from({ length: 150 }, (_, i) => i));
      expect(made.mock.calls.length).toBeLessThanOrEqual(1);
    } finally {
      globalThis.MessageChannel = Original;
    }
  });
});
