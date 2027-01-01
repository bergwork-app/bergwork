// Mac-Pakete der drei Apps bauen, signieren und veröffentlichen: packages/desktop-release/mac.mjs, dort steht die Bedienung.
//   node scripts/mac-release.mjs <build|package|release|publish> <pdf|image|projects> …

import path from "node:path";
import { fileURLToPath } from "node:url";
import { runMacBuild, runMacPackage, runMacPublish, runMacRelease } from "../packages/desktop-release/mac.mjs";
import { ReleaseError, main } from "../packages/desktop-release/release.mjs";

const fail = (message) => {
  throw new ReleaseError(message);
};

export async function macProduct(id) {
  const load = { pdf: ["bergwork-pdf", "pdfProduct"], image: ["bergwork-image", "imageProduct"], projects: ["bergwork-projects", "projectsProduct"] }[id];
  if (!load) fail(`Unbekannte App ${id ?? "–"} (pdf, image, projects)`);
  return (await import(`../apps/${load[0]}/scripts/release.mjs`))[load[1]]();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(async () => {
    const [command, id, ...rest] = process.argv.slice(2);
    const product = await macProduct(id);
    if (command === "build") console.log(await runMacBuild(product, rest[0]));
    else if (command === "package") console.log(runMacPackage(product, rest[0], rest[1], rest[2]).join("\n"));
    else if (command === "release") {
      const { outDir, sums } = runMacRelease(product, path.resolve(rest[0] ?? "."));
      console.log(`✓ ${outDir}\n${sums.join("\n")}`);
    } else if (command === "publish") await runMacPublish(product, rest);
    else fail(`Unbekannter Befehl ${command ?? "–"} (build, package, release, publish)`);
  });
}
