// Protokollzeile der Projektleiste (#267): was der Hauptblock zeigt, nur bei Änderung, ohne Namen und IDs

import { afterEach, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { openCountOf } from "../domain/selectors";
import { onAppLog } from "../platform/applog";
import { logDrawn, resetDrawnLog } from "./drawnLog";

afterEach(() => resetDrawnLog());

describe("[projektleiste] gezeichnet", () => {
  it("Liste, Bereich des offenen Projekts und Zeilen mit Zahl – nur bei Änderung", () => {
    const s = seed();
    const head = s.projects.filter((p) => !p.archived);
    const counted = head.filter((p) => openCountOf(s, p.id, "personal").total > 0).length;
    expect(counted).toBeGreaterThan(0);
    const lines: string[] = [];
    const off = onAppLog((level, text) => lines.push(`${level} ${text}`));
    try {
      // „Meine“ offen, das offene Projekt zählt aber für das Unternehmen (Reiter ≠ Zeile)
      expect(logDrawn(s, head, "personal", "company")).toBe(`gezeichnet: Liste mine, Bereich offenes Projekt company, Hauptblock ${head.length}, mit Zahl ${counted}`);
      logDrawn(s, head, "personal", "company");
      expect(lines.filter((l) => l.includes("[projektleiste]"))).toHaveLength(1);
      logDrawn(s, head, "company", null);
      expect(lines.filter((l) => l.includes("[projektleiste]"))).toHaveLength(2);
      expect(lines.at(-1)).toContain("Liste all, Bereich offenes Projekt –");
      // keine Namen
      for (const p of s.projects) for (const l of lines) expect(l).not.toContain(p.name);
    } finally {
      off();
    }
  });
});
