// Rückmeldung 22.11.2026: jede Automation bekommt eine kurze Beschreibung, was sie tut – jede Automation hat eine README (Markdown) neben dem Code. Sie gehört nicht zum Fingerabdruck der
// Freigabe (B1): eine geänderte Beschreibung macht keine Freigabe ungültig, geänderter Code weiterhin schon. Die
// mitgelieferten Automationen bringen ihre README in beiden Sprachen mit, auch installierte ältere Fassungen – ohne
// neue Freigabe.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import type { ID } from "../../domain/types";
import { approvedByMe, findAutomation, fingerprint, isActive, needsApproval, setAutomationReadme } from "../../domain/automations";
import { ATTACHMENTS_AUTOMATION } from "../../domain/workspace";
import { applyExternal, getState, mutate, startDemo } from "../../store/store";
import { inLang, setLangPref } from "../../i18n";
import { automationReadmesDe, automationReadmesEn } from "../../i18n/automation-readmes";
import { handleRest } from "../api/rest";
import type { OpContext } from "../api/ops";
import { builtins, ownReadme, readmeOf } from "./builtins";
import { __test, automationView, runsHereNow, saveFromCode, trustedBuiltin, upgradeBuiltins, waitingOf } from "./engine";
import { aiGuide } from "./prompt";

const ALEX = "u-alex"; // Verwaltung, gibt frei
const MIRA = "u-mira"; // Projektmitglied in p-uferbogen, ohne Vorlagen-Recht

const deviceOf = (id: ID) => applyExternal((d) => void (d.me = id));

const ctx: OpContext = {
  client: { id: "c1", name: "Test", scopes: ["read", "write"], confirm: "none" },
  state: getState,
  mutate: (label, fn) => mutate(label, fn),
  confirm: async () => true,
  now: () => new Date("2026-11-22T10:00:00"),
};
const rest = (method: string, url: string, body?: unknown) => handleRest(ctx, { method, path: `/api/v1${url}`, query: "", headers: {}, body: body === undefined ? "" : JSON.stringify(body) });
const data = (r: { body: string }) => JSON.parse(r.body);

const code = (id: string) => `export const manifest = { id: "${id}", name: "${id}", trigger: { event: "task.created" }, permissions: ["tasks.read"] };
export default async function (event, bw) { bw.log("x"); }`;

async function save(input: Parameters<typeof saveFromCode>[0]) {
  const r = await saveFromCode(input);
  if ("problems" in r) throw new Error(r.problems.join("; "));
  return r.def;
}

