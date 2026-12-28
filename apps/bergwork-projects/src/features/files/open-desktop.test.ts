// #314: Doppelklick im lokalen Projektordner – ohne Standardprogramm unter Windows (.laz: „Wählen Sie eine App aus“)
// zeigt berg:work die Datei selbst, wenn die Vollansicht sie kann; sonst wie bisher an Windows.
import { describe, expect, it, vi } from "vitest";
import type { FileNode } from "../../domain/types";
import { openOnDesktop } from "./open-desktop";
import { onAppLog } from "../../platform/applog";

const file = (name: string) => ({ id: `f-${name}`, kind: "file", name, rootId: "r" }) as unknown as FileNode;
function deps(hasApp: boolean | null) {
  return { hasApp: vi.fn(async () => hasApp), openLocal: vi.fn(async () => true) };
}

describe("Doppelklick auf eine Datei im lokalen Ordner", () => {
  it("kein Standardprogramm, Vorschau kann es: eigene Vollansicht, nicht an Windows", async () => {
    for (const name of ["Scan Nord.laz", "Bestand.las", "Foto.jpg", "Plan.pdf"]) {
      const d = deps(false);
      const quickLook = vi.fn();
      await openOnDesktop(file(name), quickLook, d);
      expect(quickLook, name).toHaveBeenCalledOnce();
      expect(d.openLocal, name).not.toHaveBeenCalled();
    }
  });

  it("Programm zugeordnet: an Windows wie bisher", async () => {
    const d = deps(true);
    const quickLook = vi.fn();
    await openOnDesktop(file("Scan Nord.laz"), quickLook, d);
    expect(d.openLocal).toHaveBeenCalledOnce();
    expect(quickLook).not.toHaveBeenCalled();
  });

  it("Zuordnung unbekannt (Linux/Mac, keine Antwort in der Zeitgrenze): an das System wie bisher", async () => {
    const d = deps(null);
    const quickLook = vi.fn();
    await openOnDesktop(file("Scan Nord.laz"), quickLook, d);
    expect(d.openLocal).toHaveBeenCalledOnce();
    expect(quickLook).not.toHaveBeenCalled();
  });

  it("kein Standardprogramm, aber keine eigene Vorschau: an Windows (dort „Öffnen mit“)", async () => {
    for (const name of ["Aufmass.xyzq", "Modell.rvt"]) {
      const d = deps(false);
      const quickLook = vi.fn();
      await openOnDesktop(file(name), quickLook, d);
      expect(d.openLocal, name).toHaveBeenCalledOnce();
      expect(quickLook, name).not.toHaveBeenCalled();
    }
  });

  it("Windows öffnet nicht (Datei fehlt auf der Platte): eigene Ansicht wie bisher", async () => {
    const d = { hasApp: vi.fn(async () => true), openLocal: vi.fn(async () => false) };
    const quickLook = vi.fn();
    await openOnDesktop(file("Plan.pdf"), quickLook, d);
    expect(quickLook).toHaveBeenCalledOnce();
  });

  it("eine Protokollzeile je Doppelklick: Endung, Weg, Dauer – ohne Namen", async () => {
    const lines: string[] = [];
    const off = onAppLog((_level, text) => lines.push(text));
    await openOnDesktop(file("Scan Nord.laz"), vi.fn(), deps(false));
    await openOnDesktop(file("Plan.pdf"), vi.fn(), deps(true));
    off();
    const mine = lines.filter((l) => l.startsWith("[oeffnen]"));
    expect(mine).toHaveLength(2);
    expect(mine[0]).toMatch(/^\[oeffnen\] \.laz: eigene Ansicht \(\d+ ms\)$/);
    expect(mine[1]).toMatch(/^\[oeffnen\] \.pdf: windows \(\d+ ms\)$/);
  });
});
