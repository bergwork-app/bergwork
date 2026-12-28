// #233: Florians Handy (0.1.42) meldete „entsperren und Dateiübertragung erlauben“, obwohl der Explorer den Speicher
// zeigte; Ursache war E_INVALIDARG beim Neuparsen. Die Meldung nennt „entsperren“ nur noch, wenn es der Grund sein kann.
import { describe, expect, it } from "vitest";
import { deviceCopyText, deviceDirText, parseDeviceError } from "./deviceError";

const NAME = "motorola edge 60 neo";

describe("Meldungen zu tragbaren Geräten", () => {
  it("liest Schritt, Ebene und HRESULT aus dem Fehler von Rust", () => {
    expect(parseDeviceError("device:parse:1:0x80070057")).toEqual({ step: "parse", level: 1, code: "0x80070057" });
    expect(parseDeviceError("Error: device:bind:2:0x80070005")).toEqual({ step: "bind", level: 2, code: "0x80070005" });
    expect(parseDeviceError("Falscher Parameter.")).toBeNull();
  });

  it("E_INVALIDARG (der Fall aus dem Büro) zeigt den Code, nicht „entsperren“", () => {
    const text = deviceDirText(NAME, "device:parse:1:0x80070057", { top: false, empty: false })!;
    expect(text).toContain("0x80070057");
    expect(text).not.toMatch(/entsperren/);
    // alter Rust-Text ohne Code: ehrlich weitergeben
    expect(deviceDirText(NAME, "Falscher Parameter.", { top: false, empty: false })).toContain("Falscher Parameter.");
  });

  it("„entsperren“ nur bei leerer oberster Ebene oder den passenden Codes", () => {
    expect(deviceDirText(NAME, null, { top: true, empty: true })).toMatch(/entsperren/);
    expect(deviceDirText(NAME, null, { top: false, empty: true })).toBeNull();
    expect(deviceDirText(NAME, null, { top: true, empty: false })).toBeNull();
    for (const code of ["0x80070005", "0x80070015", "0x800700AA"]) expect(deviceDirText(NAME, `device:bind:1:${code}`, { top: false, empty: false })).toMatch(/entsperren/);
    expect(deviceDirText(NAME, "device:gone:0:0x8007048F", { top: false, empty: false })).toMatch(/nicht mehr verbunden/);
  });

  it("Kopierfehler mit Code", () => {
    expect(deviceCopyText(NAME, new Error("device:copy:2:0x80004005"))).toContain("0x80004005");
    expect(deviceCopyText(NAME, "device:gone:0:0x8007048F")).toMatch(/nicht mehr verbunden/);
  });
});
