// Übersetzung: Schlüssel, Platzhalter, Plural, Sprachwahl (System/gewählt), Intl-Formatierung in beiden Sprachen.

import { afterEach, describe, expect, it } from "vitest";
import { currentLang, initLocale, localeTag, pickLang, setLangPref, systemLang, t, tn } from "./index";
import { fmtCurrency, fmtList, fmtNumber, fmtPercent } from "./format";
import { kbd } from "./keys";
import { fmtDate, fmtDateShort, fmtDuration, fmtMonth, fmtRelative, fmtTime, hhmm, weekdayLabels } from "../domain/dates";
import "./ansichten"; // contacts.delete liegt seit 0.1.17 im nachgeladenen Teilkatalog

afterEach(async () => {
  await setLangPref("system");
  await initLocale(["de-DE"]);
});

describe("Sprache", () => {
  it("nimmt die erste unterstützte Systemsprache, sonst Englisch", () => {
    expect(pickLang(["fr-FR", "en-GB", "de-DE"])).toBe("en");
    expect(pickLang(["de_AT", "en"])).toBe("de");
    // weder Deutsch noch Englisch: Englisch (Florian, 16.11.2026)
    expect(pickLang(["fr-FR"])).toBe("en");
    expect(pickLang([])).toBe("en");
  });

  it("Systemsprache Englisch mit Region, gewählte Sprache hat Vorrang und wirkt sofort", async () => {
    await initLocale(["en-GB"]);
    expect(currentLang()).toBe("en");
    expect(systemLang()).toBe("en");
    expect(localeTag()).toBe("en-GB");
    expect(t("common.newFolder")).toBe("New folder");
    await setLangPref("de");
    expect(currentLang()).toBe("de");
    expect(t("common.newFolder")).toBe("Neuer Ordner");
    await setLangPref("en");
    expect(t("common.newFolder")).toBe("New folder");
  });
});

describe("Texte", () => {
  it("füllt Platzhalter und wählt die Pluralform", async () => {
    expect(t("files.items2", { count: 1 })).toBe("1 Element");
    expect(t("files.items2", { count: 3 })).toBe("3 Elemente");
    expect(t("contacts.delete", { name: "Clara" })).toBe("Clara löschen?");
    await setLangPref("en");
    expect(t("files.items2", { count: 1 })).toBe("1 item");
    expect(t("files.items2", { count: 0 })).toBe("0 items");
    expect(t("files.items2", { count: 3 })).toBe("3 items");
  });

  it("tn() setzt React-Elemente als Platzhalter ein", () => {
    const b = { el: "b" };
    expect(tn("contacts.delete", { name: b })).toEqual([b, " löschen?"]);
  });

  it("Tastenkürzel je Sprache", async () => {
    expect(kbd("Mod Shift Del")).toBe("Strg Umschalt Entf");
    await setLangPref("en");
    expect(kbd("Mod Shift Del")).toBe("Ctrl Shift Del");
  });
});

describe("Formatierung über Intl", () => {
  const d = new Date(2026, 10, 3, 14, 30);
  it("Deutsch", () => {
    expect(fmtTime(d)).toBe("14:30");
    expect(hhmm(d)).toBe("14:30");
    expect(fmtDate(d, { year: true })).toBe("3. Nov. 2026");
    expect(fmtDateShort(d)).toBe("03.11.2026");
    expect(fmtMonth(d)).toBe("November 2026");
    expect(weekdayLabels()).toEqual(["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"]);
    expect(fmtRelative(new Date(2026, 10, 2, 9).toISOString(), d)).toBe("Gestern");
    expect(fmtNumber(1234.5)).toBe("1.234,5");
    expect(fmtCurrency(1234).replace(/\s/g, " ")).toBe("1.234,00 €");
    expect(fmtPercent(0.42).replace(/\s/g, " ")).toBe("42 %");
    expect(fmtList(["Anna", "Ben", "Carla"])).toBe("Anna, Ben und Carla");
    expect(fmtDuration(42 * 60_000)).toBe("42 min");
  });

  it("Englisch (US)", async () => {
    await initLocale(["en-US"]);
    expect(fmtTime(d)).toBe("2:30 PM");
    expect(hhmm(d)).toBe("14:30");
    expect(fmtDate(d, { year: true })).toBe("Nov 3, 2026");
    expect(fmtDateShort(d)).toBe("11/03/2026");
    expect(weekdayLabels()).toEqual(["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"]);
    expect(fmtRelative(new Date(2026, 10, 2, 9).toISOString(), d)).toBe("Yesterday");
    expect(fmtNumber(1234.5)).toBe("1,234.5");
    expect(fmtCurrency(1234)).toBe("€1,234.00");
    expect(fmtList(["Anna", "Ben", "Carla"])).toBe("Anna, Ben, and Carla");
  });
});

describe("Uhrzeit-Eingabe", () => {
  it("versteht 24- und 12-Stunden-Schreibweise", async () => {
    const { parseTime } = await import("../features/tasks/datefields");
    expect(parseTime("14:30")).toBe("14:30");
    expect(parseTime("930")).toBe("09:30");
    expect(parseTime("1:30 PM")).toBe("13:30");
    expect(parseTime("12 am")).toBe("00:00");
    expect(parseTime("12:15pm")).toBe("12:15");
    expect(parseTime("13 pm")).toBeNull();
  });
});
