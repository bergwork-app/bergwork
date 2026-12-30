// Release hochladen (docs/RELEASE.md, „Veröffentlichen“): Pakete aus `release-out/<version>/` nach Cloudflare R2
// (Bucket `bergwork-updates`, ausgeliefert über https://updates.bergwork.app), danach `latest.json` – erst dann sehen
// installierte Apps das Update. Ältere Versionen des Kanals werden gelöscht (Kostenschutz). Ablauf geteilt mit berg:work
// PDF und Image: packages/desktop-release/publish.mjs (Kanäle test/stable, Rückweg previous.json, Prüfung, Aufräumen).
//
//   node scripts/release-publish.mjs [version] [--channel test|stable] [--keep 5] [--out release-out] [--dry-run] [--no-rollback]
//                                    [--untested]
//
// Zugang: Cloudflare-Schlüssel außerhalb des Repos (`~/.config/cloudflare/global-api-key` + `email`) oder
// `CLOUDFLARE_API_TOKEN` (Token mit R2-Schreibrecht). Konto und Bucket: release.config.json `publish`.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { runPublish } from "../../../packages/desktop-release/publish.mjs";
import { main } from "../../../packages/desktop-release/release.mjs";

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
main(() => runPublish({ name: "berg:work Projects", app }));
