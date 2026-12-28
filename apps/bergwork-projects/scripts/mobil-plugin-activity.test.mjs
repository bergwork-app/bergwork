// Android-Plugins der App (#386): Tauri erzeugt jedes Plugin einmal je Prozess und reicht ihm die erste Activity. Erzeugt
// Android die Activity neu (Asset-Pfade u. a., nicht über `configChanges` abzufangen), ist die zerstört – wer sie
// festhält, arbeitet auf einem toten Fenster (0.1.98: Leisten im hellen Design blieben schwarz) und hält sie im Speicher.
// Erlaubt ist nur das Weiterreichen an `Plugin(…)` und `applicationContext`; die aktuelle Activity liefert
// `MainActivity.aktuelle()`. Oracle baut kein Android, darum prüft das hier der Quelltext.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const wurzel = fileURLToPath(new URL("../src-tauri/gen/android/app/src/main/java/", import.meta.url));

/** alle Kotlin-Dateien der App (ohne die von Tauri erzeugten unter `generated`) */
function ktDateien(dir) {
  return readdirSync(dir, { recursive: true })
    .filter((rel) => rel.endsWith(".kt") && !rel.split(/[\\/]/).includes("generated"))
    .map((rel) => join(dir, rel));
}

/** Verstöße eines Plugin-Quelltexts: festgehaltene oder benutzte Konstruktor-Activity */
export function verstoesse(src) {
  const out = [];
  for (const m of src.matchAll(/@TauriPlugin\s+class\s+(\w+)\s*\(\s*((?:private\s+|internal\s+)?(?:val|var)\s+)?(\w+)\s*:\s*Activity\s*\)\s*:\s*Plugin\(\s*(\w+)\s*\)\s*\{/g)) {
    const [, klasse, feld, name] = m;
    if (feld) out.push(`${klasse}: Activity als Feld (${feld.trim()} ${name})`);
    const rumpf = src.slice(m.index + m[0].length);
    for (const z of rumpf.matchAll(new RegExp(`\\b${name}\\b(?!\\.applicationContext\\b)`, "g"))) {
      const zeile = rumpf.slice(0, z.index).split("\n").length;
      const text = rumpf.split("\n")[zeile - 1].trim();
      if (!text.startsWith("//")) out.push(`${klasse}: ${text}`);
    }
  }
  return out;
}

test("eigene Android-Plugins halten die erste Activity nicht fest", () => {
  const plugins = ktDateien(wurzel).map((f) => readFileSync(f, "utf8")).filter((s) => s.includes("@TauriPlugin"));
  assert.ok(plugins.length > 0, "kein @TauriPlugin gefunden");
  assert.deepEqual(plugins.flatMap(verstoesse), []);
});

test("Rotprobe: Activity als Feld und im Rumpf benutzt wird erkannt", () => {
  const src = "@TauriPlugin\nclass KeystorePlugin(private val activity: Activity) : Plugin(activity) {\n  fun a() {\n    activity.runOnUiThread { }\n  }\n}";
  assert.deepEqual(verstoesse(src), ["KeystorePlugin: Activity als Feld (private val activity)", "KeystorePlugin: activity.runOnUiThread { }"]);
});

test("Weiterreichen, applicationContext und Kommentare sind erlaubt", () => {
  const src = "@TauriPlugin\nclass P(activity: Activity) : Plugin(activity) {\n  // `activity` nie festhalten\n  private val app: Context = activity.applicationContext\n}";
  assert.deepEqual(verstoesse(src), []);
});
