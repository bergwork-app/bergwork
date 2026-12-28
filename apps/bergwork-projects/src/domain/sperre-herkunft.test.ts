// „Nur für mich“-Sperren mit Herkunft (#295): eine übernommene Sperre verfällt mit ihrer Herkunft, wo diese gelesen
// ist; ohne lesbare Herkunft bleibt sie; alte Kopien (0.1.65/0.1.66, ohne `origin`) wie bisher. Eine Rücknahme durch
// den, der sie gewählt hat, gilt beim Lesen sofort.
import { describe, expect, it } from "vitest";
import { knownLocks, lapsed } from "./link-claim";
import { JUST_WRITTEN_MS, mergeLinkDoc } from "./event-links";
import type { EventLinkCache } from "./types";

const K = "<sperre@example.org>";
const A = "u-a";
const at = new Date(Date.now() - 60_000).toISOString();
// Server-Zeit der Herkunftsdatei: Fassung mit der Sperre, eine ältere, eine neuere (FUND 109)
const MIT = "2026-12-03T10:00:00.000Z";
const VORHER = "2026-12-03T09:00:00.000Z";
const NACHHER = "2026-12-03T11:00:00.000Z";
const cache = (c: Partial<EventLinkCache>): EventLinkCache => ({ entries: {}, known: true, ...c });

describe("übernommene Sperre und ihre Herkunft", () => {
  it("Herkunft in einer neueren Fassung gelesen, dort keine Sperre mehr: die Kopie verfällt", () => {
    const links = { P1: cache({ readModified: NACHHER }), P2: cache({ private: { [K]: { by: A, at, origin: "P1", originModified: MIT } } }) };
    expect(lapsed(links, K, links.P2.private![K]!, "P2")).toBe(true);
    expect(knownLocks(links).has(K)).toBe(false);
  });

  it("FUND 109: Herkunft nur in einem Stand von vor der Sperre gelesen (z. B. Lesen gerade gescheitert): die Kopie bleibt", () => {
    const vorher = { P1: cache({ readModified: VORHER }), P2: cache({ private: { [K]: { by: A, at, origin: "P1", originModified: MIT } } }) };
    expect(knownLocks(vorher).has(K)).toBe(true);
    const gleich = { P1: cache({ readModified: MIT }), P2: cache({ private: { [K]: { by: A, at, origin: "P1", originModified: MIT } } }) };
    expect(knownLocks(gleich).has(K)).toBe(true);
    const ohneStand = { P1: cache({}), P2: cache({ private: { [K]: { by: A, at, origin: "P1", originModified: MIT } } }) };
    expect(knownLocks(ohneStand).has(K)).toBe(true);
    const kopieOhneStand = { P1: cache({ readModified: NACHHER }), P2: cache({ private: { [K]: { by: A, at, origin: "P1" } } }) };
    expect(knownLocks(kopieOhneStand).has(K)).toBe(true);
  });

  it("Herkunft gelesen und dort noch gesperrt: die Kopie gilt, mit Herkunft", () => {
    const links = { P1: cache({ readModified: NACHHER, private: { [K]: { by: A, at } } }), P2: cache({ private: { [K]: { by: A, at, origin: "P1", originModified: MIT } } }) };
    expect(knownLocks(links).get(K)).toMatchObject({ by: A, origin: "P1" });
  });

  it("Gegenprobe: Herkunft nicht lesbar (nicht im Cache bzw. nicht gesichert gelesen): die Kopie bleibt", () => {
    const fehlt = { P2: cache({ private: { [K]: { by: A, at, origin: "P1" } } }) };
    expect(knownLocks(fehlt).has(K)).toBe(true);
    const ungelesen = { P1: cache({ known: false }), P2: cache({ private: { [K]: { by: A, at, origin: "P1" } } }) };
    expect(knownLocks(ungelesen).has(K)).toBe(true);
  });

  it("alte Kopie ohne `origin` (0.1.65/0.1.66): bleibt wie bisher, auch wenn P1 keine Sperre mehr hat", () => {
    const links = { P1: cache({ readModified: NACHHER }), P2: cache({ private: { [K]: { by: A, at } } }) };
    expect(knownLocks(links).get(K)).toMatchObject({ by: A, origin: "P2" });
  });
});

describe("mergeLinkDoc: eben geschriebene Sperre und Rücknahme", () => {
  const item = { id: "i", eTag: "e2" };
  it("Konstante statt Literal", () => {
    expect(JUST_WRITTEN_MS).toBe(3600_000);
  });

  it("bekannte Sperre, die der Stand nicht zeigt: bleibt eine Weile (eben geschrieben)", () => {
    const next = mergeLinkDoc(cache({ private: { [K]: { by: A, at } } }), { format: 1, events: {} }, item);
    expect(next.private?.[K]?.by).toBe(A);
  });

  it("Rücknahme durch `by` in der Datei: sofort weg", () => {
    const later = new Date().toISOString();
    const next = mergeLinkDoc(cache({ private: { [K]: { by: A, at } } }), { format: 1, events: {}, unlocked: { [K]: { by: A, at: later } } }, item);
    expect(next.private?.[K]).toBeUndefined();
  });

  it("Rücknahme einer verfallenen Kopie derselben Herkunft: sofort weg", () => {
    const later = new Date().toISOString();
    const next = mergeLinkDoc(cache({ private: { [K]: { by: A, at, origin: "P1" } } }), { format: 1, events: {}, unlocked: { [K]: { by: A, at: later, origin: "P1" } } }, item);
    expect(next.private?.[K]).toBeUndefined();
  });

  it("Rücknahme von jemand anderem bzw. älter als die bekannte Sperre: Sperre bleibt", () => {
    const later = new Date().toISOString();
    const older = new Date(Date.now() - 120_000).toISOString();
    expect(mergeLinkDoc(cache({ private: { [K]: { by: A, at } } }), { format: 1, events: {}, unlocked: { [K]: { by: "u-b", at: later } } }, item).private?.[K]?.by).toBe(A);
    expect(mergeLinkDoc(cache({ private: { [K]: { by: A, at } } }), { format: 1, events: {}, unlocked: { [K]: { by: A, at: older } } }, item).private?.[K]?.by).toBe(A);
  });

  it("Datei von 0.1.65/0.1.66 ohne `unlocked`: liest wie bisher", () => {
    const next = mergeLinkDoc(undefined, { format: 1, events: {}, private: { [K]: { by: A, at } } }, item);
    expect(next.private?.[K]).toMatchObject({ by: A });
    expect(next.unlocked).toBeUndefined();
  });
});
