// #422: „Demo starten“ in der installierten App (Desktop und Handy) zeigt das allgemeine Büro, nie das Vermessungsbüro
// (Rückmeldung 26.12.2026, interne Notiz not-for-surveyors). Die Web-Vorschau ohne Parameter und
// `seed()` als Testgrundlage bleiben beim Standard. Die Namen, die Abnahmeskripte und Proben in der Demo suchen, stehen in
// tests/demo-namen.json und werden hier gegen die erzeugten Beispieldaten geprüft.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Platform } from "../platform/types";

const geraet = {
  kind: "tauri" as "tauri" | "web",
  caps: { localFiles: false, windowControls: false, reveal: false, mobile: false },
  info: { deviceId: "pc", hostName: "", userName: "", platform: "win32", version: "", sep: "\\", mobile: false, locales: [] as string[] },
  async init() {},
  async loadState() {
    return null;
  },
  async saveState() {},
  async openUrl() {},
} as unknown as Platform & { kind: "tauri" | "web" };
vi.mock("../platform/index", async (original) => ({
  ...(await original<typeof import("../platform/index")>()),
  platform: geraet,
  get isNative() {
    return geraet.kind !== "web";
  },
  hasBootState: () => false,
  takeBootState: () => null,
  takeBootJournal: () => [],
}));
const speicher = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => speicher.get(k) ?? null, setItem: (k: string, v: string) => void speicher.set(k, v), removeItem: (k: string) => void speicher.delete(k) });

type Lang = "de" | "en";
const NAMEN = JSON.parse(readFileSync(new URL("../../tests/demo-namen.json", import.meta.url), "utf8")) as Record<Lang, { projekte: string[]; frueher?: string[] }>;
/** Wörter, die das allgemeine Büro nicht tragen darf (Vermessung) */
const VERMESSUNG = /lageplan|site plan|flurst|flst|grenzstein|grenzpunkt|absteck|punktwolke|vermess|survey|cadastr|kataster|tachymet|gnss|aufmaß|nivellier|geodät|setting[- ]out|point cloud|fortführungsriss|einmessung/i;

async function frisch(kind: "tauri" | "web", lang: Lang) {
  vi.resetModules();
  geraet.kind = kind;
  const i18n = await import("../i18n");
  await i18n.setLangPref(lang);
  return i18n;
}

beforeEach(() => speicher.clear());

describe("Beispieldaten je Gerät", () => {
  for (const lang of ["de", "en"] as const) {
    it(`installierte App (${lang}): allgemeines Büro, alle Namen der Abnahmeskripte vorhanden`, async () => {
      const i18n = await frisch("tauri", lang);
      const v = await import("./variant");
      expect(v.seedFlavor).toBe("allgemein");
      await v.loadStandardSeed();
      await i18n.loadSeedTexts(v.seedFlavor, lang);
      const s = v.standardSeed();
      expect(s.demoFlavor).toBe("allgemein");
      expect(s.demoLang ?? "de").toBe(lang);
      const projekte = s.projects.map((p) => p.name);
      for (const name of NAMEN[lang].projekte) expect(projekte, name).toContain(name);
      // sichtbare Namen der Demo ohne Vermessungswörter
      const sichtbar = [s.company.name, ...projekte, ...s.tasks.map((t) => t.title), ...s.mails.map((m) => m.subject), ...s.files.map((f) => f.name)];
      expect(sichtbar.filter((x) => VERMESSUNG.test(x))).toEqual([]);
    });
  }

  it("Web-Vorschau ohne Parameter: weiter das Standardbüro, dort die Namen älterer Fassungen", async () => {
    await frisch("web", "de");
    const v = await import("./variant");
    expect(v.seedFlavor).toBe("standard");
    await v.loadStandardSeed();
    const projekte = v.standardSeed().projects.map((p) => p.name);
    for (const name of NAMEN.de.frueher ?? []) expect(projekte, name).toContain(name);
  });

  it("Demo starten, Sprache wechseln, gleich zurücksetzen: allgemeines Büro in der neuen Sprache", async () => {
    const i18n = await frisch("tauri", "de");
    const store = await import("./store");
    await store.startDemo();
    expect(store.getState().demoFlavor).toBe("allgemein");
    expect(store.getState().demoLang ?? "de").toBe("de");
    await i18n.setLangPref("en");
    await store.resetDemo();
    expect(store.getState().demoFlavor).toBe("allgemein");
    expect(store.getState().demoLang).toBe("en");
    expect(store.getState().projects.map((p) => p.name)).toEqual(expect.arrayContaining(NAMEN.en.projekte));
  });
});

describe("Texte des allgemeinen Büros", () => {
  for (const lang of ["de", "en"] as const) {
    it(`${lang}: keine Vermessungswörter in den Texten (nur die Werte, die Schlüssel sind Kennungen)`, () => {
      const texte = JSON.parse(readFileSync(new URL(`../domain/seed-texts/allgemein.${lang}.json`, import.meta.url), "utf8")) as Record<string, unknown>;
      const treffer = Object.entries(texte).filter(([, w]) => typeof w === "string" && VERMESSUNG.test(w)).map(([k]) => k);
      expect(treffer).toEqual([]);
    });
  }
});
