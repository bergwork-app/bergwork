// Kein Tipp verdeckt ein bedienbares Element (Rückmeldung 27.11.2026: Tipp „Befehlspalette“ lag über „Aktivitäten“; #255:
// Tipp „Einzusortieren“ rechts neben der Projektleiste lag über „Kalenderliste einblenden“). Passt kein Platz: warten.
import { describe, expect, it } from "vitest";
import { tipPlace, type TipSpot } from "./tipPlace";

const r = (left: number, top: number, w: number, h: number) => ({ left, top, right: left + w, bottom: top + h, width: w, height: h, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
const view = { w: 1440, h: 900 };
const box = { w: 300, h: 110 };
const card = (p: TipSpot) => r(p.left, p.top, box.w, box.h);
const covers = (p: TipSpot, b: DOMRect) => card(p).left < b.right && card(p).right > b.left && card(p).top < b.bottom && card(p).bottom > b.top;

describe("Platz eines Tipps", () => {
  it("Suche in der Leiste, rechts daneben Knöpfe: nicht rechts, sondern darunter – kein Knopf verdeckt", () => {
    const search = r(420, 8, 220, 30);
    for (const n of [3, 5, 8]) {
      const buttons = Array.from({ length: n }, (_, i) => r(660 + i * 32, 8, 30, 30));
      const p = tipPlace(search, box, view, buttons)!;
      expect(p).not.toBeNull();
      for (const b of buttons) expect(covers(p, b)).toBe(false);
      expect(p.side).toBe("below");
    }
  });

  it("Projektleiste ohne Knöpfe daneben: weiter rechts daneben, Pfeil auf der Ankermitte", () => {
    const anchor = r(20, 300, 200, 30);
    const p = tipPlace(anchor, box, view, [r(660, 8, 30, 30)])!;
    expect(p.side).toBe("right");
    expect(p.top + p.arrow! + 5).toBeCloseTo(315, 0);
  });

  it("#255: Bereichszeile der Seitenleiste, rechts daneben die Werkzeugleiste der Ansicht: nicht über der Leiste, Pfeil auf dem Anker", () => {
    // wie im Kalender: Zeile „Alex Weber“ links oben, daneben „Kalenderliste einblenden“ und weitere Knöpfe der Ansicht
    const anchor = r(8, 54, 260, 32);
    const toolbar = [r(292, 50, 30, 30), r(326, 50, 30, 30), r(360, 50, 120, 30), r(1300, 50, 120, 30)];
    const p = tipPlace(anchor, box, view, toolbar)!;
    expect(p).not.toBeNull();
    for (const b of toolbar) expect(covers(p, b)).toBe(false);
    // rechts daneben ginge nur über der Leiste: darunter, Pfeil über der Ankermitte
    expect(p.side).toBe("below");
    expect(p.left + p.arrow! + 5).toBeCloseTo(138, 0);
  });

  it("#255: rechts daneben mit einem Knopf auf Ankerhöhe: rutscht nach unten, Pfeil bleibt auf Ankerhöhe", () => {
    const anchor = r(8, 300, 260, 32);
    const button = r(292, 260, 30, 30);
    // darunter/darüber sperren, damit nur „rechts“ bleibt
    const blocks = [r(0, 340, 270, 400), r(0, 0, 270, 290)];
    const p = tipPlace(anchor, box, view, [button, ...blocks])!;
    expect(p.side).toBe("right");
    expect(covers(p, button)).toBe(false);
    expect(p.top).toBeGreaterThanOrEqual(290);
    expect(p.top + p.arrow! + 5).toBeCloseTo(316, 0);
  });

  it("#255: Kalender wie gemessen (Bereichszeile, rechts Reiter und Werkzeugleiste, darunter Seitenleiste): abseits rechts unter der Leiste, ohne Pfeil", () => {
    const anchor = r(8, 46, 264, 32);
    const tabs = Array.from({ length: 8 }, (_, i) => r(291 + i * 94, 46, 92, 32));
    const toolbar = [r(301, 94, 28, 28), r(335, 94, 59, 28), r(400, 94, 28, 28), r(434, 94, 28, 28), r(1230, 94, 190, 28)];
    const dayheads = Array.from({ length: 7 }, (_, i) => r(341 + i * 155, 128, 155, 44));
    const sidebar = [r(8, 79, 264, 32), r(246, 124, 24, 24), r(10, 155, 115, 24), r(127, 155, 115, 24), r(248, 155, 24, 24)];
    const controls = [...tabs, ...toolbar, ...dayheads, ...sidebar, r(1266, 6, 164, 30), r(500, 6, 440, 28)];
    const p = tipPlace(anchor, box, view, controls)!;
    expect(p).not.toBeNull();
    for (const c of controls) expect(covers(p, c)).toBe(false);
    expect(p.side).toBe("right");
    expect(p.arrow).toBeNull();
    // „Kalenderliste einblenden“ (301, 94) bleibt frei
    expect(covers(p, r(301, 94, 28, 28))).toBe(false);
  });

  it("#255: wie die Mail-Ansicht (rechts die Liste, darunter die Leiste voller Knöpfe): irgendwo im Fenster frei, nächst dem Anker", () => {
    const anchor = r(8, 46, 264, 32);
    // Seitenleiste ganz voll, rechts daneben die Mail-Liste bis 760 px; rechts davon der Lesebereich (nur Text)
    const sidebar = Array.from({ length: 24 }, (_, i) => r(8, 80 + i * 34, 264, 32));
    const list = Array.from({ length: 26 }, (_, i) => r(282, 40 + i * 33, 478, 32));
    const p = tipPlace(anchor, box, view, [...sidebar, ...list])!;
    expect(p).not.toBeNull();
    for (const c of [...sidebar, ...list]) expect(covers(p, c)).toBe(false);
    expect(p.arrow).toBeNull();
    expect(p.left).toBeGreaterThanOrEqual(760);
  });

  it("#255: ringsum dicht mit Bedienelementen: kein Platz → null (der Tipp wartet)", () => {
    const anchor = r(600, 400, 120, 30);
    const grid: DOMRect[] = [];
    for (let y = 0; y < view.h; y += 40) for (let x = 0; x < view.w; x += 80) if (!(x >= 560 && x < 760 && y >= 380 && y < 440)) grid.push(r(x, y, 60, 30));
    expect(tipPlace(anchor, box, view, grid)).toBeNull();
  });

  it("#255: am unteren Fensterrand: darüber statt darunter, ganz im Fenster", () => {
    const anchor = r(700, 860, 120, 30);
    const p = tipPlace(anchor, box, view, [])!;
    expect(p.side).toBe("above");
    expect(p.top).toBeGreaterThanOrEqual(8);
    expect(p.top + box.h).toBeLessThanOrEqual(view.h - 8);
  });

  it("#255: weicht waagerecht aus, solange der Pfeil auf den Anker zeigt; geht das nicht, die andere Seite", () => {
    const anchor = r(700, 300, 40, 20);
    // links unter dem Anker ein Knopf: Karte rutscht nach rechts, Pfeil bleibt über der Ankermitte
    const left = r(560, 340, 60, 20);
    const p = tipPlace(anchor, box, view, [left])!;
    expect(p.side).toBe("below");
    expect(covers(p, left)).toBe(false);
    expect(p.left + p.arrow! + 5).toBeCloseTo(720, 0);
    // genau unter dem Anker: darunter ginge nur ohne Bezug zum Anker → darüber
    const under = r(690, 330, 60, 20);
    const q = tipPlace(anchor, box, view, [under])!;
    expect(q.side).toBe("above");
    expect(covers(q, under)).toBe(false);
  });
});
