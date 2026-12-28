// Keine Namen im Protokoll (#330, Fehlerkatalog #328 Lücke 6): Protokoll-Aufrufe in src/ schreiben Namen nur als
// Kurz-Kennung. Läuft mit `npm test` (node --test scripts/*.test.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { OFFEN, scanApp, scanSource } from "./protokoll-namen.mjs";

test("kein Protokoll-Aufruf in src/ schreibt Datei-, Ordner-, Projekt-, Personen- oder Betreffnamen", () => {
  assert.deepEqual(scanApp().map((f) => `${f.file}:${f.line}  ${f.text}`), []);
});

test("der Scanner findet Namen in Protokollzeilen und Hinweisen und lässt Kurz-Kennungen in Ruhe", () => {
  const src = `
    appLog("warn", "anhang", \`\${f.name} nicht ladbar\`);
    logInfo("abgleich", \`Bibliothek \${b.label}\`);
    melde({ key: "k", bereich: "dateien", was: t("x.y", { name: root.label }) });
    melde({ key: "k", bereich: "mail", was: t("m", { subject: m.subject }), protokoll: t("m", { subject: m.subject }) });
    meldeFehler(e, { key: "k", warum: t("files.notReadable", { names }) });
    appLog("info", "x", \`Buckets (\${names.join(", ")})\`);
    appLog("warn", "anhang", \`\${kurz(f.name)} nicht ladbar\`);
    appLog("info", "oeffnen", \`.\${extOfName(node.name)}: \${n} ms\`);
    appLog("info", "files", \`Name \${name.trim() === node.name ? "unverändert" : "neu"}, \${name.length} Zeichen\`);
    appLog("warn", "drop", \`\${e instanceof Error ? e.name : "Fehler"}\`);
    melde({ key: "k", was: t("x.y", { name: root.label }), protokoll: t("x.y", { name: kurz(root.id) }) });
    meldeFehler(e, { key: "k", warum: t("files.notReadable", { names }), protokollWarum: t("files.notReadable", { names: ids }) });
    appLog("info", "x", label); // protokoll-namen-ok: fester Schritt
  `;
  const found = scanSource("x.ts", src).map((f) => `${f.line} ${f.text}`);
  assert.deepEqual(found, ["2 f.name", "3 b.label", "4 name: root.label", "5 subject: m.subject", "6 names", "7 names"]);
});

test("Ausnahmen in fremden Dateien haben einen Grund", () => {
  for (const o of OFFEN) assert.ok(o.file && o.text && o.grund, JSON.stringify(o));
});
