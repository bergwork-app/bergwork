import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { verifyType } from "./verify-type.mjs";
const entries = JSON.parse(
  await readFile(
    new URL("../../../packages/ui-bergwork/schliff/library/manifest.json", import.meta.url),
    "utf8",
  ),
);
let failures = 0;
for (const { file, sha256 } of entries) {
  const actual = createHash("sha256")
    .update(await readFile(new URL("../../../packages/ui-bergwork/schliff/library/" + file, import.meta.url)))
    .digest("hex");
  if (actual !== sha256) {
    console.error("Abweichung:", file);
    failures++;
  }
}
// Größenskala: keine festen Schriftgrößen in den Ansichten (scripts/verify-type.mjs)
const type = verifyType();
for (const p of type) console.error("Feste Schriftgröße (Token der Größenskala nehmen):", p);
if (failures || type.length) process.exitCode = 1;
else console.log(entries.length + " originale UI-Dateien unverändert (SHA-256), keine festen Schriftgrößen in den Ansichten.");
