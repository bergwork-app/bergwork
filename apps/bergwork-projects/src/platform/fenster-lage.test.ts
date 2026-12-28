// Herausgezogener Tab → eigenes Fenster an der Stelle des Loslassens, auch auf einem zweiten Bildschirm mit anderer
// Skalierung (Rückmeldung 26.11.2026 #215). Alles physisch wie die Tauri-Monitor-API.

import { describe, expect, it } from "vitest";
import { GRAB, placeAtCursor, screenAt, toClientPoint, type Screen } from "./fenster-lage";

// Laptop 1920 × 1080 bei 100 % links (Taskleiste 48 px), rechts ein 4K-Bildschirm bei 150 % (logisch 2560 × 1440)
const laptop: Screen = { x: 0, y: 0, width: 1920, height: 1080, scale: 1, work: { x: 0, y: 0, width: 1920, height: 1032 } };
const uhd: Screen = { x: 1920, y: 0, width: 3840, height: 2160, scale: 1.5, work: { x: 1920, y: 0, width: 3840, height: 2088 } };
// dritter Bildschirm links vom Hauptbildschirm, höher angeordnet, 125 %
const links: Screen = { x: -1600, y: -300, width: 1600, height: 900, scale: 1.25 };
const all = [laptop, uhd, links];

describe("Bildschirm unter dem Zeiger", () => {
  it("findet den richtigen Bildschirm, auch mit negativen Koordinaten", () => {
    expect(screenAt({ x: 100, y: 100 }, all)).toBe(laptop);
    expect(screenAt({ x: 1920, y: 10 }, all)).toBe(uhd);
    expect(screenAt({ x: 5000, y: 2000 }, all)).toBe(uhd);
    expect(screenAt({ x: -10, y: -250 }, all)).toBe(links);
    // in der Lücke unter dem linken Bildschirm: der nächstgelegene
    expect(screenAt({ x: -800, y: 700 }, all)).toBe(links);
  });
});

describe("Tab herausgezogen: neues Fenster am Zeiger", () => {
  it("auf dem Laptop (100 %): Standardgröße 1100 × 800, Titelleiste unter dem Zeiger", () => {
    expect(placeAtCursor({ x: 600, y: 200 }, all)).toEqual({ x: 600 - GRAB.x, y: 200 - GRAB.y, width: 1100, height: 800 });
  });

  it("auf dem zweiten Bildschirm (150 %): gleiche logische Größe, also 1650 × 1200 physisch, Versatz skaliert", () => {
    const r = placeAtCursor({ x: 3000, y: 400 }, all)!;
    expect(r).toEqual({ x: 3000 - GRAB.x * 1.5, y: 400 - GRAB.y * 1.5, width: 1650, height: 1200 });
    // liegt ganz auf dem zweiten Bildschirm
    expect(r.x).toBeGreaterThanOrEqual(uhd.x);
    expect(r.x + r.width).toBeLessThanOrEqual(uhd.x + uhd.width);
  });

  it("knapp hinter der Grenze zum zweiten Bildschirm losgelassen: Fenster beginnt auf ihm, nicht halb auf dem Laptop", () => {
    const r = placeAtCursor({ x: 1925, y: 50 }, all)!;
    expect(r.x).toBe(uhd.x);
    expect(r.y).toBe(50 - GRAB.y * 1.5);
    expect(r.width).toBe(1650);
  });

  it("unten rechts losgelassen: in den Arbeitsbereich geschoben (nicht unter die Taskleiste)", () => {
    const r = placeAtCursor({ x: 1900, y: 1070 }, all)!;
    expect(r.x + r.width).toBeLessThanOrEqual(1920);
    expect(r.y + r.height).toBeLessThanOrEqual(1032);
    expect(r.width).toBe(1100);
  });

  it("links oben auf dem dritten Bildschirm (125 %, negative Koordinaten)", () => {
    const r = placeAtCursor({ x: -1500, y: -280 }, all)!;
    expect(r).toEqual({ x: -1600, y: -300, width: 1375, height: 900 });
  });

  it("gemerkte Größe vom Laptop (100 %) erscheint auf dem 150-%-Bildschirm in derselben logischen Größe", () => {
    const saved = { x: 100, y: 100, width: 1200, height: 700, maximized: false };
    const r = placeAtCursor({ x: 3000, y: 400 }, all, saved)!;
    expect([r.width, r.height]).toEqual([1800, 1050]);
  });

  it("gemerkte Größe vom 150-%-Bildschirm erscheint auf dem Laptop nicht anderthalbfach", () => {
    const saved = { x: 2200, y: 100, width: 1800, height: 1050, maximized: false };
    const r = placeAtCursor({ x: 600, y: 200 }, all, saved)!;
    expect([r.width, r.height]).toEqual([1200, 700]);
  });

  it("größer als der Bildschirm: auf den Arbeitsbereich begrenzt", () => {
    const small: Screen = { x: 0, y: 0, width: 1366, height: 768, scale: 1.25, work: { x: 0, y: 0, width: 1366, height: 728 } };
    const r = placeAtCursor({ x: 300, y: 100 }, [small])!;
    expect(r.width).toBeLessThanOrEqual(1366);
    expect(r.height).toBeLessThanOrEqual(728);
    expect(r.x).toBeGreaterThanOrEqual(0);
    expect(r.y).toBeGreaterThanOrEqual(0);
  });
});

describe("Zeiger aus einem anderen Fenster (Bildschirm → Seite)", () => {
  it("Zielfenster auf dem 150-%-Bildschirm: physischer Abstand durch dessen Skalierung", () => {
    expect(toClientPoint({ x: 2520, y: 450 }, { x: 1920, y: 0 }, 1.5)).toEqual({ x: 400, y: 300 });
  });

  it("Zielfenster auf dem Laptop, Zeiger dort: 1:1", () => {
    expect(toClientPoint({ x: 700, y: 300 }, { x: 100, y: 50 }, 1)).toEqual({ x: 600, y: 250 });
  });
});
