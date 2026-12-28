import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { isPinned, movePinned, pinBefore, pinnedIds, setPinned, visiblePinned } from "./pins";

describe("Projekte anheften", () => {
  const ids = (s: ReturnType<typeof seed>) => s.projects.filter((p) => !p.archived).map((p) => p.id);

  it("anheften hängt an, lösen nimmt heraus, leere Liste bleibt als Feld", () => {
    const s = seed();
    const [a, b] = ids(s);
    setPinned(s, a!, true);
    setPinned(s, b!, true);
    expect(pinnedIds(s)).toEqual([a, b]);
    expect(isPinned(s, a!)).toBe(true);
    setPinned(s, a!, false);
    setPinned(s, b!, false);
    expect(s.personalSetup?.[s.me]?.pinnedProjects).toEqual([]);
  });

  it("Alt ↑/↓ verschiebt um eine Stelle, am Rand nicht weiter", () => {
    const s = seed();
    const [a, b, c] = ids(s);
    for (const id of [a, b, c]) setPinned(s, id!, true);
    expect(movePinned(s, a!, 1)).toBe(true);
    expect(pinnedIds(s)).toEqual([b, a, c]);
    expect(movePinned(s, c!, -1)).toBe(true);
    expect(pinnedIds(s)).toEqual([b, c, a]);
    expect(movePinned(s, a!, 1)).toBe(false);
    expect(movePinned(s, b!, -1)).toBe(false);
  });

  it("Ziehen: vor ein anderes, ans Ende, ein neues dazwischen", () => {
    const s = seed();
    const [a, b, c, d] = ids(s);
    for (const id of [a, b, c]) setPinned(s, id!, true);
    pinBefore(s, c!, a!);
    expect(pinnedIds(s)).toEqual([c, a, b]);
    pinBefore(s, c!, null);
    expect(pinnedIds(s)).toEqual([a, b, c]);
    pinBefore(s, d!, b!);
    expect(pinnedIds(s)).toEqual([a, d, b, c]);
  });

  it("archivierte bleiben gemerkt, zählen aber beim Verschieben nicht", () => {
    const s = seed();
    const [a, b, c] = ids(s);
    for (const id of [a, b, c]) setPinned(s, id!, true);
    s.projects.find((p) => p.id === b)!.archived = true;
    expect(visiblePinned(s)).toEqual([a, c]);
    expect(movePinned(s, c!, -1)).toBe(true);
    expect(visiblePinned(s)).toEqual([c, a]);
    expect(pinnedIds(s)).toContain(b);
  });

  it("gelöschte Projekte fallen beim nächsten Ändern heraus", () => {
    const s = seed();
    const [a, b] = ids(s);
    setPinned(s, a!, true);
    setPinned(s, b!, true);
    s.projects = s.projects.filter((p) => p.id !== a);
    expect(visiblePinned(s)).toEqual([b]);
    setPinned(s, b!, false);
    expect(pinnedIds(s)).toEqual([]);
  });
});