describe("README der Automationen", () => {
  it("jede mitgelieferte Automation hat eine README in beiden Sprachen, mit allen Teilen und ohne offene Platzhalter", async () => {
    await setLangPref("en");
    await setLangPref("de");
    expect(Object.keys(automationReadmesEn).sort()).toEqual(Object.keys(automationReadmesDe).sort());
    for (const b of builtins()) {
      for (const [lang, heads] of [["de", ["### Wann sie läuft", "### Was sie nicht tut", "### Rückgängig"]], ["en", ["### When it runs", "### What it does not do", "### Undo"]]] as const) {
        const text = inLang(lang, () => b.readme());
        for (const h of heads) expect(text, `${b.key} ${lang}`).toContain(h);
        // Beschriftungen eingesetzt: keine {lName}-Platzhalter mehr
        expect(text, `${b.key} ${lang}`).not.toMatch(/\{l[A-Z]\w*\}/);
        expect(text.length, b.key).toBeLessThan(2000);
      }
    }
  });

  it("„Mailanhänge ablegen“: .eml-Schalter, Ordner-Platzhalter in Nutzersprache, Gilt für / angepasst / Wieder erben", async () => {
    await setLangPref("en");
    await setLangPref("de");
    const b = builtins().find((x) => x.key === "mail-attachments")!;
    const de = inLang("de", () => b.readme());
    for (const s of ["**Ordner im Projekt**", "{Eingang}", "{Datum}", "{Jahr}", "{Monat}", "{Absender}", "{Betreff}", "**Mail selbst als .eml mitablegen**", "### Gilt für", "„angepasst“", "„Wieder erben“", "„Lauf rückgängig“"]) expect(de).toContain(s);
    const en = inLang("en", () => b.readme());
    for (const s of ["**Folder in the project**", "{Incoming}", "{Date}", "{Year}", "{Month}", "{Sender}", "{Subject}", "**Also file the email itself as .eml**", "### Applies to", "“adjusted”", "“Inherit again”", "“Undo run”"]) expect(en).toContain(s);
  });

  it("Fingerabdruck ohne README: Beschreibung ändern lässt Freigabe und Läufe, wie sie sind – Code ändern nicht", async () => {
    startDemo();
    __test.reset();
    deviceOf(ALEX);
    const def = await save({ code: code("t.readme-company"), scope: "company", enabled: true, readme: "Alt" });
    const fp = fingerprint(def);
    expect(def.approved?.hash).toBe(fp);
    expect(fingerprint({ ...def, readme: "ganz anders" } as typeof def)).toBe(fp);

    // über die Schnittstelle (automation_update) und direkt
    const r = await rest("PATCH", `/automations/${def.id}`, { readme: "## Neu\n\nTut x." });
    expect(r.status, r.body).toBe(200);
    let e = findAutomation(getState(), def.id)!;
    expect(e.def.readme).toBe("## Neu\n\nTut x.");
    expect(e.def.approved?.hash).toBe(fp);
    expect(isActive(e)).toBe(true);
    expect(needsApproval(e)).toBe(false);
    expect(approvedByMe(getState(), e.def)).toBe(true);
    expect(runsHereNow(getState(), e, "background")).toBe(true);
    expect(waitingOf(getState(), e)).toBeNull();

    // gespeichert mit gleichem Code, neuer README: gleicher Fingerabdruck
    await save({ id: def.id, code: def.code, scope: "company", enabled: true, readme: "Dritte Fassung" });
    e = findAutomation(getState(), def.id)!;
    expect(e.def.readme).toBe("Dritte Fassung");
    expect(e.def.approved?.hash).toBe(fp);
    // README weglassen = bleibt; leer = keine
    await save({ id: def.id, code: def.code, scope: "company", enabled: true });
    expect(findAutomation(getState(), def.id)!.def.readme).toBe("Dritte Fassung");
    mutate("leer", (d) => setAutomationReadme(d, def.id, "  "));
    expect(findAutomation(getState(), def.id)!.def.readme).toBeUndefined();
    expect(isActive(findAutomation(getState(), def.id)!)).toBe(true);

    // Gegenprobe: Code geändert → Freigabe passt nicht mehr
    applyExternal((d) => void (d.setup!.automations!.find((x) => x.id === def.id)!.code += "\n// x"));
    expect(needsApproval(findAutomation(getState(), def.id)!)).toBe(true);
  });

  it("README eines anderen (Projektmitglied) macht die Freigabe der Verwaltung nicht ungültig", async () => {
    startDemo();
    __test.reset();
    deviceOf(ALEX);
    const def = await save({ code: code("t.readme-project"), scope: "project", ownerId: "p-uferbogen", enabled: true });
    deviceOf(MIRA);
    const r = await rest("PATCH", `/automations/${def.id}`, { readme: "Von Mira beschrieben" });
    expect(r.status, r.body).toBe(200);
    deviceOf(ALEX);
    const e = findAutomation(getState(), def.id)!;
    expect(e.def.readme).toBe("Von Mira beschrieben");
    expect(e.def.approved?.by).toBe(ALEX);
    expect(runsHereNow(getState(), e, "background")).toBe(true);
    expect(waitingOf(getState(), e)).toBeNull();
  });

  it("mitgeliefert: README aus der App, auch für die installierte 1.0.0 – ohne Anheben, ohne neue Freigabe; eigene bleibt beim Anheben", async () => {
    startDemo();
    __test.reset();
    deviceOf(ALEX);
    const b = builtins().find((x) => x.key === "mail-attachments")!;
    const v1 = b.previous!()[0]!;
    // im Editor unverändert gespeichert: die mitgelieferte README wird nicht als eigene kopiert
    const def = await save({ code: v1, scope: "company", enabled: true, builtin: "mail-attachments", readme: b.readme() });
    expect(def.readme).toBeUndefined();
    expect(readmeOf(def)).toBe(b.readme());
    expect(automationView(getState(), def.id)!.readme).toBe(b.readme());
    const hash = def.approved!.hash;

    // anderes Gerät: läuft weiter als mitgeliefert, README da
    deviceOf(MIRA);
    const e = findAutomation(getState(), ATTACHMENTS_AUTOMATION)!;
    expect(trustedBuiltin(e.def)).toBe(true);
    expect(waitingOf(getState(), e)).toBeNull();
    expect(readmeOf(e.def)).toContain("{Eingang}");

    // eigene README, dann Anheben beim Freigebenden: README bleibt, Freigabe gilt für die neue Fassung
    deviceOf(ALEX);
    mutate("eigene", (d) => setAutomationReadme(d, ATTACHMENTS_AUTOMATION, "Bei uns: Pläne in {Eingang}"));
    expect(findAutomation(getState(), ATTACHMENTS_AUTOMATION)!.def.approved!.hash).toBe(hash);
    expect(await upgradeBuiltins()).toBe(1);
    const up = findAutomation(getState(), ATTACHMENTS_AUTOMATION)!;
    expect(up.def.code).toBe(b.code());
    expect(up.def.readme).toBe("Bei uns: Pläne in {Eingang}");
    expect(isActive(up)).toBe(true);
    expect(waitingOf(getState(), up)).toBeNull();
  });

  it("0.1.27: Büro hat „Mailanhänge ablegen“ 1.2.0 freigegeben – nach dem Update läuft es ohne neue Freigabe weiter", async () => {
    // Rückmeldung 24.11.2026: Diese Fassung ist nicht freigegeben und läuft nicht darf nach dem Anheben auf 1.3.0 nie
    // erscheinen. Angehoben wird nur beim Freigebenden, im selben Schritt neu freigegeben; alle anderen behalten 1.2.0.
    startDemo();
    __test.reset();
    deviceOf(ALEX);
    const b = builtins().find((x) => x.key === "mail-attachments")!;
    const v12 = b.previous!().at(-1)!;
    expect(v12).toContain("1.2.0");
    expect(b.code()).toContain("1.3.0");
    const def = await save({ code: v12, scope: "company", enabled: true, builtin: "mail-attachments" });
    const ok = () => {
      const e = findAutomation(getState(), ATTACHMENTS_AUTOMATION)!;
      expect(needsApproval(e)).toBe(false);
      expect(waitingOf(getState(), e)).toBeNull();
      expect(isActive(e)).toBe(true);
      return e;
    };
    expect(def.approved).toBeTruthy();

    // Kollegin mit 0.1.27 zuerst: hebt nichts an (Freigabe nennt Alex), 1.2.0 gilt weiter als mitgeliefert
    deviceOf(MIRA);
    expect(await upgradeBuiltins()).toBe(0);
    expect(ok().def.code).toBe(v12);
    expect(trustedBuiltin(ok().def)).toBe(true);

    // der Freigebende mit 0.1.27: hebt auf 1.3.0 und gibt im selben Schritt frei – nie ein Zwischenstand ohne Freigabe
    deviceOf(ALEX);
    expect(await upgradeBuiltins()).toBe(1);
    const up = ok();
    expect(up.def.code).toBe(b.code());
    expect(up.def.approved!.hash).toBe(fingerprint(up.def));

    // danach bei der Kollegin: ebenfalls freigegeben und mitgeliefert, kein „nicht freigegeben“
    deviceOf(MIRA);
    expect(trustedBuiltin(ok().def)).toBe(true);
  });

  it("ownReadme: mitgelieferte README (deutsch oder englisch) unverändert = keine eigene", async () => {
    await setLangPref("en");
    await setLangPref("de");
    const b = builtins().find((x) => x.key === "weekly-list")!;
    expect(ownReadme("weekly-list", inLang("de", () => b.readme()))).toBe("");
    expect(ownReadme("weekly-list", `\n${inLang("en", () => b.readme())}\n`)).toBe("");
    expect(ownReadme("weekly-list", `${b.readme()}\nMehr.`)).toBe(`${b.readme()}\nMehr.`);
    expect(ownReadme(undefined, " eigene ")).toBe("eigene");
  });

  it("Schnittstelle: automation_save nimmt readme, automations_list liefert sie, zu lang wird abgelehnt", async () => {
    startDemo();
    __test.reset();
    const r = await rest("POST", "/automations", { code: code("t.readme-api"), readme: "# Was sie tut\n\nNichts." });
    expect(r.status, r.body).toBe(200);
    expect(data(r).readme).toBe("# Was sie tut\n\nNichts.");
    const list = data(await rest("GET", "/automations"));
    expect(list.find((x: { id: string }) => x.id === "t.readme-api").readme).toBe("# Was sie tut\n\nNichts.");
    const long = await rest("POST", "/automations", { code: code("t.readme-long"), readme: "x".repeat(20_001) });
    expect(long.status).toBe(400);
  });

  it("Anleitung für KI verlangt eine README und zeigt ein Beispiel", () => {
    const guide = aiGuide();
    expect(guide).toContain("its README (Markdown");
    expect(guide).toContain("## README");
    expect(guide).toContain("`readme` of automation_save/automation_update");
    expect(guide).toContain(builtins().find((b) => b.key === "config-file")!.readme().trim());
  });
});
