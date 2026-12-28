// basics:103 Wackler: der Entwurf beim Umbenennen gehört zum Versuch, nicht zum Feld
import { describe, expect, it } from "vitest";
import { closeDraft, openDraft, updateDraft } from "./renameDraft";

describe("Umbenennen: Entwurf überlebt den Neuaufbau des Feldes", () => {
  it("zweites Feld desselben Versuchs übernimmt Text und Markierung, zählt den Neuaufbau", () => {
    const first = openDraft("f1:1", "IMG_4475.jpg", 0, 8);
    expect(first).toMatchObject({ value: "IMG_4475.jpg", start: 0, end: 8, mounts: 1 });
    updateDraft("f1:1", "Baustelle", 9, 9);
    const again = openDraft("f1:1", "IMG_4475.jpg", 0, 8);
    expect(again).toMatchObject({ value: "Baustelle", start: 9, end: 9, mounts: 2 });
    expect(closeDraft("f1:1")?.mounts).toBe(2);
    // nach dem Abschluss beginnt ein neuer Versuch wieder mit dem Namen
    expect(openDraft("f1:1", "Baustelle (1).jpg", 0, 13).value).toBe("Baustelle (1).jpg");
    closeDraft("f1:1");
  });

  it("neuer Versuch (Fehler, erneut F2) beginnt frisch; alte Versuche sammeln sich nicht", () => {
    updateDraft("f2:1", "x", 1, 1); // ohne Feld: nichts
    expect(openDraft("f2:2", "Plan.pdf", 0, 4).value).toBe("Plan.pdf");
    for (let i = 0; i < 30; i += 1) openDraft(`g:${i}`, "a", 0, 1);
    expect(closeDraft("g:0")).toBeUndefined();
    expect(closeDraft("g:29")?.value).toBe("a");
  });
});
