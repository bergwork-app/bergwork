// Übersetzungen: keine hart kodierten deutschen UI-Texte in src/, Deutsch und Englisch mit denselben Schlüsseln
// und Platzhaltern. Läuft mit `npm test` (node --test scripts/*.test.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { scanApp, scanAppDataNames, scanDataNames, scanSource } from "./i18n-scan.mjs";

async function catalog(name) {
  const src = await readFile(new URL(`../src/i18n/${name}.ts`, import.meta.url), "utf8");
  const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  // en.ts importiert nur Typen – nach dem Übersetzen bleibt kein Import übrig
  const mod = await import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);
  return mod[name];
}

const holes = (v) => [...new Set((typeof v === "string" ? v : Object.values(v).join(" ")).match(/\{\w+\}/g) ?? [])].sort();

test("keine hart kodierten deutschen UI-Texte in src/ (außer i18n, Beispieldaten, Tests)", () => {
  const found = scanApp();
  assert.deepEqual(found.map((f) => `${f.file}:${f.line}  ${f.text}`), []);
});

test("kein Katalogtext als Datenname in src/domain und src/graph (#347: dataText-Hilfsfunktionen)", () => {
  const found = scanAppDataNames();
  assert.deepEqual(found.map((f) => `${f.file}:${f.line}  ${f.text}`), []);
});

test("Datennamen: erkennt t()/tr() als Name, Ablage-Argument und Vorgabe, lässt Oberflächentexte in Ruhe", () => {
  const src = `
    s.mailFolders.push({ id, name: tr("common.projects") });
    const loc = sharePointLibrary(s, t("common.projects"));
    function createFolder(s, name = tr("common.newFolder")) {}
    const ok1 = { label: tr("common.date") };
    const ok2 = toast(t("files.created"));
    // i18n-ignore – Beispiel
    const ok3 = { name: tr("setup.exampleSender") };
    const ok4 = { name: projectsFolder() };
  `;
  assert.deepEqual(scanDataNames("src/domain/x.ts", src).map((f) => f.line), [2, 3, 4]);
});

test("der Scanner erkennt deutsche Texte und lässt Übersetztes, Bezeichner und Daten in Ruhe", () => {
  const src = `
    const a = toast("Datei gelöscht");
    const b = <Btn title="Speichern">Neuer Ordner</Btn>;
    const c = { label: "Schnellzugriff" };
    const d = \`\${n} Dateien\`;
    const e = <span>{x ? "Ja" : "Nein"}</span>;
    const ok1 = t("files.newFolder");
    const ok2 = <div className="app-row is-open" data-kind="mail" />;
    const ok3 = x === "Privat";
    const ok4 = "Bergwork Zeiten"; // i18n-ignore
    const ok5 = { label: "Outlook" };
  `;
  const lines = scanSource("x.tsx", src).map((f) => f.line);
  assert.deepEqual(lines, [2, 3, 3, 4, 5, 6, 6]);
});

test("Deutsch und Englisch haben dieselben Schlüssel, Platzhalter und Pluralformen", async () => {
  const [de, en] = await Promise.all([catalog("de"), catalog("en")]);
  assert.ok(Object.keys(de).length > 1000, "Katalog geladen");
  assert.deepEqual(Object.keys(en).sort(), Object.keys(de).sort());
  const wrong = Object.keys(de).filter((k) => JSON.stringify(holes(de[k])) !== JSON.stringify(holes(en[k])) || typeof de[k] !== typeof en[k]);
  assert.deepEqual(wrong, []);
  const empty = Object.keys(en).filter((k) => (typeof en[k] === "string" ? en[k] : en[k].other).trim() === "" && (typeof de[k] === "string" ? de[k] : de[k].other).trim() !== "");
  assert.deepEqual(empty, []);
});
