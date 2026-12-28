// Rückweg auf die vorige Version (features/about): nur anbieten, wenn sie den heutigen Datenstand liest.
import { describe, expect, it } from "vitest";
import { readsState, type UpdateInfo } from "./update-state";
import { STATE_VERSIONS } from "./persist";

const info = (stateVersions?: number[]): UpdateInfo => ({ version: "0.1.17", currentVersion: "0.1.18", notes: { de: "", en: "" }, stateVersions });

describe("Rückweg und Datenstand", () => {
  it("Manifeste vor 0.1.18 (ohne stateVersions) lasen 2 und 3", () => {
    expect(readsState(info(), 3)).toBe(true);
    expect(readsState(info(), 4)).toBe(false);
  });
  it("nach einem Sprung der Zustandsversion kein Rückweg", () => {
    expect(readsState(info([2, 3]), 4)).toBe(false);
    expect(readsState(info([3, 4]), 4)).toBe(true);
    expect(readsState(info([3]), undefined)).toBe(false);
  });
  it("die laufende Version liest ihren eigenen Datenstand", () => {
    expect(STATE_VERSIONS).toContain(3);
  });
});
