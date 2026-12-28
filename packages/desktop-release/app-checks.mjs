// Stimmigkeit einer App, die den gemeinsamen Ablauf nutzt (berg:work PDF, Image): Update-Adresse, Bucket-Pfad,
// Schlüssel, Kennung und Namen passen zueinander – ein Fehler hier fiele sonst erst beim Release oder gar erst bei
// installierten Apps auf (Update abgelehnt, falscher Feed). Aufruf aus apps/<app>/scripts/release.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { changelogNotes, isRealPubkey, nextVersion } from "./lib.mjs";

const read = (p) => readFileSync(p, "utf8");

export function appChecks(product, { prefix, identifier }) {
  test(`${product.name}: Feed, Bucket-Pfad, Schlüssel und Kennung passen zusammen`, () => {
    const config = JSON.parse(read(path.join(product.app, "release.config.json")));
    const conf = JSON.parse(read(path.join(product.tauriDir, "tauri.conf.json")));
    assert.equal(config.updateBaseUrl, `https://updates.bergwork.app/${prefix}`);
    assert.equal(config.publish.prefix, prefix);
    assert.equal(config.publish.bucket, "bergwork-updates");
    assert.deepEqual(conf.plugins.updater.endpoints, [`${config.updateBaseUrl}/{{channel}}/latest.json`]);
    assert.equal(conf.plugins.updater.windows.installMode, "passive");
    assert.ok(isRealPubkey(conf.plugins.updater.pubkey), "öffentlicher Schlüssel fehlt");
    assert.match(config.signingKey, new RegExp(`^~/\\.config/${product.stem}/updater/${product.stem}\\.key$`));
    assert.equal(conf.identifier, identifier);
    // NSIS: kein Doppelpunkt im Produktnamen (Ordner, Verknüpfungen)
    assert.doesNotMatch(conf.productName, /[:\\/*?"<>|]/);
    assert.equal(conf.mainBinaryName, product.stem);
    assert.equal(conf.bundle.windows.nsis.installMode, "currentUser");
    for (const f of product.installerLicense) assert.ok(read(f).length > 200, f);
  });

  test(`${product.name}: Versionsdateien stimmen überein, CHANGELOG hat die nächste Version`, () => {
    const conf = JSON.parse(read(path.join(product.tauriDir, "tauri.conf.json")));
    for (const entry of product.versionFiles) {
      const text = read(entry.file);
      if (entry.kind === "json") assert.equal(JSON.parse(text).version, entry.file.endsWith("package.json") ? JSON.parse(text).version : conf.version);
      if (entry.kind === "cargo-toml") assert.match(text, new RegExp(`\\nversion = "${conf.version.replace(/\./g, "\\.")}"`));
    }
    const changelog = read(path.join(product.app, "CHANGELOG.md"));
    const notes = changelogNotes(changelog, conf.version) ?? changelogNotes(changelog, nextVersion(conf.version));
    assert.ok(notes?.de && notes.en, "CHANGELOG.md: Abschnitt der aktuellen oder nächsten Version fehlt");
  });
}

