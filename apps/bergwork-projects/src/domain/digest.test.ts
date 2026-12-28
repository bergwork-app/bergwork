// Startauszug gilt nur mit derselben App-Fassung (Wahrheitsquellen-Plan Schritt 12): eine geänderte Zählregel ohne
// erhöhte DIGEST_VERSION zeigt nach dem Update keine alten Zahlen.

import { afterEach, describe, expect, it } from "vitest";
import { DIGEST_VERSION, digestFits, digestHead, fromDigest, setBootDigest, digestKey } from "./digest";
import { setAppVersion } from "./doc-format";
import { seed } from "./seed";

afterEach(() => setAppVersion(undefined));

describe("Startauszug und App-Fassung", () => {
  it("gilt nur mit gleicher Bedeutung und gleicher App-Fassung", () => {
    setAppVersion("0.1.21");
    const d = digestHead();
    expect(d).toEqual({ v: DIGEST_VERSION, app: "0.1.21" });
    expect(digestFits(d)).toBe(true);
    expect(digestFits({ v: DIGEST_VERSION, app: "0.1.20" })).toBe(false);
    // Auszug von vor 0.1.21 (ohne Fassung): nach dem Update nicht mehr
    expect(digestFits({ v: DIGEST_VERSION })).toBe(false);
    expect(digestFits({ v: DIGEST_VERSION - 1, app: "0.1.21" })).toBe(false);
  });

  it("alter Auszug nach dem Update: Selektoren rechnen selbst statt alte Zahlen zu zeigen", () => {
    const s = seed();
    setAppVersion("0.1.21");
    setBootDigest(s, { v: DIGEST_VERSION, app: "0.1.20", [digestKey.personalGroup("p-x")]: "done" }, () => true);
    expect(fromDigest(s, digestKey.personalGroup("p-x"))).toBeUndefined();
    setBootDigest(s, { ...digestHead(), [digestKey.personalGroup("p-x")]: "done" }, () => true);
    expect(fromDigest(s, digestKey.personalGroup("p-x"))).toBe("done");
    setBootDigest(s, null, () => false);
  });
});
