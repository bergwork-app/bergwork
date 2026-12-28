import { describe, expect, it } from "vitest";
import { kopfAusZitatkopf, parseAdressen } from "./kopf";

describe("Adressen", () => {
  it("Outlook, Gmail, Klartext-Formen", () => {
    expect(parseAdressen("Muster, Max <max@example.com>; Eva Beispiel <eva@example.org>")).toEqual([{ name: "Muster, Max", email: "max@example.com" }, { name: "Eva Beispiel", email: "eva@example.org" }]);
    expect(parseAdressen("Max <max@example.com>, Eva <eva@example.org>")).toEqual([{ name: "Max", email: "max@example.com" }, { name: "Eva", email: "eva@example.org" }]);
    expect(parseAdressen("Muster, Max <max@example.com>, Eva <eva@example.org>")).toEqual([{ name: "Muster, Max", email: "max@example.com" }, { name: "Eva", email: "eva@example.org" }]);
    expect(parseAdressen('"Max Muster" <max@example.com>')).toEqual([{ name: "Max Muster", email: "max@example.com" }]);
    expect(parseAdressen("Max Muster [mailto:max@example.com]")).toEqual([{ name: "Max Muster", email: "max@example.com" }]);
    expect(parseAdressen("Max Muster <max@example.com<mailto:max@example.com>>")).toEqual([{ name: "Max Muster", email: "max@example.com" }]);
    expect(parseAdressen("max@example.com")).toEqual([{ name: "", email: "max@example.com" }]);
    expect(parseAdressen("Muster, Max")).toEqual([{ name: "Muster, Max", email: "" }]);
    expect(parseAdressen("Max (<max@example.com>)")).toEqual([{ name: "Max", email: "max@example.com" }]);
    expect(parseAdressen("undisclosed-recipients:;")).toEqual([]);
  });
});

describe("Zitatköpfe", () => {
  const k = (s: string) => {
    const r = kopfAusZitatkopf(s);
    return { from: r.from, iso: r.date?.iso };
  };
  it("deutsch und englisch", () => {
    expect(k("Am Mo., 23. Nov. 2026 um 10:02 Uhr schrieb Max Muster <max@example.com>:")).toEqual({ from: { name: "Max Muster", email: "max@example.com" }, iso: "2026-11-23T10:02" });
    expect(k("On Mon, Nov 23, 2026 at 10:02 AM Max Muster <max@example.com> wrote:")).toEqual({ from: { name: "Max Muster", email: "max@example.com" }, iso: "2026-11-23T10:02" });
    expect(k("Am 23.11.26 um 10:02 schrieb Max Muster:")).toEqual({ from: { name: "Max Muster", email: "" }, iso: "2026-11-23T10:02" });
    expect(k("On 11/23/26 10:02 AM, Max Muster wrote:")).toEqual({ from: { name: "Max Muster", email: "" }, iso: "2026-11-23T10:02" });
    expect(k("On Monday, November 23, 2026, 10:02:03 AM GMT+1, Max Muster <max@example.com> wrote:")).toEqual({ from: { name: "Max Muster", email: "max@example.com" }, iso: "2026-11-23T10:02:03+01:00" });
    expect(k("Max Muster <max@example.com> schrieb am 23.11.2026 10:02:")).toEqual({ from: { name: "Max Muster", email: "max@example.com" }, iso: "2026-11-23T10:02" });
    expect(k("Max Muster wrote:")).toEqual({ from: { name: "Max Muster", email: "" }, iso: undefined });
    expect(k("* Max Muster <max@example.com> [2026-11-23 10:02]:")).toEqual({ from: { name: "Max Muster", email: "max@example.com" }, iso: "2026-11-23T10:02" });
  });
  it("andere Sprachen", () => {
    expect(k("Le lun. 23 nov. 2026 à 10:02, Max <max@example.com> a écrit :").from).toEqual({ name: "Max", email: "max@example.com" });
    expect(k("Il giorno lun 23 nov 2026 alle ore 10:02 Max <max@example.com> ha scritto:").iso).toBe("2026-11-23T10:02");
    expect(k("El lun, 23 nov 2026 a las 10:02, Max (<max@example.com>) escribió:").from).toEqual({ name: "Max", email: "max@example.com" });
    expect(k("Op ma 23 nov 2026 om 10:02 schreef Max <max@example.com>:").from).toEqual({ name: "Max", email: "max@example.com" });
    expect(k("pon., 23 lis 2026 o 10:02 Max <max@example.com> napisał(a):").iso).toBe("2026-11-23T10:02");
    expect(k("Max <max@example.com>, 23 Kas 2026 Pzt, 10:02 tarihinde şunu yazdı:").from).toEqual({ name: "Max", email: "max@example.com" });
    expect(k("po 23. 11. 2026 v 10:02 odesílatel Max <max@example.com> napsal:").iso).toBe("2026-11-23T10:02");
  });
});
