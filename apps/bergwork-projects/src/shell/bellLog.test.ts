// Protokollzeilen der Glocke (#267): Feed und gezeichnete Zahl, je nur bei Änderung, ohne Namen

import { afterEach, describe, expect, it } from "vitest";
import { onAppLog } from "../platform/applog";
import { logBellDrawn, logFeedOpen, resetBellLog } from "./bellLog";

afterEach(() => resetBellLog());

describe("[glocke]", () => {
  it("„Feed offen N“ und „gezeichnet: N“ je nur bei Änderung", () => {
    const lines: string[] = [];
    const off = onAppLog((level, text) => lines.push(`${level} ${text}`));
    try {
      logFeedOpen(3);
      logFeedOpen(3);
      logBellDrawn(0);
      logBellDrawn(0);
      logBellDrawn(3);
      logFeedOpen(0);
      const bell = lines.filter((l) => l.includes("[glocke]"));
      expect(bell).toHaveLength(4);
      expect(bell[0]).toMatch(/^info \[glocke\] Feed offen 3$/);
      expect(bell[1]).toMatch(/^info \[glocke\] gezeichnet: 0$/);
      expect(bell[2]).toMatch(/^info \[glocke\] gezeichnet: 3$/);
      expect(bell[3]).toMatch(/^info \[glocke\] Feed offen 0$/);
    } finally {
      off();
    }
  });

  it("#278: Aufteilung nach Art in derselben Zeile, neu geschrieben, wenn sich nur die Aufteilung ändert", () => {
    const lines: string[] = [];
    const off = onAppLog((level, text) => lines.push(`${level} ${text}`));
    try {
      logFeedOpen(2, { ping: 1, mail: 1, chat: 0, unsure: 0, unsent: 0 });
      logFeedOpen(2, { ping: 1, mail: 1, chat: 0, unsure: 0, unsent: 0 });
      logFeedOpen(2, { ping: 1, mail: 0, chat: 1, unsure: 0, unsent: 0 });
      const bell = lines.filter((l) => l.includes("[glocke]"));
      expect(bell).toEqual(["info [glocke] Feed offen 2 (Kollegen 1, Mail 1, Chat 0, unsicher 0, nicht gesendet 0)", "info [glocke] Feed offen 2 (Kollegen 1, Mail 0, Chat 1, unsicher 0, nicht gesendet 0)"]);
    } finally {
      off();
    }
  });
});
