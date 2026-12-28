// Unternehmensvorlagen: Pakete aus den Beispielmandanten, Vorschau und ergänzendes Anwenden.
// `UPDATE_PRESETS=1 npx vitest run src/domain/company-presets.test.ts` schreibt presets/*.json neu.
import { describe, expect, it } from "vitest";
import oebviRaw from "./presets/oebvi.json?raw";
import agenturRaw from "./presets/agentur.json?raw";
import { seed } from "./seed";
import { seedAgentur } from "./seed-agentur";
import { applyPreset, generalPreset, parsePreset, planPreset, presetFromState, type CompanyPreset } from "./company-presets";
import { defaultSetup } from "./workspace";
import { instantiate } from "./templates";
import { inLang, setLangPref } from "../i18n";
import { localizePreset, missingEn } from "./presets/en";
import { PRESETS } from "./presets";
import type { State } from "./types";

const META = {
  oebvi: { id: "oebvi", name: "Vermessungsbüro (ÖbVI)", description: "Ablauf, Projektvorlagen mit Gemarkung und Flurstück, Nummern „26-014“, Ordner 01_Eingang/02_Ausgang", icon: "map" }, // i18n-ignore
  agentur: { id: "agentur", name: "Agentur", description: "Ablauf mit Freigabe beim Kunden, Kampagnen- und Social-Media-Vorlage, Nummern „NL-2026-041“", icon: "palette" }, // i18n-ignore
};

const RAW = { oebvi: oebviRaw, agentur: agenturRaw };
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
// Schreiben nur beim Neuerzeugen (Node-Modul ohne Typen im Browser-Projekt)
const writeJson = async (id: string, text: string) => ((await import(/* @vite-ignore */ `node:${"fs"}`)) as { writeFileSync(u: URL, t: string): void }).writeFileSync(new URL(`./presets/${id}.json`, import.meta.url), text);
const derive = (id: keyof typeof META): CompanyPreset => inLang("de", () => presetFromState(id === "oebvi" ? seed() : seedAgentur(), META[id]));

/** Leeres Unternehmen: nur Standard-Einrichtung, keine Vorlagen, noch keine Projekte */
function fresh(): State {
  const s = seed();
  s.templates = [];
  s.projects = [];
  s.setup = { ...defaultSetup(s), completedAt: s.setup!.completedAt };
  return s;
}

describe("Unternehmensvorlagen", () => {
  for (const id of ["oebvi", "agentur"] as const)
    it(`${id}.json entspricht dem Beispielmandanten`, async () => {
      const derived = derive(id);
      if (env.UPDATE_PRESETS) return writeJson(id, `${JSON.stringify(derived, null, 2)}\n`);
      expect(parsePreset(RAW[id])).toEqual(derived);
    });

  it("ÖbVI trägt Florians Stand: Buckets, Gemarkung als Eigenschaft, Nummernschema", () => {
    const p = parsePreset(RAW.oebvi)!;
    const verm = p.templates!.find((t) => t.name === "Vermessungsprojekt")!; // i18n-ignore
    expect(verm.buckets.map((b) => b.name)).toEqual(["Backlog", "ToDo", "In Bearbeitung", "Bearbeitung Extern", "Prüfung", "Abgeschlossen"]); // i18n-ignore
    expect(verm.buckets.find((b) => b.name === "Prüfung")?.review).toBe(true); // i18n-ignore
    expect(verm.variables.map((v) => v.key)).toContain("gemarkung");
    expect(verm.variables.every((v) => v.value === "")).toBe(true);
    expect(p.numberScheme).toBe("{JJ}-{NNN}");
    expect(p.docTemplatesFolder).toBe("Vorlagen"); // i18n-ignore
  });

  it("Vorschau: im leeren Unternehmen ist alles neu, im Beispielmandanten bleibt Bestehendes", () => {
    const p = derive("oebvi");
    const plan = planPreset(fresh(), p);
    expect(plan.filter((c) => c.status === "new").map((c) => c.key)).toEqual(expect.arrayContaining(["template:Vermessungsprojekt", "setup:numberScheme", "kind:waiting"]));
    const again = planPreset(seed(), p);
    expect(again.filter((c) => c.area !== "category").every((c) => c.status === "kept")).toBe(true);
    // Unternehmen mit Projekten: auch ein Standardwert ist in Gebrauch und bleibt (Agentur-Nummern überschreiben nichts)
    const agentur = planPreset(seed(), derive("agentur"));
    expect(agentur.find((c) => c.key === "setup:numberScheme")?.status).toBe("kept");
    // eingebauter Ablauf und Namen der Grundarten sind in Gebrauch; Projektvorlagen kommen dazu
    expect(agentur.find((c) => c.key === "workflow")?.status).toBe("kept");
    expect(agentur.find((c) => c.key === "kind:done")?.status).toBe("kept");
    expect(agentur.filter((c) => c.area === "template").every((c) => c.status === "new")).toBe(true);
  });

  it("Anwenden ergänzt nur, überschreibt nichts und ist wiederholbar", () => {
    const s = fresh();
    s.setup!.numberScheme = "P-{NNN}";
    const p = derive("oebvi");
    const keys = planPreset(s, p).map((c) => c.key);
    const n = applyPreset(s, p, keys, new Date("2026-11-12T10:00:00Z"));
    expect(n).toBeGreaterThan(3);
    expect(s.setup!.numberScheme).toBe("P-{NNN}");
    expect(s.templates.map((t) => t.name)).toEqual(["Vermessungsprojekt", "Gebäudeeinmessung"]); // i18n-ignore
    expect(s.setup!.kindLabels?.waiting).toBe("Wartet extern"); // i18n-ignore
    expect(s.setup!.presets?.[0]?.id).toBe("oebvi");
    // Vorlagenordner der Dokumentvorlagen wird bei Bedarf angelegt
    expect(s.files.some((f) => f.rootId === "root:company" && f.parentId === null && f.name === "Vorlagen")).toBe(true); // i18n-ignore
    // zweites Mal: nichts Neues, keine doppelten Vorlagen
    expect(applyPreset(s, p, planPreset(s, p).map((c) => c.key))).toBe(0);
    expect(s.templates.length).toBe(2);
    // zweite Vorlage nachträglich: nur ergänzend (gleicher Ablauf bleibt, Agentur-Vorlagen kommen dazu)
    const a = derive("agentur");
    applyPreset(s, a, planPreset(s, a).map((c) => c.key));
    expect(s.templates.length).toBeGreaterThan(2);
    expect(s.setup!.kindLabels?.waiting).toBe("Wartet extern"); // i18n-ignore
    // Projekt aus übernommener Vorlage: Florians Buckets
    const tpl = s.templates.find((t) => t.name === "Vermessungsprojekt")!; // i18n-ignore
    const id = instantiate(s, { templateId: tpl.id, name: "Test", number: "", ownerId: s.me });
    expect(s.buckets.filter((b) => b.projectId === id).map((b) => b.name)).toContain("Bearbeitung Extern"); // i18n-ignore
  });

  it("Allgemein ist schlank und in Nutzersprache", async () => {
    await setLangPref("en");
    const g = generalPreset();
    await setLangPref("de");
    expect(g.templates).toHaveLength(1);
    expect(g.lang).toBe("en");
    expect(g.deadlineVariable).toBe("deadline");
    const s = fresh();
    applyPreset(s, g, planPreset(s, g).map((c) => c.key));
    expect(s.setup!.deadlineVariable).toBe("deadline");
  });

  it("Branchenpakete auf Englisch: jeder Anzeigetext übersetzt, Platzhalter englisch, Schlüssel gleich", () => {
    missingEn.clear();
    for (const id of ["oebvi", "agentur"] as const) {
      const de = parsePreset(RAW[id])!;
      const en = localizePreset(de);
      expect(en.lang).toBe("en");
      expect(en.templates!.map((t) => t.variables.map((v) => v.key))).toEqual(de.templates!.map((t) => t.variables.map((v) => v.key)));
      expect(en.templates!.map((t) => t.roles.map((r) => r.key))).toEqual(de.templates!.map((t) => t.roles.map((r) => r.key)));
      const text = JSON.stringify(en);
      // deutsche Platzhalter und Umlaute dürfen nicht übrig bleiben
      expect(text).not.toMatch(/\{(JJ|JJJJ|Datum|Absender|Betreff|Eingang|Ausgang|Nummer)\}|f\{(projekt|rollen|variablen|ich|unternehmen)\./);
      expect(text.match(/[äöüÄÖÜß]/g) ?? []).toEqual([]);
    }
    expect([...missingEn]).toEqual([]);
  });

  it("Englische Oberfläche lädt die englische Fassung und kann sie anwenden", async () => {
    await setLangPref("en");
    try {
      const p = await PRESETS.find((x) => x.id === "agentur")!.load();
      expect(p.workflow!.map((w) => w.name)).toEqual(["New", "In progress", "With client", "Done"]);
      expect(p.numberScheme).toBe("NL-{YYYY}-{NNN}");
      expect(p.attachmentRule?.path).toBe("Briefing/{Date} {Sender}");
      const s = fresh();
      applyPreset(s, p, planPreset(s, p).map((c) => c.key));
      expect(s.templates.map((t) => t.name)).toEqual(["Campaign", "Social media management"]);
      const tpl = s.templates[0]!;
      const id = instantiate(s, { templateId: tpl.id, name: "Spring", number: "", ownerId: s.me });
      expect(s.buckets.filter((b) => b.projectId === id).map((b) => b.name)).toContain("Client approval");
    } finally {
      await setLangPref("de");
    }
  });
});
